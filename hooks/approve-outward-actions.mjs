// approve-outward-actions.mjs: PreToolUse hook that forces a permission prompt
// ("ask") before outward-facing actions: git push (and push plumbing), branch and
// worktree creation, local branch deletion (it drops the branch's approval marker,
// S26), any `gh` command that is not a known read, the odin calls that send
// content off the machine (`odin map publish --apply`, `odin evidence --post`,
// `odin cross run` with any arguments; computed odin command words, or odin run
// by xargs/parallel, are broken input), and GitHub MCP
// tools that are not reads. Runs for the main session and every subagent (D2).
//
// Secret reads: a command that prints or stores a saved credential asks
// (`secret read:`): `git credential`, a `git credential-<helper>`, `gh auth
// token`, `gh auth status -t/--show-token` and PowerShell Get-StoredCredential.
// git settings: a `-c <key>=<value>` outside a small safe set (user.name,
// user.email, color.*, advice.*, core.quotepath, init.defaultBranch,
// commit.gpgsign; inline alias.* is expanded and judged) asks (`git setting:`),
// since a setting such as core.pager or core.sshCommand runs a command.
// `--config-env` and GIT_CONFIG_* variables ask for any key.
//
// Developer-only state (W4 fix 1): any command naming the approval marker asks
// (`approval marker:`), then any `git config` call that can write, in any mode
// (`git config write:`, _git-config-modes.mjs); only reads stay unasked. Then a
// shell write into a git folder (`write into .git:`, _git-folder.mjs), in two
// tiers (round 3 T1). Firm write positions: output redirections, whatever the
// command; cp/install destinations; mv, tee, truncate and `dd of=`; the files of
// `sed -i`, `perl -i` and `awk -i inplace`; every argument of a link maker;
// PowerShell path positions (New-Item -Name joined to -Path); and .NET file
// method paths. A firm position pointing into a git folder asks; one that is
// computed, or whose place is unknown, is unread (below). Every other argument of a
// command that is not a known reader (_shell-writes.mjs) is best effort: it asks
// only when its literal or glob parts point into a git folder, or a literal one
// lies in the resolved git dirs. A writer whose operands xargs, parallel or
// find -exec supply is unread too. Where a command runs is followed through
// literal `cd`s and `cd "$(git rev-parse --show-toplevel)"`; a launcher's
// directory option (`env -C`, `sudo -D`, Start-Process -WorkingDirectory) or an
// option it does not know, `cd -`, `pushd ±N` and `popd` leave it unknown.
// Writes into odin's own `<git folder>/odin/` state are no ask. The same walk
// asks before a write to a protected path (`protected write:`,
// _protected-paths.mjs): Claude Code configuration, the plugin's own
// folder, the user's git configuration and git hooks folders. An Edit, Write,
// MultiEdit or NotebookEdit into a git folder asks the same way; its missing path
// asks broken.
//
// Remaining limits of the git-folder guard: interpreter code (`node -e`,
// `python -c`, a script) that writes there is accepted residual risk (D11); a
// best effort argument, computed ones included, is judged only by its literal
// and glob parts, so a computed value that leads into a git folder is not seen;
// and an unknown place makes only firm relative targets ask, never a
// best-effort argument.
//
// Commits and branch creations are judged in every folder they may run in: after
// `cd <dir>;` that is also the folder before it, unless the `cd` cannot fail
// (_sure-folder-change.mjs).
//
// In a session that `odin run` started (ODIN_RUN=1) it never asks: nobody sees that
// session, so a prompt could reach no one.
//
// While `odin night` is on, every ask is a denial instead, and an action that leaves
// this computer goes on a list, in such a session too (_night-answer.mjs).
//
// The question before `gh pr create|new|edit` also says what the last check of its text
// finds, by line and rule, or that the text was not checked (_pr-text-note.mjs).
//
// Output: one `permissionDecision: "ask"` object, reason prefixed
// `[odin-hook] outward action: ` or `[odin-hook] broken input: `; no output means
// no opinion. A broken event and any internal error ask as broken input with exit 0
// (D13): Claude Code runs the tool unprompted when a hook crashes or times out.
//
// Unread parts: this hook guards against plain mistakes, so a part of a command it
// cannot read (a computed write target or command word, unbalanced quotes, a command
// over 64 KB) is no reason to ask by itself. It asks as broken input when the readable
// text names a protected place or an outward action (_guarded-names.mjs); for a write
// target, a protected place. In a repository without odin there is no commit gate, so
// there a commit the hook cannot place is silent too (mayReachOdin).
//
// Guarantee scope (D11): commands issued directly through Bash, PowerShell or a
// GitHub MCP tool, including literal wrapper strings (D12). Script files, interpreter
// code, raw HTTP, configured git aliases and edits to this hook are accepted
// residual risk. An interpreter running a literal script file owns its later words:
// a `git` or `gh` word there is the script's argument, not unplaced (odin#26).
//
// Vocabulary drift (D7, accepted): git command vocabulary is also hand-copied in
// DESTRUCTIVE_BASH and BASH_ALLOWLIST (hooks/enforce-readonly-agent.mjs).
// `git push` overlaps DESTRUCTIVE_BASH. Extract one owner (shared-vocab-union)
// when a second consumer of this outward list appears.

import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isNetworkPath } from "../skills/_shared/real-path.mjs";
import {
	createdNameWord,
	OUTSIDE_ODIN,
	writeBeforeNote,
} from "./_branch-creations.mjs";
import {
	isCredentialPrinter,
	printsCredential,
	SHOW_TOKEN,
} from "./_credential-printers.mjs";
import {
	approval,
	branchNames,
	headState,
	isOutsideRepository,
	limitGitTime,
} from "./_git-branch.mjs";
import {
	configArgumentKind,
	configSubcommand,
	consumedValues,
} from "./_git-config-modes.mjs";
import {
	fileWriteVerdict,
	gitWriteVerdict,
	newGitWrites,
	noteUnknownWrite,
	noteWrite,
	repositoryTop,
} from "./_git-folder.mjs";
import { globCanMatch, isGlobPart } from "./_glob-part.mjs";
import { namesOutwardAction, namesProtectedPlace } from "./_guarded-names.mjs";
import {
	literalCommand,
	literalReadings,
	untouchedTempNames,
} from "./_literal-variables.mjs";
import { odinPresence } from "./_odin-presence.mjs";
import {
	spelledPath,
	spelledVariableWord,
	startsInFolderOf,
} from "./_path-spelling.mjs";
import { isPsNull, netFileTargetsIn } from "./_ps-paths.mjs";
import {
	argumentTargets,
	commandBase,
	isKnownReader,
} from "./_shell-writes.mjs";
import {
	hasSureTarget,
	markFirstChanges,
	opensFolder,
} from "./_sure-folder-change.mjs";

// ---- command tokenizer -----------------------------------------------------------
//
// Splits a Bash or PowerShell command into segments of words. A segment ends at
// `;`, `|`, `&`, newlines and grouping (`( ) { }`). Quoted text joins one word;
// substitutions (`$(...)`, backticks) are parsed as their own segments. Comments
// and heredoc / here-string bodies are skipped.

class Unparseable extends Error {}

// Substitution nesting beyond this is treated as unparseable rather than recursed.
const MAX_NESTING = 64;

function tokenize(src, mode) {
	const p = {
		src,
		i: 0,
		mode,
		segments: [],
		heredocs: [],
		// Quoted heredoc bodies `{ start, end }` in `src`: data, never expanded.
		quotedBodies: [],
		depth: 0,
		// Open double quotes around the current word (expansions there do not split).
		quoted: 0,
		arithmeticFailed: new Set(),
	};
	parseList(p, null);
	p.segments.quotedBodies = p.quotedBodies;
	return p.segments;
}

function parseList(p, terminator, options = {}) {
	if (++p.depth > MAX_NESTING)
		throw new Unparseable("substitutions nested too deeply");
	const seg = newSegmentBuilder(p, options);
	// Quotes around a substitution do not quote the words inside it.
	const outerQuoted = p.quoted;
	p.quoted = 0;
	while (p.i < p.src.length) {
		const ch = p.src[p.i];
		// A `)` closing a `(` group opened in this list is grouping, not the end
		// of a `$(...)` substitution.
		if (ch === terminator && seg.openParens === 0) {
			p.i++;
			seg.endSegment();
			p.depth--;
			p.quoted = outerQuoted;
			return;
		}
		step(p, seg, ch);
	}
	if (terminator !== null) throw new Unparseable("unterminated substitution");
	seg.endSegment();
}

function parenDelta(ch, open) {
	if (ch === "(") return 1;
	return ch === ")" && open > 0 ? -1 : 0;
}

// A word records its decoded `value` and, in `raw`, which characters were
// unquoted (quoted ones become "\0"), so redirection prefixes and expansions can
// be told apart from quoted text. `options.fed`: every segment of this list is
// stdin-fed (an output process substitution).
function newSegmentBuilder(p, options = {}) {
	let words = [];
	let word = null;
	let piped = false;
	let called = false;
	let stdinRedirect = false;
	// The next word is a redirection target: dropped from the segment's words.
	let targetPending = false;
	// That target is written (`>`, `>>`, `>|`, `<>`), kept in `outputs` (W4 fix 1
	// C); a duplication's fd (`>&2`, `2>&1`) is not a file.
	let outputPending = null;
	let outputs = [];
	// The descriptors its duplications name (`1` of `2>&1`).
	let copiedFds = [];
	// Open groups `( … )` / `{ …; }`. A group fed by a pipe or a `<` redirection
	// feeds every segment inside it (`echo x | (bash)`, `{ bash; } < f`).
	const groups = [];
	let closedGroup = null;
	let openParens = 0;
	const empty = () => words.length === 0 && word === null;
	return {
		get inWord() {
			return word !== null;
		},
		get current() {
			return word?.value ?? "";
		},
		get currentRaw() {
			return word?.raw ?? "";
		},
		/** `&` (PowerShell call operator) with no command word yet. */
		get callPending() {
			return called && empty();
		},
		/** Quoted or escaped text. */
		append(text) {
			word ??= { value: "", raw: "", dynamic: false, firstLiteral: undefined };
			if (text !== "") word.firstLiteral ??= true;
			word.value += text;
			word.raw += "\0".repeat(text.length);
		},
		/** An unquoted character. */
		appendUnquoted(ch) {
			this.append("");
			word.firstLiteral ??= true;
			word.value += ch;
			word.raw += ch;
		},
		/** The current word's value is only known at run time (`$x`, `$(...)`).
		    `tailStart`: where the literal text after the last such part begins;
		    `dynamicAt`: where each such part stands in the value (round 3 T3).
		    Unquoted, it may split into several words (`splits`). */
		markDynamic() {
			this.append("");
			word.dynamic = true;
			word.dynamicParts = (word.dynamicParts ?? 0) + 1;
			(word.dynamicAt ??= []).push(word.value.length);
			word.firstLiteral ??= false;
			word.tailStart = word.value.length;
			if (p.quoted === 0) word.splits = true;
		},
		/** A quoted expansion that still yields several words (`"$@"`). */
		markSplitting() {
			this.markDynamic();
			word.splits = true;
		},
		/** Records a variable the word expands (`$env:NAME` -> "env:NAME"). */
		noteVariable(name) {
			this.markDynamic();
			(word.vars ??= []).push(name);
		},
		/** Records the plain name of a Bash `${NAME}` (no operator), apart from
		    `vars`, which a braced Bash expansion never adds to. */
		noteBracedName(name) {
			(word.bracedNames ??= []).push(name);
		},
		dropWord() {
			word = null;
		},
		/** Bash `<(…)`/`>(…)`: a word standing for a file the substitution feeds. */
		markProcessSubstitution() {
			this.markDynamic();
			word.processSubstitution = true;
		},
		/** A redirection operator; its target word (if any) follows. `output`:
		    `"file"` when the target is written, `"dup"` when it may be an fd. */
		redirect({ feedsStdin, hasTarget = true, output = null }) {
			targetPending = hasTarget;
			outputPending = hasTarget ? output : null;
			if (!feedsStdin) return;
			if (empty() && closedGroup !== null) closedGroup.fed = true;
			else stdinRedirect = true;
		},
		endWord() {
			if (word !== null && !targetPending)
				words.push(...psParameterParts(p, word));
			if (word !== null && isWrittenTarget(outputPending, word))
				outputs.push(word);
			else if (word !== null && outputPending === "dup")
				copiedFds.push(word.value);
			if (word !== null) {
				targetPending = false;
				outputPending = null;
			}
			word = null;
		},
		// `ending`: how the segment ends — "list" (`;`, `&&`, `||`, newline, end),
		// "pipe" (it feeds the next one) or "background" (Bash `&`); `depth` is 1
		// for top-level segments, more inside substitutions (D14 S2 rev. 1).
		// `joiner`: the operator after the segment — "seq" (`;`, newline, end),
		// "and" (`&&`), "or" (`||`), "pipe" or "background".
		endSegment({
			nextPiped = false,
			nextCalled = false,
			ending = "list",
			joiner = "seq",
		} = {}) {
			this.endWord();
			// A bare redirection (`> f`) still writes: its segment is kept.
			if (words.length > 0 || outputs.length > 0)
				p.segments.push({
					words,
					outputs,
					copiedFds,
					piped,
					called,
					stdinRedirect,
					inheritedFed: options.fed === true,
					group: groups.at(-1) ?? null,
					ending,
					joiner,
					depth: p.depth,
					// Where the segment ends in `src` (its separator).
					end: p.i,
				});
			words = [];
			outputs = [];
			copiedFds = [];
			piped = nextPiped;
			called = nextCalled;
			stdinRedirect = false;
			targetPending = false;
			outputPending = null;
			closedGroup = null;
		},
		/** `(` groups open in this list. */
		get openParens() {
			return openParens;
		},
		/** The segment already has a command word (PowerShell `(` is then an
		    argument expression, not a group). */
		get hasWords() {
			return !empty();
		},
		/** A group has just closed, and no separator came yet. */
		get afterGroup() {
			return closedGroup !== null;
		},
		/** Records the segments parsed inside an argument expression `( … )`. */
		noteExpression(segments) {
			// The first expression is the call's argument list (`Create("…")`); a
			// later member call such as `.Invoke()` does not replace it.
			word.expression ??= segments;
		},
		/** Records a method call joined to the word: its name, the word's text
		    since its last unquoted comma (`"a",[IO.File]::Delete`), and its own
		    argument items in source order (`Copy(a, (b))`, argumentItems). */
		noteMethodCall(items) {
			const name = word.value.slice(word.raw.lastIndexOf(",") + 1);
			(word.calls ??= []).push({ name, items });
		},
		openGroup(paren) {
			const fed = piped && empty();
			this.endSegment();
			groups.push({ fed, paren, parent: groups.at(-1) ?? null });
			if (paren) openParens++;
		},
		closeGroup() {
			this.endSegment();
			closedGroup = groups.pop() ?? null;
			if (closedGroup?.paren) openParens--;
		},
	};
}

/** Is a redirection target a written file: any `"file"` target, and a `"dup"`
    target that is not an fd number or `-`. */
const isWrittenTarget = (output, word) =>
	output === "file" || (output === "dup" && !/^(\d+|-)$/.test(word.value));

// PowerShell `-Name:value` is the parameter `-Name` with the value `value`.
const PS_JOINED_PARAMETER = /^-[A-Za-z][A-Za-z0-9]*:./;

/** A word as the segment receives it: PowerShell `-Name:value` becomes the two
    words `-Name` and `value` (D5 rev. 3). */
function psParameterParts(p, word) {
	if (p.mode !== "ps" || !PS_JOINED_PARAMETER.test(word.value)) return [word];
	const colon = word.value.indexOf(":");
	const name = {
		value: word.value.slice(0, colon),
		raw: word.raw.slice(0, colon),
		dynamic: false,
		firstLiteral: true,
	};
	const at = colon + 1;
	return [
		name,
		{ ...word, ...joinedValue(word, at), ...offsetsFrom(word, at) },
	];
}

/** A word's run-time offsets (`dynamicAt`, `tailStart`) moved onto its text
    from `at`, so a joined `-Path:src,$d` is read as `-Path src,$d` (W4 CR4
    H3). The name before `at` is literal, so no offset falls before it. */
function offsetsFrom(word, at) {
	const offsets = {};
	if (word.dynamicAt !== undefined)
		offsets.dynamicAt = word.dynamicAt
			.filter((stop) => stop >= at)
			.map((stop) => stop - at);
	if (word.tailStart !== undefined)
		offsets.tailStart = Math.max(word.tailStart - at, 0);
	return offsets;
}

/** Is the segment's stdin a pipe, a `<`/`<<`/`<<<` redirection or a fed group? */
const isStdinFed = (segment) =>
	segment.piped ||
	segment.stdinRedirect ||
	segment.inheritedFed ||
	groupIsFed(segment.group);

/** Is `group`, or a group around it, fed? Segments share their enclosing groups
    as a parent chain instead of copying the open-group stack (D13 rev. 2); the
    answer is cached per group once tokenizing is complete. */
function groupIsFed(group) {
	const pending = [];
	let node = group;
	while (node && node.anyFed === undefined) {
		pending.push(node);
		node = node.parent;
	}
	let fed = node?.anyFed ?? false;
	for (let k = pending.length - 1; k >= 0; k--) {
		fed ||= pending[k].fed;
		pending[k].anyFed = fed;
	}
	return group?.anyFed ?? false;
}

const BLANKS = new Set([" ", "\t", "\r"]);
const GROUPING = new Set(["(", ")", "{", "}", ";"]);
const ESCAPE_CHAR = { bash: "\\", ps: "`" };

/** Escape at p.i: a line continuation is dropped, otherwise the next char is literal. */
function readEscape(p) {
	const next = p.src[p.i + 1];
	if (next === "\n") {
		p.i += 2;
		return "";
	}
	if (next === "\r" && p.src[p.i + 2] === "\n") {
		p.i += 3;
		return "";
	}
	p.i += 2;
	return next ?? "";
}

// One tokenizer step at p.i. Handlers run in order; each returns true when it
// consumed input. An unclaimed character is part of the current word.
function step(p, seg, ch) {
	const next = p.src[p.i + 1];
	const handled =
		stepLayout(p, seg, ch) ||
		stepQuoting(p, seg, ch, next) ||
		stepRedirection(p, seg, ch, next) ||
		stepSeparator(p, seg, ch, next);
	if (!handled) {
		seg.appendUnquoted(ch);
		p.i++;
	}
}

/** Escapes, line breaks, blanks and comments. */
function stepLayout(p, seg, ch) {
	if (ch === ESCAPE_CHAR[p.mode]) {
		const text = readEscape(p);
		if (text !== "") seg.append(text);
	} else if (ch === "\n") {
		seg.endSegment();
		p.i++;
		consumeHeredocs(p);
	} else if (BLANKS.has(ch)) {
		seg.endWord();
		p.i++;
	} else if (ch === "#" && !seg.inWord) skipComment(p);
	else return false;
	return true;
}

/** Quotes, expansions, substitutions and PowerShell here-strings. */
function stepQuoting(p, seg, ch, next) {
	if (ch === "'") seg.append(readSingleQuoted(p));
	else if (ch === '"') readDoubleQuoted(p, seg);
	else if (ch === "$") return stepDollar(p, seg, next);
	else if (ch === "`" && p.mode === "bash") readBacktick(p, seg);
	else if (ch === "@" && startsHereString(p, seg))
		seg.append(readHereString(p));
	else return false;
	return true;
}

/** Bash `$'…'` is a decoded literal and `$"…"` a double-quoted string. */
function stepDollar(p, seg, next) {
	if (p.mode === "bash" && next === "'") readAnsiC(p, seg);
	else if (p.mode === "bash" && next === '"') {
		p.i++;
		readDoubleQuoted(p, seg);
	} else return readExpansion(p, seg, next);
	return true;
}

const SIMPLE_ESCAPES = {
	a: "\x07",
	b: "\b",
	e: "\x1b",
	E: "\x1b",
	f: "\f",
	n: "\n",
	r: "\r",
	t: "\t",
	v: "\v",
	"\\": "\\",
	"'": "'",
	'"': '"',
	"?": "?",
};
// Escape letter -> [digit pattern, max digits, radix]; at least one digit needed.
const NUMERIC_ESCAPES = {
	x: [/[0-9a-fA-F]/, 2, 16],
	u: [/[0-9a-fA-F]/, 4, 16],
	U: [/[0-9a-fA-F]/, 8, 16],
};

function readAnsiC(p, seg) {
	p.i += 2;
	seg.append("");
	while (p.i < p.src.length) {
		const ch = p.src[p.i];
		if (ch === "'") {
			p.i++;
			return;
		}
		if (ch === "\\") readAnsiCEscape(p, seg);
		else {
			seg.append(ch);
			p.i++;
		}
	}
	throw new Unparseable("unbalanced quotes");
}

/** One `\…` escape inside `$'…'`. An escape that cannot be decoded makes the
    word computed, so it fails closed where it decides anything. */
function readAnsiCEscape(p, seg) {
	const letter = p.src[p.i + 1];
	if (letter === undefined) throw new Unparseable("unbalanced quotes");
	if (Object.hasOwn(SIMPLE_ESCAPES, letter)) {
		seg.append(SIMPLE_ESCAPES[letter]);
		p.i += 2;
		return;
	}
	const decoded = decodeNumericEscape(p, letter);
	if (decoded === undefined) {
		seg.append(`\\${letter}`);
		p.i += 2;
	} else if (decoded === null) seg.markDynamic();
	else seg.append(decoded);
}

/** Returns the decoded text and advances, `null` for an undecodable escape
    (advanced past it), or `undefined` when `letter` is no numeric escape. */
function decodeNumericEscape(p, letter) {
	if (letter === "c") return decodeControl(p);
	const spec = numericEscapeSpec(letter);
	if (spec === undefined) return undefined;
	const [digit, max, radix, skip] = spec;
	const start = p.i + skip;
	let j = start;
	while (j < start + max && digit.test(p.src[j] ?? "")) j++;
	p.i = j;
	if (j === start) return null;
	const code = Number.parseInt(p.src.slice(start, j), radix);
	if (!isScalarValue(code)) return null;
	return String.fromCodePoint(radix === 8 ? code & 0xff : code);
}

/** [digit pattern, max digits, radix, chars to skip before the digits]. Octal
    digits start at the escape letter itself (`\160`). */
function numericEscapeSpec(letter) {
	if (/[0-7]/.test(letter)) return [/[0-7]/, 3, 8, 1];
	if (!Object.hasOwn(NUMERIC_ESCAPES, letter)) return undefined;
	return [...NUMERIC_ESCAPES[letter], 2];
}

const isScalarValue = (code) =>
	code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);

function decodeControl(p) {
	const target = p.src[p.i + 2];
	p.i += 3;
	if (target === undefined || target === "'") {
		p.i -= 1;
		return null;
	}
	return String.fromCharCode(target.charCodeAt(0) & 0x1f);
}

/** Redirections, heredocs, PowerShell block comments and process substitution
    `<(`/`>(`. */
