// _git-folder.mjs — is a path inside a git folder (W4 fix 1 C, D)? For the
// outward-action hook: a write there can change git's own configuration or hooks,
// the commit gate's approval markers included.
//
// A path is inside a git folder when one of its parts is exactly `.git` (so
// `.github`, `.gitignore` and `.gitattributes` are not; Windows spellings
// `git~1` and `.git::$INDEX_ALLOCATION` are), or when it lies in the
// repository's real git dir or common dir. Those are asked from git only when
// they could lack a `.git` part: a `.git` folder found above the cwd, or a linked
// worktree's `.git` file pointing into one, settles it without running git, so
// the common case runs no subprocess. A symlinked or junctioned `.git` does not:
// git is asked, and the link's real target counts as a git folder too.
//
// odin keeps its own state in `<git folder>/odin/` (the PR body, the Evidence
// Card, cycle timing, issue drafts, spikes; a linked worktree's under
// `worktrees/<id>/odin/`). git never reads it, so writes there are no ask.
//
// The hook notes each write target as it walks a command (noteWrite), then asks
// for the verdict once (gitWriteVerdict); a file tool's path has its own
// (fileWriteVerdict). A verdict is null (no opinion), `{ path }` (a write into a
// git folder), `{ path, what }` (a write to a protected path, _protected-paths.mjs:
// Claude Code configuration, the plugin's own folder, the user's git
// configuration, a git hooks folder) or `{ broken }` (a target the hook cannot
// place). The protected paths go through this same walk, so every write position
// the git-folder guard reads guards them too.
//
// Importable: newGitWrites, noteWrite, gitWriteVerdict, fileWriteVerdict.

import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { realPath } from "../skills/_shared/real-path.mjs";
import { runGit } from "./_git-branch.mjs";
import { globCanMatch, isGlobPart } from "./_glob-part.mjs";
import { spelledPath } from "./_path-spelling.mjs";
import {
	protectedInsideKind,
	protectedNameKind,
	protectedPartsKind,
	protectedPlaceKind,
} from "./_protected-paths.mjs";

const isWindows = process.platform === "win32";

/** A path's parts, `/`-separated and normalized, so `..` cannot step out. */
const partsOf = (path) =>
	posix
		.normalize(path.replaceAll("\\", "/"))
		.split("/")
		.filter((part) => part !== "");

/** A part as the file system names it: Windows ignores case and drops
    trailing dots and spaces (`.GIT`, `.git.`). */
const nameOf = (part) =>
	isWindows ? part.replace(/[. ]+$/, "").toLowerCase() : part;

/** A part that names a git folder: `.git` as C's rule reads it, its 8.3 short
    name `git~<n>`, or either with an NTFS stream suffix (`.git::$INDEX_ALLOCATION`,
    `GIT~1:stream`) cut at the first `:` (round 2 R5). A drive prefix (`C:`)
    cuts to an empty name, so it never matches. A glob or brace part counts
    when it can match `.git`, or `git~1` when it writes the `~` (round 3 T2,
    _glob-part.mjs), unless `literalGlobs`: every glob character was quoted. */
function isGitPart(part, literalGlobs = false) {
	const name = part
		.replace(/:.*$/, "")
		.replace(/[. ]+$/, "")
		.toLowerCase();
	if (!literalGlobs && isGlobPart(name))
		return (
			globCanMatch(name, ".git") ||
			(name.includes("~") && globCanMatch(name, "git~1"))
		);
	return name === ".git" || /^git~\d+$/.test(name);
}

/** The parts of `path` after its innermost `.git` part, or null when it has none.
    `literalGlobs`: its glob characters were quoted, so they match only themselves. */
function gitPartRest(path, literalGlobs = false) {
	const parts = partsOf(path);
	const at = parts.findLastIndex((part) => isGitPart(part, literalGlobs));
	return at === -1 ? null : parts.slice(at + 1);
}

/** Are the parts below a git folder odin's own state (`odin/...`, or a linked
    worktree's `worktrees/<id>/odin/...`)? */
function isOdinState(rest) {
	const inner = rest[0]?.toLowerCase() === "worktrees" ? rest.slice(2) : rest;
	return inner.length > 1 && inner[0].toLowerCase() === "odin";
}

/** The parts of `path` below `dir`, compared as written, or null when it is not
    inside it. */
function literalPartsInside(path, dir) {
	const parts = partsOf(path);
	const base = partsOf(dir);
	if (parts.length < base.length) return null;
	const same = base.every((part, k) => nameOf(part) === nameOf(parts[k]));
	return same ? parts.slice(base.length) : null;
}

