// compare-evals.mjs: the eval scorecard, built from run results, and the stop rule the
// runners call between trials. It runs no model and files nothing.
//
//   node compare-evals.mjs [--json] <result.json | folder>...
//   node compare-evals.mjs --should-stop <result.json> [--batch <folder>]
//
// A run result is one trial's JSON: { case_id, arm, trial, plugin_name, plugin_sha,
// model_id, grade: { checks, score 0..1, calibration? }, cost: { input_tokens,
// output_tokens, usd }, wall_ms, odin_bugs: [{ kind, detail }], status: ok|aborted,
// harness_errors?: [{ kind: runner|worktree, detail }] }. A folder means every .json
// file in it.
//
// The scorecard (Markdown, or JSON with --json) holds, per arm, the case count, the
// trials per case (k), each case's mean, spread and range, the cost and the wall time;
// per case and pair of arms, a comparison; the aborted runs apart, never scored; and
// last, `## Odin bugs spotted`, every odin_bugs item of every trial grouped by kind,
// scrubbed with the ODIN_PRIVATE_TERMS terms (odin-issue.mjs's private terms).
// The noise rule: a difference is within noise when either arm has k < 3 for the case,
// or the two arms' score ranges (lowest to highest trial) overlap or touch.
// The scorecard is broken (exit 1), never partial, when a result cannot be read, misses
// a field (plugin_name, plugin_sha and model_id above all: never dropped), or when one
// arm holds results of more than one plugin_sha, when two results share one
// (arm, case_id, trial) (one real file named twice counts once), or the private terms
// file cannot be read. Every printed case_id and file path is scrubbed. Cases group by
// the raw case_id; scrubbing touches only the printed label, and when two raw ids scrub
// to one label, each label gets `#` plus 8 hex digits of the raw id's HMAC-SHA256 keyed
// with the private terms (stable within a scorecard, never a plain hash of the id), so
// two cases never merge into one. Exit 0 when ok, 2 on a usage error.
//
// --should-stop prints `stop: <reason>` and exits 1 when the result shows a bug that
// breaks the measurement: a hook error, a CLI error or a crash; `broken` bugs in two or
// more trials of the batch so far (the --batch folder's results plus this one); a Gate 2
// calibration agreement below 90%; a broken runner or worktree; or a result (or batch
// entry) it cannot read or the scorecard would reject. Otherwise it prints `continue` and exits 0: an ordinary miss never stops a run.
//
// Importable: buildScorecard, renderScorecard, shouldStop.

import { createHmac } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { isMain } from "../../skills/_shared/is-main.mjs";
import {
	privateTermPattern,
	privateTerms,
} from "../../skills/_shared/odin-issue.mjs";
import { realPath } from "../../skills/_shared/real-path.mjs";

const IDENTITY = ["plugin_name", "plugin_sha", "model_id"];
const BUG_KINDS = [
	"broken",
	"hook-error",
	"cli-error",
	"crash",
	"bad-citation",
	"timeout",
];
const MIN_K = 3;
const MIN_CALIBRATION = 0.9;
const NOISE_RULE = `Noise rule: a difference is within noise when either arm has k < ${MIN_K} trials of the case, or the two arms' score ranges (lowest to highest trial) overlap or touch.`;
const USAGE =
	"usage: compare-evals.mjs [--json] <result.json | folder>...\n       compare-evals.mjs --should-stop <result.json> [--batch <folder>]";

const isText = (v) => typeof v === "string" && v.length > 0;
const isNumber = (v) => typeof v === "number" && Number.isFinite(v);
const isScore = (v) => isNumber(v) && v >= 0 && v <= 1;
const HARNESS_KINDS = ["runner", "worktree"];
const isBug = (b) =>
	BUG_KINDS.includes(b?.kind) && typeof b.detail === "string";
const isHarnessError = (e) =>
	HARNESS_KINDS.includes(e?.kind) && typeof e.detail === "string";
const isCost = (c) =>
	isNumber(c?.input_tokens) && isNumber(c.output_tokens) && isNumber(c.usd);

/** What is wrong with `r.odin_bugs`, or null. An unknown kind is named. */
function bugsProblem(r) {
	if (!Array.isArray(r.odin_bugs))
		return `odin_bugs needs { kind: ${BUG_KINDS.join("|")}, detail }`;
	const unknown = r.odin_bugs.find((b) => !BUG_KINDS.includes(b?.kind));
	if (unknown) return `unknown bug kind ${String(unknown?.kind)}`;
	return r.odin_bugs.every(isBug)
		? null
		: `odin_bugs needs { kind: ${BUG_KINDS.join("|")}, detail }`;
}

