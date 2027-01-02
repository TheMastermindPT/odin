// accepted-tests.mjs: which tests found by a behavior's ID are another slice's, accepted by
// the developer on the way from the slice's base to its candidate. Behavior IDs start again
// at B1 in each feature, so a slice of another feature merged after the base leaves tests
// that read as this slice's own. The slice preflight (slice-preflight.mjs) asks it, and
// `odin next` and `odin accept` ask that preflight, so all of them owe the same proofs.
//
// A test is another slice's when it is unchanged (changed-tests.mjs sinceBase) since the
// commit A that slice was accepted at, and all of this holds:
//   - A is before the candidate and not in the history of the base;
//   - the acceptance stands: the slice's latest record, under the contract that governs now,
//     and each slice before it in its feature has one that stands too, as slice-start.ts
//     acceptedElsewhere asks. The slice under preflight itself is passed over;
//   - A holds no work of the slice under preflight: no commit with its `Odin-Slice:` trailer
//     and none it was accepted at. An acceptance of a slice built on top of this one says
//     nothing about this one's tests;
//   - each commit from the base to A that changed the test's file is of slices accepted by
//     then, by its trailers. One without a trailer may be this slice's.
// Whatever cannot be told leaves the test owed, and `told` says so.
//
// Cost: no git call while no other slice has an acceptance or no test needs the answer, then
// one `git log` for the range, and per acceptance that may count one `git diff` and one read
// of the test files.
//
// Importable: acceptedTests.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { staleContract } from "./acceptance.mjs";
import { sinceBase } from "./changed-tests.mjs";
import { commitGraph } from "./commit-graph.mjs";
import { sinceCommit } from "./repo-view.mjs";
import { once, sliceNames, slicesIn } from "./slice-order.mjs";
import { isTest } from "./source-vocab.mjs";
import { contractSections } from "./test-contract.mjs";

// ---- the acceptances on record ----

const IN_ARTIFACTS = /^(.*[\\/]\.odin[\\/]artifacts)[\\/]/;

/** The folders of all features kept where `artifact` is, its own included. */
const featureDirs = (artifact) => {
	const artifacts = IN_ARTIFACTS.exec(artifact)?.[1];
	if (artifacts === undefined) return [];
	const features = join(artifacts, "features");
	if (!existsSync(features)) return [];
	return readdirSync(features)
		.map((name) => join(features, name))
		.filter((dir) => existsSync(join(dir, "slices")));
};

/** Every value of an `Odin-Slice:` trailer that names the slice file, or flat brief, at
    `path`. */
const trailersOf = (path) => {
	const stem = basename(path, ".md");
	const folder = dirname(path);
	const feature =
		basename(folder) === "slices" ? basename(dirname(folder)) : stem;
	const ids = contractSections(readFileSync(path, "utf-8")).map((s) => s.id);
	const names = [stem, ...ids].flatMap((id) => sliceNames(id, path));
	return new Set(names.map((name) => `${feature}/${name}`));
};

/** `{ feature, slices }` of one feature folder, or its `problem`: why its acceptances
    cannot be read. */
const readFeature = (dir, root) => {
	const feature = basename(dir);
	try {
		return { feature, slices: slicesIn(join(dir, "slices"), root) };
	} catch (error) {
		return { feature, slices: [], problem: error.message };
	}
};

/** The feature with only the slices, `artifact` left out, before the first whose acceptance
    does not stand; its `problem` when that cannot be told. */
const standing = ({ feature, slices }, artifact) => {
	const others = slices.filter(({ path }) => path !== artifact);
	const isOpen = ({ path, latest }) =>
		latest === null || staleContract(path, latest) !== null;
	try {
		const end = others.findIndex(isOpen);
		return { feature, slices: end === -1 ? others : others.slice(0, end) };
	} catch (error) {
		return { feature, slices: [], problem: error.message };
	}
};

// ---- whose work an accepted commit holds ----

/** Who changed each test file on the way to `tip`: a Map(path -> null when only accepted
    slices did (`isAccepted`), else the first other commit). A commit that removes a file
    hands what is known of it to the ones it adds: they may be that file renamed. */
const changersTo = ({ commits, holds }, tip, isAccepted) => {
	const files = new Map();
	for (const commit of commits.filter(({ sha }) => holds(sha, tip))) {
		const tests = commit.changes.filter(({ path }) => isTest(path));
		const moved = tests
			.filter(({ status }) => status.startsWith("D"))
			.map(({ path }) => files.get(path))
			.find(Boolean);
		const other = isAccepted(commit) ? (moved ?? null) : commit.sha;
		for (const { path } of tests) files.set(path, files.get(path) ?? other);
	}
	return files;
};

/** The acceptances of `inRange` that may take a test from the slice whose work `isOwn`
    tells, an ancestor first, each with its `changers` (changersTo). */
const mayTake = (graph, inRange, isOwn) => {
	const { commits, holds } = graph;
	const place = new Map(commits.map(({ sha }, i) => [sha, i]));
	/** Tells whether a commit is of slices accepted at `tip` or before it. */
	const acceptedBy = (tip) => {
		const byThen = inRange.filter((o) => holds(o.commit, tip));
		return ({ sha, slices }) =>
			slices.length > 0 &&
			slices.every((name) =>
				byThen.some((o) => o.names.has(name) && holds(sha, o.commit)),
			);
	};
	return inRange
		.filter(
			({ commit }) => !commits.some((c) => holds(c.sha, commit) && isOwn(c)),
		)
		.sort((a, b) => place.get(a.commit) - place.get(b.commit))
		.map(({ slice, commit }) => ({
			slice,
			commit,
			changers: changersTo(graph, commit, acceptedBy(commit)),
		}));
};

