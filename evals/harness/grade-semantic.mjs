// grade-semantic.mjs: the Gate 2 semantic grader harness. It asks a grader whether
// each finding describes each ground-truth defect.
//
//   node grade-semantic.mjs --findings <json> --defects <json> --calibration <json> --grader <module>
//
// --findings: { subject_family, arm?, plugin?, findings: [{ id, text, gate1: "pass"|"fail" }] }
// --defects: [{ id, text }]
// --calibration: { prompt_sha256, pairs: [{ finding, defect, label: "match"|"no-match" }] }
// --grader: a module exporting grade(input) -> { label, reason }, model_id and family.
//   No real provider ships here; a live run plugs one in.
//
// The run is trustworthy only when four things hold, and is `broken` otherwise:
// - the prompt (prompts/gate2.md) hashes to the calibration file's pin;
// - the grader agrees with the calibration labels on at least 90% of the pairs, graded
//   before any real pair;
// - every input reads and has its fields, every finding carries a Gate 1 result;
// - every grader answer is `match` or `no-match`.
// The grader sees only the prompt, the finding text and the defect text: the arm and
// plugin names are redacted from the finding text, and no other field is passed. A
// finding that failed Gate 1 is reported `gate1-fail` and never sent to the grader.
//
// Prints the output JSON. Exit 0 when ok, 1 when broken, 2 on a usage error.
// Importable: gradeSemantic.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { privateTermPattern } from "../../skills/_shared/odin-issue.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROMPT_PATH = join(HERE, "prompts", "gate2.md");
const MIN_AGREEMENT = 0.9;
const LABELS = ["match", "no-match"];
const USAGE =
	"usage: grade-semantic.mjs --findings <json> --defects <json> --calibration <json> --grader <module>";

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const isText = (v) => typeof v === "string" && v.length > 0;

const listOf = (list, valid) => Array.isArray(list) && list.every(valid);
const validFinding = (f) =>
	isText(f?.id) && isText(f.text) && ["pass", "fail"].includes(f.gate1);
const validDefect = (d) => isText(d?.id) && isText(d.text);
const validPair = (p) =>
	isText(p?.finding) && isText(p.defect) && LABELS.includes(p.label);

/** What is wrong with the inputs, or null when they are usable. */
function inputProblem(findings, defects, calibration) {
	const checks = [
		[isText(findings?.subject_family), "findings: no subject_family"],
		[
			listOf(findings?.findings, validFinding),
			"findings: each finding needs id, text and gate1 (pass or fail)",
		],
		[listOf(defects, validDefect), "defects: each needs id and text"],
		[isText(calibration?.prompt_sha256), "calibration: no prompt_sha256"],
		[
			listOf(calibration?.pairs, validPair) && calibration.pairs.length > 0,
			"calibration: pairs need finding, defect and a match or no-match label",
		],
	];
	return checks.find(([ok]) => !ok)?.[1] ?? null;
}

/** `term` as a word bounded by letters and digits only, any case: `_`, `-`, `.`, `/`
    and `:` all end it, so `odin_bugs`, `.odin/x` and `CodeRabbit-style` match, while
    `coding` and `decoding` do not. */
const gateWordPattern = (term) =>
	new RegExp(
		`(?<![A-Za-z0-9])(?:${privateTermPattern(term).source})(?![A-Za-z0-9])`,
		"gi",
	);

/** `text` with every arm and plugin name in `hide` replaced as a whole word, ignoring
    case: `odin` is redacted, `coding` is kept. Longest first, so `odin-next` goes
    before `odin` (as odin-issue.mjs's personalRules does). */
const redact = (text, hide) =>
	[...hide]
		.sort((a, b) => b.length - a.length)
		.reduce(
			(rest, term) => rest.replace(gateWordPattern(term), "[redacted]"),
			text,
		);

/** One grader call on the blind input; throws on an answer outside LABELS.
    `ctx` is `{ grader, prompt }`. */
async function ask(ctx, finding, defect) {
	const answer = await ctx.grader.grade({
		prompt: ctx.prompt,
		finding,
		defect,
	});
	if (!LABELS.includes(answer?.label))
		throw new Error(`grader returned an invalid label: ${answer?.label}`);
	return { label: answer.label, reason: String(answer.reason ?? "") };
}