/** What is wrong with the optional `r.harness_errors`, or null. */
const harnessProblem = (r) =>
	r.harness_errors === undefined ||
	(Array.isArray(r.harness_errors) && r.harness_errors.every(isHarnessError))
		? null
		: `harness_errors needs [{ kind: ${HARNESS_KINDS.join("|")}, detail }]`;

/** The first problem of an ok result's measured fields, or null. */
const measureProblem = (r) =>
	[
		[isScore(r.grade?.score), "grade.score (a number from 0 to 1)"],
		[isCost(r.cost), "cost { input_tokens, output_tokens, usd }"],
		[isNumber(r.wall_ms), "wall_ms"],
	].find(([ok]) => !ok)?.[1] ?? null;

/** What is missing or wrong in run result `r`, or null when it is usable. */
function resultProblem(r) {
	const missing = [...IDENTITY, "case_id", "arm"].find((f) => !isText(r?.[f]));
	if (missing) return `no ${missing}`;
	if (!Number.isInteger(r.trial)) return "no trial number";
	if (!["ok", "aborted"].includes(r.status))
		return "status is not ok or aborted";
	const problem = bugsProblem(r) ?? harnessProblem(r);
	if (problem) return problem;
	return r.status === "ok" ? measureProblem(r) : null;
}

/** The first repeated `(arm, case_id, trial)` of `read`, as a broken reason naming
    both files, or null: a copied result never counts as another trial. */
function duplicateTrial(read) {
	const seen = new Map();
	for (const { file, data } of read) {
		const key = JSON.stringify([data.arm, data.case_id, data.trial]);
		const first = seen.get(key);
		if (first !== undefined)
			return `duplicate trial ${data.arm} / ${data.case_id} / ${data.trial} in ${first} and ${file}`;
		seen.set(key, file);
	}
	return null;
}

const groupBy = (items, key) => {
	const groups = new Map();
	for (const item of items) {
		const k = key(item);
		groups.set(k, [...(groups.get(k) ?? []), item]);
	}
	return groups;
};

const sum = (values) => values.reduce((s, v) => s + v, 0);
const mean = (values) => sum(values) / values.length;
const round = (v) => Math.round(v * 10_000) / 10_000;

/** The sample standard deviation; 0 for one value. */
const spread = (values) => {
	if (values.length < 2) return 0;
	const m = mean(values);
	return Math.sqrt(sum(values.map((v) => (v - m) ** 2)) / (values.length - 1));
};

/** One case's scores summarised: { n, mean, sd, min, max }. */
const caseStats = (scores) => ({
	n: scores.length,
	mean: round(mean(scores)),
	sd: round(spread(scores)),
	min: Math.min(...scores),
	max: Math.max(...scores),
});

/** `k` as text: one number when every case ran the same trials, else `lo-hi`. */
const kText = (counts) => {
	const lo = Math.min(...counts);
	const hi = Math.max(...counts);
	return lo === hi ? String(lo) : `${lo}-${hi}`;
};

/** One arm's summary over its scored results; cases group by the raw case_id and
    are keyed by `label(case_id)`. */
function armSummary(results, label) {
	const byCase = groupBy(results, (r) => r.case_id);
	const per_case = Object.fromEntries(
		[...byCase].map(([id, rs]) => [
			label(id),
			caseStats(rs.map((r) => r.grade.score)),
		]),
	);
	const usd = round(sum(results.map((r) => r.cost.usd)));
	const wall = sum(results.map((r) => r.wall_ms));
	return {
		cases: byCase.size,
		k: kText(Object.values(per_case).map((c) => c.n)),
		per_case,
		cost: {
			usd,
			mean_usd: round(usd / results.length),
			input_tokens: sum(results.map((r) => r.cost.input_tokens)),
			output_tokens: sum(results.map((r) => r.cost.output_tokens)),
		},
		wall_ms: { total: wall, mean: Math.round(wall / results.length) },
	};
}

