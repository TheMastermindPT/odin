// commit-graph.mjs: the commits of a range read with one `git log`: which one is in the
// history of which, and the slices its `Odin-Slice:` trailers name. A fix commit is marked by
// its `Review:` trailer and is no slice's, whatever else it carries.
//
// Importable: commitGraph.

import { git, isOfAnotherTool } from "./commit-marks.mjs";

const trailer = (key) =>
	`%(trailers:key=${key},valueonly,separator=%x2C,unfold)`;
const FORMAT = `--format=%H%x00%P%x00${trailer("Odin-Slice")}%x00${trailer("Review")}`;

const entryOf = (line) => {
	const [sha, parents, slices, review] = line.split("\0");
	const valuesOf = (text) => text.split(",").map((value) => value.trim());
	const isFix = valuesOf(review).some((v) => v !== "" && !isOfAnotherTool(v));
	const named = isFix ? [] : valuesOf(slices);
	return {
		sha,
		parents: parents.split(" ").filter(Boolean),
		isFix,
		slices: named.filter(Boolean),
	};
};

const readCommits = (root, range) => {
	const res = git(root, ["log", "--topo-order", "--reverse", FORMAT, range]);
	if (res.status !== 0)
		throw new Error(`git log failed: ${res.err.split("\n")[0]}`);
	return res.out.split("\n").filter(Boolean).map(entryOf);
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
    undefined when the range does not tell. Throws when git fails. */
export const commitGraph = (root, { base, candidate }) => {
	const commits = readCommits(root, `${base}..${candidate}`);
	const parentsOf = new Map(commits.map((c) => [c.sha, c.parents]));
	const historyOf = historyReader(parentsOf);
	const holds = (commit, tip) => {
		if (parentsOf.has(tip) && historyOf(tip).has(commit)) return true;
		const isTold = parentsOf.has(tip) || tip === base;
		return parentsOf.has(commit) && isTold ? false : undefined;
	};
	return { commits, holds };
};
