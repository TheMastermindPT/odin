// guard-secret-reads.mjs — PreToolUse hook that keeps secret files out of Claude's
// context, in the main session and in every subagent. Before Read, Edit, MultiEdit,
// NotebookEdit, Grep, Bash or PowerShell runs, it checks what the call would read
// (_secret-read-targets.mjs) against isSecretPath (source-vocab.mjs): env files, SSH
// private keys, key and certificate stores, credential files. A hit is denied with a
// fixed reason naming the path and its kind, never its content.
//
// It only ever denies or says nothing: it never allows, so the normal permission flow
// still decides every other call. Write is not matched (it reads nothing).
//
//   fast path   every target is checked by name and by its real path (so a link
//               `notes.txt -> .env` is caught, as a file or a shell word) with no
//               subprocess
//   on a hit    git finds the repository root and `.odin/config.json`
//               `secrets.read_allow` may accept the read: only by a path inside the
//               repository, relative to its root, so no entry can allow `~/.ssh/id_rsa`.
//               Outside a repository nothing is accepted. A Grep glob is never accepted.
//               A config git tracks (one a cloned repository brings) accepts only
//               secret files git tracks too, so it never opens the developer's own
//               untracked `.env`; an untracked config may accept untracked files. A
//               relative shell word after a directory change (`cd sub && cat .env`,
//               or a `cd` in a heredoc body the shell may run) is never accepted:
//               the guard cannot tell which file it names.
//
// Degrade: bad hook input is no decision; a broken config still denies, with a note in
// the same JSON object; a git error reads as "not tracked"; an internal error fails
// closed: the call is denied with a reason saying the guard broke.
//
// Threat model: it stops a call whose own text names a secret file that a command
// would open. A heredoc body fed to an interpreter (`python - <<'EOF'`) is code: it
// can open a file or change folder where the shell parser cannot see it, so its words
// are judged by name, like the command line, except an unquoted name of code in a
// Python or JavaScript body (`runner.env`, `event.key`, _code-names.mjs): that is an
// attribute, and counts only when a file of that name exists. A body fed to a top-level, unpiped `cat`
// or `tee` is written out, not run: only the shell's own expansion (`$(…)` or a
// backtick, with an unquoted marker) could open a file from it, and such a body is
// judged by name too. When unsure (a compound opener before it, a pipe after it on
// its line, or no end marker), the body is treated as run. Such a body that is only
// printed, sent as a git or gh message, or written to a document (`.md`, `.txt`), in a
// command holding nothing that could run it, is prose: naming a secret file in it is no read. Any other sink body word
// that the shell would not expand counts only when that file exists, since a missing
// file cannot leak. The heredoc-aware Bash reading is joined with the flat reading
// the guard had before (the masked-base invariant, _secret-read-targets.mjs): it can
// only add words, except those names of code and the literals of a terminated sink body with no directory
// change before it, so a misread comment, escape or marker never hides a word.
//
// On the command line a word is judged by how the command uses it
// (_secret-word-use.mjs): the target of a write, text (a message, a search pattern) and
// a file only used by its name are no read; a command that surely opens its files is
// judged by name, so is one that names files this disk cannot show; a plain operand of
// any other command counts when that file is there, unless a directory change or an
// earlier step leaves that open: then it is judged by name too.
//
// Gaps (it reduces exposure, it does not guarantee it): a Grep with no path or glob
// searches the whole repository; shell indirection (`$VAR`, a script that reads the
// file) is not seen. A command substitution (`$(…)`) is read as a command, inside
// double quotes too. A quoted argument holding a space counts only when
// that secret file really exists, so a commit message naming one never does.
// PowerShell here-strings (`@'…'@`) are not parsed: their lines are read as
// ordinary words, so a quote inside one can merge the words after it into one quoted
// word. Likewise a Bash heredoc inside double quotes (`git commit -m "$(cat <<'EOF'
// … EOF )"`) is not parsed: its body is read as part of the quoted word, so an odd
// `"` in it ends the quote early and can hide a later command (`; cat .env`).
//
// Importable: decide, runGuard.

import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { isMain } from "../skills/_shared/is-main.mjs";
import {
	configFileOf,
	findOdinConfig,
	loadOdinConfig,
	matchesGlob,
	OdinConfigError,
} from "../skills/_shared/odin-config.mjs";
import { isNetworkPath, realPath } from "../skills/_shared/real-path.mjs";
import { secretPathKind } from "../skills/_shared/source-vocab.mjs";
import { hasVariable, spelledPath } from "./_path-spelling.mjs";
import { globSecretKind, targetsOf } from "./_secret-read-targets.mjs";
import { sanitizeForContext } from "./_shared.mjs";

