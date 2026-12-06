// extract-cases.mjs: a generic case extractor for a private eval pack. It turns a list
// of past commits of any repository into case JSON files. It only reads git: it never
// runs the project's code, and git runs with no external diff or text conversion.
//
//   node extract-cases.mjs --repo <path> --fixes <list.json> --out <pack-dir>
//
// The list holds [{ id, fix_sha, kind: bug|clean, holdout?: true }].
// - bug: a case whose `ref` is the fix's parent (the commit before the fix), and whose
//   `ground_truth` is the fix's subject and changed files: per file the added and
//   deleted line counts (`git show --numstat`) and the hunk ranges
//   (`{ old_start, old_lines, new_start, new_lines }`, from `git show --unified=0`).
// - clean: a false-positive control at that commit (`ref` is the commit itself), with
//   no ground-truth defect.
// Each case goes to <out>/cases/<id>.json, or to <out>/holdout/<id>.json when it is a
// holdout, never both.
//
// An --out inside the Odin repository is refused (exit 2), so private cases never land
// in it. A bad list entry, or a commit git cannot read, is broken (exit 1): every entry
// is read before any file is written, so a broken run writes nothing. An id listed twice,
// in any letter case, is broken too. Exit 0 when the
// cases are written, 2 on a usage error.
//
// Importable: extractCases.

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { numstatRecords } from "../../skills/_shared/git-path.mjs";
import { isMain } from "../../skills/_shared/is-main.mjs";
import { realPath } from "../../skills/_shared/real-path.mjs";

const ODIN_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const USAGE =
	"usage: extract-cases.mjs --repo <path> --fixes <list.json> --out <pack-dir>";
const KINDS = ["bug", "clean"];
const SAFE_ID = /^[\w.-]+$/;
const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

class UsageError extends Error {}

/** git's stdout in `repo`, or a thrown error naming `what`. */
function git(repo, args, what) {
	const res = spawnSync("git", ["--no-pager", ...args], {
		cwd: repo,
		encoding: "utf-8",
		maxBuffer: 64 * 1024 * 1024,
	});
	if (res.status !== 0)
		throw new Error(
			`${what}: git ${args[0]} failed: ${
				String(res.stderr ?? res.error)
					.trim()
					.split("\n")[0]
			}`,
		);
	return res.stdout;
}

// --no-renames: a renamed file is a delete plus an add, each a plain numstat record with
// its own path, so neither side drops out of ground_truth.files.
const SHOW = [
	"show",
	"--no-ext-diff",
	"--no-textconv",
	"--no-color",
	"--no-renames",
];

/** The full SHA of `rev` as a commit. */
const commitOf = (repo, rev, what) =>
	git(
		repo,
		["rev-parse", "--verify", "--quiet", `${rev}^{commit}`],
		what,
	).trim();

/** Per file of `git show --numstat -z` output: `{ path, added, deleted }` (a binary file
    counts 0 lines). A record with no path is broken, naming `what`, never dropped. */
export function parseNumstat(out, what) {
	const records = numstatRecords(out);
	const bare = records.find((r) => !r.path);
	if (bare)
		throw new Error(
			`${what}: git gave a file record with no path (${bare.added}\t${bare.deleted})`,
		);
	return records;
}

/** Per file of `sha`: `{ path, added, deleted }` from --numstat. */
const numstat = (repo, sha, what) =>
	parseNumstat(
		git(repo, [...SHOW, "--format=", "--numstat", "-z", sha], what),
		what,
	);

/** A hunk header's count: git leaves it out when it is 1. */
const countOf = (text) => (text === undefined ? 1 : Number(text));

/** The hunk ranges of `path` in `sha`. */
function hunks(repo, sha, path, what) {
	const out = git(
		repo,
		[...SHOW, "--format=", "--unified=0", sha, "--", path],
		what,
	);
	return out
		.split("\n")
		.map((line) => HUNK.exec(line))
		.filter(Boolean)
		.map(([, os, ol, ns, nl]) => ({
			old_start: Number(os),
			old_lines: countOf(ol),
			new_start: Number(ns),
			new_lines: countOf(nl),
		}));
}

/** The bug case of fix `sha`: at its parent, with its changed lines and subject. */
function bugCase(repo, entry, sha, what) {
	const parent = commitOf(repo, `${sha}^`, `${what}: the fix has no parent`);
	const files = numstat(repo, sha, what).map((f) => ({
		...f,
		hunks: hunks(repo, sha, f.path, what),
	}));
	const subject = git(repo, ["log", "-1", "--format=%s", sha], what).trim();
	return {
		id: entry.id,
		kind: "bug",
		ref: parent,
		fix_sha: sha,
		ground_truth: { subject, files },
	};
}

/** What is wrong with list entry `e`, or null. */
const ENTRY_RULES = [
	[
		(e) => typeof e?.id === "string" && SAFE_ID.test(e.id),
		"id must be letters, digits, '.', '_' or '-'",
	],
	[(e) => typeof e.fix_sha === "string" && e.fix_sha !== "", "no fix_sha"],
	[(e) => KINDS.includes(e.kind), "kind must be bug or clean"],
	[
		(e) => [undefined, true, false].includes(e.holdout),
		"holdout must be true or false",
	],
];

