// map-sync.ts — `odin map sync <effort> [--repo owner/repo]` (W3c S4c): read-only
// against GitHub. It reads the map (a broken map is a broken call), fetches the state,
// title and URL of every item's `issue` through gh (map-github.ts) and writes the
// offline snapshot the board reads (board-snapshot.ts),
//   `.odin/maps/<effort>.snapshot.json` under the home of `.odin/`:
//   { schema_version: 1, effort, fetched_at, repo, issues: { "<n>": { state, title, url } } }
// atomically (odin-dir.ts). An issue GitHub answers 404 for is `state: "missing"` with a
// null title and url. gh unreachable or not signed in is `uncertain` (exit 0) with the
// reason, and nothing is written; any other gh failure is broken.

import { mkdirSync } from "node:fs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import type { CommandResult } from "./contract.ts";
import type { EffortMap } from "./map-file.ts";
import { fetchIssue, type GitHub, type NoValue } from "./map-github.ts";
import { odinDirOf, replaceFile, strictlyInside } from "./odin-dir.ts";

type Synced = {
	readonly state: string;
	readonly title: string | null;
	readonly url: string | null;
};

export type SyncData = {
	readonly effort: string;
	readonly repo: string;
	readonly snapshot: string | null;
	readonly fetched_at: string | null;
	readonly issues: readonly ({ readonly issue: number } & Synced)[];
};

const MISSING: Synced = { state: "missing", title: null, url: null };

/** Every linked issue's state, or the first answer that is not one. */
const fetchAll = (
	at: GitHub,
	numbers: readonly number[],
): Map<number, Synced> | Exclude<NoValue, { kind: "missing" }> => {
	const found = new Map<number, Synced>();
	for (const n of numbers) {
		const answer = fetchIssue(at, n);
		if (answer.kind === "unavailable" || answer.kind === "broken")
			return answer;
		found.set(n, answer.kind === "ok" ? answer.value : MISSING);
	}
	return found;
};

type SnapshotFile = {
	readonly schema_version: 1;
	readonly effort: string;
	readonly fetched_at: string;
	readonly repo: string;
	readonly issues: { readonly [n: string]: Synced };
};

/** Writes `snapshot` to `<home>/.odin/maps/<effort>.snapshot.json`, atomically. */
const writeSnapshot = (home: string, snapshot: SnapshotFile): void => {
	const { effort } = snapshot;
	const text = `${JSON.stringify(snapshot, null, 2)}\n`;
	const odin = odinDirOf(home, "map sync", `maps/${effort}.snapshot.json`);
	const dir = `${odin}/maps`;
	mkdirSync(dir, { recursive: true });
	if (!strictlyInside(odin, realPosix(dir)))
		throw new Error(
			`map sync: ${dir} leads outside ${odin} through a link: refusing to write the snapshot`,
		);
	replaceFile(`${dir}/${effort}.snapshot.json`, text);
};

/** The sync of `map` against `repo`, its snapshot written under `home`. */
export const syncMap = (
	map: EffortMap,
	at: GitHub,
	home: string,
): CommandResult<SyncData> => {
	const { effort } = map;
	const { repo } = at;
	const numbers = [
		...new Set(
			map.items.flatMap((i) => (i.issue === undefined ? [] : [i.issue])),
		),
	].sort((a, b) => a - b);
	const fetched = fetchAll(at, numbers);
	if (!(fetched instanceof Map)) {
		if (fetched.kind === "broken")
			return {
				status: "broken",
				summary: `map sync: gh failed for ${repo}`,
				diagnostics: [fetched.reason],
			};
		return {
			status: "ok",
			exitCode: 0,
			verdict: "uncertain",
			summary: `map sync: GitHub unavailable; nothing written`,
			data: { effort, repo, snapshot: null, fetched_at: null, issues: [] },
			diagnostics: [`unavailable: ${fetched.reason}`],
		};
	}
	const fetched_at = new Date().toISOString();
	const issues = Object.fromEntries(
		[...fetched].map(([n, s]) => [String(n), s]),
	);
	writeSnapshot(home, { schema_version: 1, effort, fetched_at, repo, issues });
	const missing = [...fetched].filter(([, s]) => s.state === "missing");
	return {
		status: "ok",
		exitCode: 0,
		verdict: "acceptable",
		summary: `map sync: ${fetched.size} issue(s) from ${repo}, snapshot from ${fetched_at}`,
		data: {
			effort,
			repo,
			snapshot: `.odin/maps/${effort}.snapshot.json`,
			fetched_at,
			issues: [...fetched].map(([issue, s]) => ({ issue, ...s })),
		},
		diagnostics: missing.map(
			([n]) => `issue ${n}: not found on GitHub (missing)`,
		),
	};
};