/** The parts of `path` below `dir`, or null when it is not inside it. Both are
    also compared in their real form (realPath: links resolved, a missing tail kept
    on its nearest existing folder), since git names its folders by their real path
    while a hook input may reach them through a link (macOS's /var is
    /private/var). */
function partsInside(path, dir) {
	return (
		literalPartsInside(path, dir) ??
		literalPartsInside(realPath(path), realPath(dir))
	);
}

/** The gitdir a linked worktree's `.git` file names, or null. */
function gitFileTarget(file) {
	try {
		const line = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(file, "utf-8"));
		return line ? resolve(dirname(file), line[1]) : null;
	} catch {
		return null;
	}
}

const SETTLED = { lacks: false, linked: [] };
const UNSETTLED = { lacks: true, linked: [] };

/** Could the git folders of the repository at `cwd` lack a `.git` part
    (`lacks`)? Only then is git asked. `linked`: the real folder a symlinked
    or junctioned `.git` leads to, itself a git folder (round 2 R5). */
function gitPartFacts(cwd) {
	if (process.env.GIT_DIR || process.env.GIT_COMMON_DIR) return UNSETTLED;
	for (let dir = resolve(cwd); ; dir = dirname(dir)) {
		const dot = join(dir, ".git");
		const info = lstatSync(dot, { throwIfNoEntry: false });
		if (info !== undefined) return dotGitFacts(dot, info);
		if (dirname(dir) === dir) return UNSETTLED;
	}
}

/** gitPartFacts for the `.git` entry `dot`, as lstat sees it. */
function dotGitFacts(dot, info) {
	if (info.isSymbolicLink())
		return { lacks: true, linked: [realpathSync(dot)] };
	if (info.isDirectory()) return SETTLED;
	const target = gitFileTarget(dot);
	return target === null || gitPartRest(target) === null ? UNSETTLED : SETTLED;
}

/** `{ dirs }`, the real git dir and common dir of the repository at `cwd` (none
    when it is not one, or when both have a `.git` part), with a linked `.git`'s
    real folder, or `{ problem }` when git could not answer. */
function gitFolders(cwd) {
	let facts;
	try {
		facts = gitPartFacts(cwd);
	} catch (err) {
		return { problem: `cannot read ${cwd}: ${err.message}` };
	}
	if (!facts.lacks) return { dirs: [] };
	const res = runGit(cwd, [
		"rev-parse",
		"--path-format=absolute",
		"--git-dir",
		"--git-common-dir",
	]);
	if (res.error) return { problem: `git could not run (${res.error})` };
	const found = res.status === 0 ? res.out.split(/\r?\n/).filter(Boolean) : [];
	return { dirs: [...found, ...facts.linked] };
}

// ---- noting writes ----------------------------------------------------------------

// Device files: never inside a git folder, and never worth a git query. Only
// these exact names, judged after normalizing, so `/dev/../x` is not one
// (round 2 R3).
const POSIX_DEVICE = /^\/dev\/(null|stdout|stderr|tty|fd\/\d+)$/;
const WINDOWS_DEVICE = /^(nul|con)$/i;
const isDevice = (value) =>
	WINDOWS_DEVICE.test(value) ||
	POSIX_DEVICE.test(posix.normalize(value.replaceAll("\\", "/")));
const ABSOLUTE = /^([A-Za-z]:[\\/]|[\\/]|~(?=[\\/]|$))/;

/** Is a write below a git folder (`rest`) one that asks? odin's own state is
    not, unless the writer may link into the folder (`keepsOdin` false). */
const asks = (rest, keepsOdin) => !keepsOdin || !isOdinState(rest);

/** The writes of one hook decision, noted by noteWrite. */
export const newGitWrites = () => ({
	path: undefined,
	what: undefined,
	candidates: [],
	// Why a target that can be read cannot be judged (unresolvedShortName).
	shortName: undefined,
	// Why a target cannot be read.
	broken: undefined,
});

/** Notes one write target `{ value, computed, keepsOdin, firm }` written where
    `place` (`{ dir }` or `{ problem }`) is; `toPath(dir, value)` resolves it. A
    place known only to be `gitTail` below a git folder notes no relative write
    there into odin's own state. A
    target inside a git folder by its parts is noted at once; any other with a
    known place waits for the real git folders. Two tiers (round 3 T1): a firm
    target (the default) that is computed, or whose place is unknown, is broken;
    any other is best effort, judged by its literal parts alone (`rm .git/*`),
    and never broken. `gitFolderTail`: the target is that text below a git
    folder, such as after `$(git rev-parse --git-dir)` (round 3 T2).
    `literalGlobs`: every glob character in `value` was quoted (a sed script),
    so none of them can match `.git`. `inTemp`: a computed target is a path in a
    temp folder (`$CLAUDE_JOB_DIR/x`), outside the repository: judged by its
    parts alone, never broken. */
