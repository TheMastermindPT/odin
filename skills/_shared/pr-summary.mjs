// pr-summary.mjs — the factual body of a feature's PR (S25-pr-summary, D25). The pr
// skill runs it in the feature's checkout and replaces only the two agent marker lines
// (Summary, Open decisions); every other line comes from git, the artifacts and the
// cycle log, never from the agent.
//
// CLI: `node pr-summary.mjs --base <rev> --design <path> [--review <path>]...
// [--validation <path>]... [--branch <name>] [--evidence <card.md>]` prints the body on
// stdout. Sections, in order: Summary (marker), Evidence (only with `--evidence`: the
// `odin evidence` card file's content), Lane, Slices, Fix commits, Reviews, Validation,
// Cycle metrics, Open decisions (marker). Without `--evidence` the body is what it was
// before the flag existed. The body is read by others, so it names no folder of this
// computer: the cycle logs are counted, and a report is named from the top of the
// checkout on, or only by its name when it lies elsewhere. What commits, the lane and the
// evidence card say goes in as it is: pr-text.mjs checks the finished body.
//
// A bad call or broken input (an evidence card that cannot be read or is empty among
// them) prints `pr-summary: broken: <detail>` on stderr, nothing on stdout, exit 2 —
// never a partial body (degrade-distinguishes-broken). Slice and fix commits are told
// apart by commit-marks.mjs, the reading `odin evidence` shares.
//
// Importable: runCli.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { commitsSince, evidenceOf, git, reviewOf } from "./commit-marks.mjs";
import { runCli as cycleReader, readCommonDir } from "./cycles.mjs";
import { parseFrontmatter } from "./frontmatter.mjs";
import { isMain } from "./is-main.mjs";
import { laneOf } from "./lane.mjs";
import { shownPath } from "./real-path.mjs";

const SINGLE = new Set(["--base", "--design", "--branch", "--evidence"]);
const REPEATED = new Map([
	["--review", "reviews"],
	["--validation", "validations"],
]);

const isOption = (name) => SINGLE.has(name) || REPEATED.has(name);

/** True when `value` cannot be an option's value (absent, empty, an option). */
const missingValue = (value) =>
	value === undefined || value === "" || value.startsWith("--");

/** Stores one option's value: repeated options collect, others keep the last. */
function setOption(opts, name, value) {
	if (REPEATED.has(name)) opts[REPEATED.get(name)].push(value);
	else opts[name.slice(2)] = value;
}

/** The options from `argv`; throws on an unknown option or a missing value. */
function parseArgs(argv) {
	const opts = { reviews: [], validations: [] };
	for (let i = 0; i < argv.length; i += 2) {
		const [name, value] = [argv[i], argv[i + 1]];
		if (!isOption(name)) throw new Error(`unknown option: ${name}`);
		if (missingValue(value)) throw new Error(`${name} needs a value`);
		setOption(opts, name, value);
	}
	for (const required of ["base", "design"])
		if (opts[required] === undefined)
			throw new Error(`--${required} is required`);
	return opts;
}

function checkRepository(cwd) {
	const res = git(cwd, ["rev-parse", "--git-common-dir"]);
	const repo = readCommonDir({ ...res, out: res.out.trim() }, cwd);
	if (repo.problem) throw new Error(repo.problem);
	if (repo.outside) throw new Error(`not a git repository: ${cwd}`);
}

function checkBase(cwd, base) {
	const res = git(cwd, [
		"rev-parse",
		"--verify",
		"--quiet",
		`${base}^{commit}`,
	]);
	if (res.status !== 0) throw new Error(`base is not a commit: ${base}`);
}

function sliceLines({ short, message }) {
	const lines = [`- ${short} ${message.split("\n")[0]}`];
	const evidence = evidenceOf(message);
	if (evidence.length === 0) lines.push("  no evidence lines");
	for (const para of evidence)
		for (const line of para.split("\n")) lines.push(`  ${line}`);
	return lines;
}

function readText(kind, path) {
	try {
		return readFileSync(path, "utf-8");
	} catch (err) {
		throw new Error(`cannot read ${kind} ${path} (${err.code ?? err.message})`);
	}
}

/** The design's frontmatter. One that opens but never closes is broken, never
    "no feature lane" (the same closing rule parseFrontmatter applies). */