const GIT_TIMEOUT_MS = 3_000;

/** The real top folder of the repository `cwd` is in, or null outside one (or when
    git cannot run: nothing is then accepted, so the guard still denies). */
const gitRepoRoot = (cwd) => {
	const res = spawnSync("git", ["rev-parse", "--show-toplevel"], {
		cwd,
		encoding: "utf-8",
		timeout: GIT_TIMEOUT_MS,
		windowsHide: true,
	});
	const top = res.status === 0 ? res.stdout.trim() : "";
	return top === "" ? null : realPath(top);
};

/** True when git tracks `rel` (a `/` path relative to the repository at `root`); a git
    error, or no git, reads as not tracked. */
const gitIsTracked = (root, rel) => {
	const res = spawnSync(
		"git",
		["--literal-pathspecs", "ls-files", "--error-unmatch", "--", rel],
		{
			cwd: root,
			encoding: "utf-8",
			timeout: GIT_TIMEOUT_MS,
			windowsHide: true,
		},
	);
	return res.status === 0;
};

const DEFAULT_DEPS = {
	repoRoot: gitRepoRoot,
	loadConfig: loadOdinConfig,
	isTracked: gitIsTracked,
};

// A word that starts at the home folder, a variable or a drive is judged on its
// own path, never as relative to a directory change.
const ANCHORED = /^(~|\$|%)/;

/** `path` with a leading home, app-data or drive spelling read as the folder it
    names (_path-spelling.mjs), made absolute on `cwd`. */
const absoluteOf = (cwd, path) => resolve(cwd, spelledPath(path));

/** What secret `named` is by name: as spelled, or, when a variable in it is left
    unexpanded (`$X/.npmrc`), by its last part as if in the home folder. */
const namedKind = (named) => {
	const spelled = spelledPath(named);
	const kind = secretPathKind(spelled);
	if (kind !== null || !hasVariable(spelled)) return kind;
	return secretPathKind(join(homedir(), basename(spelled)));
};

/** The hit of `shown` (absolute `abs`) by `named`, else by its real path; null for
    none. `moved` marks a relative shell word after a directory change, `shell` any
    shell word. */
const pathHit = ({ shown, named, abs, moved, shell = false }) => {
	const kind = namedKind(named) ?? secretPathKind(realPath(abs));
	return kind === null ? null : { shown, kind, abs, moved, shell };
};

/** The hit of one opened file, by its absolute path; null for none. */
const fileHit = (cwd, path) => {
	const abs = absoluteOf(cwd, path);
	return pathHit({ shown: path, named: abs, abs, moved: false });
};

/** The hits of one shell word ({ word, moved, dir }), by the word as written, in
    order. An absolute word is judged on its own path, so only a relative one is
    `moved`; that one is judged first in the folder its directory change names
    (`cd ~/.aws && cat credentials`). */
const wordHits = (cwd, { word, moved, dir = null, use }) => {
	if (use === "none") return [];
	const relativeWord = !isAbsolute(word) && !ANCHORED.test(word);
	const names =
		moved && relativeWord && dir !== null ? [`${dir}/${word}`, word] : [word];
	return names
		.map((named) =>
			pathHit({
				shown: word,
				named,
				abs: absoluteOf(cwd, named),
				moved: moved && relativeWord,
				shell: true,
			}),
		)
		.filter((hit) => hit !== null);
};

// A `:` past the drive letter names no file on Windows, though the file system may say
// it does (`docs: explain .env` as a stream of the folder `docs`).
const hasColon = (abs) =>
	process.platform === "win32" && abs.indexOf(":", 2) !== -1;

/** Is a file or link really at `abs`? A network path is never looked up. */
const exists = (abs) => {
	if (hasColon(abs) || isNetworkPath(abs)) return false;
	try {
		return lstatSync(abs, { throwIfNoEntry: false }) !== undefined;
	} catch {
		// A path through a file (ENOTDIR) or an unreadable folder.
		return false;
	}
};

// What makes a word more than a plain name: a glob or a brace group (`[]`, as in a `jq`
// filter, is none), a leading `@` (`curl -d @.env`), a `:` (`host:.env`).
const NOT_PLAIN = /[*?{]|\[[^\]]+\]|^@|^..+:/;

/** Is the word a path from the root as Git Bash on Windows spells it (`/tmp/x`), in a
    folder this process does not know? */
