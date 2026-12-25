// _shared.mjs — shared helpers for odin hooks/* scripts.
//
// Centralizes the agent-definition lookup that four hooks (auto-approve-readonly,
// enforce-readonly-agent, subagent-output-check, validate-agent-model) each inlined,
// and adds the agent_type validation those copies lacked: agent_type arrives on hook
// stdin and was interpolated straight into a filesystem path, so a value containing
// path separators or ".." could probe outside the agents directory. isSafeAgentType()
// rejects those before any fs touch, so every hook shares one hardened "is this a real
// odin agent?" gate instead of four subtly-different copies.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { repoRootOf } from "../skills/_shared/main-checkout.mjs";
import { realPath } from "../skills/_shared/real-path.mjs";
import { maskQuoted, segmentsIn, withValues, wordsOf } from "./_bash-words.mjs";
import {
	AWK_READS,
	BRANCH_LISTS,
	FIND_READS,
	WORKTREE_LISTS,
} from "./_read-only-tools.mjs";

const HOOKS_DIR = dirname(fileURLToPath(import.meta.url));

/** The folder that holds this project's `.odin/`, canonical (real-path.mjs), so a Windows
    8.3 short spelling still compares inside. CLAUDE_PROJECT_DIR is the folder the session
    started in, which may lie below it: from there up to the repository's root the nearest
    folder with an `.odin/artifacts/` counts, else that root, else (no repository) the
    folder itself. */
export function projectRoot() {
	const start = realPath(process.env.CLAUDE_PROJECT_DIR || process.cwd());
	const root = repoRootOf(start) ?? start;
	let dir = start;
	while (dir !== root && !existsSync(join(dir, ".odin", "artifacts")))
		dir = dirname(dir);
	return dir;
}

/** This project's `.odin/artifacts` folder, canonical. */
export function artifactsDir() {
	return realPath(join(projectRoot(), ".odin", "artifacts"));
}

/** The canonical form of `path` when it lies inside this project's `.odin/artifacts/`,
    else null. Tested against a trusted root: a substring check would also match
    `.odin/artifacts/` in another project. */
export function artifactPathOf(path) {
	const real = realPath(path);
	return real.startsWith(artifactsDir() + sep) ? real : null;
}

/** The odin agents directory: ODIN_AGENTS_DIR override, else ../agents from hooks/. */
export function agentsDir() {
	return process.env.ODIN_AGENTS_DIR || join(HOOKS_DIR, "..", "agents");
}

/** True only for a bare agent name — non-empty, no path separators, no "..", no leading dot.
    agent_type is attacker-influenceable hook input; this gate keeps it from escaping the
    agents directory when interpolated into a file path. */
export function isSafeAgentType(agentType) {
	return (
		typeof agentType === "string" &&
		agentType.length > 0 &&
		!/[\\/]/.test(agentType) &&
		!agentType.includes("..") &&
		!agentType.startsWith(".")
	);
}

/** The agent's bare name: Claude Code names a plugin agent with its prefix
    (`odin:claim-verifier`), other hosts and the agent files use the bare name (D28). A non-string
    comes back unchanged so isSafeAgentType still rejects it. */
export function bareAgentName(agentType) {
	return typeof agentType === "string"
		? agentType.replace(/^odin:/, "")
		: agentType;
}

/** Absolute path to an odin agent's .md, or null when agent_type is unsafe or the file
    does not exist. Never probes the filesystem with an unsafe agent_type. */
export function agentFilePath(agentType) {
	const name = bareAgentName(agentType);
	if (!isSafeAgentType(name)) return null;
	const file = join(agentsDir(), `${name}.md`);
	return existsSync(file) ? file : null;
}

/** Parse `--- ... ---` frontmatter into a flat { key: value } map. */
export function splitFrontmatter(text) {
	if (!text.startsWith("---")) return { fm: {}, body: text };
	const end = text.indexOf("\n---", 3);
	if (end === -1) return { fm: {}, body: text };
	const fm = {};
	for (const line of text.slice(4, end).split("\n")) {
		const colon = line.indexOf(":");
		if (colon === -1) continue;
		const key = line.slice(0, colon).trim();
		if (key) fm[key] = line.slice(colon + 1).trim();
	}
	return { fm, body: text.slice(end + 4) };
}

/** Frontmatter of an odin agent definition, or null when agent_type is unsafe or unknown.
    The single verified "is this a real odin agent?" gate for hooks that read the definition. */
export function readAgentFrontmatter(agentType) {
	const file = agentFilePath(agentType);
	if (!file) return null;
	return splitFrontmatter(readFileSync(file, "utf-8")).fm;
}

// ---- agent models ---------------------------------------------------------------
// The one owner of the model aliases an odin agent may name. Claude Code documents
// `haiku`, `sonnet`, `opus` and `fable`, plus `inherit` for the caller's model. The
// tier orders the aliases for validate-agent-model's effort check.

/** Numeric tier of each documented model alias, cheapest first. */
export const MODEL_TIER = { haiku: 1, sonnet: 2, opus: 3, fable: 4 };