/** The comparison of arms `a` and `b` on one case. */
function compareCase(caseId, [a, sa], [b, sb]) {
	const overlap = sa.min <= sb.max && sb.min <= sa.max;
	const noise = sa.n < MIN_K || sb.n < MIN_K || overlap;
	const diff = round(sb.mean - sa.mean);
	const ahead = diff >= 0 ? b : a;
	return {
		case_id: caseId,
		arms: [a, b],
		diff,
		noise,
		verdict: noise
			? "difference within noise"
			: `${ahead} ahead by ${Math.abs(diff).toFixed(2)}`,
	};
}

/** Every case's comparison for each pair of arms that both ran it. */
function comparisons(arms) {
	const names = Object.keys(arms).sort();
	const out = [];
	for (const [i, a] of names.entries())
		for (const b of names.slice(i + 1))
			for (const id of Object.keys(arms[a].per_case).sort())
				if (arms[b].per_case[id])
					out.push(
						compareCase(
							id,
							[a, arms[a].per_case[id]],
							[b, arms[b].per_case[id]],
						),
					);
	return out;
}

/** The arms that hold results of more than one plugin_sha, as a broken reason. */
function mixedShas(results) {
	const mixed = [...groupBy(results, (r) => r.arm)]
		.map(([arm, rs]) => [arm, [...new Set(rs.map((r) => r.plugin_sha))]])
		.filter(([, shas]) => shas.length > 1);
	if (mixed.length === 0) return null;
	const named = mixed.map(([arm, shas]) => `${arm}: ${shas.join(", ")}`);
	return `mixed plugin_sha in one arm (${named.join("; ")}): never mix runs from before and after a fix`;
}

/** `text` with each private term replaced by `<private>`. */
const scrub = (text, terms) =>
	terms.reduce(
		(out, t) => out.replace(privateTermPattern(t), "<private>"),
		text,
	);

/** The printed label of each raw case_id: scrubbed, and when two raw ids scrub to
    one label, each of them gets `#` and at least the first 8 hex digits of its raw
    id's HMAC-SHA256 keyed with the private terms (extended or counter-salted if
    already taken by a singleton or another label), so the cases stay apart without
    naming the raw id: a reader without the terms cannot test a guessed id against it. */
function caseLabels(ids, terms) {
	const raw = [...new Set(ids)];
	const byLabel = groupBy(raw, (id) => scrub(id, terms));
	const key = terms.join("\n");
	const labels = new Map();
	const used = new Set();
	for (const [label, group] of byLabel) {
		if (group.length === 1) {
			labels.set(group[0], label);
			used.add(label);
		}
	}
	const colliding = [...byLabel]
		.filter(([, group]) => group.length > 1)
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
	for (const [label, group] of colliding) {
		for (const id of [...group].sort()) {
			const chosen = uniqueLabel(key, label, id, used);
			labels.set(id, chosen);
			used.add(chosen);
		}
	}
	return (id) => labels.get(id);
}

const uniqueLabel = (key, label, id, used) => {
	const full = createHmac("sha256", key).update(id).digest("hex");
	for (let len = 8; len <= full.length; len++) {
		const candidate = `${label}#${full.slice(0, len)}`;
		if (!used.has(candidate)) return candidate;
	}
	for (let attempt = 1; ; attempt++) {
		const digest = createHmac("sha256", key)
			.update(`${id}\0${attempt}`)
			.digest("hex")
			.slice(0, 8);
		const candidate = `${label}#${digest}`;
		if (!used.has(candidate)) return candidate;
	}
};

/** Every odin bug of every trial, grouped by kind, scrubbed. */
function bugsByKind(results, terms, label) {
	const bugs = {};
	for (const r of results)
		for (const bug of r.odin_bugs)
			(bugs[bug.kind] ??= []).push({
				case_id: label(r.case_id),
				arm: r.arm,
				trial: r.trial,
				detail: scrub(bug.detail, terms),
			});
	return bugs;
}

const brokenCard = (reason) => ({ status: "broken", broken: reason });

/** The first unusable result, as a broken reason naming its file. */
const firstProblem = (read) => {
	for (const { file, data } of read) {
		const problem = resultProblem(data);
		if (problem) return `${file}: ${problem}`;
	}
	return null;
};

/** The scorecard of `read` ([{ file, data }]); `terms` are the private terms (default:
    the ODIN_PRIVATE_TERMS file, which throws when unreadable). */
export function buildScorecard(read, { terms: given } = {}) {
	const terms = given ?? privateTerms();
	const problem =
		firstProblem(read) ??
		duplicateTrial(read) ??
		mixedShas(read.map((r) => r.data));
	if (problem) return brokenCard(scrub(problem, terms));
	return okCard(read, terms);
}

