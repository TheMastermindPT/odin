// changed-tests.mjs: what a slice made of one test: added or `changed`, or `unchanged`
// since its base. Only a test the slice added or changed can stand for one of its
// behaviours: an old test whose name happens to match a new behaviour's id proves nothing
// about it. The slice preflight asks it about the tests it finds by a behaviour's id, and
// reprove-red about the tests that failed (reprove-unchanged.mjs).
//
// A test is compared by its own text and skip (repo-view.mjs locateIn: decorators and an
// `it.each` table included), at the path its file had at the base: a test that only moved,
// in its file or with it, is unchanged. A change outside the test (a helper, a fixture) is
// not seen, so a test proved by one is named on a Test line.
//
// `unsure` is a test the text cannot be told for (its file cannot be scanned on a side, or
// its title stands outside a test call on both): never read as unchanged. A file git
// cannot read throws, naming the change set (degrade-distinguishes-broken).
//
// Importable: sinceBase.

import { locateIn } from "./repo-view.mjs";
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
	const isSame =
		before.found === after.found &&
		before.text === after.text &&
		before.skipped === after.skipped;
	return isSame ? { state: "unchanged" } : CHANGED;
};

/** What the slice made of the test `title` in the file at `path` of its candidate's `view`
    (repo-view.mjs repoViews): `{ state: "changed" | "unchanged" }`, or
    `{ state: "unsure", why }`. */
export const sinceBase = (view, path, title) => {
	const { base } = view;
	const prior = base.tree.has(path) ? path : view.renamedFrom().get(path);
	if (prior === undefined) return CHANGED;
	const old = readable(base, prior, "base");
	readable(view, path, "candidate");
	if (!hasTitle(old, title, prior)) return CHANGED;
	return compared(locateIn(base, prior, title), locateIn(view, path, title));
};