/** Agreement of the grader with the calibration labels: { agreement, n, pass }. */
async function calibrate(ctx, pairs) {
	let agree = 0;
	for (const pair of pairs) {
		const { label } = await ask(ctx, pair.finding, pair.defect);
		if (label === pair.label) agree++;
	}
	const agreement = agree / pairs.length;
	return { agreement, n: pairs.length, pass: agreement >= MIN_AGREEMENT };
}

const GATE1_FAIL = { label: "gate1-fail", reason: "failed Gate 1; not graded" };

/** One result per finding and defect pair; a Gate 1 failure is never graded.
    `hide` holds the arm and plugin names redacted from the finding text. */
async function gradePairs(ctx, findings, defects, hide) {
	const results = [];
	for (const finding of findings) {
		const text = redact(finding.text, hide);
		for (const defect of defects) {
			const verdict =
				finding.gate1 === "fail"
					? GATE1_FAIL
					: await ask(ctx, text, defect.text);
			results.push({ finding: finding.id, defect: defect.id, ...verdict });
		}
	}
	return results;
}

/** The Gate 2 output for parsed inputs, the injected `grader` and the `prompt` text. */
export async function gradeSemantic({
	findings,
	defects,
	calibration,
	grader,
	prompt,
}) {
	const out = {
		status: "ok",
		calibration: { agreement: null, n: 0, pass: false },
		prompt_sha256: sha256(prompt),
		model_id: grader.model_id,
		grader_family: grader.family,
		subject_family: findings?.subject_family ?? null,
		grader:
			grader.family === findings?.subject_family
				? "same family"
				: "different family",
		results: [],
	};
	const broken = (reason) => ({
		...out,
		status: "broken",
		broken: reason,
		results: [],
	});
	const problem = inputProblem(findings, defects, calibration);
	if (problem) return broken(problem);
	if (out.prompt_sha256 !== calibration.prompt_sha256)
		return broken("prompt hash differs from the calibration pin");
	const ctx = { grader, prompt };
	try {
		out.calibration = await calibrate(ctx, calibration.pairs);
		if (!out.calibration.pass)
			return broken(`calibration agreement below ${MIN_AGREEMENT * 100}%`);
		const hide = [findings.arm, findings.plugin].filter(isText);
		out.results = await gradePairs(ctx, findings.findings, defects, hide);
		return out;
	} catch (error) {
		return broken(`grader: ${error.message}`);
	}
}

/** The parsed JSON at `path`, or a thrown error naming the `flag` it came from. */
function readJson(flag, path) {
	try {
		return JSON.parse(readFileSync(path, "utf-8"));
	} catch (error) {
		throw new Error(`${flag}: unreadable ${path}: ${error.message}`);
	}
}

function usage(message) {
	console.error(`${message}\n${USAGE}`);
	process.exit(2);
}

/** The `--flag value` arguments; a missing flag is a usage error. */
function parseArgs(argv) {
	const args = {};
	for (let i = 2; i < argv.length; i += 2)
		args[argv[i]?.replace(/^--/, "")] = argv[i + 1];
	for (const flag of ["findings", "defects", "calibration", "grader"])
		if (!args[flag]) usage(`missing --${flag}`);
	return args;
}

const isGrader = (m) =>
	typeof m.grade === "function" && isText(m.model_id) && isText(m.family);

/** The grader module at `path`; one that does not load or lacks an export is a
    usage error. */
async function loadGrader(path) {
	const grader = await import(pathToFileURL(resolve(path)).href).catch(
		(error) => usage(`--grader: cannot load ${path}: ${error.message}`),
	);
	if (!isGrader(grader))
		usage("--grader: the module must export grade(), model_id and family");
	return grader;
}

async function main() {
	const args = parseArgs(process.argv);
	const grader = await loadGrader(args.grader);
	let out;
	try {
		out = await gradeSemantic({
			findings: readJson("findings", args.findings),
			defects: readJson("defects", args.defects),
			calibration: readJson("calibration", args.calibration),
			grader,
			prompt: readFileSync(PROMPT_PATH, "utf-8"),
		});
	} catch (error) {
		out = { status: "broken", broken: error.message, results: [] };
	}
	console.log(JSON.stringify(out, null, 2));
	process.exit(out.status === "ok" ? 0 : 1);
}

const isMain = (() => {
	try {
		return fileURLToPath(import.meta.url) === resolve(process.argv[1] ?? "");
	} catch {
		return false;
	}
})();
if (isMain) await main();
