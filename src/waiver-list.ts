// waiver-list.ts: the file with the whole list that a shortened question of `odin accept
// --unproven` names (waiver-text.ts): written before the question is asked, and removed once
// the acceptance of that commit is recorded, which names every proof itself.
//
// Importable: keepList, dropLists.

import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { type Missing, unsure } from "./next-state.ts";
import { replaceFile } from "./odin-dir.ts";
import { listsOf, type WaiverPlace, waiverTexts } from "./waiver-text.ts";

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

/** Keeps the list of `missing` where the question about it says it is, when it names one.
    Throws an Unsure when it cannot: no question is asked that names a missing file. */
export const keepList = (
	place: WaiverPlace,
	missing: readonly Missing[],
	why: string,
): void => {
	const { list } = waiverTexts(place, missing, why);
	if (list === null) return;
	try {
		mkdirSync(place.lists, { recursive: true });
		replaceFile(list.path, list.text);
	} catch (error) {
		throw unsure(
			`cannot write the list that the question names, in ${place.lists}: ${messageOf(error)}`,
			`make ${place.lists} a folder that can be written, or remove what stands there in its place, then run odin accept again`,
		);
	}
};

/** Removes the lists of the slice at the commit that was accepted: why that failed, else
    null. One of another commit stays: a question open in another worktree may name it. */
export const dropLists = (
	place: Pick<WaiverPlace, "file" | "commit" | "lists">,
): string | null => {
	if (!existsSync(place.lists)) return null;
	try {
		for (const name of readdirSync(place.lists))
			if (name.startsWith(listsOf(place))) rmSync(join(place.lists, name));
		return null;
	} catch (error) {
		return `the acceptance is recorded, but its lists of missing proofs in ${place.lists} could not be removed: ${messageOf(error)}`;
	}
};