function stepRedirection(p, seg, ch, next) {
	if (ch !== "<" && ch !== ">") return false;
	if (next === "(") stepAngleParen(p, seg);
	else if (ch === ">") readRedirection(p, seg, ch);
	else if (p.mode === "ps") return stepPsLessThan(p, seg, next);
	else if (next === "<") readHeredocStart(p, seg);
	else readRedirection(p, seg, ch);
	return true;
}

/** `<(` / `>(`: Bash process substitution; in PowerShell the `(` groups. */
function stepAngleParen(p, seg) {
	if (p.mode === "bash") return readProcessSubstitution(p, seg);
	seg.endWord();
	p.i++;
}

/** Bash `<(…)` / `>(…)`: parsed like `$(…)`, standing as one computed word. The
    commands inside `>(…)` read the output written to it: they are stdin-fed
    (D12 rev. 2). */
function readProcessSubstitution(p, seg) {
	const output = p.src[p.i] === ">";
	seg.endWord();
	p.i += 2;
	seg.markProcessSubstitution();
	parseList(p, ")", { fed: output });
}

/** PowerShell has no `<` redirection; `<#` opens a block comment. */
function stepPsLessThan(p, seg, next) {
	if (next !== "#" || seg.inWord) return false;
	skipBlockComment(p);
	return true;
}

const FD_PREFIX = { bash: /^\d+$/, ps: /^(\d+|\*)$/ };
const REDIRECTION_SUFFIX = { ">": ">|&", "<": "&>" };

/** `[n]>`, `>>`, `>&`, `>|`, `<`, `<&`, `<>` (PowerShell `2>`, `*>&1`): the fd
    prefix and the target word are not arguments of the command. */
function readRedirection(p, seg, ch) {
	if (FD_PREFIX[p.mode].test(seg.currentRaw)) seg.dropWord();
	else seg.endWord();
	p.i++;
	const after = p.src[p.i];
	const suffix =
		after !== undefined && REDIRECTION_SUFFIX[ch].includes(after) ? after : "";
	if (suffix) p.i++;
	seg.redirect({ feedsStdin: ch === "<", output: redirectOutput(ch, suffix) });
}

/** `"file"` for a redirection that writes its target, `"dup"` for `>&`, whose
    target may be an fd, or null for one that only reads. */
function redirectOutput(ch, suffix) {
	if (suffix === "&") return ch === ">" ? "dup" : null;
	return ch === ">" || suffix === ">" ? "file" : null;
}

/** Segment separators: `&`, `|`, `;` and grouping. */
function stepSeparator(p, seg, ch, next) {
	if (ch === "&") stepAmpersand(p, seg, next);
	else if (ch === "|") {
		// `||` is a list operator; `|` and Bash `|&` pipe into the next segment.
		const pipes = next !== "|";
		seg.endSegment({
			nextPiped: pipes,
			ending: pipes ? "pipe" : "list",
			joiner: pipes ? "pipe" : "or",
		});
		p.i += next === "|" || next === "&" ? 2 : 1;
	} else if (ch === ";") {
		seg.endSegment();
		p.i++;
	} else if (isGrouping(p, seg, ch, next)) stepGrouping(p, seg, ch);
	else return false;
	return true;
}

/** `(`/`{` opens a group, `)`/`}` closes one. PowerShell `& (expr)` calls an
    expression whose command cannot be known. */
function stepGrouping(p, seg, ch) {
	if (callsExpression(p, seg, ch))
		p.segments.push({
			words: [],
			broken: broken("PowerShell call operator applied to an expression"),
		});
	else if (ch === "(" && p.mode === "ps" && seg.hasWords)
		return readArgumentExpression(p, seg);
	if (ch === "(" || ch === "{") seg.openGroup(ch === "(");
	else seg.closeGroup();
	p.i++;
}

/** PowerShell `(` after a word of the same command: an expression whose value is
    passed as an argument. It is one computed word; the commands inside it are
    still parsed as segments, and kept on the word (D5 rev. 2). */
function readArgumentExpression(p, seg) {
	p.i++;
	const before = p.segments.length;
	// Joined to its word (`[IO.File]::Copy(a, b)`), it is a method's argument
	// list: its own segments run no command (round 3 T3). A `$(...)` or a
	// `( … )` group nested in it runs one, read like any other.
	const methodCall = seg.inWord;
	const listDepth = p.depth + 1;
	seg.markDynamic();
	parseList(p, ")");
	const inner = p.segments.slice(before);
	if (methodCall) markArgumentList(seg, inner, listDepth);
	seg.noteExpression(inner);
}

function markArgumentList(seg, inner, depth) {
	for (const segment of directSegments(inner, depth))
		segment.methodArguments = true;
	seg.noteMethodCall(argumentItems(inner, depth));
}

/** A method's argument list in source order (W4 CR2 G5): `{ word }` for each
    word of its own segments, and `{ group }` (its segments) for each `( … )`
    group at its top level, which stands where it is written. A group pushes
    its segments as it closes, after the words before it and before those
    after it. */
function argumentItems(segments, depth) {
	const items = [];
	let open = null;
	for (const segment of segments) {
		if (segment.depth !== depth) continue;
		const root = outermostGroup(segment.group);
		if (root === null) items.push(...segment.words.map((word) => ({ word })));
		else if (root === open) items.at(-1).group.push(segment);
		else items.push({ group: [segment] });
		open = root;
	}
	return items;
}

const outermostGroup = (group) => {
	let at = group;
	while (at?.parent) at = at.parent;
	return at ?? null;
};

/** The segments of a `( … )` list parsed at `depth` itself: its own argument
    segment, not one nested in a `$(...)` or a `( … )` group inside it. */
const directSegments = (segments, depth) =>
	segments.filter((s) => s.depth === depth && s.group === null);

const callsExpression = (p, seg, ch) =>
	ch === "(" && p.mode === "ps" && seg.callPending;

const isBrace = (ch) => ch === "{" || ch === "}";

// Bash braces group only as standalone words (`{ cmd; }`); `{a,b}`, `@{-1}` and
// `repos/{owner}` are words. PowerShell braces always group.
function isGrouping(p, seg, ch, next) {
	if (!GROUPING.has(ch)) return false;
	if (p.mode === "ps" || !isBrace(ch)) return true;
	if (seg.inWord) return false;
	return ch === "}" || /^\s?$/.test(next ?? "");
}

/** The joiner an `&` ends a segment with: `&&`, a Bash background job, or the
    PowerShell call operator (a plain sequence). */
const joinerOfAmpersand = (background, next) => {
	if (next === "&") return "and";
	return background ? "background" : "seq";
};

/** Does a single `&` here make a background job: always in Bash, and in PowerShell 7
    after a command or a group? Only the sure directory changes ask for the second
    (_sure-folder-change.mjs). */
const makesJob = (p, seg) =>
	[p.mode === "bash", seg.hasWords, seg.afterGroup].some(Boolean);

function stepAmpersand(p, seg, next) {
	// Bash `&>file` / `&>>file`: the `>` that follows is read as a redirection.
	if (p.mode === "bash" && next === ">") {
		seg.endWord();
		p.i++;
		return;
	}
	// PowerShell `& <command>` is the call operator: its command word is checked.
	// A single Bash `&` runs the segment before it as a background job.
	const background = p.mode === "bash" && next !== "&";
	if (next !== "&" && makesJob(p, seg)) p.segments.hasBackground = true;
	seg.endSegment({
		nextCalled: p.mode === "ps" && next !== "&",
		ending: background ? "background" : "list",
		joiner: joinerOfAmpersand(background, next),
	});
	p.i += next === "&" ? 2 : 1;
}