/** `{ accepted, holds, problems }`: mayTake's acceptances for one preflight call, the
    ancestry of its range, and the features whose acceptances cannot be told. */
const readAccepted = ({ root, artifact, base, candidate }) => {
	const read = featureDirs(artifact).map((dir) => readFeature(dir, root));
	const problemsOf = (features) =>
		features.filter(({ problem }) => problem !== undefined);
	const isOther = ({ path, latest }) => path !== artifact && latest !== null;
	const all = read.flatMap(({ slices }) => slices);
	if (!all.some(isOther)) return { accepted: [], problems: problemsOf(read) };
	const graph = commitGraph(root, { base, candidate }, { withChanges: true });
	const range = new Set(graph.commits.map(({ sha }) => sha));
	const isIn = (slice) => isOther(slice) && range.has(slice.latest.commit);
	// Only a feature with an acceptance in the range has its contracts read.
	const told = read.map((f) =>
		f.slices.some(isIn) ? standing(f, artifact) : { ...f, slices: [] },
	);
	const inRange = told.flatMap(({ feature, slices }) =>
		slices.filter(isIn).map(({ path, latest }) => ({
			slice: `${feature}/${basename(path, ".md")}`,
			commit: latest.commit,
			names: trailersOf(path),
		})),
	);
	const ownNames = trailersOf(artifact);
	const ownEnds = all.find(({ path }) => path === artifact)?.commits ?? [];
	const isOwn = ({ sha, slices }) =>
		ownEnds.includes(sha) || slices.some((name) => ownNames.has(name));
	return {
		accepted: mayTake(graph, inRange, isOwn),
		holds: graph.holds,
		problems: problemsOf(told),
	};
};

// ---- one test ----

/** What the acceptance with `changers` says of the test `title` of `path`, which `view`
    compares with its commit: `{ state: "changed" | "unchanged" }`, or `{ state: "unsure",
    why }`. */
const judged = ({ changers }, view, { path, title }) => {
	const since = sinceBase(view, path, title);
	if (since.state !== "unchanged") return since;
	const there = view.base.tree.has(path) ? path : view.renamedFrom().get(path);
	const other = changers.get(there);
	if (other === null) return since;
	const why =
		other === undefined
			? "no commit before it changed its file"
			: `commit ${other.slice(0, 7)} changed its file and is of no slice accepted by then`;
	return { state: "unsure", why };
};

const counted = (size) => `${size} ${size === 1 ? "test" : "tests"}`;

/** The lines that tell one entry of `told().others`. */
const notesOf = ({ slice, commit, tests, unsure }) => {
	const at = `it was accepted at ${commit.slice(0, 7)}`;
	const verb = tests.length === 1 ? "is" : "are";
	return [
		...(tests.length > 0
			? [
					`${counted(tests.length)} of ${slice}, unchanged since ${at}, ${verb} not asked for here`,
				]
			: []),
		...(unsure.length > 0
			? [
					`${counted(unsure.length)} may be of ${slice} and stay asked for, since it cannot be told whether that is so since ${at} (the first: ${unsure[0].why})`,
				]
			: []),
	];
};

/** The reader of one preflight call: `root`, `base`, `candidate` and `artifact`, its slice
    file (see the header):
      isOthers(view, tip, test)   whether the test `{ path, title }` in `view`, the files at
                                  the commit `tip`, is another slice's;
      told()                      `{ others, notes }` of every test asked about. `others` has
                                  an entry per other slice, `{ slice, commit, tests, unsure }`:
                                  `tests` the ones left to it, and `unsure` the ones that stay
                                  owed since it cannot be told, each `{ test, why }`. `notes`
                                  is their lines, and one for each feature that cannot be
                                  read. */
export const acceptedTests = (call) => {
	let problems = [];
	const read = once(() => {
		const found = readAccepted(call);
		problems = found.problems;
		return found;
	});
	const views = new Map();
	const viewSince = (view, tip, commit) => {
		const key = `${tip} ${commit}`;
		if (!views.has(key))
			views.set(key, sinceCommit(call.root, view, { commit, tip }));
		return views.get(key);
	};
	const told = new Map();
	const entryOf = (one) => {
		const { slice, commit } = one;
		if (!told.has(one))
			told.set(one, { slice, commit, tests: new Set(), unsure: new Map() });
		return told.get(one);
	};
	const isOthers = (view, tip, test) => {
		const id = `${test.path}::${test.title}`;
		const { accepted, holds } = read();
		const before = accepted.filter(
			({ commit }) => commit !== tip && holds(commit, tip) === true,
		);
		let doubt;
		for (const one of before) {
			const { state, why } = judged(
				one,
				viewSince(view, tip, one.commit),
				test,
			);
			if (state === "unchanged") {
				entryOf(one).tests.add(id);
				return true;
			}
			if (state === "unsure") doubt ??= { one, why };
		}
		if (doubt !== undefined) entryOf(doubt.one).unsure.set(id, doubt.why);
		return false;
	};
	return {
		isOthers,
		told: () => {
			const others = [...told.values()].map(({ tests, unsure, ...entry }) => ({
				...entry,
				tests: [...tests],
				unsure: [...unsure].map(([test, why]) => ({ test, why })),
			}));
			const unread = problems.map(
				({ feature, problem }) =>
					`the acceptances of feature ${feature} cannot be told, so its tests are asked for here: ${problem}`,
			);
			return { others, notes: [...others.flatMap(notesOf), ...unread] };
		},
	};
};
