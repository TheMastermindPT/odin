// boundary-pairs.mjs — the cross-file boundary pairs a reviewed change touches, for
// deep-review's high-signal boundary lens (W4b A). Read-only and deterministic: it
// reads the review manifest, the net diff it names (net-diff.mjs, so a line a later
// commit deleted never anchors a pair), and the changed files at the reviewed revision.
// It never runs project code.
//
//   node boundary-pairs.mjs --manifest <code-review-files.json> [--max 40]
//
// Run it at the repository root, after assemble-review-patches.mjs. Output:
//
//   ---boundary-pairs-status--- ok
//   heuristic: <how pairs are found>
//   boundary_pairs: <rows shown>
//   dropped: <n> pair(s) over the cap
//   common: <n> key(s) on more than <k> files left out
//   helpers: <n> export(s) over the fan-out ceiling
//   unread: <n> changed file(s) not readable at the reviewed revision or in the diff
//                                                                (only when n > 0)
//   ---boundary-pairs---
//   kind \t file_a \t file_b \t anchor
//
// Kinds, ranked in this order, then by the pair's changed-line count:
//   write-read  file_a writes the anchor (`.key =`, writeFile*, set( on an added line) and
//               file_b reads it in a guard (`if (`, `?.`, filter/find/some/every).
//   shared-key  the anchor string literal (a path, field or key) is on added lines of
//               both files.
//   call        file_a exports the anchor and changes it; file_b imports it.
// A bare name (a property or field key) is a key only as a camelCase or snake_case name
// of two or more parts; a plain single word is not. A quoted literal is a key when it
// is path-like (a `/`, or a dot between word characters) or an identifier of 6 or more
// characters, even one lowercase word (`"disputed"`).
// A call fan-out (one changed export imported by 2 to 6 changed files) ranks above every
// kind, as one block per export, by caller count and then changed lines. An export
// with more callers is a general helper: counted on `helpers:`, never listed. A
// single-caller call pair keeps the call rank.
// Every kind is a regex heuristic over added lines; call pairs read JS/TS import
// statements only. Test files, and files under the tool's own folder, are never pair
// members.
//
// A manifest or git read that fails prints only
// `---boundary-pairs-status--- broken: <why>` and exits 1, never an empty block that
// would read as "no pairs" (R1, degrade-distinguishes-broken).

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { isMain } from "../../_shared/is-main.mjs";
import {
	isSource,
	isTestTree,
	isToolHome,
} from "../../_shared/source-vocab.mjs";
import {
	gitRoot,
	netPatchedFiles,
	readManifest,
	reviewedRevision,
} from "./net-diff.mjs";

// Uncalibrated until the W4 Part 2 evals: the default row cap.
const BOUNDARY_PAIRS_MAX = 40;
// Uncalibrated until the W4 Part 2 evals: a changed export imported by this many
// changed files or more is a fan-out, ranked above every other pair.
const FAN_OUT_MIN_CALLERS = 2;
// Uncalibrated until the W4 Part 2 evals: an export imported by more changed files than
// this is a general helper, not a boundary; its pairs are counted on `helpers:` and left
// out (the fan-out mirror of KEY_MAX_FILES).
const FAN_OUT_MAX_CALLERS = 6;
// Uncalibrated until the W4 Part 2 evals: the shortest multi-part name (a literal or
// a written name) that counts as a key.
const MIN_KEY_LENGTH = 6;
// Uncalibrated until the W4 Part 2 evals: a key on added lines of more files than this
// (a shared literal, or a written key's guard readers) is a common word, not a
// boundary, and is left out.
const KEY_MAX_FILES = 6;
// Uncalibrated until the W4 Part 2 evals: common words that are never keys.
const STOP_KEYS = new Set([
	"string",
	"number",
	"object",
	"boolean",
	"function",
	"undefined",
	"symbol",
	"bigint",
	"default",
	"return",
	"length",
	"status",
	"message",
	"content",
	"encoding",
	"ignore",
	"inherit",
	"filter",
	"either",
	"values",
	"result",
	"options",
	"error",
	"errors",
]);

