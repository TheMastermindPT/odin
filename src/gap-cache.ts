// gap-cache.ts: what the gate of `odin accept` said of a slice accepted before its record
// told so (accepted-gaps.ts), kept so that the seconds it takes are spent once. One file for
// each slice, `<git-common-dir>/odin/accepted-gaps/<feature>-<slice>.json`, holds the newest
// answer with the key it is for: a hash of all that the answer depends on, the proof lines
// of the feature's contracts among it, since a later proof can close a gap, also one of
// another slice at the same commit. Nothing reads it but the reports, and deleting it only
// makes them slow once.
//
// The caller reads the lines (proofLines) before the gate reads the record, so a proof that
// comes in between is judged again, never kept unseen. Whatever goes wrong here is no error:
// without an answer the gate judges again. An answer is kept only when the whole proof
// record could be read.
//
// Importable: gapCache, proofLines, orNull.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { replaceFile } from "./odin-dir.ts";
import type { AbsPath } from "./packet-types.ts";
import { pluginVersion } from "./proof-log.ts";

const valueIn = (name: string, value: string): string =>
	`"${name}":${JSON.stringify(value)}`;

/** Whether the proof line is of one of the contracts `ids`, or cut short, so that it may
    be. */
const isOfAny =
	(ids: readonly string[]) =>
	(line: string): boolean =>
		!line.endsWith("}") ||
		ids.some((id) => line.includes(valueIn("slice", id)));

/** The proof lines of the contracts `ids` of `feature` as they are written, each after its
    file's name, and every line cut short. */
export const proofLines = (
	commonDir: AbsPath,
	feature: string,
	ids: readonly string[],
): readonly string[] => {
	const folder = join(commonDir, "odin", "proof");
	const isListed = isOfAny(ids);
	const isOwn = (line: string): boolean =>
		line !== "" &&
		(!line.endsWith("}") || line.includes(valueIn("feature", feature))) &&
		isListed(line);
	if (!existsSync(folder)) return [];
	return readdirSync(folder)
		.filter((name) => name.endsWith(".jsonl"))
		.sort()
		.flatMap((name) =>
			readFileSync(join(folder, name), "utf-8")
				.split("\n")
				.filter(isOwn)
				.map((line) => `${name} ${line}`),
		);
};

type Slice = {
	readonly commonDir: AbsPath;
	readonly feature: string;
	readonly id: string;
	/** Its own contracts, and whatever else the answer depends on. */
	readonly contracts: readonly string[];
	readonly about: readonly unknown[];
	/** Those of the whole feature (proofLines); null when they cannot be read. */
	readonly lines: readonly string[] | null;
};

export const orNull = <T>(read: () => T): T | null => {
	try {
		return read();
	} catch {
		return null;
	}
};

/** The answer kept for `slice`, else the one that `judge` gives, then kept. Null, and
    nothing is judged or kept, for a slice that no proof line is of. */
export const gapCache = <T>(slice: Slice, judge: () => T | null): T | null => {
	const { commonDir, feature, id, contracts, about, lines } = slice;
	if (lines !== null && !lines.some(isOfAny(contracts))) return null;
	const file = join(
		commonDir,
		"odin",
		"accepted-gaps",
		`${feature}-${id}.json`,
	);
	const key =
		lines === null
			? null
			: createHash("sha256")
					.update(JSON.stringify([pluginVersion(), about, lines]))
					.digest("hex");
	const kept = orNull(() => JSON.parse(readFileSync(file, "utf-8")));
	if (key !== null && kept?.key === key) return kept.gap;
	const gap = judge();
	if (key !== null)
		orNull(() => {
			mkdirSync(dirname(file), { recursive: true });
			replaceFile(file, JSON.stringify({ key, gap }));
		});
	return gap;
};
