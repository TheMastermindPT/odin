// board-snapshot.ts — the offline GitHub snapshot `odin board` attaches to a map with at
// least one `issue` (W3c S4a M3): `.odin/maps/<effort>.snapshot.json` under the home of
// `.odin/` (status-home.ts). S4c's `odin map sync` writes it; this is only its reader.
//   missing  no file there (the board says `run odin map sync <effort>`);
//   present  a JSON object whose `fetched_at` is an ISO time (`snapshot from <time>`),
//            with its `issues` ({ "<n>": { state, title, url } }) as a list when there;
//   broken   anything else: unreadable, a dangling link, not JSON, no valid
//            `fetched_at`, an `issues` that is not that shape (a diagnostic too,
//            never reported as missing).
// A map with no issue has no snapshot part (null).

import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isIsoDate, type MapItem } from "./map-file.ts";
import type { AbsPath } from "./packet-types.ts";

/** One issue as the snapshot holds it (title and url null for a missing one). */
type SnapshotIssue = {
	readonly issue: number;
	readonly state: string;
	readonly title: string | null;
	readonly url: string | null;
};

export type Snapshot =
	| { readonly status: "missing"; readonly path: string }
	| {
			readonly status: "present";
			readonly path: string;
			readonly fetched_at: string;
			readonly issues?: readonly SnapshotIssue[];
	  }
	| {
			readonly status: "broken";
			readonly path: string;
			readonly reason: string;
	  };

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

type Json = { readonly [key: string]: unknown };

const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const textOrNull = (value: unknown): value is string | null =>
	value === null || typeof value === "string";

/** One `issues` entry, or throws why it is not one. */
const issueOf = ([key, value]: [string, unknown]): SnapshotIssue => {
	if (
		!/^[1-9]\d*$/.test(key) ||
		!isObject(value) ||
		typeof value.state !== "string" ||
		!textOrNull(value.title) ||
		!textOrNull(value.url)
	)
		throw new Error(`issues entry ${key} is not { state, title, url }`);
	return {
		issue: Number(key),
		state: value.state,
		title: value.title,
		url: value.url,
	};
};

/** What the snapshot text holds, or throws why it is broken. */
const readText = (
	text: string,
): { fetched_at: string; issues?: SnapshotIssue[] } => {
	const value: unknown = JSON.parse(text);
	if (!isObject(value) || !isIsoDate(value.fetched_at))
		throw new Error("no ISO fetched_at");
	if (value.issues === undefined) return { fetched_at: value.fetched_at };
	if (!isObject(value.issues)) throw new Error("issues is not an object");
	return {
		fetched_at: value.fetched_at,
		issues: Object.entries(value.issues).map(issueOf),
	};
};

/** The snapshot of `effort` under `home`, or null when no item has an issue. */
export const readSnapshot = (
	home: AbsPath,
	effort: string,
	items: readonly MapItem[],
	diagnostics: string[],
): Snapshot | null => {
	if (!items.some((item) => item.issue !== undefined)) return null;
	const path = `.odin/maps/${effort}.snapshot.json`;
	const abs = join(home, ".odin", "maps", `${effort}.snapshot.json`);
	if (lstatSync(abs, { throwIfNoEntry: false }) === undefined)
		return { status: "missing", path };
	try {
		return { status: "present", path, ...readText(readFileSync(abs, "utf-8")) };
	} catch (error) {
		const reason = messageOf(error);
		diagnostics.push(`${path}: broken snapshot: ${reason}`);
		return { status: "broken", path, reason };
	}
};
