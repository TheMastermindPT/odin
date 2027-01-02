// facts/python-tests.mjs: where a Python test is, whether a file holds it, and the ids a
// title names, decided by the ast facts of the run (facts/python-session.mjs), with the
// text scanner (test-ranges.mjs, test-titles.mjs) only as a marked fallback:
//
//   - facts ok: the facts decide. Where the scanner places the test the same way (its
//     lines, once the blank and comment lines it keeps at the end are left out, and its
//     skip), the scanner's own answer is returned, so its output stays byte-identical.
//   - no interpreter: the scanner's answer, marked `unsure: "python unavailable: <why>;
//     text scanner used"`, and noted.
//   - facts unsure (an aliased mark, a name defined twice): the scanner's answer, marked
//     `unsure` with the facts' reason, and noted.
//   - broken (Python cannot parse the file, or the call failed): `{ ok: false, broken }`
//     for a test, `null` (cannot tell) for whether the file holds it; noted. Never a test
//     that is absent.
//
// Importable: locatePython, pythonIds, holdsPython, pythonTitlesFor, framePython,
// scannerValue.

import { locateTest, testFrame } from "../test-ranges.mjs";
import { IN_TABLE } from "../test-tables.mjs";
import {
	hasTitle,
	isTitledBy,
	pythonNodeIds,
	titlesStartingWith,
} from "../test-titles.mjs";
import { pythonAnswer } from "./python.mjs";

/** What the scanner said, in the facts' terms: its lines end at its last code line. */
export const scannerValue = (at) => {
	if (!at.found) return { found: false };
	const last = at.lines[0] + at.text.split("\n").length - 1;
	return { found: true, lines: [at.lines[0], last], skipped: at.skipped };
};

const unavailable = (why) => `python unavailable: ${why}; text scanner used`;
const unsureWhy = (why) => `unsure: ${why}; text scanner used`;

/** The facts of the file, noting a fallback or a broken file. */
const factsNoted = (facts, path, source) => {
	const got = facts.factsOf(path, source);
	if (got.status === "unavailable") facts.note(path, unavailable(got.why));
	if (got.status === "broken") facts.note(path, `broken: ${got.why}`);
	return got;
};

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** The answer for a test the facts place at `value`. */
const fromFacts = (scanner, value, source) => {
	if (!value.found) return { ok: true, found: false };
	if (scanner.ok && same(scannerValue(scanner), value)) return scanner;
	const [first, last] = value.lines;
	return {
		ok: true,
		found: true,
		lines: [first, last],
		text: source
			.split(/\r?\n/)
			.slice(first - 1, last)
			.join("\n"),
		skipped: value.skipped,
	};
};

/** The facts' answer for the test `title` in the file, or `{ fallback: why }` when the
    scanner must answer, or `{ broken: why }`. */
const answerFor = (facts, path, source, title) => {
	const got = factsNoted(facts, path, source);
	if (got.status === "unavailable") return { fallback: unavailable(got.why) };
	if (got.status === "broken") return { broken: got.why };
	const answer = pythonAnswer(got.file, title);
	if (answer.status === "ok") return { value: answer.value };
	facts.note(path, unsureWhy(answer.why));
	return { fallback: unsureWhy(answer.why) };
};

/** locateTest's answer for the Python test `title` (a pytest node id) in `source`, decided
    by the facts (see the header). */
export const locatePython = (facts, path, source, title) => {
	const scanner = locateTest(source, title, path);
	const answer = answerFor(facts, path, source, title);
	if (answer.broken !== undefined) return { ok: false, broken: answer.broken };
	if (answer.fallback !== undefined)
		return { ...scanner, unsure: answer.fallback };
	return fromFacts(scanner, answer.value, source);
};

/** True when the file holds the test `title`, false when not, null when its facts are
    broken (cannot tell). */
export const holdsPython = (facts, path, source, title) => {
	const answer = answerFor(facts, path, source, title);
	if (answer.broken !== undefined) return null;
	if (answer.fallback !== undefined) return hasTitle(source, title, path);
	return answer.value.found;
};

const idOf = (def) => [...def.chain, def.name].join("::");

/** testFrame's answer (test-ranges.mjs) for the test `title`. Where the scanner cannot see
    what its tables hold and the facts can, `rows` is a digest of what they name in the file
    (odin_facts.py), to compare too. */
export const framePython = (facts, path, source, title) => {
	const { inBlock, ...frame } = testFrame(source, title, path);
	if (frame.unseen !== IN_TABLE) return frame;
	const got = factsNoted(facts, path, source);
	const [def] =
		got.status === "ok"
			? got.file.defs.filter((d) => idOf(d) === title.split("[")[0])
			: [];
	return typeof def?.rows === "string"
		? { ...frame, rows: def.rows, unseen: inBlock }
		: frame;
};

/** The pytest node ids a Python `title` names (pythonNodeIds's rule), from the facts: the
    title itself when it has `::`, none matches, or the file is broken. */
export const pythonIds = (facts, path, source, title) => {
	if (title.includes("::")) return [title];
	const got = factsNoted(facts, path, source);
	if (got.status === "unavailable") return pythonNodeIds(source, title);
	if (got.status === "broken") return [title];
	const [fn, ...cases] = title.split("[");
	const suffix = cases.length ? `[${cases.join("[")}` : "";
	const ids = got.file.defs
		.filter((def) => def.name === fn)
		.map((def) => idOf(def) + suffix);
	return ids.length ? [...new Set(ids)] : [title];
};

/** The test functions named after the behavior `id` (titlesStartingWith's rule), from the
    facts; the scanner's, noted, when there are none or the file is broken. */
export const pythonTitlesFor = (facts, path, source, id) => {
	const got = factsNoted(facts, path, source);
	if (got.status !== "ok") return titlesStartingWith(source, id, path);
	return got.file.defs
		.map((def) => def.name)
		.filter((name) => isTitledBy(name, id, path));
};
