// section-hashes.mjs: a golden sha256 per `## ` section of every reference and
// template file W4-T2 created or changed (W4-T2 T2). The prose tests pin samples of
// the text W4-T2 moved and reworded; this pins all of it, so any edit to a section
// is deliberate and re-baselined on purpose.
//
// A file's sections are its `## ` headings, each with the lines up to the next one;
// the text before the first heading is the "(preamble)" section. A section's hash is
// the sha256 of its body (the lines after its heading), with CRLF read as LF.
//
//   node scripts/dev/section-hashes.mjs                  prints the hashes as JSON
//   node scripts/dev/section-hashes.mjs --write <file>   writes them to <file>
//   node scripts/dev/section-hashes.mjs --check <file>   compares them with <file>
//
// --check prints { status, failures } and exits 1 when a hash changed, a section or
// file is new or gone. A fixture that cannot be read, a listed file that is missing,
// or a bad option prints `section-hashes: broken: <detail>` and exits 2.
//
// Importable: HASHED_FILES, REBASELINE, sectionHashes, hashFiles, compareHashes.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../../skills/_shared/is-main.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The files pinned under _shared/, references/, and templates/. */
export const HASHED_FILES = Object.freeze([
	"skills/_shared/briefs-and-approvals.md",
	"skills/_shared/candidate-workflow.md",
	"skills/_shared/maps-and-guidance.md",
	"skills/_shared/odin-commands.md",
	"skills/_shared/review-and-integration.md",
	"skills/architectural-review/references/core-prompts.md",
	"skills/architectural-review/references/drift-and-follow-ups.md",
	"skills/architectural-review/references/likec4-model.md",
	"skills/architectural-review/references/optional-modes.md",
	"skills/architectural-review/references/setup-and-model.md",
	"skills/architectural-review/references/slop-map.md",
	"skills/architectural-review/references/steering-checkpoint.md",
	"skills/architectural-review/references/synthesis-and-plan.md",
	"skills/architectural-review/references/triage-and-store.md",
	"skills/architectural-review/references/wave2-lenses.md",
	"skills/discover/references/interview-guide.md",
	"skills/discover/references/synthesis-and-publishing.md",
	"skills/research/references/checkpoint-questions.md",
	"skills/research/references/dispatch-and-followups.md",
	"skills/research/templates/research.md",
]);

/** The one command that takes a new fixture. */
export const REBASELINE =
	"node scripts/dev/section-hashes.mjs --write docs/baselines/section-hashes.json";

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

/** `{ "<heading>": "<sha256 of its body>" }` for one file's text. A heading seen
    again gets " #2", " #3" so no section hides another. */
export function sectionHashes(text) {
	const out = {};
	for (const [heading, body] of splitSections(text))
		out[uniqueKey(out, heading)] = sha256(body.join("\n"));
	return out;
}

/** `[heading, bodyLines]` pairs, starting with a "(preamble)" section. */
function splitSections(text) {
	const sections = [["(preamble)", []]];
	for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
		if (line.startsWith("## ")) sections.push([line.slice(3).trim(), []]);
		else sections.at(-1)[1].push(line);
	}
	return sections;
}

/** `heading`, or `heading #2`, `#3`... when `out` already holds it. */
function uniqueKey(out, heading) {
	let key = heading;
	for (let n = 2; key in out; n++) key = `${heading} #${n}`;
	return key;
}

/** `{ "<file>": sectionHashes }` for every file in `files`, under `root`. */
export function hashFiles(root = ROOT, files = HASHED_FILES) {
	return Object.fromEntries(
		files.map((file) => {
			let text;
			try {
				text = readFileSync(join(root, file), "utf-8");
			} catch (err) {
				throw new Error(`cannot read ${file} (${err?.code ?? err?.message})`);
			}
			return [file, sectionHashes(text)];
		}),
	);
}

const keysOf = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])];

/** Why one file's sections differ from its fixture entry. */
function fileFailures(file, now, base) {
	if (base === undefined) return [`${file}: not in the fixture`];
	if (now === undefined) return [`${file}: in the fixture, no longer hashed`];
	return keysOf(now, base).flatMap((heading) => {
		if (!(heading in base)) return [`${file} §${heading}: new section`];
		if (!(heading in now)) return [`${file} §${heading}: section is gone`];
		return now[heading] === base[heading]
			? []
			: [`${file} §${heading}: text changed`];
	});
}

/** Every failure of `current` against the fixture `baseline`, each naming the
    re-baseline command. */
export function compareHashes(current, baseline) {
	return keysOf(current, baseline)
		.flatMap((file) => fileFailures(file, current[file], baseline[file]))
		.map(
			(why) => `${why}; if the edit is meant, re-baseline with: ${REBASELINE}`,
		);
}

const asJson = (value) => `${JSON.stringify(value, null, "\t")}\n`;

const isPlainObject = (value) =>
	typeof value === "object" && value !== null && !Array.isArray(value);

function readFixture(file) {
	let value;
	try {
		value = JSON.parse(readFileSync(file, "utf-8"));
	} catch (err) {
		throw new Error(
			`cannot read the fixture ${file} (${err?.code ?? err?.message})`,
		);
	}
	if (!isPlainObject(value))
		throw new Error(`the fixture ${file} is not an object of files`);
	return value;
}

const isFileOption = ([option, file, ...rest]) =>
	["--check", "--write"].includes(option) && Boolean(file) && rest.length === 0;

function runCli(argv) {
	const [option, file] = argv;
	if (option === undefined) return { out: asJson(hashFiles()), code: 0 };
	if (!isFileOption(argv))
		throw new Error(
			"usage: section-hashes.mjs [--check <file> | --write <file>]",
		);
	if (option === "--write") {
		writeFileSync(file, asJson(hashFiles()));
		return { out: `section-hashes: wrote ${file}\n`, code: 0 };
	}
	const failures = compareHashes(hashFiles(), readFixture(file));
	const status = failures.length > 0 ? "fail" : "ok";
	return { out: asJson({ status, failures }), code: status === "ok" ? 0 : 1 };
}

if (isMain(import.meta.url)) {
	try {
		const { out, code } = runCli(process.argv.slice(2));
		process.stdout.write(out);
		process.exitCode = code;
	} catch (err) {
		process.stderr.write(`section-hashes: broken: ${err?.message ?? err}\n`);
		process.exitCode = 2;
	}
}
