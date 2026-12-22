// init-start.ts: where a new user starts, for `odin init`'s `data.start`, read before
// init writes anything. The first that holds wins:
//   map       an effort map docs/maps/*.md exists; `start_item` is the first open item
//             (not done, not blocked) whose dependencies are all done, across the maps
//             in file order, or null when none is ready or the map is broken
//   empty     no tracked file besides dotfiles (a first segment starting with `.`) and
//             .odin/
//   review    a tracked file changed or the branch is ahead of its upstream
//   existing  a clean tree with tracked code
//
// A maps folder that cannot be listed, or a broken map, is never read as "no map": it
// is named in the diagnostics (degrade-distinguishes-broken).
//
// Importable: START_VALUES, Start, StartItem, aheadOfUpstream, startOf.

import { gitProblem } from "./git.ts";
import type { EffortMap, MapItem } from "./map-file.ts";
import { listEfforts, readMaps } from "./map-read.ts";
import { type Repo, readGit } from "./status-git.ts";
import { homeOf } from "./status-home.ts";

export const START_VALUES = ["map", "review", "existing", "empty"] as const;
export type StartValue = (typeof START_VALUES)[number];

export type StartItem = {
	readonly effort: string;
	readonly id: string;
	readonly title: string;
};

export type Start = {
	readonly start: StartValue;
	readonly start_item: StartItem | null;
	readonly diagnostics: readonly string[];
};

/** True when HEAD has commits its upstream lacks; false with no upstream. */
export const aheadOfUpstream = (repo: Repo): boolean => {
	const run = readGit(repo.root, ["rev-list", "--count", "@{upstream}..HEAD"]);
	return run.ok && Number(run.stdout.trim()) > 0;
};

const isReady = (item: MapItem, done: ReadonlySet<string>): boolean =>
	item.status !== "done" &&
	item.status !== "blocked" &&
	item.depends_on.every((id) => done.has(id));

/** The first ready item of `map`, or null. */
const readyItem = (map: EffortMap): StartItem | null => {
	const done = new Set(
		map.items.filter((i) => i.status === "done").map((i) => i.id),
	);
	const ready = map.items.find((i) => isReady(i, done));
	return ready === undefined
		? null
		: { effort: map.effort, id: ready.id, title: ready.title };
};

type MapStart = { readonly item: StartItem | null; readonly notes: string[] };

/** The start item of the maps under `repo`, or null when there is no map. */
const mapStart = (repo: Repo): MapStart | null => {
	const { root } = repo;
	let efforts: string[];
	try {
		efforts = listEfforts(root);
	} catch (error) {
		return { item: null, notes: [(error as Error).message] };
	}
	if (efforts.length === 0) return null;
	const reads = readMaps({ root, home: homeOf(repo).root });
	const item =
		reads
			.flatMap((r) => (r.map === null ? [] : [readyItem(r.map)]))
			.find((found) => found !== null) ?? null;
	return { item, notes: reads.flatMap((r) => r.problems) };
};

const isCode = (path: string): boolean => !path.startsWith(".");

/** True when the index holds a file that is not a dotfile or under .odin/. */
const hasTrackedCode = (repo: Repo): boolean => {
	const run = readGit(repo.root, ["ls-files", "-z"]);
	if (!run.ok)
		throw new Error(`cannot list the tracked files: ${gitProblem(run)}`);
	return run.stdout.split("\0").some((p) => p !== "" && isCode(p));
};

/** Where a new user starts in `repo` (see the header). */
export const startOf = (repo: Repo): Start => {
	const map = mapStart(repo);
	if (map !== null)
		return { start: "map", start_item: map.item, diagnostics: map.notes };
	const start: StartValue = !hasTrackedCode(repo)
		? "empty"
		: repo.facts.changed > 0 || aheadOfUpstream(repo)
			? "review"
			: "existing";
	return { start, start_item: null, diagnostics: [] };
};
