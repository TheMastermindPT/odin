// later-slices.mjs: a slice's own test that a later slice renamed or retired. The
// slice's preflight run again through a newer commit (the Evidence Card, final
// validation) no longer finds it; when a slice accepted in between (slice-order.mjs
// `later`) says so, the test is checked under its new title, or no longer asked for:
//   - a `- Touches … <old> -> <new>` line of its TDD Evidence, the new test live at the
//     candidate;
//   - a `- Retires` line of its approved contract (approved-retirements.mjs).
// Each is a diagnostic. Nothing here runs for a candidate that holds no later slice.
//
// Importable: laterSettlement.

import { approvedRetirements } from "./approved-retirements.mjs";
import { liveTest, recordedTouches } from "./proof-acks.mjs";
import { proofLines, renameReadings, titleReadings } from "./proof-lines.mjs";
import { lastName, renameHistory } from "./rename-history.mjs";
import { once } from "./slice-order.mjs";
import { isPython, isTitledBy } from "./test-titles.mjs";

/** A written path without `./`, with `/`. */
const plain = (path) => path.replaceAll("\\", "/").replace(/^\.\//, "");

/** True when `file`, written by a later slice, is the contract path `written`. */
const isFile = (file, written) =>
	file === plain(written) || file.endsWith(`/${plain(written)}`);

/** A title as two contracts may both write it: a Python one by its function. */
const bare = (title, path) =>
	isPython(path) ? title.split("::").at(-1) : title;

/** Whether `title` in `file` is the wanted test: the contract's test, or any test titled
    by the behavior's ID when the contract names none. */
const isWanted = ({ test, id }, file, title) =>
	test === undefined
		? isTitledBy(title, id, file)
		: isFile(file, test.path) &&
			test.title !== undefined &&
			bare(title, file) === bare(test.title, file);

/** The new `{ title, path }` a later line gives the wanted test, or null: exactly one
    live test. */
const renamedBy = (ctx, wanted, p) => {
	if (p.text === undefined) return null;
	const path = ctx.candidate.tree.has(p.file) ? p.file : ctx.movedTo(p.file);
	if (path === null) return null;
	const live = renameReadings(p.text)
		.filter(({ from }) => isWanted(wanted, p.file, from))
		.map(({ to }) => liveTest(ctx.candidate, path, to).test)
		.filter((test) => test !== undefined);
	return live.length === 1 ? { title: live[0], path } : null;
};

/** True when a retirement line names the wanted test: of the titles it may hold, the
    longest that is one of the slice's own. */
const isRetiredBy = (wanted, p, own) => {
	if (p.text === undefined)
		return (
			wanted.test !== undefined &&
			wanted.test.title === undefined &&
			isFile(p.file, wanted.test.path)
		);
	const longest = titleReadings(p.text)
		.filter((title) =>
			[wanted, ...own.map((test) => ({ test }))].some((w) =>
				isWanted(w, p.file, title),
			),
		)
		.at(-1);
	return longest !== undefined && isWanted(wanted, p.file, longest);
};

const first = (items, read) => {
	for (const item of items) {
		const value = read(item);
		if (value) return value;
	}
	return null;
};

/** What the later slice `by` says about the wanted test: `{ test?, note }` or null. */
const saidBy = (ctx, by, wanted) => {
	const about = (lines, verb) =>
		lines.flatMap((line) => proofLines(line, verb, ctx.names));
	const test = first(about(recordedTouches(by.path), "Touches"), (p) =>
		renamedBy(ctx, wanted, p),
	);
	const shown = wanted.test
		? [wanted.test.path, wanted.test.title].filter(Boolean).join(" :: ")
		: `the tests of ${wanted.id}`;
	if (test)
		return {
			test,
			note: `own test renamed by the later slice ${by.shown}: ${shown} -> ${test.title}`,
		};
	const retired = about(approvedRetirements(by.path).lines, "Retires").some(
		(p) => isRetiredBy(wanted, p, wanted.own ?? []),
	);
	return retired
		? { note: `own test retired by the later slice ${by.shown}: ${shown}` }
		: null;
};

/** The reader of what later slices did to the own tests of the slice known by `names`:
    called with `{ test, own }` (a contract test `{ title?, path }` the candidate fails,
    beside the slice's `own` tests) or `{ id }` (a behavior no test is titled by), it gives
    `{ test?, note }` (`test` the one to check instead, absent when it is retired), or null
    when no later slice names it. `later` is slice-order.mjs's. */
export const laterSettlement = ({ root, candidate, view, names, later }) => {
	const history = once(() => renameHistory(root, candidate));
	const movedTo = (path) => {
		const { renames, error } = history();
		if (error)
			throw new Error(
				`the candidate's rename history cannot be read: ${error}`,
			);
		return lastName(renames, view.tree, path);
	};
	const ctx = { candidate: view, names, movedTo };
	return (wanted) => first(later(), (by) => saidBy(ctx, by, wanted));
};