/** Every value an odin agent's `model:` may hold: an alias or `inherit`. */
export const AGENT_MODELS = [...Object.keys(MODEL_TIER), "inherit"];

// ---- Bash allowlists ----------------------------------------------------------
// The one owner of which agents may run which Bash commands. enforce-readonly-agent
// denies anything else; auto-approve-readonly approves exactly what passes, so a
// parallel review dispatch does not raise a permission prompt per `git diff`.

// Read-only git and search: what a reviewer needs to read diffs, base files and history.
const READ_ONLY_GIT = [
	/^git (diff|show|log|status|rev-parse|merge-base|ls-files|ls-tree|blame|grep|cat-file)\b/,
	BRANCH_LISTS,
	WORKTREE_LISTS,
	/^rg\b/,
];
const READ_ONLY_GIT_LABEL =
	"read-only git (diff/show/log/status/rev-parse/merge-base/ls-files/ls-tree/blame/grep/cat-file, `branch --list`, `worktree list`) and rg";

// Allowed for every agent with an allowlist: changing directory, reading files and
// trimming output. None of them writes or runs another program in the forms let through:
// `sed` only as `sed -n` with line numbers to print (its scripts can write and run),
// `sort` without `-o` or long options (they write or run a program), `uniq` without
// operands (its second one is an output file), and `find` and `awk` as
// _read-only-tools.mjs judges them.
const SED_PRINT = String.raw`\d+(?:,(?:\d+|\$))?[pq]`;
const COMMON_HELPERS = [
	/^cd\s+\S/,
	/^(head|tail|wc|cat|nl|ls|cut|tr|grep|echo)(?=\s|$)/,
	/^(true|pwd)$/,
	new RegExp(
		String.raw`^sed[ \t]+-n[ \t]+${SED_PRINT}(?:;\s*${SED_PRINT})*;?(?:[ \t]+(?!-)\S+)*$`,
	),
	/^sort(?:\s+(?!-\S*o|--)\S+)*$/,
	/^uniq(?:\s+-[cdui]+)*$/,
	FIND_READS,
	AWK_READS,
];
const HELPERS_LABEL =
	"plus `git -C <dir>`, `cd <dir> &&`, `cat`/`nl`/`ls`/`head`/`tail`/`wc`/`cut`/`tr`/`grep`/`sort`/`uniq`/`echo`, `sed -n '<from>,<to>p'`, `find` without an action, `awk '<program>'` without `system`, `|` or `>`, a one-letter `P=<path>;` and `2>/dev/null`";

const spec = (allowed, label) => ({
	allowed: [...allowed, ...COMMON_HELPERS],
	label: `${label}, ${HELPERS_LABEL}`,
});

export const BASH_ALLOWLIST = {
	// structural.mjs is the read-only ast-grep confirmation arch-review's verify gate
	// explicitly grants the verifier: it must be the script node runs, with no node flag
	// (-e, --import, --require) before it. Everything else is git show.
	"claim-verifier": spec(
		[/^git show\b/, /^node\s+(?:\S*[\\/])?structural\.mjs(?:\s|$)/, /^rg\b/],
		"`git show`, `rg`, and the read-only structural.mjs helper",
	),
	"precedent-locator": spec(
		[
			/^git (rev-parse|log|show|diff|grep)\b/,
			BRANCH_LISTS,
			WORKTREE_LISTS,
			/^rg\b/,
		],
		"read-only git (rev-parse/log/show/diff/grep, `branch --list`, `worktree list`) and rg",
	),
	"artifact-code-reviewer": spec(READ_ONLY_GIT, READ_ONLY_GIT_LABEL),
	"artifact-coverage-reviewer": spec(READ_ONLY_GIT, READ_ONLY_GIT_LABEL),
	"slice-verifier": spec(READ_ONLY_GIT, READ_ONLY_GIT_LABEL),
};

