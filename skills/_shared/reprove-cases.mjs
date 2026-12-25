// reprove-cases.mjs: the cases of one named test in a report, for a test that came out
// `mixed`: a table (pytest's parametrize, `it.each`, `test.each`) or a title made in a loop
// runs one test once per row. A slice that adds a row to a table that passed is red at the
// base in that row only, and that is its red:
//
//   - every case is of the one test: one pytest function in one class of its file, or one
//     JS/TS title in one describe, each case with a name of its own;
//   - at least one case failed and every other one passed (a skipped one shows nothing);
//   - a JS/TS case counts only when no other test of the file may have made it: a report
//     gives a name, not a table, so `adds zero` beside `it.each(...)("adds %s")` is told
//     apart by the titles ast-grep reads in the file. What it cannot tell never counts.
//
// The other half is the run on the commit (src/green-half.ts): there every case has to
// pass, the ones that were red at the base among them. Every other `mixed` result stays
// unproven and says why.
//
// Importable: casesOf, splitOf, otherTestOf, isRedTest.

import { testTitlesIn } from "./repo-view.mjs";
import { recordsOf, tablePlaceOf } from "./reprove-junit.mjs";
import { hasTitle, isPython, isWrittenTitle } from "./test-titles.mjs";
import { titlePattern } from "./title-pattern.mjs";

const RED = new Set(["failed", "failed-import"]);

/** True for a named test that is red at the base: it failed, or some cases of its table
    did and the others passed (`split`, splitOf). */
export const isRedTest = ({ bucket, split }) =>
	RED.has(bucket) || (bucket === "mixed" && (split?.red.length ?? 0) > 0);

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

/** Why `cases` are not the rows of one table, or undefined. */
const notOneTable = (cases) => {
	const [{ place }] = cases;
	if (place === null || cases.some((one) => one.place !== place))
		return `its results are of different tests: ${listed(cases)}; name the class of a method, or give each test a title of its own`;
	const seen = new Set();
	const twice = cases.find(({ id }) => seen.size === seen.add(id).size);
	return (
		twice &&
		`the report holds more than one result named ${twice.id}; give each case a name of its own`
	);
};

/** Why no failed case of `cases` can stand for the test, or undefined. */
const noRed = (cases) => {
	if (!cases.some(({ outcome }) => outcome === "failed"))
		return "none of its cases failed at the base";
	const skipped = cases.filter(({ outcome }) => outcome === "skipped");
	return skipped.length > 0
		? `skipped at the base: ${listed(skipped)}; make every case run there`
		: undefined;
};

/** The way on that a red pytest case leaves: a Test line may name one case by itself. */
const wayOf = ([first]) =>
	first?.node === undefined
		? ""
		: `; or name the red case on the Test line, \`${first.node}\`, and the developer approves the contract again`;

/** What a `mixed` test shows at the base (see the header): `{ red, total, why }`, `red` the
    failed cases as `{ id, reason? }`, none when `why` says why they do not count. `other`
    says why a failed case may be another test's (otherTestOf), or undefined. */
export const splitOf = (cases, other = () => undefined) => {
	const total = cases.length;
	const failed = cases.filter(({ outcome }) => outcome === "failed");
	const unproven = (why) => ({ red: [], total, why });
	const why = noRed(cases) ?? notOneTable(cases);
	if (why !== undefined) return unproven(`${why}${wayOf(failed)}`);
	const doubts = failed.map((one) => other(one));
	const red = failed
		.filter((_, at) => doubts[at] === undefined)
		.map(({ id, reason }) => (reason === undefined ? { id } : { id, reason }));
	return red.length > 0 ? { red, total, why: null } : unproven(doubts[0]);
};

/** A title as it reads, its own quotes no longer escaped. */
const asRead = (raw) => raw.replace(/\\(["'`\\])/g, "$1");

const isRunOf = (title, name) =>
	new RegExp(`^${titlePattern(title)}$`, "s").test(name);

/** True when the title is only parts a run fills in, so a row may hold a whole name. */
const isAllFilled = (title) => /^(?:\.[*+])+$/.test(titlePattern(title));

/** True for the test of the title `raw` when `wanted` names it, alone or after its
    describes. */
const isNamed = (wanted, { title: raw, quote }) =>
	raw !== null &&
	(isWrittenTitle({ raw, quote }, wanted) ||
		wanted.endsWith(` > ${asRead(raw)}`));

/** Why the cases of `wanted` cannot be told from another test's at all, or undefined. */
const untoldTitle = (tests, wanted) => {
	if (tests === null)
		return "ast-grep cannot read the test file, so its cases cannot be told from another test's";
	const own = tests.filter((test) => isNamed(wanted, test));
	if (own.length > 1)
		return "the file holds its title more than once; give each test a title of its own";
	if (own.length === 0)
		return "the file holds no test of that title that Odin can read, so its cases cannot be told from another test's";
	return tests.some(({ title }) => title === null)
		? "a test of the file has a title that is not written out, so its cases cannot be told from that one's"
		: undefined;
};

/** For the JS/TS test `wanted` in the file at `path` of the slice's `view`
    (repo-view.mjs): why a case of it may be another test's, or undefined. Always undefined
    in a `.py` file, where the report names the function. */
export const otherTestOf = (view, path, wanted) => {
	if (isPython(path)) return () => undefined;
	const tests = testTitlesIn(view, path);
	const untold = untoldTitle(tests, wanted);
	if (untold !== undefined) return () => untold;
	const others = tests.filter((test) => !isNamed(wanted, test));
	const source = view.sourceOf(path) ?? "";
	// A call Odin does not know (`itSlow("adds zero")`) holds its title whole.
	const isWritten = (title) =>
		!isAllFilled(wanted) && hasTitle(source, title, path);
	return ({ id, title }) =>
		isWritten(title) || others.some((o) => isRunOf(asRead(o.title), title))
			? `${id} may be another test's; give each test a title of its own`
			: undefined;
};
