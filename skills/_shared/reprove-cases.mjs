// reprove-cases.mjs: the cases of one named test in a report, for a test that came out
// `mixed`: a table (pytest's parametrize, `it.each`, `test.each`) or a title made in a loop
// runs one test once per row. A slice that adds a row to a table that passed is red at the
// base in that row only, and that is its red:
//
//   - every case is of the one test: one pytest function in one class of its file, or one
//     JS/TS title in one describe, each case with a name of its own;
//   - at least one case failed and every other one passed (a skipped one shows nothing);
//   - a JS/TS case counts only when no other test of the file may have made it. A report
//     gives a name, not a table, so `adds zero` beside `it.each(...)("adds %s")` is told
//     apart by the titles ast-grep reads in the file, each in its describes. A call of a
//     name Odin does not know (`dbTest("adds zero", ...)`) may register a test too.
//
// What cannot be told never counts: a false red costs more than a question. The other half
// is the run on the commit (src/green-half.ts): there every case has to pass, the ones that
// were red at the base among them. Every other `mixed` result stays unproven and says why,
// with the way on after TO_GO_ON; when its commit side is green the developer may accept it
// (src/next-state.ts).
//
// Importable: casesOf, splitOf, otherTestOf, isRedTest, hasRedCase, TO_GO_ON.

import { testTitlesIn } from "./repo-view.mjs";
import { recordsOf, tablePlaceOf } from "./reprove-junit.mjs";
import { isPython, isWrittenTitle } from "./test-titles.mjs";
import { titlePattern } from "./title-pattern.mjs";

/** Stands in a why between what happened and the way on. */
export const TO_GO_ON = ". To go on: ";

const RED = new Set(["failed", "failed-import"]);

/** True for a named test that failed at the base, in every case or in some. */
export const hasRedCase = ({ bucket, split }) =>
	RED.has(bucket) || (bucket === "mixed" && (split?.red.length ?? 0) > 0);

/** True for a named test that is red at the base: it failed, or some cases of its table
    did and count (`split`, splitOf). */
export const isRedTest = (test) =>
	hasRedCase(test) && (test.split?.why ?? null) === null;

const outcomeOf = (record) => {
	if (record.failed) return "failed";
	return record.skipped ? "skipped" : "passed";
};

/** The cases of `test` in the report's `records`: `{ id, title, place, node?, outcome,
    reason? }`, `id` as `--test` takes it, `place` what the test stands in (null for a pytest
    function that is no table), `node` a pytest case as a Test line names it. */
export const casesOf = (records, test) => {
	const file = test.topPath ?? test.path;
	return recordsOf(records, test).map((record) => {
		const { names, title, place } = tablePlaceOf(record, test);
		return {
			id: `${file}::${names}`,
			title,
			place,
			...(isPython(test.path) ? { node: names } : {}),
			outcome: outcomeOf(record),
			...(record.failure === undefined ? {} : { reason: record.failure }),
		};
	});
};

const SHOWN = 3;