export function noteWrite(writes, target, place, toPath) {
	const { value, computed, keepsOdin, firm = true, gitFolderTail } = target;
	const literalGlobs = target.literalGlobs === true;
	if (gitFolderTail !== undefined)
		noteBelow(writes, value, partsOf(gitFolderTail), keepsOdin);
	else if (isOdinStateBelow(value, computed, place, keepsOdin)) return;
	else if (computed)
		noteComputed(writes, {
			value,
			keepsOdin,
			firm: firm && target.inTemp !== true,
			literalGlobs,
			guess: isIdleGuess(target),
		});
	else if (!isDevice(value))
		notePlaced(
			writes,
			{
				value,
				keepsOdin,
				firm,
				reach: target.reach,
				literalGlobs,
				guess: isIdleGuess(target),
			},
			place,
			toPath,
		);
}

// A call in inline code that changes a file (`writeFileSync(`, `open('x', 'w')`).
const WRITES_IN_CODE =
	/\b(?:write|append|copy|cpSync|createWriteStream|os\.replace|shutil\.move|rename|unlink|rm|mkdir|truncate|symlink|remove|dump)\w*\s*\(|\bopen\s*\([^)]*,\s*['"][^'"]*[wax+]/i;

/** Is the target an argument the command may only read or run (`guess`,
    _shell-writes.mjs), and no inline code that writes? */
const isIdleGuess = ({ value, guess }) =>
	guess === true && !WRITES_IN_CODE.test(value);

/** Is a literal relative `value`, written where the place is only known to be
    `place.gitTail` below a git folder, odin's own state there? Any other write
    there stays unknown. */
const isOdinStateBelow = (value, computed, place, keepsOdin) =>
	place.gitTail !== undefined &&
	!computed &&
	!ABSOLUTE.test(spelledPath(value)) &&
	gitPartRest(value) === null &&
	protectedNameKind(value) === null &&
	!asks(partsOf(`${place.gitTail}/${value}`), keepsOdin);

/** Notes `value` as a write below a git folder (`rest`) when that asks. */
function noteBelow(writes, value, rest, keepsOdin) {
	if (asks(rest, keepsOdin)) writes.path ??= value;
}

/** Notes `value` as a write to a protected path (`what` it is), unless a write
    is already noted. */
function noteProtected(writes, value, what) {
	if (writes.path !== undefined) return;
	writes.path = value;
	writes.what = what;
}

/** What protected path `path` is (_protected-paths.mjs), or null: by its parts;
    for a sure write (`reach` set, or a firm target, with a known place) by the
    folder it is in; and for a removal, rename or extraction (`reach` "holds")
    by what the folder holds. */
function protectedKind(path, { firm, reach, known }) {
	const byParts = protectedPartsKind(path);
	if (byParts !== null || !known) return byParts;
	if (!firm && reach === undefined) return null;
	// A link or a short name may lead where the path's own parts do not.
	const real = realPath(path);
	const byPlace = protectedPartsKind(real) ?? protectedPlaceKind(path);
	if (byPlace !== null || reach !== "holds") return byPlace;
	return protectedInsideKind(path);
}

// A Windows short (8.3) name part, such as `CLAUDE~1`.
const SHORT_NAME = /~\d/;

/** For a sure write, why its path cannot be judged: a short name part that does
    not resolve to a long one (the folder is not there yet); else null. */
function unresolvedShortName(path, value) {
	const names = realPath(path).split(/[\\/]/);
	return names.some((name) => SHORT_NAME.test(name))
		? `${value} holds a short name that cannot be resolved`
		: null;
}

/** A literal target: inside a git folder by its parts, a candidate where its
    place is known, else broken when firm. */
function notePlaced(writes, target, place, toPath) {
	const { value, keepsOdin, firm, reach, literalGlobs, guess } = target;
	const { path, known } = placed(value, place, toPath);
	const rest = gitPartRest(path, literalGlobs);
	if (rest !== null) {
		noteBelow(writes, value, rest, keepsOdin);
		return;
	}
	const guarded = { path, value, firm, reach, known };
	if (!guess && noteGuarded(writes, guarded)) return;
	if (known) writes.candidates.push({ path, keepsOdin, shown: value });
	else if (firm)
		writes.broken ??= `${place.problem}, so a write target is unknown`;
}

/** Notes a write to a protected path, or a sure write whose short name cannot
    be resolved; says whether. Only a sure write is judged by its place: a
    best-effort argument may be a script that is only run (`node <plugin>/x.mjs`). */
function noteGuarded(writes, { path, value, firm, reach, known }) {
	const what = protectedKind(path, { firm, reach, known });
	if (what !== null) {
		noteProtected(writes, value, what);
		return true;
	}
	const sure = known && (firm || reach !== undefined);
	const short = sure ? unresolvedShortName(path, value) : null;
	if (short !== null) writes.shortName ??= short;
	return short !== null;
}

/** The top of the work tree `dir` is in, as git finds it without
    GIT_DIR or GIT_WORK_TREE: the nearest folder holding a `.git`; or null
    when there is none (round 2 R4: `cd "$(git rev-parse --show-toplevel)"`). */
export function repositoryTop(dir) {
	if (process.env.GIT_DIR || process.env.GIT_WORK_TREE) return null;
	for (let at = resolve(dir); ; at = dirname(at)) {
		if (lstatSync(join(at, ".git"), { throwIfNoEntry: false })) return at;
		if (dirname(at) === at) return null;
	}
}

/** A computed target: judged by its literal and glob parts; when they do not
    lead into a git folder, broken if firm. */
function noteComputed(writes, target) {
	const { value, keepsOdin, firm, literalGlobs, guess } = target;
	if (notePartsOnly(writes, value, keepsOdin, literalGlobs)) return;
	const what = guess ? null : protectedNameKind(value);
	if (what !== null) {
		noteProtected(writes, value, what);
		return;
	}
	if (firm) writes.broken ??= "a write target is computed";
}

/** Notes `value` when its own parts lead into a git folder; says whether. */
function notePartsOnly(writes, value, keepsOdin, literalGlobs) {
	const rest = gitPartRest(value, literalGlobs);
	if (rest === null || !asks(rest, keepsOdin)) return false;
	writes.path ??= value;
	return true;
}

/** Notes a write the hook cannot follow, such as operands supplied at run
    time (round 2 R2). */
export function noteUnknownWrite(writes, why) {
	writes.broken ??= why;
}

/** `{ path, known }`: `value` resolved where it is written, when that is known
    (a known place, or an absolute path); else `value` as written. */
function placed(value, place, toPath) {
	const known = place.dir !== undefined || ABSOLUTE.test(spelledPath(value));
	return { path: known ? toPath(place.dir ?? ".", value) : value, known };
}

/** `{ path }` of the first candidate inside the real git folders of `cwd`, `{}`
    when none is, or `{ problem }` when git cannot say where they are: a
    candidate could then be inside one (round 2 seam 2, fail closed). */
function resolvedHit(candidates, cwd) {
	if (candidates.length === 0 || typeof cwd !== "string") return {};
	const { dirs, problem } = gitFolders(cwd);
	if (problem !== undefined) return { problem };
	const inside = ({ path, keepsOdin }) =>
		dirs.some((dir) => {
			const rest = partsInside(path, dir);
			return rest !== null && asks(rest, keepsOdin);
		});
	return { path: candidates.find(inside)?.shown };
}

/** The verdict on the writes noted for a command run from `cwd`. A definite
    `.git` write wins; then a git that cannot answer or a short name that cannot be
    resolved; then other doubts, marked
    `unread`: only a part of the command that the hook cannot read. */
export function gitWriteVerdict(writes, cwd) {
	if (writes.path !== undefined)
		return writes.what === undefined
			? { path: writes.path }
			: { path: writes.path, what: writes.what };
	const hit = resolvedHit(writes.candidates, cwd);
	if (hit.path !== undefined) return { path: hit.path };
	const problem = hit.problem ?? writes.shortName;
	if (problem !== undefined) return { broken: problem };
	return writes.broken === undefined
		? null
		: { broken: writes.broken, unread: true };
}

/** The verdict on a file tool writing `path` from `cwd`. A path with a `.git`
    part needs no git; any other is checked against the real git folders. */
export function fileWriteVerdict(path, cwd, toPath) {
	const writes = newGitWrites();
	const place = typeof cwd === "string" ? { dir: cwd } : { problem: "no cwd" };
	noteWrite(writes, { value: path, keepsOdin: true }, place, toPath);
	// A relative path with no cwd cannot be placed: only its parts decide.
	writes.broken = undefined;
	writes.shortName = undefined;
	return gitWriteVerdict(writes, cwd);
}