const isShellRooted = (path) =>
	process.platform === "win32" && /^\/(?!\/)/.test(path);

/** May the file a hit names be there? "No" is certain only for a plain name, looked for
    where the command surely runs; any other may name a file the disk does not show. */
const mayBeThere = ({ shown, abs, moved }) => {
	const path = spelledPath(shown);
	const plain = ![
		moved,
		hasVariable(path),
		NOT_PLAIN.test(shown),
		isShellRooted(path),
		isNetworkPath(abs),
	].includes(true);
	return !plain || exists(abs);
};

/** The first hit of one shell word (wordHits), for one judged by the disk (`use`
    "disk") the first whose file may be there; null for none. */
const wordHit = (cwd, item) => {
	const hits = wordHits(cwd, item);
	const hit = item.use === "disk" ? hits.find(mayBeThere) : hits[0];
	return hit ?? null;
};

/** The hit of one quoted shell word holding whitespace: by name first (no disk
    access for an ordinary message), then only if that file or link is really there,
    so `cat "a b/.env"` is caught and `-m "fix config/.env"` is not. */
const spacedHit = (cwd, word) =>
	wordHits(cwd, word).find((hit) => exists(hit.abs)) ?? null;

/** The hit of one Grep glob; a glob names no single file, so it has no `abs`. */
const globHit = (glob) => {
	const kind = globSecretKind(glob);
	return kind === null ? null : { shown: glob, kind, abs: null, moved: false };
};

/** Every secret a call would read (hits, see pathHit), in target order. */
const hitsOf = (cwd, targets) =>
	[
		...targets.files.map((path) => fileHit(cwd, path)),
		...targets.words.map((word) => wordHit(cwd, word)),
		...targets.spaced.map((word) => spacedHit(cwd, word)),
		...targets.globs.map(globHit),
	].filter((hit) => hit !== null);

/** `{ readAllow, note }` for the repository at `root`: its read_allow entries, or none
    with a note when its config is broken; none outside a repository. */
const readAllowOf = (root, deps) => {
	if (root === null) return { readAllow: [], note: null };
	try {
		return { readAllow: deps.loadConfig(root).secrets.read_allow, note: null };
	} catch (error) {
		if (!(error instanceof OdinConfigError)) throw error;
		const why = error.message.replace(/^\.odin\/config\.json: /, "");
		return {
			readAllow: [],
			note: `secret-read guard: .odin/config.json is broken (${sanitizeForContext(why)}); read_allow ignored`,
		};
	}
};

/** True when `rel` (from path.relative) leaves its base or is the base itself. */
const leavesBase = (rel) =>
	rel === "" || isAbsolute(rel) || /^\.\.(?:[\\/]|$)/.test(rel);

/** The real path of `abs` relative to `root` with `/`, or null when either is missing
    or the path is not inside the repository. */
const insidePath = (root, abs) => {
	if (abs === null || root === null) return null;
	const rel = relative(root, realPath(abs));
	return leavesBase(rel) ? null : rel.replaceAll("\\", "/");
};

const CONFIG_PATH = ".odin/config.json";

/** `trusts(path)`: true when the config that counts at `root` may accept `path`: always
    when git does not track the config where it is (a linked worktree may read the main
    checkout's), else only when git tracks `path` too. Asks git at most once about the
    config, and only when an entry matched. */
const trustOf = (root, deps) => {
	let configTracked;
	return (path) => {
		configTracked ??= deps.isTracked(
			findOdinConfig(root).main ?? root,
			CONFIG_PATH,
		);
		return !configTracked || deps.isTracked(root, path);
	};
};

/** Why `hit` is refused: "moved" (a relative shell word after a directory change),
    "untracked" (a tracked config matched an untracked file), "unlisted" (no entry
    accepts its real path inside the repository), or null when it is accepted. */
const refusalOf = (hit, { root, readAllow, trusts }) => {
	if (hit.moved) return "moved";
	const path = insidePath(root, hit.abs);
	if (
		path === null ||
		!readAllow.some((entry) => matchesGlob(entry.path, path))
	)
		return "unlisted";
	return trusts(path) ? null : "untracked";
};

// Long enough that no real path (PATH_MAX 4096, shown twice) cuts the JSON snippet.
const REASON_MAX_LEN = 10_000;

/** The `.odin/config.json` fragment that would accept a read of `path`. */
const readAllowSnippet = (path) =>
	JSON.stringify({
		secrets: {
			read_allow: [{ path, reason: "<why reading it is safe>" }],
		},
	});

/** The deny text for an unlisted `hit`: a glob, a file inside `root` (with the
    read_allow entry that would accept it), or a file no repository config can accept. */
