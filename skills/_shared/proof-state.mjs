// proof-state.mjs: what one slice's commits made of a test: the two views of its range
// (repo-view.mjs), how a test is present in one of them, and whether the range lost or
// touched it.
//
// `lost`: its file is deleted or renamed to a path that is not a test file, its title is
// gone or commented out, or the range skips it harder than its base did (live to gated or
// skipped, gated to skipped outright; test-ranges.mjs tells the kind). `touched`: its text
// changed (a hunk on its base lines, then its text compared, so a test that only moved is
// not), as is any change to a whole-file test. A file its parser cannot read is read
// as touched whole, with a diagnostic, and the run lists it as unchecked. A title the base holds outside a test call (in a
// `describe`, or a wrapper of `it`) is lost when the candidate no longer holds it.
//
// A test is `{ file, test? }`: its path at the range's base and its full id there (the
// title, or a pytest node id), no `test` for a whole-file one.
//
// Importable: openStep, alteredState, mayNotRun, testKey, presence, resolveId, textOf, pathAfter.

import { git, idsIn, locateIn, repoViews } from "./repo-view.mjs";
import { once } from "./slice-order.mjs";
import { isTest } from "./source-vocab.mjs";
import { hasTitle, isPython } from "./test-titles.mjs";

/** The output of one git call at `root`; throws when git fails. */
const read = (root, args) => {
	const res = git(root, args);
	if (res.status !== 0)
		throw new Error(
			`git ${args[0]} failed: ${res.stderr.trim().split("\n")[0]}`,
		);
	return res.stdout;
};

/** One text per test. */
export const testKey = ({ file, test }) => JSON.stringify([file, test]);

// ---- the diff ----

/** `git diff --raw -z -M` from the base to the candidate, by base path:
    `{ status, path, same }` (`path` at the candidate, `same` when the blob is unchanged). */
const rawDiff = (root, base, candidate) => {
	const words = read(root, [
		"diff",
		"--raw",
		"-z",
		"-M",
		"--no-abbrev",
		base,
		candidate,
	])
		.split("\0")
		.filter(Boolean);
	const changes = new Map();
	for (let i = 0; i < words.length; i++) {
		const [, , oldSha, newSha, status] = words[i].slice(1).split(" ");
		const two = /^[RC]/.test(status);
		const from = words[++i];
		const to = two ? words[++i] : from;
		changes.set(from, { status: status[0], path: to, same: oldSha === newSha });
	}
	return changes;
};

/** The base-side line spans of the hunks of `path` (`[first, last]`, an insertion as the
    line it follows). */
const hunks = (root, base, candidate, path) =>
	[
		...read(root, [
			"diff",
			"-U0",
			"--no-color",
			"--no-ext-diff",
			"--no-renames",
			base,
			candidate,
			"--",
			path,
		]).matchAll(/^@@ -(\d+)(?:,(\d+))? /gm),
	].map((m) => {
		const start = Number(m[1]);
		const count = m[2] === undefined ? 1 : Number(m[2]);
		return count === 0 ? [start, start] : [start, start + count - 1];
	});

/** True when a hunk reaches the base lines `[first, last]` or inserts just above them
    (a new decorator). */
const overlaps = (spans, [first, last]) =>
	spans.some(([a, b]) => a <= last && b >= first - 1);

// ---- judging one test ----

/** True when a test file is deleted, or renamed to a path no runner reads as a test, so its
    tests no longer run even with the content unchanged. */
const isGone = (change) =>
	change.status === "D" || (change.status === "R" && !isTest(change.path));

const touchedAt = (change) =>
	change.status === "R"
		? { state: "touched", new_file: change.path }
		: { state: "touched" };

const SKIP_RANK = { false: 0, conditional: 1, unconditional: 2 };

/** True when the candidate skips the test harder than the base did: a live test now
    skipped or gated, or a gated one now skipped outright. A skip already at the base is
    not this slice's doing. */
const newlySkipped = (before, after) =>
	SKIP_RANK[after.skipped] > SKIP_RANK[before.skipped];

/** The state of a test found on both sides: lost when gone or newly skipped, touched
    when its text changed (a modified file first needs a hunk on its base lines), else
    null. */
const comparedState = (step, { file }, change, [before, after]) => {
	if (!after.found || newlySkipped(before, after)) return { state: "lost" };
	const hit =
		change.status !== "M" || overlaps(step.hunksOf(file), before.lines);
	return hit && before.text !== after.text ? touchedAt(change) : null;
};

/** True when a JS/TS source holds `title` as a string, in a test call or not. A Python test
    is its definition only. */
const isQuoted = (source, title, file) =>
	!isPython(file) && hasTitle(source, title, file);

/** The state of a title no test call of the base holds: absent when the base has no such
    title, or only in a comment; else lost with it. */