const VARIABLE_START = { bash: /[A-Za-z0-9_@*#?$!{-]/, ps: /[A-Za-z_{?:^$]/ };

/** `$` at p.i: a substitution or variable marks the word dynamic. Returns false
    for a literal `$`. */
function readExpansion(p, seg, next, inDouble = false) {
	if (next === "(") return readSubstitution(p, seg);
	if (next === undefined || !VARIABLE_START[p.mode].test(next)) return false;
	seg.markDynamic();
	const start = p.i;
	if (next === "{") readBracedVariable(p, seg, inDouble);
	else readVariableName(p, seg);
	if (expandsToWords(p, p.src.slice(start, p.i))) seg.markSplitting();
	return true;
}

/** Bash `$@`, `${@}`, `${a[@]}` and `${!p@}` yield several words even quoted. */
const expandsToWords = (p, text) => p.mode === "bash" && text.includes("@");

const startsArithmetic = (p) => p.mode === "bash" && p.src[p.i + 2] === "(";

/** `$(` at p.i: Bash arithmetic `$((…))`, else a command substitution, whose
    segments are kept on the word like an argument expression's. */
function readSubstitution(p, seg) {
	if (startsArithmetic(p) && readArithmetic(p, seg)) return true;
	p.i += 2;
	const before = p.segments.length;
	seg.markDynamic();
	parseList(p, ")");
	seg.noteExpression(p.segments.slice(before));
	return true;
}

/** `${…}` at p.i: a Bash parameter body, or PowerShell `${env:NAME}`, which
    names its variable between the braces. */
function readBracedVariable(p, seg, inDouble) {
	p.i += 2;
	const nameStart = p.i;
	if (p.mode === "bash") {
		skipParameterBody(p, inDouble);
		const body = p.src.slice(nameStart, p.i - 1);
		if (PLAIN_NAME.test(body)) seg.noteBracedName(body);
		return;
	}
	skipPast(p, "}", "unterminated ${...}");
	seg.noteVariable(p.src.slice(nameStart, p.i - 1));
}

const PLAIN_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function readVariableName(p, seg) {
	const nameStart = p.i + 1;
	p.i += 2;
	while (p.i < p.src.length && /[A-Za-z0-9_:]/.test(p.src[p.i])) p.i++;
	seg.noteVariable(p.src.slice(nameStart, p.i));
}

/** Bash `$(( … ))` at p.i: one computed word whose `$( … )` and backtick
    substitutions are still parsed. Returns false, with p unchanged, when the
    `$((` does not close with `))`: POSIX then reads it as a command substitution
    starting with a subshell (D5 rev. 2). */
function readArithmetic(p, seg) {
	// A start that already failed is not re-tried: nested unclosed `$((` would
	// otherwise be re-scanned at every level (exponential, D5 rev. 3).
	if (p.arithmeticFailed.has(p.i)) return false;
	const saved = { i: p.i, depth: p.depth, segments: p.segments.length };
	p.i += 3;
	try {
		if (scanArithmetic(p)) {
			seg.markDynamic();
			return true;
		}
	} catch (err) {
		if (!(err instanceof Unparseable)) throw err;
	}
	p.i = saved.i;
	p.depth = saved.depth;
	p.segments.length = saved.segments;
	p.arithmeticFailed.add(saved.i);
	return false;
}

/** Scans an arithmetic body after `$((`; true once its closing `))` is read. */
function scanArithmetic(p) {
	const sink = newSegmentBuilder(p);
	let depth = 0;
	while (p.i < p.src.length) {
		const ch = p.src[p.i];
		if (ch === ")" && depth === 0) {
			if (p.src[p.i + 1] !== ")") return false;
			p.i += 2;
			return true;
		}
		depth += parenDelta(ch, depth);
		if (!stepArithmetic(p, sink, ch)) p.i++;
	}
	return false;
}

function stepArithmetic(p, sink, ch) {
	if (ch === "\\") p.i += 2;
	else if (ch === "`") readBacktick(p, sink);
	else return ch === "$" && readExpansion(p, sink, p.src[p.i + 1], true);
	return true;
}

function skipPast(p, text, why) {
	const close = p.src.indexOf(text, p.i);
	if (close === -1) throw new Unparseable(why);
	p.i = close + text.length;
}

/** The body of a Bash `${…}`, after `${`: nested substitutions are parsed (so
    `${X:-$(git push)}` is inspected); quotes and nested `${` are honoured. Inside
    double quotes a single quote is a plain character. */
function skipParameterBody(p, inDouble) {
	const sink = newSegmentBuilder(p);
	let depth = 1;
	while (p.i < p.src.length) {
		const ch = p.src[p.i];
		if (ch === "}" && --depth === 0) {
			p.i++;
			return;
		}
		if (ch === "$" && p.src[p.i + 1] === "{") depth++;
		if (!stepParameterBody(p, sink, inDouble)) p.i++;
	}
	throw new Unparseable("unterminated ${...}");
}

function stepParameterBody(p, sink, inDouble) {
	const ch = p.src[p.i];
	const next = p.src[p.i + 1];
	if (ch === "\\") p.i += 2;
	else if (ch === "'" && !inDouble) readSingleQuoted(p);
	else if (ch === '"') readDoubleQuoted(p, sink);
	else if (ch === "`") readBacktick(p, sink);
	else if (ch === "$" && next === "(") readExpansion(p, sink, next);
	else return false;
	return true;
}

function readBacktick(p, seg) {
	p.i++;
	seg.markDynamic();
	parseList(p, "`");
}

function skipComment(p) {
	while (p.i < p.src.length && p.src[p.i] !== "\n") p.i++;
}

function skipBlockComment(p) {
	const end = p.src.indexOf("#>", p.i + 2);
	if (end === -1) throw new Unparseable("unterminated block comment");
	p.i = end + 2;
}

function readSingleQuoted(p) {
	let out = "";
	p.i++;
	while (p.i < p.src.length) {
		const ch = p.src[p.i];
		if (ch === "'") {
			if (p.mode === "ps" && p.src[p.i + 1] === "'") {
				out += "'";
				p.i += 2;
				continue;
			}
			p.i++;
			return out;
		}
		out += ch;
		p.i++;
	}
	throw new Unparseable("unbalanced quotes");
}

function readDoubleQuoted(p, seg) {
	p.i++;
	seg.append("");
	p.quoted++;
	while (p.i < p.src.length) {
		const ch = p.src[p.i];
		const next = p.src[p.i + 1];
		if (closesDoubleQuote(p, ch, next)) {
			p.i++;
			p.quoted--;
			return;
		}
		stepDoubleQuoted(p, seg, ch, next);
	}
	throw new Unparseable("unbalanced quotes");
}

/** `""` inside PowerShell double quotes is a literal quote, not the end. */
function closesDoubleQuote(p, ch, next) {
	if (ch !== '"') return false;
	return p.mode !== "ps" || next !== '"';
}

// Inside double quotes Bash escapes only `$ \` " \ newline`; PowerShell's
// backtick escapes anything and `""` is a literal quote.
const escapesInDoubleQuotes = (p, next) =>
	p.mode === "ps" || /[$`"\\\r\n]/.test(next ?? "");

// PowerShell "`u{67}" is a Unicode escape; the word is treated as computed.
const isPsUnicodeEscape = (p, ch, next) =>
	p.mode === "ps" && ch === "`" && next === "u" && p.src[p.i + 2] === "{";

function stepDoubleQuoted(p, seg, ch, next) {
	if (ch === '"') {
		seg.append('"');
		p.i += 2;
	} else if (isPsUnicodeEscape(p, ch, next)) {
		seg.markDynamic();
		skipPast(p, "}", "unterminated `u{...}");
	} else if (ch === ESCAPE_CHAR[p.mode] && escapesInDoubleQuotes(p, next))
		seg.append(readEscape(p));
	else if (ch === "$" && readExpansion(p, seg, next, true)) return;
	else if (ch === "`" && p.mode === "bash") readBacktick(p, seg);
	else {
		seg.append(ch);
		p.i++;
	}
}

const startsHereString = (p, seg) =>
	p.mode === "ps" && !seg.inWord && isHereString(p);

function isHereString(p) {
	const quote = p.src[p.i + 1];
	if (quote !== "'" && quote !== '"') return false;
	const after = p.src.slice(p.i + 2, p.i + 4);
	return after.startsWith("\n") || after === "\r\n";
}

function readHereString(p) {
	const quote = p.src[p.i + 1];
	const bodyStart = p.src.indexOf("\n", p.i) + 1;
	const close = p.src.indexOf(`\n${quote}@`, bodyStart - 1);
	if (close === -1) throw new Unparseable("unterminated here-string");
	p.i = close + 3;
	const body = p.src.slice(bodyStart, close).replace(/\r$/, "");
	if (quote === '"') scanExpandingBody(p, body);
	return body;
}

/** The body of an expanding heredoc or `@"…"@` here-string: only substitutions
    are parsed (their segments are inspected); quote characters are plain text. */
function scanExpandingBody(p, body) {
	const q = {
		...p,
		src: body,
		i: 0,
		heredocs: [],
		quotedBodies: [],
		arithmeticFailed: new Set(),
	};
	const sink = newSegmentBuilder(q);
	while (q.i < body.length) {
		const ch = body[q.i];
		const next = body[q.i + 1];
		if (ch === ESCAPE_CHAR[q.mode]) q.i += 2;
		else if (ch === "`" && q.mode === "bash") readBacktick(q, sink);
		else if (!(ch === "$" && readExpansion(q, sink, next, true))) q.i++;
	}
}

function readHeredocStart(p, seg) {
	seg.endWord();
	// `<<<word`: a here-string feeds the word to stdin.
	if (p.src[p.i + 2] === "<") {
		p.i += 3;
		seg.redirect({ feedsStdin: true });
		return;
	}
	seg.redirect({ feedsStdin: true, hasTarget: false });
	p.i += 2;
	const strip = p.src[p.i] === "-";
	if (strip) p.i++;
	while (p.src[p.i] === " " || p.src[p.i] === "\t") p.i++;
	p.heredocs.push({ ...readHeredocDelimiter(p), strip });
}

/** The delimiter word. Any quoting in it makes the body literal; otherwise the
    body expands. */
function readHeredocDelimiter(p) {
	let delim = "";
	let quoted = false;
	while (p.i < p.src.length && !/[\s;|&<>()]/.test(p.src[p.i])) {
		const ch = p.src[p.i];
		quoted ||= `'"\\`.includes(ch);
		delim += readDelimiterPart(p, ch);
	}
	return { delim, quoted };
}

function readDelimiterPart(p, ch) {
	if (ch === "'") return readSingleQuoted(p);
	if (ch === "\\") return readEscape(p);
	if (ch === '"') {
		const sink = newSegmentBuilder(p);
		readDoubleQuoted(p, sink);
		return sink.current;
	}
	p.i++;
	return ch;
}

/** After a newline, consume the bodies of heredocs opened on the previous line;
    an expanding body is scanned for substitutions. */
function consumeHeredocs(p) {
	for (const { delim, strip, quoted } of p.heredocs) {
		const start = p.i;
		let bodyEnd = p.src.length;
		while (p.i < p.src.length) {
			const nl = p.src.indexOf("\n", p.i);
			const end = nl === -1 ? p.src.length : nl;
			let line = p.src.slice(p.i, end).replace(/\r$/, "");
			if (strip) line = line.replace(/^\t+/, "");
			const lineStart = p.i;
			p.i = nl === -1 ? p.src.length : nl + 1;
			if (line === delim) {
				bodyEnd = lineStart;
				break;
			}
		}
		if (quoted) p.quotedBodies.push({ start, end: bodyEnd });
		else scanExpandingBody(p, p.src.slice(start, bodyEnd));
	}
	p.heredocs = [];
}

// ---- word facts ------------------------------------------------------------------
//
// Analyses work on word objects `{ value, raw, dynamic, firstLiteral, vars }` and
// index ranges of a segment's word list, so a range question ("is any word before
// `--` computed?") is answered from a cached suffix table instead of a rescan.

const BRACE_EXPANSION = /\{[^{}]*(,|\.\.)[^{}]*\}/;
const GLOB = /[*?]|\[[^\]]*\]/;
const PLAIN_WORD = /^[A-Za-z0-9-]+$/;

/** A word whose value is only known at run time: a variable, substitution or
    undecodable escape (`dynamic`), or unquoted brace expansion or glob. The test
    words `[` and `[[` are not globs. */
function isComputed(word) {
	if (word.dynamic) return true;
	if (word.value === "[" || word.value === "[[") return false;
	return BRACE_EXPANSION.test(word.raw) || GLOB.test(word.raw);
}

/** A computed word that cannot turn into an option: it starts with a literal
    character other than `-` (`"repos/$O/$R"`). */
const isOptionSafe = (word) =>
	word.firstLiteral === true && !word.value.startsWith("-");

const suffixTables = new WeakMap();

/** Cached right-to-left fold over `words`: table[k] = step(words[k], table[k+1]),
    table[words.length] = init. One table per (word list, key). */
function suffixTable(words, key, step, init) {
	let tables = suffixTables.get(words);
	if (tables === undefined) {
		tables = new Map();
		suffixTables.set(words, tables);
	}
	let table = tables.get(key);
	if (table === undefined) {
		table = new Array(words.length + 1);
		table[words.length] = init;
		for (let k = words.length - 1; k >= 0; k--)
			table[k] = step(words, k, table[k + 1]);
		tables.set(key, table);
	}
	return table;
}

const walkCaches = new WeakMap();

/** Cached forward walk over `words` from `start`: `step(k)` returns
    `{ done: result }` or `{ next }` and must depend only on k. Every index
    visited shares the result, so a walk restarted from a later word (every
    `git`, `gh` or computed word re-walks the options after it) costs nothing:
    analysis stays linear in the command length (D13 rev. 2). */
function memoWalk(words, key, start, step) {
	let caches = walkCaches.get(words);
	if (caches === undefined) {
		caches = new Map();
		walkCaches.set(words, caches);
	}
	let cache = caches.get(key);
	if (cache === undefined) {
		cache = new Map();
		caches.set(key, cache);
	}
	const visited = [];
	let result;
	for (let k = start; ; ) {
		if (cache.has(k)) {
			result = cache.get(k);
			break;
		}
		visited.push(k);
		const r = step(k);
		if ("done" in r) {
			result = r.done;
			break;
		}
		k = r.next;
	}
	for (const k of visited) cache.set(k, result);
	return result;
}

/** Boolean suffix table: table[k] = step(words[k], table[k+1]). */
const suffixAny = (words, key, step) =>
	suffixTable(words, key, (ws, k, rest) => step(ws[k], rest), false);

/** Does any word in words[from..] satisfy `test`? */
const anyFrom = (words, from, key, test) =>
	suffixAny(words, key, (w, rest) => test(w) || rest)[from] ?? false;

/** Does any word from `from` up to the first `--` satisfy `test`? */
const anyBeforeDashDash = (words, from, key, test) =>
	suffixAny(
		words,
		`${key}/--`,
		(w, rest) => w.value !== "--" && (test(w) || rest),
	)[from] ?? false;

// ---- option tables -----------------------------------------------------------------
//
// Runners, wrappers and launchers read their options from a table: "flag" takes
// no value, "value" takes the next word unless joined (`-n1`, `--opt=v`),
// "optional" takes a value only joined, and "string" is the option whose value
// is a command string. An option missing from the table is "unknown": it may
// take the next word, so what follows cannot be known (D5/D12 rev. 2).

let optionSpecCount = 0;

/** Builds a table from space-separated names per kind (`a` short, `--x` long). */
function optionSpec(kinds) {
	const spec = { id: optionSpecCount++, short: new Map(), long: new Map() };
	for (const [kind, names] of Object.entries(kinds))
		for (const name of names.split(/\s+/).filter(Boolean))
			(name.startsWith("--") ? spec.long : spec.short).set(name, kind);
	return spec;
}

/** The value joined to an option word from position `at` (raw and value align). */
const joinedValue = (word, at) => ({
	value: word.value.slice(at),
	raw: word.raw.slice(at),
	dynamic: word.dynamic,
	firstLiteral: true,
});

function readLongOption(words, k, spec) {
	const v = words[k].value;
	const eq = v.indexOf("=");
	const kind = spec.long.get(eq === -1 ? v : v.slice(0, eq));
	if (kind === undefined) return { unknown: true };
	if (kind !== "value" && kind !== "string") return { width: 1, kind };
	if (eq !== -1)
		return { width: 1, kind, value: joinedValue(words[k], eq + 1) };
	return { width: 2, kind, value: words[k + 1] };
}

function readShortCluster(words, k, spec) {
	const v = words[k].value;
	for (let j = 1; j < v.length; j++) {
		const kind = spec.short.get(v[j]);
		if (kind === undefined) return { unknown: true };
		if (kind === "optional") return { width: 1, kind };
		if (kind !== "value" && kind !== "string") continue;
		if (j + 1 < v.length)
			return { width: 1, kind, value: joinedValue(words[k], j + 1) };
		return { width: 2, kind, value: words[k + 1] };
	}
	return { width: 1, kind: "flag" };
}

/** The option word at `k`: `{ width, kind, value }` or `{ unknown: true }`. */
function readOption(words, k, spec) {
	if (words[k].value === "--") return { width: 1, kind: "end" };
	if (words[k].value.startsWith("--")) return readLongOption(words, k, spec);
	return readShortCluster(words, k, spec);
}

const isOptionWord = (word) => /^-./.test(word.value);

/** Reads options from `from`: `{ next }` (first word after them), with
    `unknown` (index of an unknown option) or `string` (the command-string
    option's value word, or null when it has none). */
function readOptions(words, from, spec) {
	return memoWalk(words, `options/${spec.id}`, from, (k) => {
		if (k >= words.length || !isOptionWord(words[k]))
			return { done: { next: k } };
		const opt = readOption(words, k, spec);
		if (opt.unknown) return { done: { next: k, unknown: k } };
		if (opt.kind === "end") return { done: { next: k + 1 } };
		if (opt.kind === "string")
			return { done: { next: k + opt.width, string: opt.value ?? null } };
		return { next: k + opt.width };
	});
}

// ---- git -------------------------------------------------------------------------

const BRANCH = "branch creation";

// Short-option clusters are matched letter by letter (`-fc` contains `c`).
const isCluster = (arg) => /^-[a-zA-Z]+$/.test(arg);
const clusterHas = (arg, letters) =>
	isCluster(arg) && [...arg.slice(1)].some((ch) => letters.includes(ch));
const hasLongOption = (arg, names) =>
	names.some((n) => arg === n || arg.startsWith(`${n}=`));

const SWITCH_CREATE = ["--create", "--force-create", "--orphan", "--track"];
const CHECKOUT_CREATE = ["--orphan", "--track"];
const BRANCH_RENAME_COPY = ["--copy", "--move"];
// Modes in which `git branch` lists, deletes or edits upstream instead of creating.
// Display options (`-v`, `--verbose`, `--format`, `--sort`, `--column`) are not
// modes: with a new name, git still creates the branch (D4 rev. 2).
const BRANCH_QUERY = [
	"--list",
	"--all",
	"--remotes",
	"--show-current",
	"--contains",
	"--no-contains",
	"--merged",
	"--no-merged",
	"--points-at",
	"--delete",
	"--set-upstream-to",
	"--unset-upstream",
	"--edit-description",
];
// Display options that take the next word as their value when written without `=`.
const BRANCH_DISPLAY_WITH_VALUE = new Set(["--format", "--sort"]);

/** A `git branch` argument that names a branch: not an option, and not the
    separate value of `--format`/`--sort`. */
const isBranchName = (words, k) =>
	!words[k].value.startsWith("-") &&
	!BRANCH_DISPLAY_WITH_VALUE.has(words[k - 1]?.value);

const switchCreates = (words, from) =>
	anyBeforeDashDash(
		words,
		from,
		"switch-create",
		({ value }) =>
			clusterHas(value, "cCt") || hasLongOption(value, SWITCH_CREATE),
	);

const checkoutCreates = (words, from) =>
	anyBeforeDashDash(
		words,
		from,
		"checkout-create",
		({ value }) =>
			clusterHas(value, "bBt") || hasLongOption(value, CHECKOUT_CREATE),
	);

// git accepts any unique abbreviation of a long option; `--de` is the shortest
// of `--delete` among `git branch`'s options.
const DELETE_LONG = "--delete";
const MIN_DELETE_ABBREV = "--de".length;

/** A `git branch` argument that deletes: `--delete` or its abbreviation, or a
    short cluster with `d`/`D` before any value-taking letter: `u` and `t` take
    the rest of the cluster as their value (`-udev` sets the upstream to `dev`,
    `-tdirect` is `--track=direct`). */
function deletesBranch(value) {
	const name = value.split("=")[0];
	if (name.length >= MIN_DELETE_ABBREV && DELETE_LONG.startsWith(name))
		return true;
	if (!isCluster(value)) return false;
	const letters = value.slice(1).split(/[ut]/)[0];
	return /[dD]/.test(letters);
}

/** What `git branch` does that asks: a deletion (git drops the branch's
    `odinApproved` marker with it, S26/D36) names its own kind; a creation is
    true; anything else is false. */
function branchActs(words, from) {
	const deletes = ({ value }) => deletesBranch(value);
	if (anyBeforeDashDash(words, from, "branch-delete", deletes))
		return "branch deletion";
	return branchCreates(words, from);
}

function branchCreates(words, from) {
	const copies = ({ value }) =>
		clusterHas(value, "cCmM") || hasLongOption(value, BRANCH_RENAME_COPY);
	if (anyBeforeDashDash(words, from, "branch-copy", copies)) return true;
	const queries = ({ value }) =>
		clusterHas(value, "dDalru") || hasLongOption(value, BRANCH_QUERY);
	if (anyBeforeDashDash(words, from, "branch-query", queries)) return false;
	const names = suffixTable(
		words,
		"branch-name",
		(ws, k, later) => later || isBranchName(ws, k),
		false,
	);
	return names[from] ?? false;
}

const pushesVia = (words, from) =>
	anyFrom(words, from, "push-word", ({ value }) => value === "push");

// git subcommand -> [outward kind, does this invocation act outward?]; the answer
// may be a kind string that replaces the default kind (branch deletion).
const GIT_OUTWARD = {
	push: ["git push", () => true],
	"send-pack": ["git push", () => true],
	"http-push": ["git push", () => true],
	subtree: ["git push", pushesVia],
	lfs: ["git push", pushesVia],
	switch: [BRANCH, switchCreates],
	checkout: [BRANCH, checkoutCreates],
	branch: [BRANCH, branchActs],
	stash: [BRANCH, (words, from) => words[from]?.value === "branch"],
	worktree: [
		"worktree creation",
		(words, from) => words[from]?.value === "add",
	],
};

// Which arguments decide what an outward-capable subcommand does (D5 rev. 1).
// push, send-pack and http-push are outward whatever their arguments.
const DECISIVE_ARGS = {
	switch: "before --",
	checkout: "before --",
	branch: "before --",
	stash: "first",
	worktree: "first",
	subtree: "all",
	lfs: "all",
};

function decisiveArgComputed(sub, words, from) {
	const rule = Object.hasOwn(DECISIVE_ARGS, sub) ? DECISIVE_ARGS[sub] : null;
	if (rule === "first")
		return words[from] !== undefined && isComputed(words[from]);
	if (rule === null) return false;
	const any = rule === "before --" ? anyBeforeDashDash : anyFrom;
	return any(words, from, "computed", isComputed);
}

// `git credential` and its helpers (`git credential-manager get`) print or store a
// saved credential.
const isCredentialCommand = (sub) =>
	sub === "credential" || sub.startsWith("credential-");

function gitSubcommandReason(sub, words, from) {
	if (isCredentialCommand(sub))
		return secretRead(`git ${sub} prints or stores a saved credential`);
	noteGatedCall(sub, words, from);
	return gitOutwardReason(sub, words, from);
}

/** Every git commit the analysis meets, aliases and wrapper strings included,
    is gated once the command has no other reason (D14); so is every git config
    call that can write (W4 fix 1 B). */
function noteGatedCall(sub, words, from) {
	if (sub === "commit") decision.commits++;
	if (sub === "config") noteConfigCall(words, from);
}

/** The outward reason of git subcommand `sub` (GIT_OUTWARD), or null. */
function gitOutwardReason(sub, words, from) {
	if (!Object.hasOwn(GIT_OUTWARD, sub)) return null;
	if (decisiveArgComputed(sub, words, from))
		return broken(`an argument that decides what git ${sub} does is computed`);
	const [kind, acts] = GIT_OUTWARD[sub];
	const answer = acts(words, from);
	if (!answer) return null;
	// A branch creation asks only where odin is used, once its place is known.
	if (answer === true && kind === BRANCH) {
		decision.creations++;
		return null;
	}
	return outward(typeof answer === "string" ? answer : kind);
}

const NO_CONFIG_ARGS = {
	write: false,
	read: false,
	positionals: 0,
	words: 0,
	computed: false,
};

const consumedTables = new WeakMap();

/** Which words of `words` are a value option's value, once per word list. */
function consumedTable(words) {
	let table = consumedTables.get(words);
	if (table === undefined) {
		table = consumedValues(words.map((w) => w.value));
		consumedTables.set(words, table);
	}
	return table;
}

/** The git config arguments from each word to the end of `words`, folded from
    the right once per word list, so every call costs O(1) (D13). */
const configArgs = (words) =>
	suffixTable(
		words,
		"config-args",
		(ws, k, after) => {
			const rest = { ...after, words: Math.min(after.words + 1, 2) };
			if (isComputed(ws[k])) return { ...rest, computed: true };
			// W4 CR2 G1: after the first `--` every word is positional.
			if (ws[k].value === "--" && !consumedTable(ws)[k])
				return {
					...NO_CONFIG_ARGS,
					positionals: after.words,
					words: rest.words,
					computed: after.computed,
				};
			const kind = configArgumentKind(
				ws[k].value,
				ws[k - 1]?.value,
				consumedTable(ws)[k - 1],
			);
			if (kind === "positional")
				return { ...rest, positionals: Math.min(rest.positionals + 1, 2) };
			if (kind === "write" || kind === "read") return { ...rest, [kind]: true };
			return rest;
		},
		NO_CONFIG_ARGS,
	);

/** "write", "read" or "computed" for the git config call whose arguments start
    at `from` (_git-config-modes.mjs). */
function configCallKind(words, from) {
	const args = configArgs(words)[from] ?? NO_CONFIG_ARGS;
	if (args.computed) return "computed";
	const sub = from < words.length ? configSubcommand(words[from].value) : null;
	if (sub !== null) return sub;
	if (args.write) return "write";
	return !args.read && args.positionals >= 2 ? "write" : "read";
}

/** Records a git config call that can write, or whose arguments are computed;
    a write outranks a computed argument. */
function noteConfigCall(words, from) {
	if (decision.configCall === "write") return;
	const kind = configCallKind(words, from);
	if (kind !== "read") decision.configCall = kind;
}

/** W4 fix 1 B: a git config call the analysis met that can write asks; one with
    a computed argument may assemble any mode or key, so it asks broken. */
function configCallReason() {
	if (decision.configCall === "write")
		return "git config write: the command runs git config in a mode that can write configuration";
	return decision.configCall === "computed"
		? broken("a git config argument is computed")
		: null;
}

// git's global options (D5 rev. 1); any other option before the subcommand asks,
// since it may consume the next word.
const GIT_GLOBAL_OPTIONS = new Set([
	"-v",
	"--version",
	"-h",
	"--help",
	"-C",
	"-c",
	"--config-env",
	"--exec-path",
	"--html-path",
	"--man-path",
	"--info-path",
	"-p",
	"--paginate",
	"-P",
	"--no-pager",
	"--no-replace-objects",
	"--no-lazy-fetch",
	"--no-optional-locks",
	"--no-advice",
	"--bare",
	"--git-dir",
	"--work-tree",
	"--namespace",
	"--super-prefix",
	"--literal-pathspecs",
	"--glob-pathspecs",
	"--noglob-pathspecs",
	"--icase-pathspecs",
	"--list-cmds",
	"--attr-source",
]);
// Path options consume the next word when written without `=`; their values do
// not decide the action, so they may be computed (`git -C "$DIR" status`).
const GIT_PATH_OPTIONS = new Set([
	"-C",
	"--git-dir",
	"--work-tree",
	"--namespace",
	"--exec-path",
	"--super-prefix",
	"--attr-source",
]);
// PowerShell `Start-Process git -ArgumentList push`: the parameter name is skipped
// so its value is read as git's subcommand.
const PS_ARGUMENT_LIST =
	/^-(args|a(r(g(u(m(e(n(t(l(i(s(t)?)?)?)?)?)?)?)?)?)?)?)$/i;
const RUNTIME_CONFIG = "git configuration is supplied at run time";

// The `-c` settings that run unasked: each only changes how output looks, the
// author's name and email, or a local behaviour, and none names a program, a
// path, a URL or a hook git would run or load. Inline aliases (`alias.*`) are not
// asked for here: the hook expands them and judges what they run.
const SAFE_GIT_SETTINGS = new Set([
	"user.name",
	"user.email",
	"core.quotepath",
	"core.autocrlf",
	"core.longpaths",
	"core.abbrev",
	"init.defaultbranch",
	"commit.gpgsign",
	"diff.noprefix",
	"merge.conflictstyle",
	"rebase.autostash",
]);
const SAFE_GIT_SECTIONS = ["color.", "advice.", "alias."];
// Settings that name a program: safe only with a value that runs nothing new.
const SAFE_PAGERS = new Set(["", "cat", "less", "more", "false"]);
const SAFE_EDITORS = new Set(["true", ":"]);
const isPagerKey = (key) => key === "core.pager" || key.startsWith("pager.");
function isSafeGitSetting(key, value) {
	const plain = value.trim().toLowerCase();
	if (isPagerKey(key)) return SAFE_PAGERS.has(plain);
	if (key === "core.editor") return SAFE_EDITORS.has(plain);
	return (
		SAFE_GIT_SETTINGS.has(key) ||
		SAFE_GIT_SECTIONS.some((section) => key.startsWith(section))
	);
}

/** A `-c` setting's `[lower-case key, value]`. */
function configSetting(word) {
	const [, rawKey, value] = /^([^=]*)=?(.*)$/s.exec(word.value);
	return [rawKey.toLowerCase(), value];
}

/** `-c <name>=<value>`: returns the option's width, or a broken reason. */
function readGitConfigOption(valueWord) {
	if (valueWord === undefined) return 1;
	if (isComputed(valueWord)) return broken("git -c setting is computed");
	const [key, value] = configSetting(valueWord);
	if (key === "include.path" || key.startsWith("includeif."))
		return broken(RUNTIME_CONFIG);
	// Noted, not returned: the walk goes on, so a push, the approval marker or
	// the commit gate still gives its own, more telling reason first.
	if (!isSafeGitSetting(key, value)) decision.unsafeSetting ??= `-c ${key}`;
	return 2;
}

/** Width (1 or 2 words) of the git option at `j`, or a broken reason. */
function gitOptionWidth(words, j) {
	const word = words[j];
	const [name] = word.value.split("=", 1);
	const joined = word.value.includes("=");
	if (name === "--config-env") return broken(RUNTIME_CONFIG);
	if (!GIT_GLOBAL_OPTIONS.has(name))
		return broken(
			`git option ${JSON.stringify(word.value)} is not a global option`,
		);
	// Only a path option's joined value may be computed (`--git-dir=$D`).
	const pathValue = joined && GIT_PATH_OPTIONS.has(name);
	if (isComputed(word) && !pathValue) return broken("a git option is computed");
	if (name === "-c") return readGitConfigOption(words[j + 1]);
	noteExecPath(name, joined);
	return GIT_PATH_OPTIONS.has(name) && !joined ? 2 : 1;
}

/** `--exec-path=<dir>` runs git's commands from that folder: an unsafe setting. */
function noteExecPath(name, joined) {
	if (name === "--exec-path" && joined)
		decision.unsafeSetting ??= "--exec-path";
}

/** Skips git's own options from `start`: `{ sub, aliases }` with the index of the
    subcommand and its inline aliases, or `{ reason }` when a deciding word fails
    closed. The walk is cached (D13 rev. 2). */
function readGitOptions(words, start, mode) {
	const end = memoWalk(words, `git/${mode}`, start, (j) => {
		if (j >= words.length || !/^-./.test(words[j].value))
			return { done: { sub: j } };
		if (mode === "ps" && PS_ARGUMENT_LIST.test(words[j].value))
			return { next: j + 1 };
		const width = gitOptionWidth(words, j);
		if (typeof width === "string") return { done: { reason: width } };
		return { next: j + width };
	});
	if (end.reason) return end;
	return { sub: end.sub, aliases: aliasesBetween(words, start, end.sub) };
}

const aliasDefinitionCache = new WeakMap();

/** `-c alias.<name>=<value>` settings of a word list, in order, cached. */
function aliasDefinitions(words) {
	let definitions = aliasDefinitionCache.get(words);
	if (definitions !== undefined) return definitions;
	definitions = [];
	for (let k = 0; k + 1 < words.length; k++) {
		if (words[k].value !== "-c" || isComputed(words[k + 1])) continue;
		const [key, value] = configSetting(words[k + 1]);
		if (key.startsWith("alias."))
			definitions.push({ at: k, name: key.slice("alias.".length), value });
	}
	aliasDefinitionCache.set(words, definitions);
	return definitions;
}

/** Inline aliases set between `start` and `end`; a later one wins, as in git. */
function aliasesBetween(words, start, end) {
	const aliases = new Map();
	const definitions = aliasDefinitions(words);
	if (definitions.length === 0) return aliases;
	let lo = 0;
	let hi = definitions.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (definitions[mid].at < start) lo = mid + 1;
		else hi = mid;
	}
	for (let i = lo; i < definitions.length && definitions[i].at < end; i++)
		aliases.set(definitions[i].name, definitions[i].value);
	return aliases;
}

/** The git invocation whose words start at `start` (just after `git`). `chain`
    carries inline aliases and the alias names already expanded, so aliases
    resolve through each other (D5 rev. 2). */
function gitInvocationReason(words, start, mode, chain = null) {
	const read = readGitOptions(words, start, mode);
	if (read.reason) return read.reason;
	const subWord = words[read.sub];
	if (subWord === undefined) return null;
	const problem = gitSubcommandProblem(subWord);
	if (problem) return problem;
	const sub = subWord.value.toLowerCase();
	const aliases = chain
		? new Map([...chain.aliases, ...read.aliases])
		: read.aliases;
	if (!aliases.has(sub)) return gitSubcommandReason(sub, words, read.sub + 1);
	const args = { words, from: read.sub + 1 };
	return expandGitAlias(sub, args, mode, { aliases, seen: chain?.seen });
}

function gitSubcommandProblem(subWord) {
	if (isComputed(subWord)) return broken("the git subcommand is computed");
	if (!PLAIN_WORD.test(subWord.value))
		return broken(
			`git subcommand ${JSON.stringify(subWord.value)} is not a plain word`,
		);
	return null;
}

/** Expands inline alias `sub` in front of its arguments `rest`; a `!` alias is
    a shell command. */
function expandGitAlias(sub, args, mode, { aliases, seen = new Set() }) {
	const problem = aliasChainProblem(sub, seen) ?? aliasBudgetProblem();
	if (problem) return problem;
	const alias = aliases.get(sub);
	if (alias.startsWith("!")) return shellAliasReason(sub, alias);
	const expanded = tokenize(alias, "bash")[0]?.words ?? [];
	const { words, from } = args;
	return gitInvocationReason([...expanded, ...words.slice(from)], 0, mode, {
		aliases,
		seen: new Set([...seen, sub]),
	});
}

/** A `!` alias runs a shell command with the words after it as its arguments,
    which the hook cannot pair with it: its own outward action is named, and any
    other asks as a git setting. */
function shellAliasReason(sub, alias) {
	const reason = analyzeCommand(alias.slice(1), "bash");
	if (isOutward(reason)) return reason;
	return `git setting: inline alias ${sub} runs a shell command`;
}

/** Each expansion copies the rest of its segment, so one decision may expand
    at most MAX_NESTING inline aliases (D5/D13 rev. 3). */
function aliasBudgetProblem() {
	if (++decision.aliasExpansions <= MAX_NESTING) return null;
	return broken(`git alias expansions exceed ${MAX_NESTING} in one command`);
}

/** An alias that expands to itself, or a chain deeper than the nesting bound,
    asks broken with its own reason (degrade-distinguishes-broken). */
function aliasChainProblem(sub, seen) {
	if (seen.has(sub))
		return broken(`git alias ${JSON.stringify(sub)} expands to itself`);
	if (seen.size >= MAX_NESTING)
		return broken(`git alias chain is deeper than ${MAX_NESTING}`);
	return null;
}

/** A `git-<name>` program (`git-lfs`, `/usr/lib/git-core/git-push`) is the
    `git <name>` command; its arguments start at `from` (D4 rev. 2). */
function gitDashReason(name, words, from) {
	const sub = name.slice("git-".length);
	if (!PLAIN_WORD.test(sub)) return null;
	return gitSubcommandReason(sub, words, from);
}

// ---- gh ------------------------------------------------------------------------

// Known-read gh commands: top-level -> read subcommands, or "*" when every
// subcommand reads. Anything absent asks (default-ask, D3).
const GH_READS = {
	pr: ["view", "list", "status", "diff", "checks"],
	issue: ["view", "list", "status"],
	repo: ["view", "list"],
	auth: ["status"],
	run: ["view", "list", "watch"],
	workflow: ["view", "list"],
	release: ["view", "list"],
	gist: ["view", "list"],
	label: ["list"],
	cache: ["list"],
	secret: ["list"],
	variable: ["list", "get"],
	search: "*",
	status: "*",
	help: "*",
	version: "*",
	completion: "*",
};
// gh top-level commands that can write: a computed word directly followed by one
// of these, forming an outward invocation, asks (D5 rev. 1).
const GH_WRITE_CAPABLE = new Set([
	"agent-task",
	"alias",
	"api",
	"attestation",
	"auth",
	"cache",
	"co",
	"codespace",
	"config",
	"extension",
	"gist",
	"gpg-key",
	"issue",
	"label",
	"org",
	"pr",
	"preview",
	"project",
	"release",
	"repo",
	"ruleset",
	"run",
	"secret",
	"ssh-key",
	"variable",
	"workflow",
]);
const GH_REPO_FLAGS = new Set(["-R", "--repo"]);
const GH_API_FIELD_FLAGS = ["--field", "--raw-field", "--input"];
// `-f`/`-F` take their value joined too: `-ftitle=x`, `-Fn=1`.
const isGhFieldFlag = ({ value }) =>
	/^-[fF]/.test(value) || hasLongOption(value, GH_API_FIELD_FLAGS);
const GH_API_OPTIONS_WITH_ARG = new Set([
	"-X",
	"--method",
	"-f",
	"-F",
	"--field",
	"--raw-field",
	"-H",
	"--header",
	"--input",
	"-p",
	"--preview",
	"-q",
	"--jq",
	"-t",
	"--template",
	"--cache",
	"--hostname",
]);

// Options gh reads at the root and group level without a value; `-R`/`--repo`
// take one. Any other option there may take the next word (D3 rev. 2).
const GH_ROOT_OPTIONS = new Set(["--help", "-h", "--version"]);
// Top-level commands with no subcommand level: their own options follow freely.
const GH_LEAF_COMMANDS = new Set([
	"api",
	"search",
	"status",
	"help",
	"version",
	"completion",
	"browse",
]);
const GH_UNKNOWN_OPTION =
	"gh option before the subcommand may take the next word";
const isGhRepoJoined = (v) => v.startsWith("--repo=") || /^-R./.test(v);
const isGhPositional = (word) =>
	!word.value.startsWith("-") || isComputed(word);

/** The next positional word from `start`, past `-R <repo>`, `--help` and
    `--version`: `{ at }`, or `{ unknown }` for any other option. Cached. */
function ghNextPositional(words, start) {
	return memoWalk(words, "gh-positional", start, (k) => {
		if (k >= words.length) return { done: {} };
		const v = words[k].value;
		if (isGhPositional(words[k])) return { done: { at: k } };
		if (GH_REPO_FLAGS.has(v)) return { next: k + 2 };
		if (GH_ROOT_OPTIONS.has(v) || isGhRepoJoined(v)) return { next: k + 1 };
		return { done: { unknown: k } };
	});
}

/** The first two positional words of a gh invocation from `start` (`second`
    only for command groups), or `unknown`: the index of an option gh may read
    as taking the next word, before the subcommand. */
function ghPositionals(words, start) {
	const first = ghNextPositional(words, start);
	if (first.at === undefined) return { unknown: first.unknown };
	if (GH_LEAF_COMMANDS.has(words[first.at].value.toLowerCase()))
		return { first: first.at };
	const second = ghNextPositional(words, first.at + 1);
	return { first: first.at, second: second.at, unknown: second.unknown };
}

function ghWordProblem(word) {
	if (isComputed(word)) return broken("a gh subcommand is computed");
	if (!PLAIN_WORD.test(word.value))
		return broken(
			`gh subcommand ${JSON.stringify(word.value)} is not a plain word`,
		);
	return null;
}

/** HTTP method of `gh api` from `from`: the last explicit -X/--method, else
    POST when fields are sent, else GET. */
function ghApiMethod(words, from) {
	const methods = suffixTable(
		words,
		"gh-method",
		(ws, k, later) => later ?? ghMethodAt(ws, k),
		null,
	);
	if (methods[from] != null) return methods[from].toUpperCase();
	return anyFrom(words, from, "gh-field", isGhFieldFlag) ? "POST" : "GET";
}

function ghMethodAt(words, k) {
	const v = words[k].value;
	if (v === "-X" || v === "--method") return words[k + 1]?.value ?? "";
	if (v.startsWith("--method=")) return v.slice("--method=".length);
	if (v.startsWith("-X")) return v.slice(2).replace(/^=/, "");
	return null;
}

/** `gh api`, words from `from`: every option, value and argument decides, except
    an option-safe endpoint (D5 rev. 1). */
function ghApiReason(words, from) {
	const options = ghApiOptions(words, from);
	if (options.reason) return options.reason;
	const endpoint = words[options.end];
	if (endpoint && !isOptionSafeOrLiteral(endpoint))
		return broken("the gh api endpoint is computed");
	if (anyFrom(words, options.end + 1, "computed", isComputed))
		return broken("a gh api argument is computed");
	if (ghApiMethod(words, from) === "GET") return null;
	return outward(`gh api ${endpoint?.value ?? ""}`.trimEnd());
}

const isOptionSafeOrLiteral = (word) => !isComputed(word) || isOptionSafe(word);

/** The options before the endpoint: `{ end }` (the endpoint's index), or
    `{ reason }` when an option or its value is computed. */
function ghApiOptions(words, from) {
	return memoWalk(words, "gh-api-options", from, (k) => {
		if (k >= words.length || !words[k].value.startsWith("-"))
			return { done: { end: k } };
		const width = GH_API_OPTIONS_WITH_ARG.has(words[k].value) ? 2 : 1;
		if (words.slice(k, k + width).some(isComputed))
			return { done: { reason: broken("a gh api option is computed") } };
		return { next: k + width };
	});
}

function ghIsRead(top, second) {
	// Own properties only: `gh constructor` is not a read (D3).
	if (!Object.hasOwn(GH_READS, top)) return false;
	const reads = GH_READS[top];
	return reads === "*" || second === undefined || reads.includes(second);
}

// `gh auth status` shows the token with `-t` or `--show-token` (alone, joined to
// a value other than false, or in a short-option cluster).

/** Does `gh <top> <second> …` print the GitHub token? `at` is the index of the
    second word. */
function ghPrintsToken(top, second, words, at) {
	if (top !== "auth") return false;
	if (second === "token") return true;
	return (
		second === "status" &&
		anyFrom(words, at + 1, "gh-show-token", ({ value }) =>
			SHOW_TOKEN.test(value),
		)
	);
}

/** The gh invocation whose words start at `start` (just after `gh`). */
function ghInvocationReason(words, start) {
	const { first, second, unknown } = ghPositionals(words, start);
	if (unknown !== undefined)
		return broken(
			`${GH_UNKNOWN_OPTION}: ${JSON.stringify(words[unknown].value)}`,
		);
	if (first === undefined) return null;
	const problem = ghWordProblem(words[first]);
	if (problem) return problem;
	const top = words[first].value;
	if (top.toLowerCase() === "api") return ghApiReason(words, first + 1);
	const sub = words[second];
	if (sub !== undefined && ghWordProblem(sub)) return ghWordProblem(sub);
	return ghCommandReason(top, words, second);
}

/** The reason for gh command `top` with its subcommand at `second`, if any. */
function ghCommandReason(top, words, second) {
	const sub = words[second];
	const lowerSub = sub?.value.toLowerCase();
	if (ghPrintsToken(top.toLowerCase(), lowerSub, words, second))
		return secretRead(`gh auth ${sub.value} prints the GitHub token`);
	if (ghIsRead(top.toLowerCase(), lowerSub)) return null;
	return outward(`gh ${top}${sub ? ` ${sub.value}` : ""}`);
}

/** Would words from `start` form a gh invocation of a write-capable top-level
    command that is outward, or that has an unknown option before its
    subcommand (D3 rev. 2: `sudo $GH pr --title view create …`)? */
function ghWouldWrite(words, start) {
	const { first, unknown } = ghPositionals(words, start);
	if (first === undefined) return false;
	if (!GH_WRITE_CAPABLE.has(words[first].value.toLowerCase())) return false;
	return unknown !== undefined || isOutward(ghInvocationReason(words, start));
}

// ---- GitHub MCP ----------------------------------------------------------------

const MCP_READ_PREFIXES = ["get_", "list_", "search_"];

/** A tool is GitHub MCP when its server segment (between the first and the last
    `__`) contains "github" in any case. Returns the tool's own name, or null. */
function githubMcpTool(toolName) {
	if (!toolName.startsWith("mcp__")) return null;
	const last = toolName.lastIndexOf("__");
	if (last <= 3) return null;
	const server = toolName.slice(5, last);
	return server.toLowerCase().includes("github")
		? toolName.slice(last + 2)
		: null;
}

function classifyMcp(toolName) {
	const tool = githubMcpTool(toolName);
	if (tool === null || MCP_READ_PREFIXES.some((p) => tool.startsWith(p)))
		return null;
	return outward(`GitHub MCP tool ${toolName}`);
}

// ---- analysis --------------------------------------------------------------------
//
// Every analysis returns a reason string or null (no opinion). An outward reason
// outranks a broken one: both ask, the outward one says more.

const OUTWARD_PREFIX = "outward action: ";
const outward = (kind) => (kind ? `${OUTWARD_PREFIX}${kind}` : null);
const broken = (why) => `broken input: ${why}`;
// A command that prints a saved credential puts it in Claude's context.
const secretRead = (what) => `secret read: ${what}`;
const isOutward = (reason) => reason?.startsWith(OUTWARD_PREFIX) ?? false;
const isBroken = (reason) => reason?.startsWith("broken input: ") ?? false;

/** The reason to keep of an earlier and a later one: the first, but a sure one before a
    part the hook cannot read, which may be let go (judgedReason). */
const kept = (first, later) =>
	isBroken(first) && later !== null && !isBroken(later)
		? later
		: (first ?? later);

/** Command-word normalisation: drop path qualifiers and `.exe`, ignore case. */
const commandName = (value) =>
	value
		.split(/[\\/]/)
		.pop()
		.toLowerCase()
		.replace(/\.exe$/, "");

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** Index of the word a shell runs, or -1. PowerShell only runs a computed
    word through the call operator (`& $x`). */
function commandWordIndex({ words, called }, mode) {
	if (mode === "ps") return called ? 0 : -1;
	return words.findIndex((w) => !ASSIGNMENT.test(w.value));
}

// ---- wrappers (D12) ----------------------------------------------------------------

const POSIX_SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);
const POWERSHELLS = new Set(["pwsh", "powershell"]);
const INVOKE_EXPRESSION = new Set(["invoke-expression", "iex"]);
// Shell options whose value is the next word, before or after `-c` (D12 rev. 2).
const POSIX_VALUE_OPTIONS = new Set([
	"-o",
	"+o",
	"-O",
	"+O",
	"--rcfile",
	"--init-file",
]);
const POSIX_LONG_FLAGS = new Set([
	"--login",
	"--noprofile",
	"--norc",
	"--posix",
	"--restricted",
	"--verbose",
	"--noediting",
	"--debugger",
	"--dump-strings",
	"--dump-po-strings",
	"--pretty-print",
]);
const PWSH_OPTIONS_WITH_ARG = new Set([
	"executionpolicy",
	"ep",
	"ex",
	"windowstyle",
	"w",
	"workingdirectory",
	"wd",
	"outputformat",
	"of",
	"o",
	"inputformat",
	"if",
	"configurationname",
	"custompipename",
	"settingsfile",
]);

