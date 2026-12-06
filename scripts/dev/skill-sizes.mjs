// skill-sizes.mjs: how large each skill is, the baseline for trimming skills and for
// splitting the ones whose SKILL.md is over 24 KB (W4e B).
//
// One row per skill (a folder under skills/ holding a SKILL.md), sorted by name:
//   { skill, skill_md_bytes, references_bytes, total_bytes, est_tokens }
// `references_bytes` counts every file under the skill's references/ and templates/;
// the skill's _helpers/ code is not counted. `est_tokens` is only an estimate,
// ceil(total_bytes / 4), not a tokenizer count.
//
//   node scripts/dev/skill-sizes.mjs                     prints the rows as JSON
//   node scripts/dev/skill-sizes.mjs --write <file>      writes them to <file>
//   node scripts/dev/skill-sizes.mjs --check <file>      compares them with a baseline
//
// --check prints { status, failures, over_limit } and exits 1 when anything fails: a
// skill with no baseline row, a SKILL.md more than 5% over its baseline, or a skill over
// the 24 KB SKILL.md limit (SKILL_MD_LIMIT) that is not on the known list. A known skill
// over the limit is only reported in `over_limit`. A baseline that cannot be read, or a
// bad option, prints `skill-sizes: broken: <detail>` and exits 2.
//
// Importable: SKILL_MD_LIMIT, KNOWN_OVER_LIMIT, REBASELINE, skillSizes, compareSizes.

import {
	existsSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../../skills/_shared/is-main.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The SKILL.md size limit: a skill over it is due to be split. */
export const SKILL_MD_LIMIT = 24 * 1024;

/** The skills already over the limit when the baseline was taken. */
export const KNOWN_OVER_LIMIT = Object.freeze(["architectural-review"]);

/** How much a SKILL.md may grow over its baseline before it fails. */
const GROWTH = 0.05;

/** The one command that takes a new baseline. */
export const REBASELINE =
	"node scripts/dev/skill-sizes.mjs --write docs/baselines/skill-sizes.json";

const REFERENCE_FOLDERS = ["references", "templates"];

/** The bytes of every file under `dir`, 0 when it is absent. */
function folderBytes(dir) {
	if (!existsSync(dir)) return 0;
	return readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.reduce(
			(sum, entry) => sum + statSync(join(entry.parentPath, entry.name)).size,
			0,
		);
}

/** The size row of the skill folder `dir` named `skill`. */
function sizeRow(dir, skill) {
	const skillMd = statSync(join(dir, "SKILL.md")).size;
	const references = REFERENCE_FOLDERS.reduce(
		(sum, name) => sum + folderBytes(join(dir, name)),
		0,
	);
	const total = skillMd + references;
	return {
		skill,
		skill_md_bytes: skillMd,
		references_bytes: references,
		total_bytes: total,
		est_tokens: Math.ceil(total / 4),
	};
}

/** One size row per skill under `<root>/skills`, sorted by name. */
export function skillSizes(root = ROOT) {
	const skills = join(root, "skills");
	return readdirSync(skills, { withFileTypes: true })
		.filter(
			(entry) =>
				entry.isDirectory() && existsSync(join(skills, entry.name, "SKILL.md")),
		)
		.map((entry) => entry.name)
		.sort()
		.map((name) => sizeRow(join(skills, name), name));
}

/** Why the row `now` fails against its baseline row `base`, or null. */
function growthFailure(now, base) {
	if (base === undefined)
		return `${now.skill}: no baseline row; re-baseline with: ${REBASELINE}`;
	const allowed = Math.floor(base.skill_md_bytes * (1 + GROWTH));
	if (now.skill_md_bytes <= allowed) return null;
	return `${now.skill}: SKILL.md is ${now.skill_md_bytes} bytes, over its baseline ${base.skill_md_bytes} plus 5% (${allowed}); if the growth is meant, re-baseline with: ${REBASELINE}`;
}

/** Why the row `now` fails the 24 KB limit (only a skill not on the known list), or null. */
const limitFailure = (now) =>
	now.skill_md_bytes > SKILL_MD_LIMIT && !KNOWN_OVER_LIMIT.includes(now.skill)
		? `${now.skill}: SKILL.md is ${now.skill_md_bytes} bytes, over the ${SKILL_MD_LIMIT}-byte limit, and is not a known over-limit skill; split it`
		: null;

/** `{ failures, over_limit }` for the `current` rows against the `baseline` rows. */
export function compareSizes(current, baseline) {
	const bySkill = new Map(baseline.map((row) => [row.skill, row]));
	const failures = current.flatMap((now) =>
		[growthFailure(now, bySkill.get(now.skill)), limitFailure(now)].filter(
			Boolean,
		),
	);
	const over_limit = current
		.filter((now) => now.skill_md_bytes > SKILL_MD_LIMIT)
		.map((now) => now.skill);
	return { failures, over_limit };
}

// Tab-indented, as the repository's formatter keeps JSON, so a new baseline passes lint.
const asJson = (value) => `${JSON.stringify(value, null, "\t")}\n`;

/** The baseline rows in `file`; throws a broken detail when it cannot be read. */
function readBaseline(file) {
	let rows;
	try {
		rows = JSON.parse(readFileSync(file, "utf-8"));
	} catch (err) {
		throw new Error(
			`cannot read the baseline ${file} (${err?.code ?? err?.message})`,
		);
	}
	if (!Array.isArray(rows))
		throw new Error(`the baseline ${file} is not a list of rows`);
	return rows;
}

/** True for `--check <file>` or `--write <file>` and nothing after it. */
const isFileOption = ([option, file, ...rest]) =>
	["--check", "--write"].includes(option) && Boolean(file) && rest.length === 0;

/** `{ out, code }` for the command line `argv`; throws a broken detail. */
function runCli(argv) {
	const [option, file] = argv;
	if (option === undefined) return { out: asJson(skillSizes()), code: 0 };
	if (!isFileOption(argv))
		throw new Error(`usage: skill-sizes.mjs [--check <file> | --write <file>]`);
	if (option === "--write") {
		writeFileSync(file, asJson(skillSizes()));
		return { out: `skill-sizes: wrote ${file}\n`, code: 0 };
	}
	const report = compareSizes(skillSizes(), readBaseline(file));
	const status = report.failures.length > 0 ? "fail" : "ok";
	return { out: asJson({ status, ...report }), code: status === "ok" ? 0 : 1 };
}

if (isMain(import.meta.url)) {
	try {
		const { out, code } = runCli(process.argv.slice(2));
		process.stdout.write(out);
		process.exitCode = code;
	} catch (err) {
		process.stderr.write(`skill-sizes: broken: ${err?.message ?? err}\n`);
		process.exitCode = 2;
	}
}
