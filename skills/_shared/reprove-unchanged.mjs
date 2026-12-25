// reprove-unchanged.mjs: the red of a re-proof that comes only from tests the slice left
// unchanged (changed-tests.mjs). Such a test was red before the slice, or is an old one
// that happens to match, so its red proves nothing the slice wrote:
//
//   - a call that names tests: each named test that is red and unchanged;
//   - a call that names none: every failed test of the report, but only when each one is
//     known and unchanged. One changed failure, or one the report's name does not place in
//     a file (an `it.each` case, a load failure), leaves the run as it was.
//
// `odin reprove-red` reads an otherwise acceptable run with such a red as uncertain,
// unless the slice's contract names the test (src/reprove-red.ts).
//
// Importable (pure but for the view's git reads): unchangedReds, unchangedLine, treePath.

import { sinceBase } from "./changed-tests.mjs";
import { hasRedCase } from "./reprove-cases.mjs";
import { isPythonTest } from "./source-vocab.mjs";

const isUnchanged = (view, { path, title }) =>
	view.tree.has(path) && sinceBase(view, path, title).state === "unchanged";

const idOf = ({ path, title }) => `${path}::${title}`;

/** `path` from the run folder, as the candidate's tree holds it: under the run folder
    (`prefix`), else as written (a runner may write its paths from the top folder). */
export const treePath = (view, prefix, path) =>
	[prefix ? `${prefix}/${path}` : path, path].find((p) => view.tree.has(p));

/** The dotted module name of a `.py` path. */
const dotted = (path) => path.slice(0, -".py".length).replaceAll("/", ".");

/** The pytest test of a failed record: the file whose dotted name starts its classname
    (the longest), the classes after it, and the function without its case id. */
const pytestOf = (view, prefix, { classname, name }) => {
	const inFolder = prefix ? `${dotted(`${prefix}/x.py`).slice(0, -1)}` : "";
	const names = [`${inFolder}${classname}`, classname];
	const [found] = [...view.tree]
		.filter(isPythonTest)
		.flatMap((path) =>
			names
				.filter((full) => `${full}.`.startsWith(`${dotted(path)}.`))
				.map((full) => ({ path, rest: full.slice(dotted(path).length + 1) })),
		)
		.sort((a, b) => b.path.length - a.path.length);
	if (found === undefined) return undefined;
	const classes = found.rest.split(".").filter(Boolean);
	return {
		path: found.path,
		title: [...classes, name.split("[")[0]].join("::"),
	};
};

/** The JS/TS test of a failed record: its classname is its file, its title the part of its
    name after its describes, the longest one the file holds as an unchanged test. */
const pathTestOf = (view, prefix, { classname, name }) => {
	const path = treePath(view, prefix, classname);
	if (path === undefined) return undefined;
	const parts = name.split(" > ");
	const titles = parts.map((_, at) => parts.slice(at).join(" > "));
	const title = titles.find((t) => isUnchanged(view, { path, title: t }));
	return title === undefined ? undefined : { path, title };
};

/** The tests of the failed `records`, or none when one of them is changed or unknown. */
const wholeRunReds = (view, prefix, records, python) => {
	const place = python ? pytestOf : pathTestOf;
	const failed = records
		.filter((record) => record.failed)
		.map((record) => place(view, prefix, record));
	return failed.every((test) => test !== undefined && isUnchanged(view, test))
		? [...new Set(failed.map(idOf))]
		: [];
};

/** The named tests (`results`, in the order of `named`) that are red and unchanged. */
const namedReds = (view, prefix, named, results) =>
	results
		.filter((test, at) => {
			const { path, topPath = path, name } = named[at];
			const where = treePath(view, prefix, path) ?? topPath;
			return (
				hasRedCase(test) && isUnchanged(view, { path: where, title: name })
			);
		})
		.map(({ id }) => id);

/** The ids of the tests a red run's proof rests on that the slice left unchanged (see the
    header), none for any other run. `view` gives the candidate's view (repo-view.mjs), read
    only for a red run; `prefix` is the run folder from the top folder. */
export const unchangedReds = ({
	outcome,
	view,
	prefix,
	named,
	results,
	records = [],
	python,
}) => {
	if (named.length > 0)
		return results.some(hasRedCase)
			? namedReds(view(), prefix, named, results)
			: [];
	const isRead = outcome === "red" && records.some(({ failed }) => failed);
	return isRead ? wholeRunReds(view(), prefix, records, python) : [];
};

/** The `diagnostic:` line of `ids`, none for none. */
export const unchangedLine = (ids) =>
	ids.length === 0
		? []
		: [
				`diagnostic: unchanged since the base, so its red is not the slice's; it counts only when a Test line names its title (\`title\` in \`file\`, not the whole file): ${ids.join(", ")}`,
			];