/** What is wrong with list entry `e`, or null. */
const entryProblem = (e) => ENTRY_RULES.find(([ok]) => !ok(e))?.[1] ?? null;

/** One entry's case and where it goes: `{ dir, kase }`. */
function caseOf(repo, entry) {
	const what = `fix ${entry.id}`;
	const problem = entryProblem(entry);
	if (problem) throw new Error(`${what}: ${problem}`);
	const sha = commitOf(
		repo,
		entry.fix_sha,
		`${what}: unknown commit ${entry.fix_sha}`,
	);
	const kase =
		entry.kind === "bug"
			? bugCase(repo, entry, sha, what)
			: { id: entry.id, kind: "clean", ref: sha, ground_truth: { files: [] } };
	return { dir: entry.holdout ? "holdout" : "cases", kase };
}

/** Whether `path` is the Odin repository or inside it (any case on Windows). */
function insideOdin(path) {
	const rel = relative(realPath(ODIN_ROOT), realPath(path));
	return !rel.startsWith("..") && !/^[A-Za-z]:/.test(rel);
}

/** Extracts every case of `fixes` from `repo` into `out`; returns the written paths.
    Throws a UsageError for an --out inside Odin, an Error when broken. */
export function extractCases({ repo, fixes, out }) {
	if (insideOdin(out))
		throw new UsageError(
			`--out ${out} is inside the Odin repository; private cases never go there`,
		);
	if (!Array.isArray(fixes))
		throw new Error("the fix list is not a JSON array");
	// Ids compare case-insensitively: `Auth-1` and `auth-1` are one file on a
	// case-insensitive disk, so one would silently overwrite the other.
	const ids = fixes.map((f) => f?.id);
	const keys = ids.map((id) =>
		typeof id === "string" ? id.toLowerCase() : id,
	);
	const twice = keys.findIndex((key, i) => keys.indexOf(key) !== i);
	if (twice !== -1) throw new Error(`fix ${ids[twice]}: listed twice`);
	const cases = fixes.map((entry) => caseOf(repo, entry));
	return cases.map(({ dir, kase }) => writeCase(out, dir, kase));
}

/** Removes every earlier copy of case `id` in both folders, in any letter case, so a
    flipped holdout flag never leaves the case in both and a renamed id never keeps the
    old name (a case-insensitive disk keeps a file's first spelling on overwrite). */
function removeCopies(out, id) {
	const name = `${id.toLowerCase()}.json`;
	for (const dir of ["cases", "holdout"]) {
		const folder = join(out, dir);
		if (!existsSync(folder)) continue;
		for (const file of readdirSync(folder))
			if (file.toLowerCase() === name)
				rmSync(join(folder, file), { force: true });
	}
}

/** Writes `kase` to `<out>/<dir>/<id>.json`, earlier copies removed (removeCopies).
    Returns the written path. */
function writeCase(out, dir, kase) {
	removeCopies(out, kase.id);
	const path = join(out, dir, `${kase.id}.json`);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(kase, null, 2)}\n`);
	return path;
}

const FLAGS = ["repo", "fixes", "out"];

/** The `--flag value` pairs of `argv` as [name, value]. */
const pairs = (argv) =>
	argv
		.filter((_, i) => i % 2 === 0)
		.map((flag, i) => [flag.replace(/^--/, ""), argv[i * 2 + 1], flag]);

/** The `--flag value` options; a missing or unknown one is a usage error. */
function options(argv) {
	const bad = pairs(argv).find(
		([name, value]) => !FLAGS.includes(name) || value === undefined,
	);
	if (bad) throw new UsageError(`bad option: ${bad[2]}`);
	const opts = Object.fromEntries(pairs(argv));
	const missing = FLAGS.find((flag) => !opts[flag]);
	if (missing) throw new UsageError(`missing --${missing}`);
	return opts;
}

/** The parsed fix list at `path`; throws naming it. */
function readFixes(path) {
	try {
		return JSON.parse(readFileSync(path, "utf-8"));
	} catch (error) {
		throw new Error(`unreadable fix list ${path}: ${error.message}`);
	}
}

/** Prints why the run stopped and exits: 2 on a usage error, 1 when broken. */
function fail(error) {
	const usage = error instanceof UsageError;
	console.error(
		usage
			? `extract-cases: ${error.message}\n${USAGE}`
			: `extract-cases: broken: ${error.message}`,
	);
	process.exit(usage ? 2 : 1);
}

function main(argv) {
	try {
		const opts = options(argv);
		const fixes = readFixes(opts.fixes);
		const written = extractCases({ repo: opts.repo, fixes, out: opts.out });
		for (const path of written) console.log(`wrote ${path}`);
	} catch (error) {
		fail(error);
	}
}

if (isMain(import.meta.url)) main(process.argv.slice(2));