/** A literal inner command is analysed like any other; a computed one asks.
    `fed`: the wrapper's segment is stdin-fed, so the inner command is too. */
function innerReason(words, mode, fed = false) {
	if (words.length === 0) return broken("wrapper has no command string");
	if (words.some((w) => w.dynamic))
		return broken("wrapped command is computed at run time");
	return analyzeCommand(words.map((w) => w.value).join(" "), mode, fed);
}

const STDIN_FED = "shell reads its commands from stdin";

// Word checks return { reason, covered }: `covered` counts the following words an
// inner analysis already inspected, so the segment scan skips them. Without the
// skip, `eval eval ... x` re-analyses every suffix and the hook can time out.
const verdict = (reason, covered = 0) => ({ reason, covered });
const inner = (words, mode, covered, fed) =>
	verdict(innerReason(words, mode, fed), covered);

// ---- which word a segment runs (D12 rev. 1, rev. 2) ---------------------------------

const SHELL_KEYWORDS = new Set([
	"if",
	"then",
	"else",
	"elif",
	"do",
	"while",
	"until",
	"!",
]);
// Launchers that run their operand, with their option tables (D12 rev. 2).
const LAUNCHERS = {
	sudo: optionSpec({
		flag: "A b E e H i K k l n P S s V v B N --askpass --background --edit --set-home --login --remove-timestamp --reset-timestamp --list --non-interactive --preserve-groups --stdin --shell --version --validate --bell --help --nonewline --no-update",
		value:
			"u g h p C D r t U T R --user --group --host --prompt --close-from --chdir --role --type --other-user --command-timeout --chroot",
		optional: "--preserve-env",
	}),
	doas: optionSpec({ flag: "n s L", value: "u C a" }),
	env: optionSpec({
		flag: "i 0 v --ignore-environment --null --debug --help --version --list-signal-handling",
		value: "u C a --unset --chdir --argv0",
		optional: "--default-signal --ignore-signal --block-signal",
		string: "S --split-string",
	}),
	command: optionSpec({ flag: "p v V" }),
	exec: optionSpec({ flag: "c l", value: "a" }),
	nohup: optionSpec({ flag: "--help --version" }),
	time: optionSpec({
		flag: "p v q a --portability --verbose --quiet --append --help --version",
		value: "f o --format --output",
	}),
	nice: optionSpec({ flag: "--help --version", value: "n --adjustment" }),
	timeout: optionSpec({
		flag: "v --foreground --preserve-status --verbose --help --version",
		value: "s k --signal --kill-after",
	}),
	stdbuf: optionSpec({
		flag: "--help --version",
		value: "i o e --input --output --error",
	}),
	setsid: optionSpec({
		flag: "c f w --ctty --fork --wait --help --version",
	}),
};
// PowerShell `Start-Process` (`start`, `saps`): its `-FilePath` or first
// positional is the command being run.
const PS_LAUNCHERS = new Set(["start-process", "start", "saps"]);
const PS_LAUNCHER_VALUES = [
	"argumentlist",
	"args",
	"workingdirectory",
	"credential",
	"redirectstandardinput",
	"redirectstandardoutput",
	"redirectstandarderror",
	"windowstyle",
	"verb",
	"environment",
];
const LAUNCHER_NUMBER = /^-?\d+(\.\d+)?[smhd]?$/;

/** Past a launcher's options, option values, numbers and assignments: `{ next }`,
    with `unknown` when an option is not in its table. */
function skipLauncherArgs(words, k, spec) {
	for (let step = { next: k }; ; ) {
		if (step.done) return step.done;
		step = launcherStep(words, step.next, spec);
	}
}

/** One launcher word at `k`: `{ next }` to go on, or `{ done }`. */
function launcherStep(words, k, spec) {
	if (k >= words.length) return { done: { next: k } };
	const v = words[k].value;
	if (ASSIGNMENT.test(v) || LAUNCHER_NUMBER.test(v)) return { next: k + 1 };
	if (!isOptionWord(words[k])) return { done: { next: k } };
	const opt = readOption(words, k, spec);
	if (opt.unknown) return { done: { next: k + 1, unknown: k } };
	if (opt.kind === "end") return { done: { next: k + 1 } };
	return { next: k + opt.width };
}

/** Past `Start-Process` parameters: `{ next }` (the command being run). */
function skipPsLauncherArgs(words, k) {
	while (k < words.length && /^-./.test(words[k].value)) {
		const param = words[k].value.slice(1).toLowerCase();
		if (abbreviates(param, "filepath")) return { next: k + 1 };
		const takesValue = PS_LAUNCHER_VALUES.some((n) => abbreviates(param, n));
		k += takesValue ? 2 : 1;
	}
	return { next: k };
}

function launcherSkip(words, k, mode) {
	const name = commandName(words[k]?.value ?? "");
	if (mode === "ps" && PS_LAUNCHERS.has(name))
		return skipPsLauncherArgs(words, k + 1);
	if (Object.hasOwn(LAUNCHERS, name))
		return skipLauncherArgs(words, k + 1, LAUNCHERS[name]);
	return null;
}

/** Where a segment's command word is: `{ index, after }`. `index` is the first
    non-assignment word or a launcher's operand; after an option a launcher does
    not know, any later word counts as run (`after`). Computed once per segment. */
function runPosition(segment, mode) {
	if (segment.run !== undefined) return segment.run;
	const { words } = segment;
	let k = mode === "ps" ? psLeadingEnd(words) : 0;
	let after;
	const launchers = [];
	while (isLeadingWord(words[k])) k++;
	for (let skip = launcherSkip(words, k, mode); skip; ) {
		launchers.push(k);
		after ??= skip.unknown;
		k = skip.next;
		skip = launcherSkip(words, k, mode);
	}
	segment.run = { index: k, after, launchers };
	return segment.run;
}

const isRunWord = (segment, i, mode) => {
	const run = runPosition(segment, mode);
	return i === run.index || (run.after !== undefined && i > run.after);
};

const PS_ASSIGNMENT_OPS = new Set(["=", "+=", "-=", "*=", "/=", "%=", "??="]);

/** PowerShell `$x = …`, `[t]$x = …` and a foreach header's `$f in …` come
    before the command being run (D5 rev. 4): the index after them, else 0. */
function psLeadingEnd(words) {
	const next = words[1]?.value;
	const leads = PS_ASSIGNMENT_OPS.has(next) || next === "in";
	return words[0]?.dynamic && leads ? 2 : 0;
}

/** An assignment or shell keyword before the command word. */
const isLeadingWord = (word) =>
	word !== undefined &&
	(ASSIGNMENT.test(word.value) || SHELL_KEYWORDS.has(word.value));

// Shell reads that never run commands, valid only before a command string or
// operand (`bash -c "git push" --version` still pushes).
const TERMINAL_READS = {
	posix: new Set(["--version", "--help"]),
	pwsh: new Set(["-version", "--version", "-help", "--help", "-?"]),
	powershell: new Set(["-help", "-?", "/?"]),
};
const STDIN_OPERANDS = new Set(["-", "/dev/stdin", "/dev/fd/0"]);

/** A POSIX shell or `source` operand: stdin (`-`, `/dev/stdin`, `<(…)`) asks
    when the shell is run; a file operand is D11 residual risk. */
function posixOperandReason(word, isRun) {
	const readsStdin = STDIN_OPERANDS.has(word.value) || word.processSubstitution;
	return verdict(readsStdin && isRun ? broken(STDIN_FED) : null);
}

// Wrapper checks read the segment's words from `from` (just after the wrapper
// word) in place, without copying them: every shell word in a long segment would
// otherwise copy the rest of it (D13: cost stays linear).

/** A short-option cluster of a POSIX shell (`-x`, `-lc`, `+e`). */
const isShellCluster = (word) =>
	/^[-+][A-Za-z]+$/.test(word.value) && !word.processSubstitution;

/** Where a POSIX shell's options end: `{ terminal }`, `{ unknown }` (an unknown
    long option between `-c` and its string), `{ string }` (index of the `-c`
    string) or `{ operand }`; `stdin` when `-s` was given. */
function readPosixShellOptions(words, from, afterC = false, stdin = false) {
	// The walk's state only turns on, so it is part of the cache key and a
	// change continues as a new walk (D13 rev. 2).
	return memoWalk(words, `posix/${afterC}/${stdin}`, from, (j) =>
		posixShellStep(words, j, afterC, stdin),
	);
}

function posixShellStep(words, j, afterC, stdin) {
	const ended = (at) => ({
		done: afterC ? { string: at } : { operand: at, stdin },
	});
	if (j >= words.length) return ended(j);
	const v = words[j].value;
	if (!afterC && TERMINAL_READS.posix.has(v))
		return { done: { terminal: true } };
	if (POSIX_VALUE_OPTIONS.has(v)) return { next: j + 2 };
	if (v === "--") return ended(j + 1);
	if (isShellCluster(words[j]))
		return posixClusterStep(words, j, afterC, stdin);
	return v.startsWith("--") ? posixLongStep(j, v, afterC) : ended(j);
}

/** A long shell option: an unknown one between `-c` and its string asks. */
function posixLongStep(j, v, afterC) {
	if (afterC && !POSIX_LONG_FLAGS.has(v)) return { done: { unknown: j } };
	return { next: j + 1 };
}

/** `-c` / `-s` inside a short-option cluster turn the walk's state on. */
const clusterTurnsOn = (v, letter) => v[0] === "-" && v.includes(letter);

function posixClusterStep(words, j, afterC, stdin) {
	const v = words[j].value;
	const c = afterC || clusterTurnsOn(v, "c");
	const s = stdin || clusterTurnsOn(v, "s");
	if (c === afterC && s === stdin) return { next: j + 1 };
	return { done: readPosixShellOptions(words, j + 1, c, s) };
}

function posixShellReason(words, from, ctx) {
	const end = readPosixShellOptions(words, from);
	if (end.terminal) return verdict(null);
	if (end.unknown !== undefined)
		return verdict(
			broken(
				`shell option ${JSON.stringify(words[end.unknown].value)} before the -c string`,
			),
		);
	if (end.string !== undefined)
		return inner(
			words.slice(end.string, end.string + 1),
			"bash",
			end.string + 1 - from,
			ctx.fed,
		);
	if (end.stdin) return verdict(ctx.isRun ? broken(STDIN_FED) : null);
	const operand = words[end.operand];
	if (operand) return posixOperandReason(operand, ctx.isRun);
	return verdict(ctx.fed && ctx.isRun ? broken(STDIN_FED) : null);
}

// PowerShell accepts any unambiguous prefix of a parameter name.
const abbreviates = (opt, name) => opt !== "" && name.startsWith(opt);

/** Classifies a pwsh/powershell option word (without its dash). Windows
    `powershell -Version <n>` takes a value and starts a session. */
function powershellOption(opt, name) {
	if (PWSH_OPTIONS_WITH_ARG.has(opt)) return "takes-arg";
	if (name === "powershell" && opt === "version") return "takes-arg";
	if (abbreviates(opt, "command")) return "command";
	if (opt === "ec" || abbreviates(opt, "encodedcommand")) return "encoded";
	if (abbreviates(opt, "file")) return "file";
	return "switch";
}

const PWSH_SCRIPT_FILE = "PowerShell script file cannot be inspected";

// `shell`: { words, from, name, isRun, fed } — the wrapper's words from `from`,
// its normalised name, whether it is the command being run, and stdin.

// A positional argument is a script file for `pwsh` (where it is the command
// being run) and an inline command for Windows `powershell`; a computed one is
// analysed only when `powershell` is run (D12 rev. 2).
function powershellPositional(shell, j) {
	const { words, from, isRun } = shell;
	const covered = words.length - from;
	if (shell.name !== "powershell")
		return verdict(isRun ? broken(PWSH_SCRIPT_FILE) : null, covered);
	const rest = words.slice(j);
	if (!isRun && rest.some(isComputed)) return verdict(null, covered);
	return inner(rest, "ps", covered, shell.fed);
}

function powershellCommand({ words, from, fed }, j) {
	const covered = words.length - from;
	if (words[j + 1]?.value === "-") return verdict(broken(STDIN_FED), covered);
	return inner(words.slice(j + 1), "ps", covered, fed);
}

const PWSH_UNINSPECTABLE = {
	encoded: "PowerShell encoded command cannot be inspected",
	file: PWSH_SCRIPT_FILE,
};
// An option word: dashes or a slash, then letters (or `?`).
const PLAIN_PWSH_OPTION = /^(--|-|\/)[A-Za-z?]+$/;

/** Where pwsh/powershell options end: `{ kind, at }` with kind "terminal",
    "positional", "not-plain", "command", "encoded", "file" or "end". Cached. */