const listed = (cases) => {
	const more = cases.length - SHOWN;
	const ids = cases.slice(0, SHOWN).map(({ id }) => id);
	return `${ids.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
};

const DIFFERENT = {
	python: (ids) =>
		`its results are of different tests: ${ids}${TO_GO_ON}name the class of the method on the Test line`,
	js: (ids) =>
		`its results stand in different describes, as two tests of one title do and as one test under a describe.each does: ${ids}${TO_GO_ON}when they are two tests, give each a title of its own`,
};

/** Why `cases` are not the rows of one table, or undefined. */
const notOneTable = (cases) => {
	const [{ place, node }] = cases;
	if (place === null || cases.some((one) => one.place !== place))
		return DIFFERENT[node === undefined ? "js" : "python"](listed(cases));
	const seen = new Set();
	const twice = cases.find(({ id }) => seen.size === seen.add(id).size);
	return (
		twice &&
		`the report holds more than one result named ${twice.id}${TO_GO_ON}give each case a name of its own; for a Playwright test that runs in several projects, name one in the command (--project=<one>)`
	);
};

/** Why no failed case of `cases` can stand for the test, or undefined. */
const noRed = (cases) => {
	if (!cases.some(({ outcome }) => outcome === "failed"))
		return "none of its cases failed at the base";
	const skipped = cases.filter(({ outcome }) => outcome === "skipped");
	return skipped.length > 0
		? `skipped at the base: ${listed(skipped)}${TO_GO_ON}make every case run there`
		: undefined;
};

/** The way on that a red pytest case leaves: a Test line may name one case by itself. */
const wayOf = ([first]) =>
	first?.node === undefined
		? ""
		: `; or name the red case on the Test line, \`${first.node}\`, and the developer approves the contract again`;

const redOf = ({ id, reason }) =>
	reason === undefined ? { id } : { id, reason };

/** What a `mixed` test shows at the base (see the header): `{ red, unsure, skipped, total,
    why }`. `red` holds the failed cases as `{ id, reason? }`: they count when `why` is null,
    else `why` says why they do not. `unsure` holds the failed ones that may be another
    test's while others count, `skipped` the ids of the skipped ones. `other` says why a
    failed case may be another test's (otherTestOf), or undefined. */
export const splitOf = (cases, other = () => undefined) => {
	const total = cases.length;
	const failed = cases.filter(({ outcome }) => outcome === "failed");
	const skipped = cases
		.filter(({ outcome }) => outcome === "skipped")
		.map(({ id }) => id);
	const unproven = (why) => ({
		red: failed.map(redOf),
		unsure: [],
		skipped,
		total,
		why,
	});
	const why = noRed(cases) ?? notOneTable(cases);
	if (why !== undefined) return unproven(`${why}${wayOf(failed)}`);
	const doubts = new Map(failed.map((one) => [one, other(one)]));
	const isSure = (one) => doubts.get(one) === undefined;
	const red = failed.filter(isSure).map(redOf);
	const unsure = failed.filter((one) => !isSure(one)).map(redOf);
	return red.length > 0
		? { red, unsure, skipped, total, why: null }
		: unproven(doubts.get(failed[0]));
};

/** A title as it reads, its own quotes no longer escaped. */
const asRead = (raw) => raw.replace(/\\(["'`\\])/g, "$1");

/** The pattern of a title as written: anything for one that is not written out (null), or
    that holds an escape only a run reads. */
const patternOf = (raw) =>
	raw === null || /\\[^"'`\\]/.test(raw.replaceAll("\\\\", ""))
		? ".*"
		: titlePattern(asRead(raw));

/** True when a test of the title `title` may be reported as `name`: under its describes
    `groups`, or under any where they cannot be told (null). */
const mayMake = ({ title, groups = null }, name) => {
	const under =
		groups === null
			? "(?:.* > )?"
			: groups.map((group) => `${patternOf(group)} > `).join("");
	return new RegExp(`^${under}${patternOf(title)}$`, "s").test(name);
};

/** True for the test of the title `raw` when `wanted` names it, alone or after its
    describes. */
const isNamed = (wanted, { title: raw, quote }) =>
	raw !== null &&
	(isWrittenTitle({ raw, quote }, wanted) ||
		wanted.endsWith(` > ${asRead(raw)}`));

const OWN_TITLE = `${TO_GO_ON}give each test a title of its own`;

/** Why the case `id`, reported as `name`, may not be of the test `wanted`, or undefined;
    `tests` and `calls` are testTitlesIn's. */
const doubtOf = ({ tests, calls }, wanted, { id, name }) => {
	const own = tests.filter((t) => isNamed(wanted, t) && mayMake(t, name));
	if (own.length === 0)
		return "the file holds no test of that title that Odin can read, so its cases cannot be told from another test's";
	if (own.length > 1)
		return `the file holds its title more than once${OWN_TITLE}`;
	const others = tests.filter((t) => !isNamed(wanted, t));
	return [...others, ...calls].some((t) => mayMake(t, name))
		? `${id} may be another test's${OWN_TITLE}`
		: undefined;
};

/** For the JS/TS test `wanted` in the file at `path` of the slice's `view`
    (repo-view.mjs): why a case of it may be another test's, or undefined. Always undefined
    in a `.py` file, where the report names the function. */
export const otherTestOf = (view, path, wanted) => {
	if (isPython(path)) return () => undefined;
	const titles = testTitlesIn(view, path);
	if (titles === null)
		return () =>
			"ast-grep cannot read the test file, so its cases cannot be told from another test's";
	return ({ id, place, title }) =>
		doubtOf(titles, wanted, { id, name: `${place}${title}` });
};