// The checks read a command the way bash will, not as raw text, because bash rewrites
// it first: quotes and backslashes disappear (`--'pre'` is `--pre`), `x=>f` is a word
// followed by a redirection, and `$` expands everywhere except inside single quotes.
//   - outside quotes (quoted spans masked): no redirection or process substitution
//     (`>`, `<`), no lone `&` (background job; `&&` is a separator), and the segments
//     split on `;`, `|`, `||`, `&&` and newlines each start with an allowed prefix
//     (a leading `git -C <dir>` is read as plain `git`; lowercase `-c` is not);
//   - outside single quotes: no `$` (variables, `$(…)`) and no backtick, so nothing can
//     expand into a forbidden word;
//   - with quotes and backslashes removed: none of the options that write or run a
//     program — git's `--output`, `--ext-diff`, `--textconv`, `--filters`, and git
//     grep's `-O`/`--open-files-in-pager`; ripgrep's `--pre` (runs a program per file)
//     and `-z`/`--search-zip` (runs decompressors).
// An unbalanced quote is left unmasked, so it fails closed.
const SINGLE_QUOTED = /'[^']*'/g;
const FORBIDDEN_OUTSIDE_QUOTES = [/>/, /</, /(?<!&)&(?!&)/];
// A `$` before a space, `|`, `)` or a closing quote is a plain dollar sign to bash, the
// end-of-line anchor of a search pattern.
const FORBIDDEN_OUTSIDE_SINGLE_QUOTES = [/\$(?![\s|)]|"(?:\s|$))/, /`/];
const FORBIDDEN_OPTIONS = [
	/--output\b/,
	/--ext-diff\b/,
	/--textconv\b/,
	/--filters\b/,
	/--open-files-in-pager\b/,
	/--pre\b/,
	/--search-zip\b/,
	// `-size` is find's.
	/(?:^|\s)-(?!size\s)[A-Za-z]*[zO]/,
];
// `git -C <dir> log …` runs `git log …` in <dir>: compare the command without it.
const GIT_DIR_PREFIX = /^git\s+-C\s+\S+\s+/;

// Output thrown away or joined to stdout writes no file. The lookahead keeps
// `>/dev/nullx` a redirection to a real file.
const QUIET_REDIRECTION = /(?:[12&]?>\s*\/dev\/null|2>&1)(?=[\s;|&]|$)/g;
/** `command` with the values of its one-letter variables written out where they are used
    (withValues), and its quiet redirections outside quotes removed. */
const plainCommand = (command) => {
	const text = withValues(command);
	let plain = "";
	let end = 0;
	for (const m of maskQuoted(text).matchAll(QUIET_REDIRECTION)) {
		plain += `${text.slice(end, m.index)} `;
		end = m.index + m[0].length;
	}
	return plain + text.slice(end);
};

/** True when `command` holds something an allowlisted agent may never run.
    `command` is the text plainCommand returns. */
const hasForbidden = (command) =>
	FORBIDDEN_OUTSIDE_QUOTES.some((re) => re.test(maskQuoted(command))) ||
	FORBIDDEN_OUTSIDE_SINGLE_QUOTES.some((re) =>
		re.test(command.replace(SINGLE_QUOTED, "''")),
	) ||
	FORBIDDEN_OPTIONS.some((re) => re.test(command.replace(/['"\\]/g, "")));

/** The command's segments, split only on separators outside quotes, as bash would run
    them: `{ text, words }`, the text with its quotes and backslashes removed, both without
    git's `-C <dir>`. */
const segmentsOf = (command) =>
	segmentsIn(command)
		.map(({ text }) => {
			const segment = text.trim().replace(GIT_DIR_PREFIX, "git ");
			return {
				text: segment.replace(/['"\\]/g, ""),
				words: wordsOf(segment),
			};
		})
		.filter(({ text }) => text !== "");

/** The contract label when `command` breaks `agentType`'s Bash allowlist, or null when it
    keeps it (or the agent has no allowlist). Every segment must start with an allowed
    prefix, so an allowed command cannot be chained into anything else. A refusal names
    its reason, so the agent can switch to the Grep tool for a pattern bash cannot carry. */
export function bashAllowlistViolation(agentType, command) {
	const spec = BASH_ALLOWLIST[bareAgentName(agentType)];
	if (!spec) return null;
	const plain = plainCommand(command);
	if (hasForbidden(plain))
		return `${spec.label}; the command holds a redirection to a file, \`&\`, \`$\`, a backtick or an option that writes or runs a program (use the Grep tool for patterns with these characters)`;
	const segments = segmentsOf(plain);
	if (segments.length === 0) return spec.label;
	return segments.every(({ text, words }) =>
		spec.allowed.some((form) => form.test(text, words)),
	)
		? null
		: spec.label;
}

/** True when `agentType` has a Bash allowlist and `command` keeps it. */
export function keepsBashAllowlist(agentType, command) {
	return (
		Boolean(BASH_ALLOWLIST[bareAgentName(agentType)]) &&
		bashAllowlistViolation(agentType, command) === null
	);
}

/** Collapse a value to a single safe line for emission into model context: replace control
    characters (code point < 0x20, or DEL 0x7f — includes newlines/tabs) with spaces, collapse
    whitespace runs, trim, and cap length. SessionStart hook stdout becomes model context, so
    any external-influenced string (git branch names, agent-extracted file paths) must not
    smuggle in newlines or an overlong payload that could read as an instruction, not data. */
export function sanitizeForContext(value, maxLen = 200) {
	const cleaned = Array.from(String(value ?? ""), (ch) => {
		const code = ch.codePointAt(0);
		return code < 0x20 || code === 0x7f ? " " : ch;
	})
		.join("")
		.replace(/\s+/g, " ")
		.trim();
	return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

/** Tell Claude something from a hook that exits 0. Claude never reads such a hook's
    stderr, and plain stdout reaches it only on a few events; the documented channel on
    PreToolUse, PostToolUse and SessionStart is `hookSpecificOutput.additionalContext` in
    one JSON object on stdout. Not for SubagentStart or SubagentStop: there it reaches
    only the subagent, and on SubagentStop it keeps the subagent running.
    Call at most once per run: collect a run's messages and pass them together. Empty text
    prints nothing. */
export function tellClaude(hookEventName, text) {
	if (!text) return;
	process.stdout.write(
		`${JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext: text } })}\n`,
	);
}