function readPowershellOptions(words, from, name) {
	return memoWalk(words, `pwsh/${name}`, from, (j) => {
		if (j >= words.length) return { done: { kind: "end", at: j } };
		const v = words[j].value;
		if (TERMINAL_READS[name].has(v.toLowerCase()))
			return { done: { kind: "terminal", at: j } };
		if (!/^[-/]/.test(v)) return { done: { kind: "positional", at: j } };
		if (!PLAIN_PWSH_OPTION.test(v))
			return { done: { kind: "not-plain", at: j } };
		const kind = powershellOption(
			v.replace(/^(--|-|\/)/, "").toLowerCase(),
			name,
		);
		if (kind === "takes-arg") return { next: j + 2 };
		if (kind === "switch") return { next: j + 1 };
		return { done: { kind, at: j } };
	});
}

function powershellReason(shell) {
	const { words } = shell;
	const end = readPowershellOptions(words, shell.from, shell.name);
	if (end.kind === "terminal") return verdict(null);
	if (end.kind === "positional") return powershellPositional(shell, end.at);
	if (end.kind === "command") return powershellCommand(shell, end.at);
	if (end.kind === "not-plain")
		return verdict(
			broken(
				`PowerShell option ${JSON.stringify(words[end.at].value)} is not plain`,
			),
		);
	if (Object.hasOwn(PWSH_UNINSPECTABLE, end.kind))
		return verdict(broken(PWSH_UNINSPECTABLE[end.kind]));
	return verdict(shell.fed && shell.isRun ? broken(STDIN_FED) : null);
}

const isCmdRunFlag = (word) => /^\/\/?[ck]$/i.test(word.value);

// cmd's quoting is closest to PowerShell's (backslash is literal); `%VAR%` is computed.
function cmdReason(words, from, ctx) {
	// Index of the first `/c` or `/k` at or after each word, cached per segment.
	const flag = suffixTable(
		words,
		"cmd-flag",
		(ws, k, later) => (isCmdRunFlag(ws[k]) ? k : later),
		-1,
	)[from];
	if (flag === -1)
		return verdict(ctx.fed && ctx.isRun ? broken(STDIN_FED) : null);
	const command = words.slice(flag + 1);
	const covered = words.length - from;
	if (command.some((w) => /%[^%\s]+%/.test(w.value)))
		return verdict(broken("wrapped command is computed at run time"), covered);
	return inner(command, "ps", covered, ctx.fed);
}

const NO_COMMAND_STRING = "wrapper has no command string";

// `eval`, `iex` and `[scriptblock]::Create` with no literal string ask broken,
// piped or not (D12 rev. 2).
function invokeExpressionReason(words, from, piped, ctx) {
	const command = words
		.slice(from)
		.filter((w) => !/^-c(o(m(m(a(n(d)?)?)?)?)?)?$/i.test(w.value));
	if (command.length === 0)
		return verdict(broken(piped ? STDIN_FED : NO_COMMAND_STRING));
	return inner(command, "ps", words.length - from, ctx.fed);
}

function evalReason(words, from, ctx) {
	if (from >= words.length) return verdict(broken(NO_COMMAND_STRING));
	return inner(words.slice(from), "bash", words.length - from, ctx.fed);
}

/** PowerShell `[scriptblock]::Create(<string>)`: a literal string is analysed, a
    computed one asks broken (D12 rev. 2; decides over the argument-expression
    rule). */
function scriptblockReason(word, fed) {
	const segments = word.expression ?? [];
	const only = segments.length === 1 ? segments[0].words : [];
	if (only.length !== 1)
		return broken("scriptblock is built from a computed string");
	return innerReason(only, "ps", fed);
}

// `[scriptblock]::Create(…)`, also followed by member access (`.Invoke()`).
const isScriptblockCreate = (word, mode) =>
	mode === "ps" && /^\[scriptblock\]::create(\.|$)/i.test(word.value);

// Wrappers that run an option's value as a command string (D12 rev. 2).
// `onPositional` says what a positional word is: "skip" (a user or file),
// "second" (sg: the group, then the string), "lock" (flock: the lock, then the
// command words), "rest" (watch: the command words), "first" (trap: the action)
// or "stop" (env: the command; env's other options are a launcher's, so an
// unknown one is not this rule's). `endCommand`: words after `--` are the
// command (runuser, D12 rev. 4).
const STRING_WRAPPERS = {
	su: {
		onPositional: "skip",
		spec: optionSpec({
			flag: "l m p f P h V --login --preserve-environment --pty --fast --help --version",
			value: "s g G w --shell --group --supp-group --whitelist-environment",
			string: "c --command --session-command",
		}),
	},
	runuser: {
		onPositional: "skip",
		endCommand: true,
		spec: optionSpec({
			flag: "l m p f P h V --login --preserve-environment --pty --fast --help --version",
			value:
				"u s g G w --user --shell --group --supp-group --whitelist-environment",
			string: "c --command --session-command",
		}),
	},
	script: {
		onPositional: "skip",
		spec: optionSpec({
			flag: "a e f q r --append --return --flush --quiet --force --help --version",
			value:
				"E I O B T o m --echo --log-in --log-out --log-io --log-timing --logging-format --output-limit",
			optional: "t --timing",
			string: "c --command",
		}),
	},
	flock: {
		onPositional: "lock",
		spec: optionSpec({
			flag: "s x u n o F --shared --exclusive --unlock --nonblock --nb --close --no-fork --verbose --help --version",
			value: "w E --timeout --wait --conflict-exit-code",
			string: "c --command",
		}),
	},
	sg: { onPositional: "second", spec: optionSpec({ string: "c" }) },
	watch: {
		onPositional: "rest",
		spec: optionSpec({
			flag: "b e g c t x p w r --beep --errexit --chgexit --color --no-color --no-title --exec --precise --no-wrap --no-rerun --help --version",
			value: "n q --interval --equexit",
			optional: "d --differences",
		}),
	},
	trap: { onPositional: "first", spec: optionSpec({ flag: "p l" }) },
	env: { onPositional: "stop", unknownOk: true, spec: LAUNCHERS.env },
};

/** Where a string wrapper's options end: `{ string }` (the command-string word,
    or null when it has none), `{ unknown }`, `{ positional }` (the first
    positional that decides; "skip" wrappers walk past theirs), `{ command }`
    (the first word after an `endCommand` wrapper's `--`) or `{}`. Cached. */
function readWrapperOptions(words, from, name) {
	const wrapper = STRING_WRAPPERS[name];
	return memoWalk(words, `wrapper/${name}`, from, (k) => {
		if (k >= words.length) return { done: {} };
		if (!isOptionWord(words[k]))
			return wrapper.onPositional === "skip"
				? { next: k + 1 }
				: { done: { positional: k } };
		const opt = readOption(words, k, wrapper.spec);
		if (opt.unknown) return { done: { unknown: k } };
		if (opt.kind === "end" && wrapper.endCommand)
			return { done: { command: k + 1 } };
		if (opt.kind === "string") return { done: { string: opt.value ?? null } };
		return { next: k + opt.width };
	});
}

/** trap: a literal `-` or empty action resets the signal; a computed one asks. */
const isTrapReset = (word) => !word.dynamic && /^-?$/.test(word.value);

/** What a deciding positional word of a string wrapper runs. */
function wrapperPositional(words, k, wrapper, fed) {
	if (wrapper.onPositional === "stop") return verdict(null);
	if (wrapper.onPositional === "rest" || wrapper.onPositional === "lock")
		return inner(words.slice(k), "bash", words.length, fed);
	if (wrapper.onPositional === "first" && isTrapReset(words[k]))
		return verdict(null);
	return inner([words[k]], "bash", 0, fed);
}

const isEnvSplitString = ({ value }) => /^(-S|--split-string)/.test(value);

/** An option a wrapper does not know, before its string, asks broken. env's
    other options are a launcher's, so for env it asks only when a `-S` /
    `--split-string` string follows (D12 rev. 3). */
function unknownWrapperOptionReason(words, k, name) {
	const unknown = broken(
		`${name} option ${JSON.stringify(words[k].value)} may take the next word`,
	);
	if (!STRING_WRAPPERS[name].unknownOk) return unknown;
	return anyFrom(words, k + 1, "env-split-string", isEnvSplitString)
		? unknown
		: null;
}

function stringWrapperReason(words, from, name, ctx) {
	const wrapper = STRING_WRAPPERS[name];
	let end = readWrapperOptions(words, from, name);
	// sg: the first positional is the group, the second the command string;
	// flock: the first is the lock, the command words follow.
	const twoPositionals = ["second", "lock"].includes(wrapper.onPositional);
	if (twoPositionals && end.positional !== undefined)
		end = readWrapperOptions(words, end.positional + 1, name);
	if (end.unknown !== undefined)
		return verdict(unknownWrapperOptionReason(words, end.unknown, name));
	if (end.string !== undefined)
		return inner(end.string ? [end.string] : [], "bash", 0, ctx.fed);
	if (end.command < words.length)
		return inner(words.slice(end.command), "bash", words.length, ctx.fed);
	if (end.positional === undefined) return verdict(shellFromStdin(name, ctx));
	return wrapperPositional(words, end.positional, wrapper, ctx.fed);
}

// Wrappers that start a shell when given no command string (D12 rev. 3).
const SHELL_STARTING_WRAPPERS = new Set([
	"su",
	"runuser",
	"sg",
	"script",
	"flock",
]);

/** A run, stdin-fed wrapper with no command string starts a shell reading stdin. */
const shellFromStdin = (name, ctx) =>
	SHELL_STARTING_WRAPPERS.has(name) && ctx.isRun && ctx.fed
		? broken(STDIN_FED)
		: null;

// `sudo -s`/`-i` (`--shell`, `--login`) and `doas -s` start a shell.
const ELEVATED_SHELL_OPTION = {
	sudo: /^(-[A-Za-z]*[si]|--shell|--login)$/,
	doas: /^-[A-Za-z]*s$/,
};

/** A stdin-fed `sudo -s|-i` or `doas -s` in the launcher chain, with no command
    after its options, runs a shell reading stdin (D12 rev. 3). */
function elevatedShellReason({ words, from, name, ctx, segment, mode }) {
	if (!ctx.fed) return null;
	if (!runPosition(segment, mode).launchers.includes(from - 1)) return null;
	const end = readOptions(words, from, LAUNCHERS[name]);
	if (end.unknown !== undefined || words[end.next] !== undefined) return null;
	const options = words.slice(from, end.next);
	const startsShell = options.some((w) =>
		ELEVATED_SHELL_OPTION[name].test(w.value),
	);
	return startsShell ? broken(STDIN_FED) : null;
}

// tmux runs strings from these commands, and stores strings that run later in
// the last three (D12 rev. 2).
const TMUX_STRING_COMMANDS = new Set([
	"new-session",
	"new",
	"new-window",
	"neww",
	"split-window",
	"splitw",
	"send-keys",
	"send",
	"run-shell",
	"run",
	"respawn-pane",
	"respawnp",
	"respawn-window",
	"respawnw",
	"if-shell",
	"if",
	"pipe-pane",
	"pipep",
	"display-popup",
	"popup",
	"bind-key",
	"bind",
	"set-hook",
	"command-prompt",
]);
const TMUX_GLOBAL = optionSpec({
	flag: "2 C D l N u U v V",
	value: "f L S T",
	string: "c",
});
const TMUX_RUNS_STRING = "tmux runs a command string";

/** Does any word from `k` on not start with `-`? Cached per segment. */
const nonOptionFrom = (words, k) =>
	suffixTable(
		words,
		"non-option",
		(ws, j, later) => later || !isOptionWord(ws[j]),
		false,
	)[k] ?? false;

/** tmux asks when, after its global options and across `\;` chains, any word is
    a string-running command followed by a non-option word, or tmux is given
    `-c <string>`. */
function tmuxReason(words, from) {
	const globals = readOptions(words, from, TMUX_GLOBAL);
	if (globals.unknown !== undefined)
		return broken(
			`tmux option ${JSON.stringify(words[globals.unknown].value)} may take the next word`,
		);
	if (globals.string !== undefined) return broken(TMUX_RUNS_STRING);
	const runs = suffixTable(
		words,
		"tmux-runs",
		(ws, k, later) =>
			later ||
			(TMUX_STRING_COMMANDS.has(ws[k].value) && nonOptionFrom(ws, k + 1)),
		false,
	);
	return runs[globals.next] ? broken(TMUX_RUNS_STRING) : null;
}

/** `source`/`.` follow the shell stdin-operand rule (D12 rev. 2). */
function sourceReason(words, from, ctx) {
	const operand = words[from];
	return operand ? posixOperandReason(operand, ctx.isRun) : verdict(null);
}

// Wrapper word -> its check, given `w`: { words, from, name, ctx, segment }.
const WRAPPER_CHECKS = new Map([
	...[...POSIX_SHELLS].map((n) => [
		n,
		(w) => posixShellReason(w.words, w.from, w.ctx),
	]),
	...[...POWERSHELLS].map((n) => [
		n,
		(w) =>
			powershellReason({ words: w.words, from: w.from, name: n, ...w.ctx }),
	]),
	["cmd", (w) => cmdReason(w.words, w.from, w.ctx)],
	["eval", (w) => evalReason(w.words, w.from, w.ctx)],
	...[...INVOKE_EXPRESSION].map((n) => [
		n,
		(w) => invokeExpressionReason(w.words, w.from, w.segment.piped, w.ctx),
	]),
	...Object.keys(STRING_WRAPPERS).map((n) => [
		n,
		(w) => stringWrapperReason(w.words, w.from, n, w.ctx),
	]),
	["tmux", (w) => verdict(tmuxReason(w.words, w.from))],
	["sudo", (w) => verdict(elevatedShellReason(w))],
	["doas", (w) => verdict(elevatedShellReason(w))],
	["source", (w) => sourceReason(w.words, w.from, w.ctx)],
	[".", (w) => sourceReason(w.words, w.from, w.ctx)],
]);

function wrapperReason(segment, i, name, mode) {
	const check = WRAPPER_CHECKS.get(name);
	if (check === undefined) return verdict(null);
	const ctx = { fed: isStdinFed(segment), isRun: isRunWord(segment, i, mode) };
	return check({ words: segment.words, from: i + 1, name, ctx, segment, mode });
}

// ---- run-time arguments, aliases and computed words (D5 rev. 1) ---------------------

const SHELLS = new Set([...POSIX_SHELLS, ...POWERSHELLS, "cmd"]);
// odin is a target too: `xargs odin map publish` gets `--apply` at run time.
const RUN_TARGETS = new Set(["git", "gh", "odin", "odin.cmd", ...SHELLS]);
const RUNNERS = new Set(["xargs", "parallel"]);
// Runner option tables (D5 rev. 2): "value" takes the next word unless joined,
// "optional" takes a value only joined (GNU `-e`, `-i`, `-l`, `--eof`, …).
const RUNNER_SPECS = {
	xargs: optionSpec({
		flag: "0 o p r t x --null --interactive --open-tty --no-run-if-empty --show-limits --verbose --exit --help --version",
		value:
			"a d E I L n P s --arg-file --delimiter --max-args --max-procs --process-slot-var --max-chars",
		optional: "e i l --eof --replace --max-lines",
	}),
	parallel: optionSpec({
		flag: "0 k m q r t u v X x --null --keep-order --dry-run --tag --bar --eta --progress --line-buffer --linebuffer --group --ungroup --pipe --quote --verbose --shuf --will-cite --no-notice --xargs --nonall --onall --files --round-robin --help --version",
		value:
			"a C d E I j L N n P S s --jobs --joblog --arg-file --delimiter --max-args --max-replace-args --max-procs --sshlogin --sshloginfile --colsep --results --timeout --delay --retries --halt --block --env --workdir --tmpdir --tagstring --memfree --load --basefile --return --transfer-file --header",
		optional: "e i l --eof --replace --max-lines",
	}),
};
const FIND_ACTIONS = new Set(["-exec", "-execdir", "-ok", "-okdir"]);
const ALIAS_DEFINERS = {
	bash: new Set(["alias"]),
	ps: new Set(["set-alias", "new-alias", "sal", "nal"]),
};

/** The command a runner (xargs, parallel, find -exec) starts. git, gh or a shell
    gets its arguments at run time; a computed command is unknown; a multi-word
    command word is a command string (D5 rev. 2). An outward reason found
    elsewhere still outranks these. */
function runCommandReason(word, runner) {
	if (word === undefined) return null;
	if (isComputed(word)) return broken(`${runner} runs a computed command`);
	if (/\s/.test(word.value)) return analyzeCommand(word.value, "bash");
	const name = commandName(word.value);
	if (!RUN_TARGETS.has(name) && !isGitDashName(name)) return null;
	return broken(`${runner} supplies the arguments of ${name} at run time`);
}

// parallel's argument separators: with no command before them, each argument or
// input line is itself run as a command.
const PARALLEL_SOURCES = new Set([":::", "::::", ":::+", "::::+"]);

function runnerReason(words, from, runner) {
	const end = readOptions(words, from, RUNNER_SPECS[runner]);
	if (end.unknown !== undefined)
		return broken(
			`${runner} option ${JSON.stringify(words[end.unknown].value)} may take the next word`,
		);
	const command = words[end.next];
	const noCommand =
		command === undefined || PARALLEL_SOURCES.has(command.value);
	if (runner === "parallel" && noCommand)
		return broken("parallel runs its input as commands");
	return runCommandReason(command, runner);
}

const GIT_OR_GH = new Set(["git", "gh"]);

/** A `git-<name>` program: `<name>` is a plain word, so a file name such as
    `git-context.mjs` is not one (D4 rev. 2, D5 rev. 4). */
const isGitDashName = (name) =>
	name.startsWith("git-") && PLAIN_WORD.test(name.slice("git-".length));

/** Does `text`, parsed as a command, contain a git or gh word? */
function mentionsGitOrGh(text) {
	try {
		return tokenize(text, "bash").some((s) =>
			s.words.some((w) => GIT_OR_GH.has(commandName(w.value))),
		);
	} catch (err) {
		if (err instanceof Unparseable) return true;
		throw err;
	}
}

/** `alias g=git`, `Set-Alias g git`: a git/gh alias hides the command word. Scans
    up to the next alias definition, so each word is checked once. */
function aliasDefinitionReason(words, from, mode) {
	for (let k = from; k < words.length; k++) {
		if (ALIAS_DEFINERS[mode].has(commandName(words[k].value))) break;
		const problem = aliasWordProblem(words[k], mode);
		if (problem) return problem;
	}
	return null;
}

/** The alias value in a definition word: Bash `name=value`, or a PowerShell
    non-option argument; undefined when the word defines no value. */
function aliasValue(v, mode) {
	if (mode === "bash")
		return v.includes("=") ? v.slice(v.indexOf("=") + 1) : undefined;
	return v.startsWith("-") ? undefined : v;
}

function aliasWordProblem(word, mode) {
	// A computed alias value may name git or gh (D5 rev. 3).
	if (isComputed(word)) return broken("a shell alias value is computed");
	const value = aliasValue(word.value, mode);
	if (value !== undefined && mentionsGitOrGh(value))
		return broken("a shell alias names git or gh");
	return null;
}

/** A computed word directly followed by words that would make an outward git
    invocation, an outward write-capable gh invocation or an outward odin call
    may itself be git, gh or odin (`node "$ODIN_BIN" map publish --apply`). Only
    an outward odin result counts: odin's broken branches would fire on any
    computed word followed by another (`cp "$A" "$B"`). */
function followReason(words, from, mode) {
	const follows = [gitWouldGoOut, ghWouldWrite, odinWouldGoOut].some((check) =>
		check(words, from, mode),
	);
	return follows
		? broken("a computed word is followed by an outward git, gh or odin action")
		: null;
}

/** Would the words at `from` make an outward git invocation? A speculative read:
    they are not a git commit the commit gate must count (D14). */
function gitWouldGoOut(words, from, mode) {
	const { commits, configCall } = decision;
	const asGit = gitInvocationReason(words, from, mode);
	decision.commits = commits;
	decision.configCall = configCall;
	return isOutward(asGit);
}

const odinWouldGoOut = (words, from, mode) =>
	isOutward(odinReason(words, from, mode));

/** A `[scriptblock]::Create(…)` or computed word's reason, or undefined. A
    computed word's name is not known, even when its decoded part reads as `git`
    (`$'\u'git push`, D5 rev. 2). */
function specialWordReason(segment, i, mode) {
	const word = segment.words[i];
	if (isScriptblockCreate(word, mode))
		return scriptblockReason(word, isStdinFed(segment));
	if (isComputed(word)) return followReason(segment.words, i + 1, mode);
	return undefined;
}

// The odin CLI, by its file name: `odin`, `bin/odin`, `node .../bin/odin`, `odin.cmd`.
const ODIN_NAMES = new Set(["odin", "odin.cmd"]);

// The odin calls that send content off the machine, by their command words: the
// flag that makes them write (none: the call is outward whatever its arguments),
// and the outward kind they ask as.
const ODIN_WRITES = [
	{
		command: ["map", "publish"],
		flag: /^--apply(=|$)/,
		kind: "odin map publish --apply",
	},
	{ command: ["evidence"], flag: /^--post(=|$)/, kind: "odin evidence --post" },
	{ command: ["cross", "run"], flag: null, kind: "odin cross run" },
];

/** `odin map publish ... --apply` writes issues to GitHub (W3c S4c), `odin
    evidence ... --post` upserts a PR comment (W3 F1 Q28) and `odin cross run`
    sends a packet, a patch and a read-only worktree to an outside model (W3 F6
    B3): outward. Every other odin call, a dry run included, gets no opinion from
    this rule. Computed command words (the first two words) may name any of them:
    broken, whatever else is visible. A computed argument may hide a write flag:
    broken. */
function odinReason(rawWords, rawFrom, mode) {
	const { words, from } = psArgumentListWords(rawWords, rawFrom, mode);
	if (odinCommandWords(words, from).some(isComputed))
		return broken("odin runs a computed subcommand");
	const write = ODIN_WRITES.find(({ command }) =>
		command.every((value, k) => words[from + k]?.value === value),
	);
	if (write === undefined) return null;
	return odinWriteReason(write, words.slice(from + write.command.length));
}

// The first command words of the outward calls that take a second one (`map`
// in `odin map publish`, `cross` in `odin cross run`).
const ODIN_TWO_WORD = new Set(
	ODIN_WRITES.filter(({ command }) => command.length > 1).map(
		({ command }) => command[0],
	),
);

/** The words that name odin's command: the first, and the second only after a
    first word that starts a two-word outward call. A later word is an
    argument (`odin accept $F/s1.md`), judged by odinWriteReason. */
function odinCommandWords(words, from) {
	const first = words[from];
	if (first === undefined) return [];
	const named = !isComputed(first) && ODIN_TWO_WORD.has(first.value);
	return words.slice(from, from + (named ? 2 : 1));
}

/** One ODIN_WRITES entry's reason given the words after its command words. */
function odinWriteReason(write, rest) {
	const writes =
		write.flag === null || rest.some((w) => write.flag.test(w.value));
	if (writes) return outward(write.kind);
	return rest.some(isComputed)
		? broken(`odin ${write.command.join(" ")} has a computed argument`)
		: null;
}

