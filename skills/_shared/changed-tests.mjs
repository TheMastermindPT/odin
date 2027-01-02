// changed-tests.mjs: what a slice made of one test: added or `changed`, or `unchanged`
// since its base. Only a test the slice added or changed can stand for one of its
// behaviours: an old test whose name happens to match a new behaviour's id proves nothing
// about it. The slice preflight asks it about the tests it finds by a behaviour's id, and
// reprove-red about the tests that failed (reprove-unchanged.mjs).
//
// A test is compared by its own text (repo-view.mjs locateIn: decorators and an `it.each`
// table included) and by the skips, marks and tables of what encloses it (frameIn), at
// the path its file had at the base: a test that only moved, in its file or with it, is
// unchanged. A table is compared with the text of all it names in its own file (`rows`): the
// constants that hold its rows, and the helpers and constants a row uses, which make what
// the test is given. A JS/TS `for … of` that only makes the test counts as its table. A change
// elsewhere (an import, a helper the test's body calls, a
// fixture) is not seen, so a test proved by one is named by its title on a Test line.
//
// `unsure` is a test the text cannot be told for (its file cannot be scanned on a side, its
// title stands outside a test call on both, a side holds the title more than once, the file
// does not show how many rows its table has: an imported one, one that a call or a loop
// makes, a constant set again or changed in place; or another loop or callback makes the
// test): never read as unchanged. A file git cannot read throws, naming the change set
// (degrade-distinguishes-broken).
//
// Importable: sinceBase.

import { frameIn, locateIn } from "./repo-view.mjs";
import { hasTitle } from "./test-titles.mjs";

/** The text of `path` in `view`, whose tree holds it; throws when git cannot read it. */
const readable = (view, path, side) => {
	const text = view.sourceOf(path);
	if (text === null)
		throw new Error(
			`changed tests cannot be told: git cannot read ${path} at the ${side}`,
		);
	return text;
};

const CHANGED = { state: "changed" };

/** The state of a test whose title the base's file holds, from where each side has it. */
const compared = (before, after) => {
	if (!before.ok || !after.ok) {
		const side = before.ok ? "candidate" : "base";
		return { state: "unsure", why: `the file cannot be read at the ${side}` };
	}
	if (!before.found && !after.found)
		return { state: "unsure", why: "its title is outside a test call" };
	const isSame = before.found === after.found && before.text === after.text;
	return isSame ? { state: "unchanged" } : CHANGED;
};

/** The state of a test whose own text did not change, from what stands around it on each
    side (frameIn). */
const framed = (before, after) => {
	if (before.copies > 1 || after.copies > 1)
		return { state: "unsure", why: "the file holds its title more than once" };
	if (before.around !== after.around) return CHANGED;
	const why = before.unseen ?? after.unseen;
	if (why !== undefined) return { state: "unsure", why };
	return before.rows === after.rows ? { state: "unchanged" } : CHANGED;
};

/** True when the base's text `old` of `path` holds `title`, in a test or not. A template
    title may hold a template of its own, which only a parser reads whole. */
const holdsText = (base, path, title, old) =>
	hasTitle(old, title, path) ||
	(title.includes("${") && locateIn(base, path, title).found === true);

/** What the slice made of the test `title` in the file at `path` of its candidate's `view`
    (repo-view.mjs repoViews): `{ state: "changed" | "unchanged" }`, or
    `{ state: "unsure", why }`. */
export const sinceBase = (view, path, title) => {
	const { base } = view;
	const prior = base.tree.has(path) ? path : view.renamedFrom().get(path);
	if (prior === undefined) return CHANGED;
	const old = readable(base, prior, "base");
	readable(view, path, "candidate");
	if (!holdsText(base, prior, title, old)) return CHANGED;
	const own = compared(
		locateIn(base, prior, title),
		locateIn(view, path, title),
	);
	return own.state === "unchanged"
		? framed(frameIn(base, prior, title), frameIn(view, path, title))
		: own;
};