const untitledState = (step, { file, test }, change, before) => {
	const absent = { note: "already absent at base" };
	if (!isQuoted(step.base.sourceOf(file) ?? "", test, file)) return absent;
	if (isGone(change)) return { state: "lost" };
	if (before.commented) return absent;
	return isQuoted(step.candidate.sourceOf(change.path) ?? "", test, change.path)
		? { note: "is titled outside a test call, so a change in it is not seen" }
		: { state: "lost" };
};

/** True when the candidate's JS/TS file at `path` surely holds no such test, whatever a
    parser could read: the title is nowhere in its text, or, in a file ast-grep did read,
    only in a comment. */
const isAbsentNow = (step, path, test, after) => {
	if (isPython(path) || after.found) return false;
	const text = step.candidate.sourceOf(path) ?? "";
	const isWritten = text.includes(test) || hasTitle(text, test, path);
	return after.commented === true || !isWritten;
};

// A modifier (`.skip`, `["only"]`), a runner's option (`skip: true`) or `xit`.
const MAY_NOT_RUN =
	/(?:\.\s*|\[\s*["'`])(?:skip|todo|only|fixme|skipIf|runIf)\b|\b(?:skip|todo|only)\s*:|\bx(?:it|test|describe)\b/;

/** True when something in the candidate's JS/TS file at `path` may keep one of its tests
    from running: a skip, a todo or an only anywhere in its text. */
export const mayNotRun = (step, path) =>
	MAY_NOT_RUN.test(step.candidate.sourceOf(path) ?? "");

/** The state of a titled test in a file the range changed. */
const titledState = (step, tracked, change) => {
	const { file, test } = tracked;
	const before = locateIn(step.base, file, test);
	if (before.ok && !before.found)
		return untitledState(step, tracked, change, before);
	if (isGone(change)) return { state: "lost" };
	const after = locateIn(step.candidate, change.path, test);
	if (before.ok && after.ok)
		return comparedState(step, tracked, change, [before, after]);
	if (isAbsentNow(step, change.path, test, after)) return { state: "lost" };
	return { ...touchedAt(change), unscanned: before.ok ? "candidate" : "base" };
};

/** What the range of `step` made of the test: null when it left it alone, else
    `{ state: "lost" | "touched", new_file?, unscanned? }` (`unscanned` the side whose file
    cannot be scanned), or `{ note }`, why it cannot be judged. */
export const alteredState = (step, tracked) => {
	const change = step.changes().get(tracked.file);
	if (change === undefined) return null;
	if (tracked.test !== undefined) return titledState(step, tracked, change);
	if (isGone(change)) return { state: "lost" };
	return change.same ? null : touchedAt(change);
};

/** The path the range's candidate has for the base file `file`. */
export const pathAfter = (step, file) => step.changes().get(file)?.path ?? file;

// ---- one range ----

/** The range `base`..`candidate` opened: `base` and `candidate` its views (`views`, else
    new ones sharing the run's facts session `facts`), `changes()` rawDiff's and
    `hunksOf(path)` the base lines it changed. */
export const openStep = ({ root, base, candidate, views, facts }) => {
	const spans = new Map();
	return {
		root,
		revision: base,
		...(views ?? repoViews(root, base, candidate, facts)),
		changes: once(() => rawDiff(root, base, candidate)),
		hunksOf: (path) => {
			if (!spans.has(path)) spans.set(path, hunks(root, base, candidate, path));
			return spans.get(path);
		},
	};
};

// ---- how a view holds a test ----

/** How `view` holds the test: `found` (a test call or definition), `titled` (its title
    stands elsewhere), `absent`, or `unreadable` when the file cannot be read, is a Python
    file Python cannot parse, or holds the title and cannot be scanned. */
export const presence = (view, { file, test }) => {
	const source = view.sourceOf(file);
	if (source === null) return view.tree.has(file) ? "unreadable" : "absent";
	const at = locateIn(view, file, test);
	if (at.ok && at.found) return "found";
	if (at.broken !== undefined) return "unreadable";
	if (!isQuoted(source, test, file)) return "absent";
	return at.ok ? "titled" : "unreadable";
};

/** The text of the test in `view`, the whole file's when it names none or the file cannot be
    scanned: two views with one text hold the same test. */
export const textOf = (view, { file, test }) => {
	const source = view.sourceOf(file) ?? "";
	if (test === undefined) return source;
	const at = locateIn(view, file, test);
	return at.ok && at.found ? at.text : source;
};

/** The one full id the written `title` names in `file` of `view`: `{ id, unsure? }`
    (`unsure` when the file cannot be read), `{ many: [ids] }`, or null for none. An exact id
    wins; a bare Python function name counts only when one test has it. */
export const resolveId = (view, file, title) => {
	const ids = idsIn(view, file, title);
	const id = ids.includes(title) ? title : ids[0];
	if (id !== title && ids.length > 1) return { many: ids };
	const held = presence(view, { file, test: id });
	if (held === "absent") return null;
	return held === "unreadable" ? { id, unsure: true } : { id };
};