/** PowerShell `Start-Process odin -ArgumentList <list>`: the parameter name is
    skipped, as for git (PS_ARGUMENT_LIST), and a literal list is read as odin's
    words. PowerShell joins a comma list with spaces and odin splits the string
    at spaces, so the value splits at both (`'map publish x --apply'`,
    `'evidence','--post'`). A computed list stays one word, so it reads as a
    computed subcommand. Returns `{ words, from }` to read odin's words from. */
function psArgumentListWords(words, from, mode) {
	if (!isArgumentListAt(words, from, mode)) return { words, from };
	const list = words[from + 1];
	if (isComputed(list)) return { words, from: from + 1 };
	const split = list.value
		.split(/[\s,]+/)
		.filter(Boolean)
		.map((value) => ({ ...list, value }));
	return { words: [...split, ...words.slice(from + 2)], from: 0 };
}

/** A PowerShell `-ArgumentList` word at `from` with a value after it. */
const isArgumentListAt = (words, from, mode) =>
	mode === "ps" &&
	words[from + 1] !== undefined &&
	PS_ARGUMENT_LIST.test(words[from].value);

/** A secret-read reason when the command `name` at `i` prints a credential. */
function credentialPrinterReason(name, words, i) {
	const args = words.slice(i + 1).map((w) => w.value.toLowerCase());
	return printsCredential(name, args)
		? secretRead(`${name} prints a saved credential`)
		: null;
}

/** The check for a git, gh, odin, runner or alias-defining word, or undefined. */
function commandCheck(name, mode) {
	if (name === "git")
		return (words, i) => gitInvocationReason(words, i + 1, mode);
	if (isGitDashName(name))
		return (words, i) => gitDashReason(name, words, i + 1);
	if (name === "gh") return (words, i) => ghInvocationReason(words, i + 1);
	if (ODIN_NAMES.has(name)) return (words, i) => odinReason(words, i + 1, mode);
	if (RUNNERS.has(name)) return (words, i) => runnerReason(words, i + 1, name);
	if (ALIAS_DEFINERS[mode].has(name))
		return (words, i) => aliasDefinitionReason(words, i + 1, mode);
	return credentialCheck(name, mode);
}

/** The check for a command that prints a saved credential, or undefined. */
function credentialCheck(name, mode) {
	if (mode === "ps" && name === "get-storedcredential")
		return () => secretRead("Get-StoredCredential reads a saved credential");
	if (isCredentialPrinter(name))
		return (words, i) => credentialPrinterReason(name, words, i);
	return undefined;
}

function wordReason(segment, i, mode, seen) {
	const { words } = segment;
	const special = specialWordReason(segment, i, mode);
	if (special !== undefined) return verdict(special);
	const name = commandName(words[i].value);
	const check = commandCheck(name, mode);
	if (check) return verdict(check(words, i));
	if (name === "find") seen.find = true;
	if (seen.find && FIND_ACTIONS.has(words[i].value))
		return verdict(runCommandReason(words[i + 1], "find"));
	return wrapperReason(segment, i, name, mode);
}

/** PowerShell `Start-Process` running git, gh or odin reads its arguments from
    `-ArgumentList`; anywhere but straight after the command word, the hook cannot
    pair them with it, so it asks broken (D5 rev. 3, W3 F6 B2). */
function psLaunchedGitReason(segment, mode) {
	if (mode !== "ps") return null;
	const { words } = segment;
	if (!PS_LAUNCHERS.has(commandName(words[0]?.value ?? ""))) return null;
	const run = runPosition(segment, mode).index;
	const name = commandName(words[run]?.value ?? "");
	if (!isGitOrGhName(name) && !ODIN_NAMES.has(name)) return null;
	const argList = words.findIndex((w) => PS_ARGUMENT_LIST.test(w.value));
	if (argList === -1 || argList === run + 1) return null;
	return broken(`Start-Process passes -ArgumentList apart from ${name}`);
}

/** Position-independent: any `git`/`gh`/wrapper word in a segment is checked (D5). */
function segmentReason(segment, mode) {
	if (segment.broken) return segment.broken;
	const seen = { find: false };
	// Word spans a wrapper analysed as its command: the safety net already ran
	// on them inside (D5 rev. 4).
	const analysed = [];
	let firstBroken = psLaunchedGitReason(segment, mode);
	for (let i = 0; i < segment.words.length; i++) {
		const { reason, covered } = wordReason(segment, i, mode, seen);
		if (isOutward(reason)) return reason;
		firstBroken = kept(firstBroken, reason);
		if (covered > 0) analysed.push([i + 1, i + covered]);
		i += covered;
	}
	const cmd = computedCommandWord(segment, mode);
	if (cmd)
		firstBroken ??= broken(
			`command word ${JSON.stringify(cmd.value)} is computed at run time`,
		);
	return firstBroken ?? unplacedGitWordReason(segment, mode, analysed);
}

/** The computed word a segment runs, if any: its command word, or the D12 run
    position past keywords and launchers (D5 rev. 4). PowerShell runs a computed
    word there only through a launcher. */
function computedCommandWord(segment, mode) {
	const { words } = segment;
	const isUnknown = (word) => word?.dynamic && !isScriptPath(word, mode);
	const cmd = words[commandWordIndex(segment, mode)];
	if (isUnknown(cmd)) return cmd;
	const run = runPosition(segment, mode);
	if (mode === "ps" && run.launchers.length === 0) return undefined;
	const word = words[run.index];
	return isUnknown(word) ? word : undefined;
}

// Windows runs these extensions without naming them (`git.cmd` is git).
const WINDOWS_EXECUTABLE = /\.(cmd|bat|com)$/;

/** A computed word that can only name one script file, which runs as accepted
    residual risk (D11): `"$SP/step.sh"`. Its expansions are quoted and yield one
    word, a literal path separator follows the last one so the file name is
    fixed, and that name is nothing the hook checks or treats as a launcher. */
function isScriptPath(word, mode) {
	if (word.splits) return false;
	if (BRACE_EXPANSION.test(word.raw) || GLOB.test(word.raw)) return false;
	const tail = word.value.slice(word.tailStart);
	const sep = Math.max(tail.lastIndexOf("/"), tail.lastIndexOf("\\"));
	if (sep === -1 || sep === tail.length - 1) return false;
	return !isCheckedName(
		commandName(tail).replace(WINDOWS_EXECUTABLE, ""),
		mode,
	);
}

/** A command name the hook analyses, runs through, or runs its operand. */
const isCheckedName = (name, mode) =>
	commandCheck(name, mode) !== undefined ||
	WRAPPER_CHECKS.has(name) ||
	Object.hasOwn(LAUNCHERS, name) ||
	PS_LAUNCHERS.has(name) ||
	RUN_TARGETS.has(name) ||
	name === "find";

// Commands that never execute their arguments: a git or gh word is safe as
// their operand (D5 rev. 3 safety net).
const SAFE_OPERAND_COMMANDS = new Set([
	"which",
	"type",
	"where",
	"whereis",
	"whatis",
	"apropos",
	"man",
	"help",
	"info",
	"command",
	"get-command",
	"gcm",
	"get-help",
	"rg",
	"grep",
	"egrep",
	"fgrep",
	"ag",
	"ack",
	"findstr",
	"select-string",
	"sls",
	"echo",
	"printf",
	"write-host",
	"write-output",
	"ls",
	"dir",
	"cat",
	"cd",
	"head",
	"tail",
	"less",
	"more",
	"wc",
]);

const isGitOrGhName = (name) => GIT_OR_GH.has(name) || isGitDashName(name);

/** Safety net (D5 rev. 3, rev. 4): in a segment the hook otherwise gives no
    opinion on, a git or gh word must be the command being run (exactly the run
    position), an argument after a git/gh command being run, an operand of a
    command that never runs its arguments, or inside a span a wrapper already
    analysed as a command. Anywhere else, what runs it is unknown: broken. */
function unplacedGitWordReason(segment, mode, analysed) {
	const { words } = segment;
	const run = runPosition(segment, mode);
	if (SAFE_OPERAND_COMMANDS.has(commandName(words[run.index]?.value ?? "")))
		return null;
	const inside = analysedWords(words.length, analysed);
	const script = interpreterScriptIndex(words, run.index);
	const i = words.findIndex(
		(w, k) => !inside[k] && k <= script && isLiteralGitOrGh(w),
	);
	// At the run position, every later word is this git/gh command's argument.
	if (i === -1 || i === run.index) return null;
	return broken(
		`${JSON.stringify(words[i].value)} sits where the hook cannot tell what runs it`,
	);
}

// Interpreters that run a script file, and their options that run inline code
// instead (odin#26). A short option cluster naming any inline letter counts.
const INTERPRETERS = new Set([
	"node",
	"python",
	"python3",
	"py",
	"deno",
	"bun",
	"tsx",
]);
const INLINE_CODE_OPTIONS = new Set([
	"-e",
	"--eval",
	"-p",
	"--print",
	"-c",
	"-r",
	"--require",
	"--import",
	"--loader",
	"-m",
]);
const INLINE_CODE_LETTERS = /^-[A-Za-z]*[epcrm]/;

/** The index of the literal script file an interpreter at `run` runs: the words
    after it are that script's arguments (odin#26). Infinity when the run word is
    no interpreter, inline code comes first, or the script word is computed. */
function interpreterScriptIndex(words, run) {
	if (!INTERPRETERS.has(commandName(words[run]?.value ?? ""))) return Infinity;
	for (let k = run + 1; k < words.length; k++) {
		const word = words[k];
		if (isComputed(word) || isInlineCodeOption(word.value)) return Infinity;
		if (!isOptionWord(word)) return k;
	}
	return Infinity;
}

const isInlineCodeOption = (value) =>
	INLINE_CODE_OPTIONS.has(value.split("=")[0]) ||
	(!value.startsWith("--") && INLINE_CODE_LETTERS.test(value));

const isLiteralGitOrGh = (word) =>
	isGitOrGhName(commandName(word.value)) && !isComputed(word);

/** Marks the words inside the analysed spans. The spans are disjoint (the
    segment scan skips covered words), so marking stays linear. */
function analysedWords(length, analysed) {
	const inside = new Uint8Array(length);
	for (const [from, to] of analysed)
		inside.fill(1, from, Math.min(to + 1, length));
	return inside;
}

// Wrapper and alias re-parsing depth; bounds work on inputs like `eval eval ... x`.
let analysisDepth = 0;

/** `fed`: the command runs inside a stdin-fed wrapper, so every segment of it
    is stdin-fed too (D12 rev. 2). */
function analyzeCommand(command, mode, fed = false) {
	if (analysisDepth >= MAX_NESTING) return broken("wrappers nested too deeply");
	analysisDepth++;
	try {
		const segments = tokenize(command, mode);
		if (fed) for (const segment of segments) segment.inheritedFed = true;
		return analyzeSegments(segments, mode);
	} catch (err) {
		if (err instanceof Unparseable) return broken(err.message);
		throw err;
	} finally {
		analysisDepth--;
	}
}

/** Each segment's writes are noted where it runs (`decision.place`, followed
    through literal directory changes); a wrapper string starts where its
    wrapper's command starts (round 3 T1: `env -C dir bash -c …` starts in an
    unknown place), and its own changes do not leak out (W4 fix 1 C). */
function analyzeSegments(segments, mode) {
	const outer = decision.place;
	try {
		let firstOutward = null;
		let firstBroken = null;
		for (const segment of segments) {
			let reason = null;
			try {
				reason = placedReason(segment, mode);
			} catch (err) {
				// A later part that cannot be read takes no outward reason back.
				if (firstOutward === null) throw err;
			}
			if (isOutward(reason)) firstOutward ??= reason;
			else firstBroken = kept(firstBroken, reason);
		}
		return firstOutward ?? firstBroken ?? runtimeConfigReason(segments, mode);
	} finally {
		decision.place = outer;
	}
}

/** The reason of `segment` where it runs, noting its writes and an outward action, and
    moving `decision.place` past it. */
function placedReason(segment, mode) {
	const launched = launchedPlace(segment, mode, decision.place);
	noteGitFolderWrites(segment, mode, decision.place, launched);
	const after = placeAfter(segment, mode, decision.place);
	decision.place = launched;
	const noted = decision.outward.length;
	const reason = segmentReason(segment, mode);
	decision.place = after;
	// A wrapper's string noted its own.
	if (isOutward(reason) && decision.outward.length === noted)
		noteOutward(reason, segment.words, mode, launched);
	return reason;
}

/** Notes an outward action with the folder it acts in: `place`, moved by its `git -C`. */
function noteOutward(reason, words, mode, place) {
	const git = words.findIndex((w) => commandName(w.value) === "git");
	const at = git === -1 ? place : gitWordPlace(words, git, mode, place);
	decision.outward.push({ reason, dir: at.dir });
}

// ---- writes into a git folder (W4 fix 1 C) ---------------------------------------

/** What a segment may write to, each as `{ word, value, keepsOdin, firm }`:
    its output redirections (firm, whatever the command), and the arguments of
    the command at its run position that is not a known reader (round 2 R2,
    _shell-writes.mjs). */
function writeTargetsOf(segment, mode) {
	const targets = segment.outputs.map((word) => ({
		word,
		value: word.value,
		keepsOdin: true,
		firm: true,
	}));
	const { words } = segment;
	// A method's own arguments run no command, but a .NET file call among
	// them still writes its paths.
	if (segment.methodArguments)
		return [...targets, ...netFileTargetsIn(words, isComputed)];
	const { index, after } = runPosition(segment, mode);
	if (words[index] === undefined) return targets;
	if (isUncalledExpression(segment, words[index], mode)) return targets;
	return [
		...targets,
		...commandStarts(words, index, after).flatMap((at) =>
			argumentTargets(words, at, { mode, isComputed }),
		),
	];
}

/** Where the command may start: at `index`, and, after an unknown launcher
    option (`after`) that may have taken the next word, one word later
    (round 3 T6). */
const commandStarts = (words, index, after) =>
	(after === undefined ? [index] : [index, index + 1]).filter(
		(at) => words[at] !== undefined,
	);

/** A PowerShell segment led by a `$` expression without `&` (`$_.FullName
    -notlike '*\.git\*'`) runs no command: its words are values (round 3 T7). */
const isUncalledExpression = (segment, word, mode) =>
	mode === "ps" &&
	!segment.called &&
	word.dynamic &&
	word.firstLiteral === false;

/** Why a writer's operands are only known at run time: a command that is not
    a known reader, run by xargs, parallel or find -exec/-execdir/-ok/-okdir
    (round 2 R2), or null. A computed command there is runCommandReason's. */
function runtimeOperandsProblem(segment, mode) {
	const { words } = segment;
	const at = runPosition(segment, mode).index;
	const runner = commandName(words[at]?.value ?? "");
	const run = runCommandIndexes(words, at, runner).find((k) =>
		isRuntimeWriter(words, k),
	);
	if (run === undefined) return null;
	return `${runner} supplies the operands of ${commandBase(words[run].value)} at run time`;
}

/** The indexes of the commands a runner at `at` starts. */
function runCommandIndexes(words, at, runner) {
	if (RUNNERS.has(runner))
		return [readOptions(words, at + 1, RUNNER_SPECS[runner]).next];
	if (runner !== "find") return [];
	const starts = [];
	for (let k = at + 1; k < words.length; k++)
		if (FIND_ACTIONS.has(words[k].value)) starts.push(k + 1);
	return starts;
}

const isRuntimeWriter = (words, k) => {
	const word = words[k];
	if (word === undefined || isComputed(word)) return false;
	if (PARALLEL_SOURCES.has(word.value)) return false;
	return !isKnownReader(commandBase(word.value), words, k);
};

/** Notes where a segment writes (_git-folder.mjs); a process substitution or
    PowerShell `$null` is no file. */
function noteGitFolderWrites(segment, mode, place, launched) {
	const outputs = new Set(segment.outputs);
	for (const target of writeTargetsOf(segment, mode)) {
		const { word } = target;
		if (word.processSubstitution || isPsNull(word, mode)) continue;
		// The shell opens a redirection where it is; the command's own
		// arguments are read where the command starts.
		const at = outputs.has(word) ? place : launched;
		const inTemp = startsInFolderOf(word, decision.tempNames);
		const noted = { ...noteableTarget(target), inTemp };
		for (const one of eachPlace(at))
			noteWrite(decision.gitWrites, noted, one, resolveDir);
	}
	const runtime = runtimeOperandsProblem(segment, mode);
	if (runtime !== null) noteUnknownWrite(decision.gitWrites, runtime);
}

/** A write target as noteWrite takes it (_git-folder.mjs); a piece of a
    PowerShell comma list knows its own `computed` (round 3 T3). */
function noteableTarget(target) {
	const { word, value, keepsOdin, firm, computed, reach, guess } = target;
	const tail = gitFolderTail(word);
	const spelled =
		(computed ?? isComputed(word)) && value === word.value
			? spelledVariableWord(word)
			: null;
	const shown =
		tail === undefined ? (spelled ?? value) : `${GIT_FOLDER_SHOWN}${tail}`;
	return {
		value: shown,
		computed: spelled === null ? (computed ?? isComputed(word)) : false,
		keepsOdin,
		firm,
		reach,
		guess,
		gitFolderTail: tail,
		literalGlobs: shown === word.value && globsAllQuoted(word),
	};
}