const unlistedText = (hit, root) => {
	if (hit.abs === null)
		return `odin: this Grep glob (${hit.shown}) targets ${hit.kind}s; searching them would put their contents in context. Search a named file instead, or narrow the glob to non-secret files.`;
	const path = insidePath(root, hit.abs);
	if (path !== null)
		return `odin: ${hit.shown} is a secret file (${hit.kind}); reading it would put its contents in context. If this read is intended, add to ${configFileOf(root)}: ${readAllowSnippet(path)}`;
	const where = root === null ? "a git repository" : "this repository";
	return `odin: ${hit.shown} is a secret file (${hit.kind}) outside ${where}; reading it would put its contents in context. A repository config cannot allow it; if you need it, read it yourself outside this session.`;
};

/** The deny text for `hit`, by why it was refused; none offers a read_allow snippet
    but "unlisted". */
const REASON_TEXT = {
	unlisted: unlistedText,
	moved: (hit) =>
		`odin: ${hit.shown} is a secret file (${hit.kind}); reading it would put its contents in context (the command changes directory first, so the path cannot be checked against read_allow).`,
	untracked: (hit) =>
		`odin: ${hit.shown} is a secret file (${hit.kind}) that git does not track; a committed .odin/config.json cannot allow it. If you need it, read it yourself outside this session.`,
};

// A shell word may be text the command only writes (source code, a message), so its deny
// text says how to write it instead of how to slip it past the guard.
const SHELL_ADVICE =
	"If the command only writes this text and nothing in it reads that file, use the Write or Edit tool instead. Never split, encode or rebuild the text, or move it into a script, to get past this check. If this is a false alarm, tell the developer.";
const ADVISED = new Set(["moved", "unlisted"]);

const reasonOf = (hit, root, why) => {
	const text = REASON_TEXT[why](hit, root);
	const advised = hit.shell && ADVISED.has(why);
	return sanitizeForContext(
		advised ? `${text} ${SHELL_ADVICE}` : text,
		REASON_MAX_LEN,
	);
};

const isObject = (value) => typeof value === "object" && value !== null;

/** The guard's decision on one PreToolUse event: `{ reason, note }` to deny (note null
    or the broken-config text), or null for no decision. Bad input is no decision.
    Throws on an internal error. `deps` (repoRoot, loadConfig, isTracked; a missing one
    is the real one) is the seam for git and the config. */
export const decide = (event, deps = DEFAULT_DEPS) => {
	if (!isObject(event) || typeof event.tool_name !== "string") return null;
	if (!isObject(event.tool_input)) return null;
	const cwd = typeof event.cwd === "string" ? event.cwd : process.cwd();
	const hits = hitsOf(cwd, targetsOf(event.tool_name, event.tool_input));
	if (hits.length === 0) return null;
	const seams = { ...DEFAULT_DEPS, ...deps };
	const root = seams.repoRoot(cwd);
	const { readAllow, note } = readAllowOf(root, seams);
	const scope = { root, readAllow, trusts: trustOf(root, seams) };
	for (const hit of hits) {
		const why = refusalOf(hit, scope);
		if (why !== null) return { reason: reasonOf(hit, root, why), note };
	}
	return null;
};

/** The decision on `event`; an internal error fails closed, a deny saying the guard
    broke. */
const decideOrBlock = (event, deps) => {
	try {
		return decide(event, deps);
	} catch (error) {
		const why = sanitizeForContext(error?.message ?? error);
		return {
			reason: `odin: the secret-read guard broke (${why}); this call is blocked so no secret leaks. Report it with /odin:issue.`,
			note: null,
		};
	}
};

/** Runs the guard on `event` and prints its one JSON object, if any. */
export const runGuard = (event, deps = DEFAULT_DEPS) => {
	const decision = decideOrBlock(event, deps);
	if (decision === null) return;
	process.stdout.write(
		`${JSON.stringify({
			hookSpecificOutput: {
				hookEventName: "PreToolUse",
				permissionDecision: "deny",
				permissionDecisionReason: decision.reason,
				...(decision.note === null ? {} : { additionalContext: decision.note }),
			},
		})}\n`,
	);
};

/** The hook event on stdin, or undefined when it is not JSON. */
const readEvent = () => {
	try {
		return JSON.parse(readFileSync(0, "utf-8"));
	} catch {
		return undefined;
	}
};

// Returns normally (no process.exit), so the pending stdout write is never dropped.
if (isMain(import.meta.url)) runGuard(readEvent());