function designFrontmatter(path) {
	const text = readText("design", path);
	if (text.startsWith("---") && text.indexOf("\n---", 3) === -1)
		throw new Error(`design ${path} has an unterminated frontmatter`);
	return parseFrontmatter(text);
}

/** The two Lane lines; a missing or broken feature lane is `normal` (**Lanes**). */
function laneLines(fm) {
	if (!Object.hasOwn(fm, "lane"))
		return ["lane: normal", "why: no feature lane"];
	const lane = laneOf(fm.lane);
	if (lane === null)
		return ["lane: normal", `why: broken feature lane: ${fm.lane}`];
	const why = Object.hasOwn(fm, "lane_reasons")
		? fm.lane_reasons
		: "no lane reasons";
	return [`lane: ${lane}`, `why: ${why}`];
}

/** The top folder of the checkout `cwd` is in; `cwd` itself where git names none. */
function topOf(cwd) {
	const res = git(cwd, ["rev-parse", "--show-toplevel"]);
	return res.status === 0 ? res.out.trim() : cwd;
}

/** `- <path>: <field> <value>` per file, its path from `top` on; throws when a file
    lacks the field. */
function outcomeLines(kind, paths, field, { cwd, top }) {
	return paths.map((path) => {
		const fm = parseFrontmatter(readText(kind, path));
		if (!Object.hasOwn(fm, field) || fm[field] === "")
			throw new Error(`${kind} ${path} has no ${field}`);
		return `- ${shownPath(resolve(cwd, path), top)}: ${field} ${fm[field]}`;
	});
}

/** The `## Evidence` section of the card file at `path`, or none without one; throws
    when the card cannot be read or holds nothing. */
function evidenceSections(path) {
	if (path === undefined) return [];
	const card = readText("evidence", path).trimEnd();
	if (card.trim() === "") throw new Error(`evidence ${path} is empty`);
	return [["## Evidence", card]];
}

function cycleLines(cwd, branch) {
	try {
		const out = cycleReader(
			branch === undefined ? [] : ["--branch", branch],
			cwd,
			true,
		);
		return out.split("\n").filter(Boolean);
	} catch (err) {
		throw new Error(`cycles: ${err?.message ?? err}`);
	}
}

/** The PR body for `argv` run in `cwd`; throws a broken detail. */
export function runCli(argv, cwd) {
	const opts = parseArgs(argv);
	checkRepository(cwd);
	checkBase(cwd, opts.base);
	const commits = commitsSince(cwd, opts.base);
	const lane = laneLines(designFrontmatter(opts.design));
	const marked = commits.map((c) => ({ ...c, review: reviewOf(c) }));
	const fixes = marked.filter((c) => c.review !== null);
	const slices = marked.filter((c) => c.review === null);
	const at = { cwd, top: topOf(cwd) };
	const reviews = outcomeLines("review", opts.reviews, "merge_status", at);
	const validations = outcomeLines(
		"validation",
		opts.validations,
		"verdict",
		at,
	);
	const cycles = cycleLines(cwd, opts.branch);
	const evidence = evidenceSections(opts.evidence);
	const sections = [
		["## Summary", "<!-- odin:agent summary -->"],
		...evidence,
		["## Lane", ...lane],
		["## Slices", ...slices.flatMap(sliceLines)],
		[
			"## Fix commits",
			`fix rounds: ${fixes.length}`,
			...fixes.map(
				(c) => `- ${c.short} ${c.message.split("\n")[0]} (review: ${c.review})`,
			),
		],
		["## Reviews", ...(reviews.length > 0 ? reviews : ["reviews: none"])],
		[
			"## Validation",
			...(validations.length > 0 ? validations : ["validation: none"]),
		],
		["## Cycle metrics", ...cycles],
		["## Open decisions", "<!-- odin:agent open-decisions -->"],
	];
	return `${sections.map((lines) => lines.join("\n")).join("\n\n")}\n`;
}

if (isMain(import.meta.url)) {
	try {
		process.stdout.write(runCli(process.argv.slice(2), process.cwd()));
	} catch (err) {
		process.stderr.write(`pr-summary: broken: ${err?.message ?? err}\n`);
		process.exitCode = 2;
	}
}
