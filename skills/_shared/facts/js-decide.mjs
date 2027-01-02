// facts/js-decide.mjs: where a JS/TS test is, whether a file holds it, how it is skipped
// and which titles name a behavior, decided by what ast-grep read (facts/js-session.mjs)
// and by nothing else: the text scanner (test-ranges.mjs) has no part in it.
//
//   - A file ast-grep cannot read is `{ ok: false, broken }`, `null` (cannot tell) for
//     whether the file holds a test, and noted: never a test that is absent.
//   - In a file it read, a title no test holds is absent, also when some test's title is
//     computed (doubtJs, so the finding can say it): a contract names a test by a written
//     title or its `${…}` form. `commented` when a comment holds it, `describe` when it
//     titles a describe. A test whose own name has a part Odin does not know is none.
//   - A test Odin has no name for (a wrapper: `itSlow("B1: …")`) holds its title as a
//     string in the code, as before.
//
// Importable: locateJs, holdsJs, jsTitlesFor, jsDescribesFor, jsTestTitles, doubtJs, jsFrame.

import {
	escapeRegExp,
	hasTitle,
	isWrittenTitle,
	titlesStartingWith,
} from "../test-titles.mjs";
import { answeringTest, titledTests } from "./js-tests.mjs";

const unread = (facts, path, why) => {
	facts.note(path, `${why}: its tests cannot be told`);
	return { ok: false, broken: why };
};

const isDescribe = (file, title) =>
	file.describes.some(({ raw }) => raw === title);

/** locateTest's answer for a title no test of `file` holds. */
const absent = (file, title) => ({
	ok: true,
	found: false,
	commented: file.comments.some((text) => text.includes(title)),
	...(isDescribe(file, title) ? { describe: true } : {}),
});

/** Where the test `title` is in `source` of the file at `path`, in locateTest's shape (see
    the header); `gated` is true when only a condition of a skip call in it skips it. */
export const locateJs = (facts, path, source, title) => {
	const got = facts.factsOf(path, source);
	if (got.status !== "ok") return unread(facts, path, got.why);
	const test = answeringTest(got.file, title);
	if (test === undefined || test.unknown) return absent(got.file, title);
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

/** The facts of a file ast-grep read, null and noted for one it could not. */
const fileOf = (facts, path, source) => {
	const got = facts.factsOf(path, source);
	if (got.status === "ok") return got.file;
	unread(facts, path, got.why);
	return null;
};

/** True when the code of `file` holds `title` as a string that no describe is titled by: a
    call Odin does not know (`itSlow("B1: …")`), or any other text. */
const isElsewhere = (file, title, path) => {
	if (!hasTitle(file.code, title, path)) return false;
	const groups = file.describes.filter((d) => isWrittenTitle(d, title));
	const [group] = groups;
	if (group === undefined) return true;
	const whole = new RegExp(`(["'\`])${escapeRegExp(group.raw)}\\1`, "g");
	return (file.code.match(whole) ?? []).length > groups.length;
};

/** True when the file holds a test titled `title`, or the title where only a run can tell
    (isElsewhere; locateJs then finds no test), false when not, null when it is unread. */
export const holdsJs = (facts, path, source, title) => {
	const file = fileOf(facts, path, source);
	if (file === null) return null;
	return titledTests(file, title).length > 0 || isElsewhere(file, title, path);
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

/** The title of every test in the file, `tests`, and of every call of another name that may
    register one, `calls`: each `{ title, quote }` as written (title null when it is not
    written out), a test with the `groups` it stands in (js-tests.mjs). Null and noted for a
    file ast-grep could not read. */
export const jsTestTitles = (facts, path, source) => {
	const file = fileOf(facts, path, source);
	return (
		file && {
			tests: file.tests.map(({ title, quote, groups }) => ({
				title,
				quote,
				groups,
			})),
			calls: file.calls,
		}
	);
};

/** `"unread"` for a file ast-grep could not read, `"computed"` for one where the title of
    some test is not written out, else undefined. */
export const doubtJs = (facts, path, source) => {
	const got = facts.factsOf(path, source);
	if (got.status !== "ok") return "unread";
	return got.file.tests.some(({ title }) => title === null)
		? "computed"
		: undefined;
};

/** testFrame's answer (test-ranges.mjs) for a test the facts hold: its `copies`, the
    callees `around` it, what its tables name in the file (`rows`), and `unseen`. */
export const jsFrame = (facts, path, source, title) => {
	const got = facts.factsOf(path, source);
	const same = got.status === "ok" ? titledTests(got.file, title) : [];
	const [{ around, rows, unseen } = { around: "" }] = same;
	return { copies: same.length, around, rows, unseen };
};
