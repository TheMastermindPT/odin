// commit-graph.mjs: the commits of a range read with one `git log`: which one is in the
// history of which, and the slices its `Odin-Slice:` trailers name. A fix commit is marked by
// its `Review:` trailer and is no slice's, whatever else it carries.
//
// Importable: commitGraph.

import { git, isOfAnotherTool } from "./commit-marks.mjs";

const trailer = (key) =>
	`%(trailers:key=${key},valueonly,separator=%x2C,unfold)`;
const FORMAT = `--format=%x01%H%x00%P%x00${trailer("Odin-Slice")}%x00${trailer("Review")}`;
// A merge lists the files that differ from all of its parents.
const WITH_CHANGES = ["-c", "--no-renames", "--name-status"];

const changeOf = (line) => {
	const [status, path] = line.split("\t");
	return { status, path };
};

const entryOf = (entry) => {
	const [head, ...changed] = entry.split("\n").filter(Boolean);
	const [sha, parents, slices, review] = head.split("\0");
	const valuesOf = (text) => text.split(",").map((value) => value.trim());
	const isFix = valuesOf(review).some((v) => v !== "" && !isOfAnotherTool(v));
	const named = isFix ? [] : valuesOf(slices);
	return {
		sha,
		parents: parents.split(" ").filter(Boolean),
		isFix,
		slices: named.filter(Boolean),
		changes: changed.map(changeOf),
	};
};

const readCommits = (root, range, more) => {
	const log = ["log", "--topo-order", "--reverse", FORMAT, ...more, range];
	const res = git(root, ["-c", "core.quotePath=false", ...log]);
	if (res.status !== 0)
		throw new Error(`git log failed: ${res.err.split("\n")[0]}`);
	return res.out.split("\x01").slice(1).map(entryOf);
};

/** Gives a tip and what is before it, down to the first commits outside the range. */
const historyReader = (parentsOf) => {
	const histories = new Map();
	return (tip) => {
		if (!histories.has(tip)) {
			const history = new Set([tip]);
			for (const sha of history)
				for (const parent of parentsOf.get(sha) ?? []) history.add(parent);
			histories.set(tip, history);
		}
		return histories.get(tip);
	};
};

/** `base..candidate`: `commits`, a parent before its children, and `holds(commit, tip)`,
    undefined when the range does not tell. `withChanges` reads in the same call the files
    each commit changed, as its `changes`: `[{ status, path }]`, a rename as a file removed
    and one added. Throws when git fails. */
export const commitGraph = (
	root,
	{ base, candidate },
	{ withChanges = false } = {},
) => {
	const more = withChanges ? WITH_CHANGES : [];
	const commits = readCommits(root, `${base}..${candidate}`, more);
	const parentsOf = new Map(commits.map((c) => [c.sha, c.parents]));
	const historyOf = historyReader(parentsOf);
	const holds = (commit, tip) => {
		if (parentsOf.has(tip) && historyOf(tip).has(commit)) return true;
		const isTold = parentsOf.has(tip) || tip === base;
		return parentsOf.has(commit) && isTold ? false : undefined;
	};
	return { commits, holds };
};
