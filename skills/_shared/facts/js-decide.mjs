// facts/js-decide.mjs: where a JS/TS test is, whether a file holds it, how it is skipped
// and which titles name a behavior, decided by what ast-grep read (facts/js-session.mjs)
// and by nothing else: the text scanner (test-ranges.mjs) has no part in it.
//
//   - A file ast-grep cannot read, or a test whose name has a part Odin does not know, is
//     `{ ok: false, broken }`, `null` (cannot tell) for whether the file
//     holds it, and noted: never a test that is absent.
//   - A title no test holds is absent; `commented` when a comment holds it, `describe`
//     when it titles a describe, `computed` (why) when some test's title in the file is
//     not written out, so it may be that one.
//   - A test Odin has no name for (a wrapper: `itSlow("B1: …")`) holds its title as a
//     string in the code, as before.
//
// Importable: locateJs, holdsJs, mayStillHold, jsTitlesFor, jsDescribesFor, computedJs,
// jsFrame.

import { hasTitle, titlesStartingWith } from "../test-titles.mjs";
import { answeringTest, titledTests } from "./js-tests.mjs";

const unread = (facts, path, why) => {
	facts.note(path, `${why}: its tests cannot be told`);
	return { ok: false, broken: why };
};

const computedTests = (file) =>
	file.tests.filter(({ title }) => title === null);

/** Why some test of the file may hold any title, or undefined. */
const computedWhy = (file) => {
	const [open] = computedTests(file);
	return open && `the title of the test at line ${open.lines[0]} is computed`;
};

const isDescribe = (file, title) =>
	file.describes.some(({ raw }) => raw === title);

/** locateTest's answer for a title no test of `file` holds. */
const absent = (file, title) => {
	const computed = computedWhy(file);
	return {
		ok: true,
		found: false,
		commented: file.comments.some((text) => text.includes(title)),
		...(isDescribe(file, title) ? { describe: true } : {}),
		...(computed ? { computed } : {}),
	};
};

/** Where the test `title` is in `source` of the file at `path`, in locateTest's shape (see
    the header); `gated` is true when only a condition of a skip call in it skips it. */
export const locateJs = (facts, path, source, title) => {
	const got = facts.factsOf(path, source);
	if (got.status !== "ok") return unread(facts, path, got.why);
	const test = answeringTest(got.file, title);
	if (test === undefined) return absent(got.file, title);
	if (test.unknown) return unread(facts, path, test.unknown);
	if (test.doubt) facts.note(path, `${title}: ${test.doubt}`);
	const { lines, text, skipped, gated } = test;
	return {
		ok: true,
		found: true,
		lines,
		text,
		skipped,
		...(gated ? { gated } : {}),
	};
};

/** Why the test `title`, which the file of `before` held, may still be in the file at
    `path` holding `source`, or undefined: no test there is written so, but the file has a
    test with a computed title that the other had not, or the title as a string (a table of
    names). An old computed title hides no deleted test. */
export const mayStillHold = (facts, before, after, title) => {
	const [old, now] = [before, after].map(({ path, source }) =>
		facts.factsOf(path, source),
	);
	if (old.status !== "ok" || now.status !== "ok") return undefined;
	const why = computedWhy(now.file);
	const isNew =
		computedTests(now.file).length > computedTests(old.file).length ||
		hasTitle(now.file.code, title, after.path);
	return why !== undefined && isNew ? why : undefined;
};

/** True when the file holds the title `title`, false when not, null when it cannot be
    told: the file is unread, or a computed title may be it. */
export const holdsJs = (facts, path, source, title) => {
	const got = facts.factsOf(path, source);
	if (got.status !== "ok") {
		unread(facts, path, got.why);
		return null;
	}
	const { file } = got;
	if (titledTests(file, title).length > 0 || hasTitle(file.code, title, path))
		return true;
	const computed = computedWhy(file);
	if (computed === undefined) return false;
	facts.note(path, `no test is titled "${title}", but ${computed}`);
	return null;
};

/** The facts of a file ast-grep read, null and noted for one it could not. */
const fileOf = (facts, path, source) => {
	const got = facts.factsOf(path, source);
	if (got.status === "ok") return got.file;
	unread(facts, path, got.why);
	return null;
};

const startsWith = (id) => (title) => title.startsWith(`${id}:`);

/** The titles named after the behavior `id`: every string that starts so, a comment's too
    (a test commented out is told as lost), but the ones that only title a describe; a
    title with `${…}` parts whole. */
export const jsTitlesFor = (facts, path, source, id) => {
	const file = fileOf(facts, path, source);
	const written = titlesStartingWith(source, id, path);
	if (file === null) return written;
	const tests = file.tests
		.map(({ title }) => title ?? "")
		.filter(startsWith(id));
	const isCut = (title) =>
		title.includes("${") &&
		tests.some((whole) => whole !== title && whole.startsWith(title));
	const others = written.filter(
		(title) =>
			!isCut(title) &&
			(!isDescribe(file, title) ||
				tests.includes(title) ||
				file.comments.some((text) => text.includes(title))),
	);
	return [...new Set([...others, ...tests])];
};

/** The describe titles starting `<id>:` that title no test. */
export const jsDescribesFor = (facts, path, source, id) => {
	const file = fileOf(facts, path, source);
	if (file === null) return [];
	const titles = file.describes.map(({ raw }) => raw).filter(startsWith(id));
	return [...new Set(titles)].filter(
		(title) =>
			titledTests(file, title).length === 0 &&
			!file.comments.some((text) => text.includes(title)),
	);
};

/** Why a test of the file may hold any title (one is computed, or the file is unread), or
    undefined. */
export const computedJs = (facts, path, source) => {
	const got = facts.factsOf(path, source);
	return got.status === "ok" ? computedWhy(got.file) : got.why;
};

/** testFrame's answer (test-ranges.mjs) for a test the facts hold: its `copies`, the
    callees `around` it, and `unseen`. */
export const jsFrame = (facts, path, source, title) => {
	const got = facts.factsOf(path, source);
	const same = got.status === "ok" ? titledTests(got.file, title) : [];
	const [{ around, unseen } = { around: "" }] = same;
	return { copies: same.length, around, unseen };
};