/** The scorecard of the usable results `read`. Grouping uses the raw case_id; only
    the printed fields (case labels, files, bug details) are scrubbed. */
function okCard(read, terms) {
	const all = read.map((r) => r.data);
	const label = caseLabels(
		all.map((r) => r.case_id),
		terms,
	);
	const scored = all.filter((r) => r.status === "ok");
	const arms = Object.fromEntries(
		[...groupBy(scored, (r) => r.arm)].map(([arm, rs]) => [
			arm,
			armSummary(rs, label),
		]),
	);
	return {
		status: "ok",
		noise_rule: NOISE_RULE,
		arms,
		comparisons: comparisons(arms),
		aborted: read
			.filter(({ data }) => data.status === "aborted")
			.map(({ file, data }) => ({
				case_id: label(data.case_id),
				arm: data.arm,
				trial: data.trial,
				file: scrub(file, terms),
			})),
		bugs: bugsByKind(all, terms, label),
	};
}

const armLines = (name, arm) => [
	`### ${name}`,
	"",
	`- cases: ${arm.cases}, trials per case (k): ${arm.k}`,
	`- cost: $${arm.cost.usd} total, $${arm.cost.mean_usd} per trial (${arm.cost.input_tokens} in, ${arm.cost.output_tokens} out tokens)`,
	`- wall time: ${arm.wall_ms.total} ms total, ${arm.wall_ms.mean} ms per trial`,
	"",
	"| case | n | mean | sd | range |",
	"| --- | --- | --- | --- | --- |",
	...Object.entries(arm.per_case).map(
		([id, c]) => `| ${id} | ${c.n} | ${c.mean} | ${c.sd} | ${c.min}-${c.max} |`,
	),
	"",
];

const comparisonLines = (list) => [
	"## Per case",
	"",
	"| case | arms | difference | verdict |",
	"| --- | --- | --- | --- |",
	...list.map(
		(c) =>
			`| ${c.case_id} | ${c.arms.join(" vs ")} | ${c.diff} | ${c.verdict} |`,
	),
	"",
];

const abortedLines = (list) => [
	"## Aborted",
	"",
	...(list.length === 0
		? ["- none"]
		: list.map(
				(a) => `- ${a.case_id} / ${a.arm} / trial ${a.trial} (${a.file})`,
			)),
	"",
];

const bugLines = (bugs) => {
	const kinds = Object.keys(bugs).sort();
	return [
		"## Odin bugs spotted",
		"",
		...(kinds.length === 0 ? ["- none"] : []),
		...kinds.flatMap((kind) => [
			`### ${kind}`,
			"",
			...bugs[kind].map(
				(b) => `- ${b.case_id} / ${b.arm} / trial ${b.trial}: ${b.detail}`,
			),
			"",
		]),
	];
};

/** The scorecard as Markdown. */
export function renderScorecard(card) {
	if (card.status !== "ok")
		return `# Eval scorecard\n\nstatus: broken: ${card.broken}\n`;
	return [
		"# Eval scorecard",
		"",
		NOISE_RULE,
		"",
		"## Per arm",
		"",
		...Object.entries(card.arms).flatMap(([name, arm]) => armLines(name, arm)),
		...comparisonLines(card.comparisons),
		...abortedLines(card.aborted),
		...bugLines(card.bugs),
	].join("\n");
}

// An own-property lookup only: an inherited key such as `constructor` is never a crash.
const CRASHES = {
	"hook-error": "a hook error",
	"cli-error": "a CLI error",
	crash: "a crash",
};
const isCrash = (kind) => Object.hasOwn(CRASHES, kind);

const hasBroken = (r) => r.odin_bugs.some((b) => b.kind === "broken");

/** The stop reasons a usable result alone shows. */
const ownReasons = (result) => {
	const reasons = result.odin_bugs
		.filter((b) => isCrash(b.kind))
		.map((b) => `${CRASHES[b.kind]}: ${b.detail}`);
	const agreement = result.grade?.calibration?.agreement;
	if (isNumber(agreement) && agreement < MIN_CALIBRATION)
		reasons.push(
			`Gate 2 calibration ${agreement} is below ${MIN_CALIBRATION * 100}%`,
		);
	for (const e of result.harness_errors ?? [])
		reasons.push(`broken ${e.kind}: ${e.detail}`);
	return reasons;
};