const GLOB_CHARACTER = /[*?[{]/g;

/** Does the word hold glob characters, every one of them quoted (a sed script)?
    A quoted glob character matches only itself. */
function globsAllQuoted({ value, raw }) {
	const at = [...value.matchAll(GLOB_CHARACTER)].map((m) => m.index);
	return at.length > 0 && at.every((i) => raw?.[i] === "\0");
}

// `git rev-parse` options that print a git folder (round 3 T2).
const GIT_FOLDER_QUERY =
	/^--(git-dir|git-common-dir|absolute-git-dir|git-path)(=|$)/;
const GIT_FOLDER_SHOWN = "$(git rev-parse --git-dir)";

/** Does a substitution's segment print a git folder? */
const printsGitFolder = ({ words }) =>
	commandName(words[0]?.value ?? "") === "git" &&
	words.some((w) => w.value === "rev-parse") &&
	words.some((w) => GIT_FOLDER_QUERY.test(w.value));

/** The text after a word's only substitution when that prints a git folder
    (`"$(git rev-parse --git-dir)/config"` gives `/config`), else undefined. A
    literal `--git-path <p>` prints `<p>` below the folder, so it leads the tail
    (`"$(git rev-parse --git-path odin/card.md)"` gives `/odin/card.md`). */
function gitFolderTail(word) {
	if (word.dynamicParts !== 1 || !word.expression?.some(printsGitFolder))
		return undefined;
	return `${gitPathOf(word)}${word.value.slice(word.tailStart ?? 0)}`;
}

// The whole of a substitution that prints one git folder and nothing else.
const PLAIN_FOLDER_QUERY =
	/^git rev-parse (--git-dir|--git-common-dir|--absolute-git-dir)$/;
const PLAIN_PATH_QUERY = /^git rev-parse --git-path[= ]([A-Za-z0-9_./-]+)$/;

/** The text of a word's substitution when it is one plain command, else null. */
function plainQuery(word) {
	const expression = word.expression ?? [];
	if (expression.length !== 1) return null;
	const { words } = expression[0];
	return words.some(isComputed) ? null : words.map((w) => w.value).join(" ");
}

/** `/<p>` for a substitution that is only `git rev-parse --git-path <p>` with a
    plain literal `<p>`, which prints `<p>` below the folder; else "". */
function gitPathOf(word) {
	const path = PLAIN_PATH_QUERY.exec(plainQuery(word) ?? "")?.[1];
	return path === undefined ? "" : `/${path}`;
}

/** The tail below a git folder of a directory word that is only a plain
    git-folder query and literal text (`"$(git rev-parse --git-dir)/odin/x"`),
    else undefined. */
function plainGitFolderTail(word) {
	const query = plainQuery(word) ?? "";
	const plain = PLAIN_FOLDER_QUERY.test(query) || PLAIN_PATH_QUERY.test(query);
	return plain ? gitFolderTail(word) : undefined;
}

// Launcher options that start the command in another directory (round 2 R4):
// env -C/--chdir, sudo -D/--chdir, Start-Process -WorkingDirectory (any
// abbreviation from `-wo`, so -Wait and -WindowStyle are not it, round 3 T1).
// A short cluster holding the letter counts, failing closed.
const LAUNCHER_DIRECTORY = {
	env: /^(-[A-Za-z0-9]*C|--chdir)/,
	sudo: /^(-[A-Za-z]*D|--chdir)/,
	"start-process": /^-wo/i,
	start: /^-wo/i,
	saps: /^-wo/i,
};

/** Where the command of `segment` starts: `place`, unless a launcher moves it
    somewhere the walk does not follow, or has an option the hook does not
    know, which may be an abbreviated directory option (round 3 T6). */
function launchedPlace(segment, mode, place) {
	const { words } = segment;
	const { index, launchers, after } = runPosition(segment, mode);
	if (after !== undefined)
		return {
			problem: `${words[after].value} is a launcher option the hook does not know`,
		};
	const ends = [...launchers.slice(1), index];
	const mover = launchers.find((k, n) => {
		const option = LAUNCHER_DIRECTORY[commandName(words[k].value)];
		return (
			option && words.slice(k + 1, ends[n]).some((w) => option.test(w.value))
		);
	});
	if (mover === undefined) return place;
	return {
		problem: `${words[mover].value} starts the command in another directory`,
	};
}

/** The reason for a git-folder write verdict (_git-folder.mjs), or null. */
function gitWriteReason(verdict) {
	if (verdict === null) return null;
	if (verdict.broken !== undefined) return broken(verdict.broken);
	if (verdict.what !== undefined)
		return `protected write: ${verdict.path} is in ${verdict.what}`;
	return `write into .git: ${verdict.path} is inside a git folder`;
}

// Env-supplied git configuration (it can define aliases or includes) and
// GIT_EXEC_PATH (where git finds its commands); other GIT_CONFIG_* such as
// GIT_CONFIG_NOSYSTEM do not count.
const CONFIG_VARIABLE =
	"(GIT_CONFIG_(COUNT|KEY_\\d+|VALUE_\\d+|PARAMETERS|GLOBAL|SYSTEM)|GIT_EXEC_PATH)";
const CONFIG_ASSIGNMENT = new RegExp(`^${CONFIG_VARIABLE}=`);
const CONFIG_ENV_VARIABLE = new RegExp(`^env:${CONFIG_VARIABLE}$`, "i");
const CONFIG_NAME = new RegExp(`^${CONFIG_VARIABLE}$`, "i");
// `git config` keys that define aliases or include other configuration; git
// matches section names case-insensitively (D5 rev. 2).
const CONFIG_KEY = /^(alias\.|include\.path|includeif\.)/i;

/** PowerShell `[Environment]::SetEnvironmentVariable('GIT_CONFIG_…', …)`. */
function setsEnvironmentVariable(word, names = CONFIG_NAME) {
	if (!/::setenvironmentvariable$/i.test(word.value)) return false;
	const first = word.expression?.[0]?.words[0]?.value ?? "";
	return names.test(first.split(",")[0]);
}

// Bash assignments and `export`; PowerShell `$env:`/`${env:}`, `Set-Item` or
// `New-Item` on `env:…`, and `SetEnvironmentVariable`.
const setsGitConfig = (word) =>
	CONFIG_ASSIGNMENT.test(word.value) ||
	CONFIG_ENV_VARIABLE.test(word.value) ||
	(word.vars ?? []).some((v) => CONFIG_ENV_VARIABLE.test(v)) ||
	setsEnvironmentVariable(word);

/** Does the git word at `i` run `git config` naming an alias/include key? */
function writesGitConfigKey(words, i, mode) {
	const read = readGitOptions(words, i + 1, mode);
	if (read.reason || words[read.sub]?.value.toLowerCase() !== "config")
		return false;
	return anyFrom(words, read.sub + 1, "config-key", (w) =>
		CONFIG_KEY.test(w.value),
	);
}

/** Git configuration supplied at run time anywhere in a command that also
    contains a git word; a `git config` alias/include write needs another git
    word to act on. */
function runtimeConfigReason(segments, mode) {
	// Counted per decision: a wrapper string's git word and the configuration
	// set around the wrapper belong to one command (D5 rev. 3).
	for (const { words } of segments)
		words.forEach((word, i) => {
			decision.configSet ||= setsGitConfig(word);
			if (commandName(word.value) !== "git") return;
			decision.gitWords++;
			decision.configWrite ||= writesGitConfigKey(words, i, mode);
		});
	const { configSet, configWrite, gitWords } = decision;
	const supplied = (configSet && gitWords > 0) || (configWrite && gitWords > 1);
	return supplied ? broken(RUNTIME_CONFIG) : null;
}

const SHELL_MODES = { Bash: "bash", PowerShell: "ps" };
const MAX_COMMAND_LENGTH = 64 * 1024;
// File-writing tools and the input naming the file they write (W4 fix 1 D).
const FILE_TOOLS = {
	Edit: "file_path",
	Write: "file_path",
	MultiEdit: "file_path",
	NotebookEdit: "notebook_path",
};

/** W4 fix 1 D: a file tool writing into a git folder asks, by C's rule
    (_git-folder.mjs); a missing path asks broken. */
function fileWriteReason(toolInput, key, cwd) {
	const path = toolInput?.[key];
	if (typeof path !== "string" || path === "")
		return broken(`tool_input.${key} is missing`);
	return gitWriteReason(fileWriteVerdict(path, cwd, resolveDir));
}

const isPlainObject = (v) =>
	v !== null && typeof v === "object" && !Array.isArray(v);

function decide(input) {
	if (!isPlainObject(input)) return broken("hook event is not a JSON object");
	const toolName = input.tool_name;
	if (typeof toolName !== "string") return broken("tool_name is missing");
	if (toolName.startsWith("mcp__")) return classifyMcp(toolName);
	if (Object.hasOwn(FILE_TOOLS, toolName))
		return fileWriteReason(input.tool_input, FILE_TOOLS[toolName], input.cwd);
	// Own properties only: an inherited `constructor` is not a shell (D3).
	if (!Object.hasOwn(SHELL_MODES, toolName)) return null;
	const mode = SHELL_MODES[toolName];
	const command = input.tool_input?.command;
	const reason = shellCommandReason(command, mode, input.cwd);
	const setting = decision.unsafeSetting;
	return (
		reason ??
		creationGateReason(command, mode, input.cwd) ??
		commitGateReason(command, mode, input.cwd) ??
		settingReason(setting)
	);
}

/** A `-c` setting outside the safe set asks once nothing else does. */
const settingReason = (key) =>
	key === undefined
		? null
		: `git setting: ${key} is outside the safe settings, and a git setting can make git run a command or load a file`;

/** State shared by every analysis of one hook decision, including literal
    wrapper strings analysed in nested calls (D5 rev. 3). */
const newDecision = () => ({
	commits: 0,
	creations: 0,
	aliasExpansions: 0,
	gitWords: 0,
	configSet: false,
	configWrite: false,
	// A git config call that can write ("write") or has a computed argument.
	configCall: null,
	// The first `-c` key outside the safe git settings.
	unsafeSetting: undefined,
	// Every outward action met, `{ reason, dir }` (noteOutward).
	outward: [],
	// May a `cd` into a git folder be followed below it (followsGitTail)?
	followsGitTail: false,
	// Where the segment being analysed runs, and its writes into a git folder.
	place: { problem: "the event has no cwd" },
	gitWrites: newGitWrites(),
	// The temp folder variables the Bash command leaves untouched: a write target
	// led by one is in a temp folder (startsInFolderOf).
	tempNames: new Set(),
});
let decision = newDecision();

function shellCommandReason(command, mode, cwd) {
	decision = newDecision();
	if (typeof command !== "string")
		return broken("tool_input.command is missing");
	if (command.length > MAX_COMMAND_LENGTH) return tooLongReason(command);
	if (SKILL_CONTEXT_CALL.test(command)) return null;
	const resolved = resolvedCommand(command, mode);
	const reason = judgedReason(command, resolved, mode, cwd);
	if (reason !== COMPUTED_TARGET) return reason;
	// The only doubt is a computed write target. A variable set in an `&&`
	// chain, or by a loop over literal words, may hold one of a few values:
	// judge every reading, and ask if any one asks.
	const readings = readingsOf(command, mode);
	if (readings === null || readings.every((r) => r === resolved)) return reason;
	for (const reading of readings) {
		const why = judgedReason(command, reading, mode, cwd);
		if (why !== null) return why;
	}
	return null;
}

/** A command too long to analyse is unread: it asks by what its text names. */
const tooLongReason = (command) =>
	namesProtectedPlace(command, []) || namesOutwardAction(command, [])
		? broken(`command longer than ${MAX_COMMAND_LENGTH} characters`)
		: null;

const COMPUTED_TARGET = broken("a write target is computed");

/** followsGitTail of a command; false when it cannot be tokenized. */
function followsGitTailOf(command, mode) {
	try {
		return followsGitTail(tokenize(command, mode));
	} catch (err) {
		if (err instanceof Unparseable) return false;
		throw err;
	}
}

/** The reason for `command` analysed as `resolved` (its literal variables read,
    _literal-variables.mjs); the marker check reads the command as written. */
function judgedReason(command, resolved, mode, cwd) {
	decision = newDecision();
	if (typeof cwd === "string") decision.place = { dir: cwd };
	decision.tempNames = tempNamesOf(command, mode);
	decision.followsGitTail = followsGitTailOf(resolved, mode);
	const names = guardedNames(command, mode);
	const analysed = analyzeCommand(resolved, mode);
	// A part the hook cannot read is no reason by itself.
	const letGo = isBroken(analysed) && !names.any();
	return (
		(letGo ? null : analysed) ??
		(names.readable ? markerReason(command, mode) : null) ??
		configCallReason() ??
		writeReason(cwd, names)
	);
}

/** What the readable text of `command` names (_guarded-names.mjs), each asked for once:
    `place()`, a protected place; `any()`, that or an outward action. `readable`: could
    it be tokenized? */
function guardedNames(command, mode) {
	const values = decodedValues(command, mode);
	let place;
	const namesPlace = () => {
		place ??= namesProtectedPlace(command, values ?? []);
		return place;
	};
	return {
		readable: values !== null,
		place: namesPlace,
		any: () => namesPlace() || namesOutwardAction(command, values ?? []),
	};
}

/** Every word of a command as the shell decodes it, or null when it cannot be
    tokenized. */
function decodedValues(command, mode) {
	try {
		return tokenize(command, mode).flatMap(({ words, outputs }) =>
			[...words, ...outputs].map((word) => word.value),
		);
	} catch (err) {
		if (err instanceof Unparseable) return null;
		throw err;
	}
}

/** The reason for the writes noted; one the hook only cannot read counts when the
    command names a protected place. */
function writeReason(cwd, names) {
	const verdict = gitWriteVerdict(decision.gitWrites, cwd);
	return verdict?.unread && !names.place() ? null : gitWriteReason(verdict);
}

/** untouchedTempNames of a Bash command; none for PowerShell or a command that
    cannot be tokenized. */
function tempNamesOf(command, mode) {
	if (mode !== "bash") return new Set();
	try {
		return untouchedTempNames(command, (text) => tokenize(text, mode));
	} catch (err) {
		if (err instanceof Unparseable) return new Set();
		throw err;
	}
}

/** literalReadings of a Bash command, or null (none, or too many). */
function readingsOf(command, mode) {
	if (mode !== "bash") return null;
	try {
		return literalReadings(command, (text) => tokenize(text, mode), {
			env: process.env,
		});
	} catch (err) {
		if (err instanceof Unparseable) return null;
		throw err;
	}
}

// The metadata call in the skills' SKILL.md, exactly as written there: Claude Code
// may run it with `${CLAUDE_PLUGIN_ROOT}` unexpanded, which the general rule cannot
// place. Its arguments are plain words, so nothing else can run.
const SKILL_CONTEXT_CALL =
	/^node "\$\{CLAUDE_PLUGIN_ROOT\}\/skills\/_shared\/skill-context\.mjs"( [\w./-]+)+$/;

/** A Bash command with its literally known variables read as their values
    (_literal-variables.mjs); the command itself when it cannot be tokenized, so
    the analysis reports that as before. */
function resolvedCommand(command, mode) {
	if (mode !== "bash") return command;
	try {
		return literalCommand(command, (text) => tokenize(text, mode), {
			env: process.env,
		});
	} catch (err) {
		if (err instanceof Unparseable) return command;
		throw err;
	}
}

// ---- approved branches (D14, S2) -----------------------------------------------------

const MARKER_KEY = /odinapproved/i;

/** Only the developer may approve or unapprove a branch: any command naming the
    marker key asks — in its text or in a word as the shell decodes it
    (`odin''Approved`) — and a computed `git config` argument, which may assemble
    a key at run time, asks broken (D14 S2 rev. 1). */
function markerReason(command, mode) {
	const segments = tokenize(command, mode);
	if (namesKey(command, segments, MARKER_KEY))
		return "approval marker: the command names the odinApproved key";
	return segments.some(({ words }) => computedConfigArgument(words, mode))
		? broken("a git config argument is computed")
		: null;
}

const namesKey = (command, segments, key) =>
	key.test(command) ||
	segments.some(({ words }) => words.some((w) => key.test(w.value)));

/** Does a `git config` invocation in `words` have a computed argument? */
function computedConfigArgument(words, mode) {
	return words.some((_, i) => {
		const from = configArgumentsFrom(words, i, mode);
		return (
			from !== null && anyFrom(words, from, "computed-config-arg", isComputed)
		);
	});
}

/** Where the arguments of a `git config` at `i` start — directly, through an
    inline alias (the alias's own arguments), or as a `git-config` program word
    (D14 S2 rev. 2) — or null when `i` is not one. */
function configArgumentsFrom(words, i, mode) {
	const name = commandName(words[i].value);
	if (name === "git-config") return i + 1;
	if (name !== "git" || resolvedGitSub(words, i, mode) !== "config")
		return null;
	const read = readGitOptions(words, i + 1, mode);
	return read.reason ? null : read.sub + 1;
}

const commitGate = (detail) => `commit off an approved branch: ${detail}`;

// How many folders and words of a command are looked at for a use of odin; past them
// the answer is unknown.
const MAX_NAMED_DIRS = 8;
const MAX_NAMED_WORDS = 300;

// A path that starts with a home folder variable: the words of a tokenized command no
// longer show the variable.
const HOME_PATH =
	/(?:\$\{?(?:env:)?(?:home|userprofile)\}?|%(?:home|userprofile)%)(?:[\\/][^\s"';&|()<>=$]*)?/gi;
// A directory change with no folder goes to the home folder.
const BARE_CD = /(?:^|[\s;&|(])cd[ \t]*(?=$|[;&|)\r\n])/;

/** Could a command run from `cwd` reach a repository that uses odin? Its own folder may,
    or a folder a word of it names, from there or from another it names (`cd .. && cd
    app`), a folder a glob of it matches (`for d in *`), or a repository it clones. An
    unsure answer is yes, but a folder that only a variable names is not looked for,
    unless the command holds its name too (namedFolders). */
function mayReachOdin(command, mode, cwd) {
	const texts = decodedValues(command, mode);
	if (texts === null || texts.includes("clone")) return true;
	// A wrapper's string holds words of its own (`bash -c "cd app && ..."`).
	const words = new Set([
		...(BARE_CD.test(command) ? ["~"] : []),
		...(command.match(HOME_PATH) ?? []),
		...texts.flatMap((t) => [t, ...t.split(/[\s;&|()'"=]+/)]),
	]);
	words.delete("");
	if (words.size > MAX_NAMED_WORDS) return true;
	const dirs = namedFolders(words, cwd);
	return (
		dirs === null ||
		[...dirs].some(usesOdin) ||
		[...words].some((word) => globReachesOdin(word, dirs))
	);
}

/** The folders `words` name from `cwd` and from each other, or null for too many. They
    are read twice: a word may come before the folder it is in (`for r in app; do cd
    ../$r`), and what follows a variable (`$D/app`) is left as `/app`. */
function namedFolders(words, cwd) {
	const dirs = new Set([cwd]);
	const again = [...words].map((word) => word.replace(/^[\\/](?![\\/])/, ""));
	for (const word of [...words, ...again.filter((name) => name !== "")]) {
		for (const dir of foldersNamed(word, dirs)) dirs.add(dir);
		if (dirs.size > MAX_NAMED_DIRS) return null;
	}
	return dirs;
}

// How many folders a glob is followed into; past them the answer is unknown.
const MAX_GLOB_DIRS = 200;

/** Does a folder that the glob `word` matches from one of `dirs` use odin? */
function globReachesOdin(word, dirs) {
	const parts = pathParts(word);
	const at = parts.findIndex(isGlobPart);
	if (at === -1) return false;
	const before = at === 0 ? "." : `${parts.slice(0, at).join("/")}/`;
	let found = [...dirs].map((dir) => resolveDir(dir, before)).filter(isFolder);
	for (const part of parts.slice(at).filter((name) => name !== "")) {
		found = found.flatMap((dir) => foldersMatching(dir, part));
		if (found.length > MAX_GLOB_DIRS) return true;
	}
	return found.some(usesOdin);
}

/** The folders in `dir` that one part of a path, a glob or a plain name, matches. */
function foldersMatching(dir, part) {
	if (!isGlobPart(part)) return [resolveDir(dir, part)].filter(isFolder);
	try {
		return readdirSync(dir)
			.filter((name) => globCanMatch(part, name))
			.map((name) => resolve(dir, name))
			.filter(isFolder);
	} catch {
		return [];
	}
}

/** The folders `word` names from each of `dirs`, with those a `..` in it steps back out
    of: through a link, git may stay on the other side. */
const foldersNamed = (word, dirs) => {
	const parts = pathParts(word);
	const paths = parts.flatMap((part, i) =>
		part === ".." && i > 0 ? [parts.slice(0, i).join("/")] : [],
	);
	return [word, ...paths]
		.flatMap((path) => [...dirs].map((base) => resolveDir(base, path)))
		.filter(isFolder);
};

/** Does the repository at `dir` use odin, or can that not be told? */
function usesOdin(dir) {
	const odin = odinPresence(dir);
	return odin.problem !== undefined || odin.present;
}

/** Is `dir` a folder on this computer? */
function isFolder(dir) {
	if (isNetworkPath(dir)) return false;
	try {
		return statSync(dir, { throwIfNoEntry: false })?.isDirectory() === true;
	} catch {
		// A path through a file, or a word no path can hold.
		return false;
	}
}

/** A command that commits asks unless HEAD is on an approved branch where each
    commit runs. A commit the analysis met but the walk cannot place (inside a
    quoted wrapper string) asks. Where the command reaches no repository that uses
    odin, there is no gate, so nothing it cannot read matters. */
function commitGateReason(command, mode, cwd) {
	if (decision.commits === 0) return null;
	// The commit's directory starts at the event's cwd; without one it is unknown.
	if (typeof cwd !== "string") return broken("the event has no cwd");
	const reason = placedCommitReason(command, mode, cwd);
	return reason !== null && mayReachOdin(command, mode, cwd) ? reason : null;
}

function placedCommitReason(command, mode, cwd) {
	const walk = walkInvocations(
		command,
		mode,
		cwd,
		(git) => git.sub === "commit",
	);
	if (walk.problem) return broken(walk.problem);
	const { found, makesRepository } = walk;
	return (
		placementReason(found, makesRepository) ??
		approvedDirsReason(found, makesRepository)
	);
}

/** `{ found, makesRepository }`: the git invocations `wanted` picks, each with
    the places it may run in, and whether the command may make a repository; or
    `{ problem }` when a directory change the walk cannot follow comes first. */
function walkInvocations(command, mode, cwd, wanted) {
	const segments = tokenize(command, mode);
	const problem = shellStateProblem(segments, mode);
	if (problem) return { problem };
	const changers = DIR_CHANGERS[mode];
	markFirstChanges(segments, { command, mode, changers });
	const found = [];
	let makesRepository = false;
	forEachGitInvocation(segments, mode, cwd, (git) => {
		if (wanted(git)) found.push(git);
		if (REPOSITORY_MAKERS.has(git.sub)) makesRepository = true;
	});
	return { found, makesRepository };
}

const BRANCH_ASK = outward(BRANCH);

/** A branch creation asks where odin is used, or where its place or odin's
    presence is unknown; elsewhere it runs without asking. A creation the
    analysis met but the walk cannot place asks, unless the command reaches no
    repository that uses odin (mayReachOdin). */
function creationGateReason(command, mode, cwd) {
	if (decision.creations === 0) return null;
	if (typeof cwd !== "string") return BRANCH_ASK;
	const reason = placedCreationReason(command, mode, cwd);
	return reason !== null && mayReachOdin(command, mode, cwd) ? reason : null;
}

function placedCreationReason(command, mode, cwd) {
	const walk = walkInvocations(command, mode, cwd, createsBranch);
	if (walk.problem || walk.found.length < decision.creations) return BRANCH_ASK;
	for (const creation of walk.found) {
		const reason = creationPlaceReason(creation, walk.makesRepository);
		if (reason) return reason;
	}
	return null;
}

/** Does the git invocation create a branch, as the analysis counts one? */
function createsBranch({ sub, args }) {
	if (args.aliased || !Object.hasOwn(GIT_OUTWARD, sub)) return false;
	const [kind, acts] = GIT_OUTWARD[sub];
	return kind === BRANCH && acts(args.words, args.from) === true;
}

function creationPlaceReason({ place, alternates }, makesRepository) {
	const places = [place, ...alternates];
	if (places.some((one) => one.problem)) return BRANCH_ASK;
	const gate = odinGate(
		places.map((one) => one.dir),
		makesRepository,
	);
	return gate.reason ?? (gate.gated ? BRANCH_ASK : null);
}

/** `{ gated }`: does any of `dirs` lie in a repository that uses odin? Or
    `{ reason }`, a broken ask, when that cannot be told. A command that may
    make a repository (`git init`, `git clone`) is always gated: the repository
    it reaches may not exist yet, nor its `.odin/`. */
function odinGate(dirs, makesRepository) {
	if (makesRepository) return { gated: true };
	for (const dir of dirs) {
		const odin = odinPresence(dir);
		if (odin.problem)
			return {
				reason: broken(`cannot tell whether odin is used: ${odin.problem}`),
			};
		if (odin.present) return { gated: true };
	}
	return { gated: false };
}

// Subcommands that may make a repository where there was none.
const REPOSITORY_MAKERS = new Set(["init", "clone"]);

/** A commit the hook cannot place, in any place it may run, or whose HEAD may
    move first, asks. */
function placementReason(commits, makesRepository) {
	if (commits.length < decision.commits)
		return commitGate("a commit runs inside a string the hook cannot place");
	for (const commit of commits) {
		const reason = commitPlaceReason(commit, makesRepository);
		if (reason) return reason;
	}
	return null;
}

/** A commit in an unknown place asks broken; one after a HEAD move asks where
    odin is used. */
function commitPlaceReason({ place, alternates, headMoved }, makesRepository) {
	const places = [place, ...alternates];
	const unknown = places.find((one) => one.problem);
	if (unknown) return broken(unknown.problem);
	if (!headMoved) return null;
	const gate = odinGate(
		places.map((one) => one.dir),
		makesRepository,
	);
	if (!gate.gated) return gate.reason ?? null;
	return commitGate(
		"git switch, checkout, symbolic-ref or bisect runs before the commit",
	);
}

/** Each directory a commit may run in is read once, and only a few: every
    read runs git, and the decision must stay inside the hook timeout (D13).
    A place a failed directory change leaves (W4 CR4 H2) is skipped when git
    says it is in no repository, as a commit cannot run there, unless the
    command may make one first. */
function approvedDirsReason(commits, makesRepository) {
	const dirs = new Set(commits.map(({ place }) => place.dir));
	const fallbacks = new Set(
		commits
			.flatMap(({ alternates }) => alternates.map((one) => one.dir))
			.filter((dir) => !dirs.has(dir)),
	);
	if (dirs.size + fallbacks.size > MAX_COMMIT_DIRS)
		return broken(`commits run in more than ${MAX_COMMIT_DIRS} directories`);
	limitGitTime(GIT_BUDGET_MS);
	const skipped = (dir) =>
		fallbacks.has(dir) && !makesRepository && isOutsideRepository(dir);
	for (const dir of [...dirs, ...fallbacks]) {
		const reason = skipped(dir) ? null : branchGateReason(dir, makesRepository);
		if (reason) return reason;
	}
	return null;
}

const MAX_COMMIT_DIRS = 8;
// All git queries of one decision; past it a branch reads as unreadable.
const GIT_BUDGET_MS = 5_000;

// Commands that change the shell's directory (D14); `popd` leaves it unknown.
const DIR_CHANGERS = {
	bash: new Set(["cd", "pushd"]),
	ps: new Set(["cd", "pushd", "chdir", "sl", "set-location", "push-location"]),
};
const DIR_RESTORERS = new Set(["popd", "pop-location"]);
const GIT_LOCATION_ENV = /^(\$?env:)?GIT_(DIR|WORK_TREE)(=|$)/i;

// Subcommands after which HEAD may point elsewhere (D14, S2 rev. 1).
const HEAD_MOVERS = new Set(["switch", "checkout", "symbolic-ref", "bisect"]);

/** Calls `visit({ segment, target, path })` for every write target of `segments` in
    order (writeTargetsOf), with the absolute path it names from the directory it runs
    in, or null where that directory is not known. */
function forEachWriteTarget(segments, mode, cwd, visit) {
	let place = { dir: cwd };
	for (const segment of segments) {
		const launched = launchedPlace(segment, mode, place);
		const outputs = new Set(segment.outputs);
		for (const target of writeTargetsOf(segment, mode)) {
			const at = outputs.has(target.word) ? place : launched;
			const path = at.problem ? null : resolveDir(at.dir, target.value);
			visit({ segment, target, path });
		}
		place = placeAfter(segment, mode, place);
	}
}

/** Calls `visit({ sub, args, place, alternates, headMoved })` for every git
    and `git-<name>` word of `segments` in order, with the directory it runs
    in (`place.dir`, or `place.problem`), the other places a directory change
    that may have failed leaves (W4 CR4 H2), and whether an earlier invocation
    may have moved HEAD. */
function forEachGitInvocation(segments, mode, cwd, visit) {
	let place = { dir: cwd };
	let headMoved = false;
	for (const segment of segments) {
		const here = movedPlace(segment, mode, place);
		place = releasedPlace(segment, here);
		const { words } = segment;
		// Each git word re-reads its own `-C` options; past a bound the place is
		// not computed, so the walk stays linear (D13).
		const crowded = countGitWords(words) > MAX_GIT_WORDS;
		for (let i = 0; i < words.length; i++) {
			const git = gitInvocationAt(words, i, mode, crowded ? CROWDED : here);
			if (git === null) continue;
			const others = crowded ? [] : eachPlace(here).slice(1);
			const alternates = others.map((one) => gitWordPlace(words, i, mode, one));
			visit({ ...git, alternates, headMoved });
			if (HEAD_MOVERS.has(git.sub)) headMoved = true;
		}
	}
}

const MAX_GIT_WORDS = 64;
const CROWDED = {
	problem: `more than ${MAX_GIT_WORDS} git invocations in one command`,
};

const countGitWords = (words) =>
	words.reduce((n, w) => (commandName(w.value) === "git" ? n + 1 : n), 0);

/** `{ sub, args, place }` of the git or `git-<name>` word at `i`, or null. */
function gitInvocationAt(words, i, mode, place) {
	const name = commandName(words[i].value);
	if (isGitDashName(name))
		return {
			sub: name.slice("git-".length),
			args: { words, from: i + 1 },
			place,
		};
	if (name !== "git") return null;
	return {
		sub: resolvedGitSub(words, i, mode),
		args: gitArguments(words, i, mode),
		place: gitWordPlace(words, i, mode, place),
	};
}

/** Where the git word at `i` runs when its command starts in `place`: a
    `git` word reads its own `-C` options, a `git-<name>` word none. */
const gitWordPlace = (words, i, mode, place) =>
	place.problem || commandName(words[i].value) !== "git"
		? place
		: gitPlace(words, i, mode, place);

/** Every place a command may run in: `place` itself, and the `others` a
    directory change that may have failed leaves open (W4 CR2 G2). */
const eachPlace = ({ others = [], pending: _, ...main }) => [main, ...others];

// More open places than this make the directory unknown.
const MAX_PLACES = 8;

/** The directory after `segment` runs, in each place it may run in. A change
    that fails skips the rest of its `&&` list: the command right after `&&`
    runs only where it worked, but whatever follows the list's `;`, newline or
    `||` may run where the shell was, so those places wait (`pending`) until
    the list ends (W4 CR2 G2, W4 CR4 H1). */
function placeAfter(segment, mode, place) {
	return releasedPlace(segment, movedPlace(segment, mode, place));
}

/** Where `segment` itself runs its git words: each place moved by it, and
    the places a change in it that may fail leaves, waiting. */
function movedPlace(segment, mode, place) {
	const { pending = [] } = place;
	const before = eachPlace(place);
	const moved = before.map((one) => onePlaceAfter(segment, mode, one));
	const mayFail =
		moved.some((one, n) => one !== before[n]) &&
		!isSureChange(segment, mode, [...moved, ...pending]);
	return withPlaces(moved, [...pending, ...(mayFail ? before : [])]);
}

/** Can the directory change `segment`, which leaves `places`, not fail
    (_sure-folder-change.mjs)? Only the commit and branch gates mark one. An earlier
    change that may fail leaves more than one place, and none is sure after it. */
const isSureChange = (segment, mode, places) =>
	segment.firstChange === true &&
	places.length === 1 &&
	places[0].problem === undefined &&
	hasSureTarget(segment, mode) &&
	opensFolder(places[0].dir);

/** The waiting places open again where a top-level `&&` list ends. A segment
    nested in a substitution ends no list of the command. */
function releasedPlace(segment, place) {
	const { pending = [] } = place;
	if (!endsList(segment)) return place;
	return withPlaces([...eachPlace(place), ...pending], []);
}

/** Does `segment` end a top-level `&&` list (`;`, a newline, `||`, the end)? */
const endsList = (segment) =>
	segment.joiner !== "and" && (segment.depth ?? 1) === 1;

/** A place with `open` as its places and `pending` waiting, each without
    repeats; too many make it a problem. */
function withPlaces(open, pending) {
	const [main, ...others] = distinctPlaces(open);
	const waiting = distinctPlaces(pending);
	if (others.length + waiting.length >= MAX_PLACES)
		return { problem: "too many directory changes that may fail" };
	return {
		...main,
		...(others.length > 0 && { others }),
		...(waiting.length > 0 && { pending: waiting }),
	};
}

const distinctPlaces = (places) => [
	...new Map(places.map((one) => [placeKey(one), one])).values(),
];

const placeKey = (one) => JSON.stringify([one.dir, one.problem]);

/** The directory after `segment` runs: a literal `cd` moves it; anything the
    hook cannot follow turns it into a problem. */
function onePlaceAfter(segment, mode, place) {
	const { words } = segment;
	if (words.some(setsGitLocation))
		return { problem: "GIT_DIR or GIT_WORK_TREE is set for the commit" };
	const run = runPosition(segment, mode).index;
	const name = commandName(words[run]?.value ?? "");
	if (DIR_RESTORERS.has(name))
		return { problem: `${name} leaves the directory unknown` };
	if (!DIR_CHANGERS[mode].has(name)) return place;
	// Another change from below a git folder is not followed there.
	if (place.problem) return { problem: place.problem };
	if (!isPlainCommand(segment, mode))
		return { problem: `${name} runs where it cannot move the shell` };
	return changedPlace(segment, run, name, place);
}

/** A top-level command the shell runs itself (D14 S2 rev. 1): no launcher, not
    in a group, a pipeline, a background job or a substitution. */
function isPlainCommand(segment, mode) {
	const plainEnding = segment.ending === "list" || segment.ending === undefined;
	return (
		runPosition(segment, mode).launchers.length === 0 &&
		!segment.group &&
		!segment.piped &&
		plainEnding &&
		(segment.depth ?? 1) === 1
	);
}

// Words that can change the shell's directory or state when they run: only a
// plain directory change is followed; with a gated commit, these ask broken.
const SHELL_STATE_WORDS = new Set([
	"eval",
	"source",
	".",
	"builtin",
	"function",
	"alias",
	"exec",
	"invoke-expression",
	"iex",
]);

/** A directory-changing word the walk does not follow, or a shell-state word
    run as a command, anywhere in the command (D14 S2 rev. 1). */
function shellStateProblem(segments, mode) {
	for (const segment of segments) {
		const problem = segmentStateProblem(segment, mode);
		if (problem) return problem;
	}
	return null;
}

function segmentStateProblem(segment, mode) {
	const run = runPosition(segment, mode).index;
	for (const [i, word] of segment.words.entries()) {
		// Off the run position only the whole word counts: `ci/cd` is a path,
		// not `cd` (D14 S2 rev. 2).
		const name = i === run ? commandName(word.value) : word.value.toLowerCase();
		if (/^CDPATH=/.test(word.value)) return "CDPATH is set";
		const followed = i === run && isPlainCommand(segment, mode);
		if (isDirectoryWord(name, mode) && !followed)
			return `${name} is not a plain directory change`;
		if (i === run && SHELL_STATE_WORDS.has(name))
			return `${name} may change the shell's directory or state`;
	}
	return null;
}

const isDirectoryWord = (name, mode) =>
	DIR_CHANGERS[mode].has(name) || DIR_RESTORERS.has(name);

/** Where a literal `cd`-like command at `run` moves the directory. */
function changedPlace(segment, run, name, place) {
	// The path is the only non-option word (`Set-Location -Path <dir>`); with
	// more than one, the shell refuses the change (D14 S2 rev. 2).
	const operands = segment.words.slice(run + 1).filter((w) => !isOptionWord(w));
	if (operands.length > 1)
		return { problem: `${name} with more than one operand does not run` };
	const [target] = operands;
	if (target === undefined)
		return { problem: `${name} without a path leaves the directory unknown` };
	if (segment.group || segment.piped)
		return { problem: `${name} inside a group or pipeline` };
	return targetPlace(target, name, place);
}

// `cd -`, `pushd +1`, `cd ~-` (a directory stack or OLDPWD, which the walk
// does not keep), and `cd ~user`.
const UNFOLLOWED_DIRECTORY = /^([+-]\d*|~[^/\\].*)$/;

/** Where a directory change to the word `target` leads (round 2 R4). */
function targetPlace(target, name, place) {
	if (isToplevelSubstitution(target)) {
		const top = repositoryTop(place.dir);
		return top === null
			? { problem: "no repository top to follow" }
			: { dir: top };
	}
	if (isComputed(target)) return computedPlace(target);
	if (UNFOLLOWED_DIRECTORY.test(target.value))
		return { problem: `${name} ${target.value} leaves the directory unknown` };
	return followedDir(place.dir, target.value);
}

/** A computed directory: unknown, but below a git folder at `gitTail` when the
    word is a git-folder query and literal text after it
    (`cd "$(git rev-parse --git-common-dir)/odin/spikes"`), so a relative write
    there is judged by its parts below the folder (_git-folder.mjs). */
function computedPlace(target) {
	const problem = "the directory is computed";
	if (!decision.followsGitTail) return { problem };
	const gitTail = plainGitFolderTail(target);
	return gitTail === undefined ? { problem } : { problem, gitTail };
}

// Words that change, or may change, the shell's directory.
const DIRECTORY_WORDS = new Set([
	...DIR_CHANGERS.bash,
	...DIR_CHANGERS.ps,
	...DIR_RESTORERS,
	...SHELL_STATE_WORDS,
	"command",
	"trap",
]);

// Shells, interpreters and launchers that may run inline code, whose own `cd`
// the hook does not read (`sh -c 'cd ..; …'`, `node -e`, `xargs sh`).
const INLINE_RUNNERS = new Set([
	"sh",
	"bash",
	"zsh",
	"dash",
	"ksh",
	"fish",
	"pwsh",
	"powershell",
	"cmd",
	"node",
	"python",
	"python3",
	"py",
	"perl",
	"ruby",
	"xargs",
	"env",
]);

/** May a git-folder `cd` be followed below the folder? Only when it is the one
    word in the whole command that can change the directory: no other `cd`, no
    function or `eval` that may hide one, and no shell or interpreter that may
    run inline code. */
function followsGitTail(segments) {
	const words = segments.flatMap((s) => s.words);
	const runsInline = words.some((w) =>
		INLINE_RUNNERS.has(commandBase(w.value)),
	);
	const changers = words.filter((w) => DIRECTORY_WORDS.has(w.value));
	return !runsInline && changers.length <= 1;
}

/** `"$(git rev-parse --show-toplevel)"`, or PowerShell's
    `(git rev-parse --show-toplevel)`, as the whole word: no literal text and
    no other expansion. */
const isToplevelSubstitution = (word) =>
	word.value === "" &&
	word.dynamicParts === 1 &&
	word.expression?.length === 1 &&
	word.expression[0].words.map((w) => w.raw).join(" ") ===
		"git rev-parse --show-toplevel";

// PowerShell `[Environment]::SetEnvironmentVariable('GIT_DIR', …)`.
const LOCATION_NAME = /^GIT_(DIR|WORK_TREE)$/i;

const setsGitLocation = (word) =>
	GIT_LOCATION_ENV.test(word.value) ||
	(word.vars ?? []).some((v) => GIT_LOCATION_ENV.test(v)) ||
	setsEnvironmentVariable(word, LOCATION_NAME);

/** A path in any home, app-data or drive spelling (_path-spelling.mjs), or a
    relative one, from `base`. */
function resolveDir(base, path) {
	return resolve(base, spelledPath(path));
}

/** `{ dir }`: where a directory change to `path` from `base` leads, or
    `{ problem }` when a `..` in it follows a link, where the shell (by the path
    text) and git (by the real path) may land in different folders, or when
    `path` is on the network, where nothing is looked up. */
function followedDir(base, path) {
	if (isNetworkPath(path)) return { problem: `${path} is a network path` };
	const parts = pathParts(path);
	for (let i = 0; i < parts.length; i++) {
		if (parts[i] !== "..") continue;
		const from = resolveDir(base, parts.slice(0, i).join("/") || ".");
		if (parentDiverges(from))
			return {
				problem: `${path} goes up out of a link, or a folder it cannot read`,
			};
	}
	return { dir: resolveDir(base, path) };
}

/** The parts of `path` as the shell on `platform` reads it: `\\` separates only
    on Windows; elsewhere it is an ordinary filename character. */
function pathParts(path, platform = process.platform) {
	return path.split(platform === "win32" ? /[\\/]/ : "/");
}

/** Does `..` from `dir` lead elsewhere by its real path than by its text? */
function parentDiverges(dir) {
	try {
		const real = realpathSync.native(dir);
		return dirname(real) !== realpathSync.native(dirname(dir));
	} catch {
		return true;
	}
}

/** Where the git invocation at `i` runs: `-C` moves it; `--git-dir` and
    `--work-tree` make it unknown. */
function gitPlace(words, i, mode, place) {
	const { sub } = readGitOptions(words, i + 1, mode);
	let at = place;
	for (let k = i + 1; k < (sub ?? words.length); k++) {
		const [name] = words[k].value.split("=", 1);
		if (name === "--git-dir" || name === "--work-tree")
			return { problem: `git ${name} sets where the commit runs` };
		if (name !== "-C" || words[k + 1] === undefined) continue;
		at = gitDirectoryOption(at, words[k + 1]);
		k++;
	}
	return at;
}

function gitDirectoryOption(place, word) {
	if (isComputed(word)) return { problem: "git -C names a computed directory" };
	return place.problem ? place : followedDir(place.dir, word.value);
}

/** The subcommand the git word at `i` runs, through inline aliases; null for a
    `!` alias or when it cannot be read. */
function resolvedGitSub(words, i, mode) {
	const read = readGitOptions(words, i + 1, mode);
	let sub = read.reason ? undefined : words[read.sub]?.value.toLowerCase();
	for (let n = 0; sub !== undefined && read.aliases.has(sub); n++) {
		const value = read.aliases.get(sub);
		if (n >= MAX_NESTING || value.startsWith("!")) return null;
		sub = tokenize(value, "bash")[0]?.words[0]?.value.toLowerCase();
	}
	return sub ?? null;
}

/** `{ words, from, aliased }`: where the arguments of the git subcommand at `i`
    start, without copying (D13); `from` is past the end when there are none or
    an inline alias renames the subcommand (`aliased`: its own arguments are
    not these). */
function gitArguments(words, i, mode) {
	const read = readGitOptions(words, i + 1, mode);
	const subWord = read.reason ? undefined : words[read.sub];
	const alias = subWord && read.aliases.get(subWord.value.toLowerCase());
	const aliased = alias !== undefined;
	const none = subWord === undefined || aliased;
	return {
		words,
		from: none ? words.length : read.sub + 1,
		aliased,
		aliasValue: alias,
	};
}

/** The commit gate for a commit running in `dir`: a branch is approved only by
    its marker, the default branch included (W4 fix 1 A). A repository that does
    not use odin is not gated. */
function branchGateReason(dir, makesRepository) {
	const gate = odinGate([dir], makesRepository);
	if (!gate.gated) return gate.reason ?? null;
	const head = headState(dir);
	// Fail closed (D13): an unreadable branch is never an approved one.
	if (head.problem)
		return broken(`cannot read the branch of the commit: ${head.problem}`);
	if (head.branch === null) return commitGate("HEAD is detached");
	if (!head.born)
		return commitGate(`branch "${head.branch}" has no commit yet`);
	const marker = approval(dir, head.branch);
	if (marker.problem)
		return broken(`cannot read the branch of the commit: ${marker.problem}`);
	return marker.approved
		? null
		: commitGate(`branch "${head.branch}" is not approved`);
}

// Git time for the before-note, kept apart from the commit gate's budget (D13).
const NOTE_BUDGET_MS = 2_000;

/** For the approval recorder: the branch names that exist, before the command
    runs, where it creates branches by literal names — keyed by the tool call
    (D14 S2 rev. 1). */
function noteBranchesBefore(input) {
	const shell = noteableShellCommand(input);
	if (shell === null) return;
	const { command, mode, cwd } = shell;
	const dirs = creationDirs(tokenize(command, mode), mode, cwd);
	if (dirs.size === 0 || dirs.size > MAX_COMMIT_DIRS) return;
	limitGitTime(NOTE_BUDGET_MS);
	const note = {};
	for (const [dir, asksEverywhere] of dirs)
		note[dir] = branchesBefore(dir, asksEverywhere);
	writeBeforeNote(input.tool_use_id, note);
}

/** The branch names in `dir` before the command, or OUTSIDE_ODIN where no
    creation there asked, so the recorder marks nothing there. A creation that
    asks in every repository (`git worktree add -b`) is always noted. */
function branchesBefore(dir, asksEverywhere) {
	if (!asksEverywhere && odinPresence(dir).present === false)
		return OUTSIDE_ODIN;
	return branchNames(dir).names ?? null;
}

/** `{ command, mode, cwd }` of a Bash/PowerShell event worth a note, or null. */
function noteableShellCommand(input) {
	const tool = input?.tool_name ?? "";
	if (!Object.hasOwn(SHELL_MODES, tool)) return null;
	const command = input.tool_input?.command;
	if (typeof command !== "string" || command.length > MAX_COMMAND_LENGTH)
		return null;
	if (typeof input.cwd !== "string") return null;
	return { command, mode: SHELL_MODES[tool], cwd: input.cwd };
}

/** The directories where `segments` create branches by literal names, each
    mapped to whether a creation there asks in every repository (any kind but
    the branch creation the odin gate covers). */
function creationDirs(segments, mode, cwd) {
	const dirs = new Map();
	forEachGitInvocation(segments, mode, cwd, (git) => {
		const { dir } = git.place;
		if (!dir || !createsLiteralBranch(git)) return;
		dirs.set(dir, dirs.get(dir) === true || !createsBranch(git));
	});
	return dirs;
}

/** Does the git invocation create a branch whose name is literal? */
function createsLiteralBranch(git) {
	const word = createdNameWord(git.sub, git.args);
	return word !== undefined && !isComputed(word);
}

/** Fail closed (D13): an exception must never become an unprompted run. */
function safeDecide(input) {
	try {
		return input === undefined
			? broken("hook event is not valid JSON")
			: decide(input);
	} catch (err) {
		return broken(`internal error: ${err?.message ?? err}`);
	}
}

function readEvent() {
	try {
		return JSON.parse(readFileSync(0, "utf-8"));
	} catch {
		return undefined;
	}
}

/** Every outward action of the call just decided for `reason`, for the night
    (_night-answer.mjs): `{ reason, dir }`, `dir` undefined when it is not known. */
function outwardActions(reason, input) {
	if (decision.outward.length > 0) return decision.outward;
	return isOutward(reason) ? [{ reason, dir: input.cwd }] : [];
}

/** The hook's answer to the event `input`, or null for none. The night's code is loaded only
    for a question, so that a command which passes does not wait for it. */
async function answerTo(input) {
	const outward = (reason) => outwardActions(reason, input);
	const decide = () => safeDecide(input);
	// Nobody sees a session that `odin run` started, so a prompt there would wait for
	// ever: src/run-host.ts refuses a push and a pull request in it instead.
	if (process.env.ODIN_RUN === "1") {
		const { runAnswer } = await import("./_night-answer.mjs");
		return runAnswer({ input, decide, outward });
	}
	const reason = decide();
	if (reason === null) return null;
	const { windowAnswer } = await import("./_night-answer.mjs");
	const note = await pullRequestNote(input);
	return windowAnswer({ input, reason, outward, note });
}

const PULL_REQUEST_TEXT = /^outward action: gh pr (?:create|new|edit)$/i;

/** What the question about the call just decided adds on the text of a pull request
    (_pr-text-note.mjs), as a function; its code is loaded only for such a call. */
async function pullRequestNote(input) {
	const isOne = ({ reason }) => PULL_REQUEST_TEXT.test(reason);
	// A broken event, which may be no object at all, noted no action.
	if (!decision.outward.some(isOne)) return () => "";
	const { prTextNote } = await import("./_pr-text-note.mjs");
	const { tool_name: tool, tool_input: given, cwd } = input;
	return () =>
		prTextNote(() => pullRequestCalls(given.command, SHELL_MODES[tool], cwd));
}

/** Every `gh pr create|new|edit` that `command` runs itself: `{ words, creates, dir }`,
    its arguments, whether it opens a new pull request, and the folder it runs in, null
    when that is not known. */
function pullRequestCalls(command, mode, cwd) {
	const calls = [];
	let place =
		typeof cwd === "string"
			? { dir: cwd }
			: { problem: "the event has no cwd" };
	for (const segment of tokenize(resolvedCommand(command, mode), mode)) {
		const call = pullRequestCall(segment, mode);
		if (call) calls.push({ ...call, dir: place.dir ?? null });
		place = placeAfter(segment, mode, place);
	}
	return calls;
}

/** `{ words, creates }` of the `gh pr create|new|edit` that `segment` runs, or null. */
function pullRequestCall(segment, mode) {
	const { words } = segment;
	const run = runPosition(segment, mode).index;
	if (commandName(words[run]?.value ?? "") !== "gh") return null;
	if (!PULL_REQUEST_TEXT.test(ghInvocationReason(words, run + 1) ?? ""))
		return null;
	const { second } = ghPositionals(words, run + 1);
	const creates = words[second].value.toLowerCase() !== "edit";
	return { words: words.slice(second + 1), creates };
}

async function main() {
	const input = readEvent();
	const answer = await answerTo(input);
	// The decision is written first, so the note's git work can never delay it
	// (D14 S2 rev. 2).
	if (answer)
		process.stdout.write(
			JSON.stringify({
				hookSpecificOutput: { hookEventName: "PreToolUse", ...answer },
			}),
		);
	try {
		noteBranchesBefore(input);
	} catch {
		// The note only serves the recorder, which reports a missing note.
	}
}

/** Run as the hook, not when the approval recorder imports this file (D14). */
function isEntryPoint() {
	try {
		// No script path (`node -e …`): cannot tell, so decide (D14 S2 rev. 2).
		if (!process.argv[1]) return true;
		const self = realpathSync(fileURLToPath(import.meta.url));
		return realpathSync(process.argv[1]) === self;
	} catch {
		// Cannot tell: decide anyway, so the hook never goes silent (D13).
		return true;
	}
}

// Returns normally: no `process.exit`, so a pending stdout write is never dropped
// (D13). Nothing else keeps the event loop alive, so the process exits with 0.
if (isEntryPoint()) main();

export {
	forEachGitInvocation,
	forEachWriteTarget,
	isComputed,
	pathParts,
	safeDecide,
	tokenize,
};