const KIND_ORDER = ["write-read", "shared-key", "call"];
const LITERAL = /(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/g;
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
// Two or more parts: a lower-to-upper case change, or an underscore between parts.
const MULTI_PART = /[a-z0-9][A-Z]|[A-Za-z0-9]_[A-Za-z0-9]/;
// A name that is not called: `logPath` in `writeFileSync(logPath)`, never `writeFileSync`.
const NAME_TOKEN = /[A-Za-z_$][\w$]*(?![\w$]|\s*\()/g;
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*|#)/;
// An import or re-export line, including the `} from "…"` closing a multi-line import.
const IMPORT_LINE =
	/^\s*(?:import\b|export\b[^=]*\bfrom\s*["']|\}\s*from\s*["'])|\brequire\s*\(|\bimport\s*\(/;
// A property write (`f.crossVerify = …`); a local variable is not a cross-file key.
const ASSIGNMENT = /\.([A-Za-z_$][\w$]*)\s*(?:\+|-|\|\||&&|\?\?)?=(?![=>])/g;
const WRITE_CALL = /\bwriteFile\w*\s*\(|\.set\s*\(/;
const GUARD = /\bif\s*\(|\?\.|\.(?:filter|find|some|every)\s*\(/;
const DECLARATION =
	/^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?\s*|const\s+|let\s+|var\s+|class\s+)([A-Za-z_$][\w$]*)/;
const IMPORT_NAMED =
	/import\s+(?:type\s+)?(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/g;
const SCRIPT_EXT = /\.(?:[mc]?[jt]sx?)$/;

/** A file that can be a pair member: source code, never a test or test support file,
    never the tool's folder. */
const isMember = (path) =>
	isSource(path) && !isTestTree(path) && !isToolHome(path);

const fail = (why) => {
	throw new Error(why);
};

const firstLine = (error) => String(error?.message ?? error).split("\n")[0];

/** `--manifest <path>` and `--max <n>`; anything else is a broken call. */
function parseArgs(argv) {
	const options = { max: BOUNDARY_PAIRS_MAX };
	for (let i = 0; i < argv.length; i += 2) {
		const [flag, value] = [argv[i], argv[i + 1]];
		if (value === undefined) fail(`${flag} needs a value`);
		if (flag === "--manifest") options.manifest = value;
		else if (flag === "--max") options.max = Number(value);
		else fail(`unknown option ${flag}`);
	}
	if (!options.manifest)
		fail("--manifest <code-review-files.json> is required");
	if (!Number.isInteger(options.max) || options.max < 1)
		fail("--max must be a positive integer");
	return options;
}

/** Reads a changed file at the reviewed revision; null when it is not there (the
    caller counts those as `unread:`). */
const contentReader = (root, revision) => (path) => {
	try {
		return revision
			? execFileSync("git", ["cat-file", "blob", `${revision}:${path}`], {
					cwd: root,
					encoding: "utf8",
					stdio: ["ignore", "pipe", "ignore"],
					maxBuffer: 64 * 1024 * 1024,
				})
			: readFileSync(join(root, path), "utf8");
	} catch {
		return null;
	}
};

const changedLines = (file) => file.added.length + file.removed;

// ---- keys -----------------------------------------------------------------------

/** A name of MIN_KEY_LENGTH or more with two or more parts: camelCase (`statusNote`,
    `crossVerify`) or snake_case (`cross_verify`). A plain single word such as `packet`
    or `marker` names too much to be a boundary key. */
const isKeyName = (s) =>
	s.length >= MIN_KEY_LENGTH &&
	!STOP_KEYS.has(s) &&
	IDENTIFIER.test(s) &&
	MULTI_PART.test(s);

/** A quoted literal that names a path, field, key or value: no spaces, a letter, and
    either path-like (a `/`, or a dot between word characters) or an identifier of
    MIN_KEY_LENGTH or more. Quoting makes a single word (`"disputed"`) deliberate, so
    the multi-part rule is for bare names only. */
const isKeyLiteral = (s) =>
	!STOP_KEYS.has(s) &&
	!/\s|\$\{/.test(s) &&
	/[A-Za-z]/.test(s) &&
	(s.includes("/") ||
		/\w\.\w/.test(s) ||
		(IDENTIFIER.test(s) && s.length >= MIN_KEY_LENGTH));

/** Added lines worth reading for keys: not comments, not import statements. */
const codeLines = (file) =>
	file.added.filter(
		(line) => !COMMENT_LINE.test(line) && !IMPORT_LINE.test(line),
	);

const literalsOf = (line) =>
	[...line.matchAll(LITERAL)].map((m) => m[2]).filter(isKeyLiteral);

const namesOf = (line) => (line.match(NAME_TOKEN) ?? []).filter(isKeyName);

/** The keys an added line writes: an assigned property, or the keys a write call names. */
const writtenKeys = (line) => [
	...[...line.matchAll(ASSIGNMENT)].map((m) => m[1]).filter(isKeyName),
	...(WRITE_CALL.test(line) ? [...literalsOf(line), ...namesOf(line)] : []),
];

/** The keys an added guard line reads: its names and key literals. */
const guardKeys = (line) =>
	GUARD.test(line) ? [...namesOf(line), ...literalsOf(line)] : [];

const keysOf = (file, keysOfLine) =>
	new Set(codeLines(file).flatMap(keysOfLine));

// ---- pair kinds -------------------------------------------------------------------

const pairKey = (a, b, anchor) => `${a}\t${b}\t${anchor}`;

/** The files whose added lines hold each key `keysOfLine` finds. */
function filesByKey(members, keysOfLine) {
	const byKey = new Map();
	for (const file of members)
		for (const key of keysOf(file, keysOfLine)) {
			if (!byKey.has(key)) byKey.set(key, []);
			byKey.get(key).push(file.path);
		}
	return byKey;
}

/** Every unordered pair of `paths`, sorted, sharing `anchor`. */
const allPairs = (paths, anchor) => {
	const sorted = [...paths].sort();
	return sorted.flatMap((a, i) =>
		sorted.slice(i + 1).map((b) => ({ kind: "shared-key", a, b, anchor })),
	);
};

const isCommon = (paths) => paths.length > KEY_MAX_FILES;

function sharedKeyPairs(members) {
	const byLiteral = [...filesByKey(members, literalsOf)];
	return {
		pairs: byLiteral
			.filter(([, paths]) => paths.length >= 2 && !isCommon(paths))
			.flatMap(([literal, paths]) => allPairs(paths, literal)),
		common: byLiteral.filter(([, paths]) => isCommon(paths)).length,
	};
}

function writeReadPairs(members) {
	const readers = filesByKey(members, guardKeys);
	const written = [...filesByKey(members, writtenKeys)].map(
		([key, writers]) => ({ key, writers, readers: readers.get(key) ?? [] }),
	);
	return {
		pairs: written
			.filter(({ readers }) => !isCommon(readers))
			.flatMap(({ key, writers, readers }) =>
				writers.flatMap((a) =>
					readers
						.filter((b) => b !== a)
						.map((b) => ({ kind: "write-read", a, b, anchor: key })),
				),
			),
		common: written.filter(({ readers }) => isCommon(readers)).length,
	};
}

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const isExported = (content, name) =>
	new RegExp(
		`export\\s+(?:default\\s+)?(?:async\\s+)?(?:function\\*?\\s*|const\\s+|let\\s+|var\\s+|class\\s+)${escapeRegex(name)}\\b|export\\s*\\{[^}]*\\b${escapeRegex(name)}\\b[^}]*\\}`,
	).test(content);

/** The nearest top-level declaration at or above line `at`, or undefined. */
const declarationAbove = (lines, at) => {
	for (let i = at; i >= 0; i--) {
		const name = DECLARATION.exec(lines[i])?.[1];
		if (name) return name;
	}
	return undefined;
};

/** The top-level declaration above each added line, found in the file at the reviewed
    revision. */
function enclosingNames(file, lines) {
	const index = new Map();
	lines.forEach((line, i) => {
		if (!index.has(line)) index.set(line, i);
	});
	return file.added
		.filter((added) => added.trim() && index.has(added))
		.map((added) => declarationAbove(lines, index.get(added)))
		.filter(Boolean);
}

/** The exported names a file's change touches: declared on added lines, named by a hunk
    header, or enclosing an added line. */
function changedExports(file, content) {
	const candidates = new Set([
		...[...file.added, ...file.headers]
			.map((line) => DECLARATION.exec(line.trim())?.[1])
			.filter(Boolean),
		...enclosingNames(file, content.split(/\r?\n/)),
	]);
	return [...candidates].filter((name) => isExported(content, name));
}

const stem = (path) => path.replace(SCRIPT_EXT, "");

/** The name an import list entry brings in (`type a`, `a as b` read as `a`). */
const importedName = (part) =>
	part
		.trim()
		.replace(/^type\s+/, "")
		.split(/\s+as\s+/)[0];

/** The named relative imports of a file, as `name -> target path stem`; package
    imports are left out. */
function importsOf(path, content) {
	return [...content.matchAll(IMPORT_NAMED)]
		.filter((m) => m[2].startsWith("."))
		.flatMap((m) => {
			const target = stem(
				posix.normalize(posix.join(posix.dirname(path), m[2])),
			);
			return m[1]
				.split(",")
				.map(importedName)
				.filter(Boolean)
				.map((name) => ({ name, target }));
		});
}

/** True when `importer` imports `name` from the file whose path stem is `own`. */
const importsFrom = (importer, name, own) =>
	importer.imports.some(
		(i) => i.name === name && (i.target === own || `${i.target}/index` === own),
	);

function callPairs(members, contents) {
	const readable = members.filter((file) => contents.get(file.path) != null);
	const importers = readable.map((file) => ({
		path: file.path,
		imports: importsOf(file.path, contents.get(file.path)),
	}));
	return readable.flatMap((file) =>
		changedExports(file, contents.get(file.path)).flatMap((name) =>
			importers
				.filter(
					(i) => i.path !== file.path && importsFrom(i, name, stem(file.path)),
				)
				.map((i) => ({ kind: "call", a: file.path, b: i.path, anchor: name })),
		),
	);
}

// ---- ranking and output ----------------------------------------------------------------

/** How many changed files import each `call` anchor, keyed by exporter and anchor. */
function callerCounts(pairs) {
	const counts = new Map();
	for (const pair of pairs.filter((p) => p.kind === "call")) {
		const key = `${pair.a}\t${pair.anchor}`;
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	return counts;
}

/** The call pairs without general helpers (exports imported by more changed files than
    FAN_OUT_MAX_CALLERS), and how many helper exports were left out. */
function withoutHelpers(calls) {
	const callers = callerCounts(calls);
	const isHelper = (p) =>
		callers.get(`${p.a}\t${p.anchor}`) > FAN_OUT_MAX_CALLERS;
	return {
		pairs: calls.filter((p) => !isHelper(p)),
		helpers: [...callers.values()].filter((n) => n > FAN_OUT_MAX_CALLERS)
			.length,
	};
}

/** A pair's sort key, compared field by field: its tier (a call fan-out first, then
    KIND_ORDER), its fan-out's caller count and exporter size, the fan-out it belongs
    to, the pair's changed lines, and its name. A fan-out stays one block. */
function rankKey(pair, files, callers) {
	const lines = (path) => changedLines(files.get(path));
	const count =
		pair.kind === "call" ? callers.get(`${pair.a}\t${pair.anchor}`) : 0;
	const fanOut = count >= FAN_OUT_MIN_CALLERS;
	return [
		fanOut ? 0 : 1 + KIND_ORDER.indexOf(pair.kind),
		fanOut ? -count : 0,
		fanOut ? -lines(pair.a) : 0,
		fanOut ? `${pair.a}\t${pair.anchor}` : "",
		-(lines(pair.a) + lines(pair.b)),
		pairKey(pair.a, pair.b, pair.anchor),
	];
}

const compareKeys = (x, y) => {
	for (let i = 0; i < x.length; i++) {
		if (x[i] === y[i]) continue;
		return typeof x[i] === "string"
			? x[i].localeCompare(y[i], "en")
			: x[i] - y[i];
	}
	return 0;
};

/** Pairs ranked by rankKey; the same files and anchor are kept once, under their
    highest rank. */
function rankPairs(pairs, files) {
	const callers = callerCounts(pairs);
	const ranked = pairs
		.map((pair) => ({ pair, key: rankKey(pair, files, callers) }))
		.sort((x, y) => compareKeys(x.key, y.key))
		.map(({ pair }) => pair);
	const seen = new Set();
	return ranked.filter((pair) => {
		const key = pairKey(...[pair.a, pair.b].sort(), pair.anchor);
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

/** The header and block lines for the ranked pairs under the cap. */
function report(ranked, max, { common, helpers, unread }) {
	const shown = ranked.slice(0, max);
	return [
		"---boundary-pairs-status--- ok",
		"heuristic: regex over the net diff's added lines; call pairs read JS/TS import statements only",
		`boundary_pairs: ${shown.length}`,
		`dropped: ${ranked.length - shown.length} pair(s) over the cap`,
		`common: ${common} key(s) on more than ${KEY_MAX_FILES} files left out`,
		`helpers: ${helpers} export(s) over the fan-out ceiling`,
		...(unread
			? [
					`unread: ${unread} changed file(s) not readable at the reviewed revision or in the diff`,
				]
			: []),
		"---boundary-pairs---",
		...shown.map((p) => `${p.kind}\t${p.a}\t${p.b}\t${p.anchor}`),
	];
}

/** The report lines for the parsed net change: `files` and `unparsed` as
    netPatchedFiles returns them, `read` a path's text at the reviewed revision (null
    when it is not there), `max` the row cap. */
export function pairsReport({ files, unparsed }, read, max) {
	const members = [...files.values()].filter((file) => isMember(file.path));
	const contents = new Map(members.map((file) => [file.path, read(file.path)]));
	const shared = sharedKeyPairs(members);
	const writeRead = writeReadPairs(members);
	const calls = withoutHelpers(callPairs(members, contents));
	const ranked = rankPairs(
		[...writeRead.pairs, ...shared.pairs, ...calls.pairs],
		files,
	);
	const common = shared.common + writeRead.common;
	const unread =
		[...contents.values()].filter((c) => c == null).length + unparsed.length;
	return report(ranked, max, { common, helpers: calls.helpers, unread });
}

/** The boundary pairs of the reviewed change, as the CLI's stdout. Throws on a broken read. */
function boundaryPairs(argv, cwd) {
	const options = parseArgs(argv);
	const manifest = readManifest(options.manifest);
	const root = gitRoot(cwd);
	return pairsReport(
		netPatchedFiles(manifest, root),
		contentReader(root, reviewedRevision(manifest)),
		options.max,
	)
		.map((line) => `${line}\n`)
		.join("");
}

if (isMain(import.meta.url)) {
	try {
		process.stdout.write(boundaryPairs(process.argv.slice(2), process.cwd()));
	} catch (error) {
		process.stdout.write(
			`---boundary-pairs-status--- broken: ${firstLine(error)}\n`,
		);
		process.exitCode = 1;
	}
}