/** Whether the runners stop after `result`, given the batch's earlier results
    `batch`: { stop, reason }. A result, batch entry, or collection the scorecard
    would reject stops with that reason; an ordinary miss never stops a run. */
export function shouldStop(result, batch, options = {}) {
	const invalid = invalidInput(result, batch, options);
	if (invalid) return { stop: true, reason: invalid };
	const reasons = ownReasons(result);
	const broken = [result, ...batch].filter(hasBroken).length;
	if (broken >= 2)
		reasons.push(`broken verdicts in ${broken} trials of the batch so far`);
	return reasons.length === 0
		? { stop: false, reason: null }
		: { stop: true, reason: reasons.join("; ") };
}

/** The first problem of `result`, a `batch` entry, or the collection (`duplicateTrial`
    and `mixedShas`), as a stop reason, or null. */
function invalidInput(
	result,
	batch,
	{ file = "result", batchFiles = [] } = {},
) {
	const own = resultProblem(result);
	if (own) return `broken result: ${own}`;
	for (const [i, entry] of batch.entries()) {
		const problem = resultProblem(entry);
		if (problem)
			return `broken result: ${batchFiles[i] ?? `batch result ${i + 1}`}: ${problem}`;
	}
	const read = [
		{ file, data: result },
		...batch.map((data, i) => ({
			file: batchFiles[i] ?? `batch result ${i + 1}`,
			data,
		})),
	];
	const problem = duplicateTrial(read) ?? mixedShas([result, ...batch]);
	return problem ? `broken result: ${problem}` : null;
}

/** The parsed JSON at `file`; throws naming it. */
function readJson(file) {
	try {
		return JSON.parse(readFileSync(file, "utf-8"));
	} catch (error) {
		throw new Error(`unreadable ${file}: ${error.message}`);
	}
}

/** The .json files a path names: itself, or a folder's, sorted. */
const jsonFiles = (path) =>
	statSync(path).isDirectory()
		? readdirSync(path)
				.filter((name) => name.endsWith(".json"))
				.sort()
				.map((name) => join(path, name))
		: [path];

function usage(message) {
	console.error(`${message}\n${USAGE}`);
	process.exit(2);
}

/** The --should-stop run: prints the verdict and exits. */
function stopMain(args) {
	const at = args.indexOf("--should-stop");
	const file = args[at + 1];
	if (!file) usage("--should-stop needs a result file");
	const batchAt = args.indexOf("--batch");
	let verdict;
	try {
		const result = readJson(file);
		const batchFiles =
			batchAt < 0
				? []
				: uniqueFiles([args[batchAt + 1]]).filter(
						(f) => realPath(f) !== realPath(file),
					);
		const others = batchFiles.map(readJson);
		verdict = shouldStop(result, others, { file, batchFiles });
	} catch (error) {
		verdict = { stop: true, reason: `broken runner: ${error.message}` };
	}
	console.log(
		verdict.stop ? `stop: ${scrubbedReason(verdict.reason)}` : "continue",
	);
	process.exit(verdict.stop ? 1 : 0);
}

/** `reason` scrubbed with the private terms; an unreadable terms file is named
    instead (after `prefix`), so nothing unscrubbed is printed. */
function scrubbedReason(reason, prefix = "broken runner: ") {
	try {
		return scrub(reason, privateTerms());
	} catch (error) {
		return `${prefix}${error.message}`;
	}
}

/** The .json files `paths` name, each real file once (a folder plus a file in it, or
    two spellings of one file, count once). */
function uniqueFiles(paths) {
	const seen = new Set();
	return paths.flatMap(jsonFiles).filter((file) => {
		const key = realPath(file);
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

/** The scorecard run: prints it and exits. */
function cardMain(args) {
	const json = args.includes("--json");
	const paths = args.filter((a) => a !== "--json");
	if (paths.length === 0) usage("no result files");
	let card;
	try {
		const read = uniqueFiles(paths).map((file) => ({
			file,
			data: readJson(file),
		}));
		card = buildScorecard(read);
	} catch (error) {
		// The card already reads `broken:`; the terms file error is named as it is.
		card = brokenCard(scrubbedReason(error.message, ""));
	}
	console.log(json ? JSON.stringify(card, null, 2) : renderScorecard(card));
	process.exit(card.status === "ok" ? 0 : 1);
}

if (isMain(import.meta.url)) {
	const args = process.argv.slice(2);
	if (args.includes("--should-stop")) stopMain(args);
	else cardMain(args);
}
