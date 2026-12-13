// past-renames.mjs: an earlier slice's test keeps its guard after a later slice renamed
// it. That slice wrote `- Touches <slice-id>: <file> :: <old> -> <new> -- <reason>`
// (proof-lines.mjs) in its slice file, so once the base holds the new title and no longer
// the old one, the new one is the earlier slice's test. A chain of renames is followed by
// its last line, since only that line's new title is at the base.
//
// A rename kept only in an evidence file is not found here; the preflight that counted it
// said so (proof-acks.mjs).
//
// Importable: followedRenames.

import { recordedTouches } from "./proof-acks.mjs";
import { proofLines, renameReadings, titleReadings } from "./proof-lines.mjs";
import { locateTest } from "./test-ranges.mjs";
import { testIds } from "./test-titles.mjs";

/** The ids of the tests `title` names in `path` of `view`. */
const testsNamed = (view, path, title) => {
	const source = view.sourceOf(path) ?? "";
	return testIds(source, title, path).filter(
		(id) => locateTest(source, id, path).found,
	);
};

/** The renames the line `p` may record in the file `path` that the base shows done. */
const doneRenames = (view, path, p) => {
	const holds = (title) => testsNamed(view, path, title).length > 0;
	// A test whose own title holds `->` was touched, not renamed.
	if (titleReadings(p.text).some(holds)) return [];
	return renameReadings(p.text)
		.filter(({ from }) => !holds(from))
		.flatMap(({ from, to }) =>
			testsNamed(view, path, to).map((test) => ({ from, test })),
		);
};

/** The tests of `owner` (`{ slice, names }`) under the titles later slices gave them:
    `{ tests, replaced, diagnostics }`, `replaced` the old ones as `{ file, test }`.
    `files` is every slice file of the feature, `view` the base tree and `resolve` finds a
    written path there (undefined when it is gone). */
export const followedRenames = ({ files, view, resolve }, owner) => {
	const found = files
		.flatMap((path) => recordedTouches(path))
		.flatMap((line) => proofLines(line, "Touches", owner.names))
		.filter((p) => p.text !== undefined)
		.flatMap((p) => {
			const file = resolve(p.file);
			if (file === undefined) return [];
			return doneRenames(view, file, p).map((r) => ({ ...r, ...p, file }));
		});
	return {
		tests: found.map(({ file, test }) => ({ ...owner, file, test })),
		replaced: found.map(({ file, from }) => ({ file, test: from })),
		diagnostics: found.map(
			({ file, from, test }) =>
				`earlier proof followed rename: ${owner.slice} ${file} :: ${from} -> ${test}`,
		),
	};
};
