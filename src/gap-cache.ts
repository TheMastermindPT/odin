// gap-cache.ts: what the gate of `odin accept` said of a slice accepted before its record
// told so (accepted-gaps.ts), kept so that the seconds it takes are spent once. One file for
// each slice, `<git-common-dir>/odin/accepted-gaps/<feature>-<slice>.json`, holds the newest
// answer with the key it is for: a hash of all that the answer depends on, the proof lines
// of the slice's own contracts among it, since a later proof can close a gap. Nothing reads
// it but the reports, and deleting it only makes them slow once.
//
// Whatever goes wrong here is no error: without an answer the gate judges again. An answer
// is kept only when the whole proof record could be read.
//
// Importable: gapCache.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { replaceFile } from "./odin-dir.ts";
import type { AbsPath } from "./packet-types.ts";
import { pluginVersion } from "./proof-log.ts";

const valueIn = (name: string, value: string): string =>
	`"${name}":${JSON.stringify(value)}`;

/** The proof lines of the contracts `ids` of `feature` as they are written, and every line
    cut short, which may be one of them. */
const proofLines = (
	commonDir: AbsPath,
	feature: string,
	ids: readonly string[],
): string[] => {
	const folder = join(commonDir, "odin", "proof");
	const own = ids.map((id) => valueIn("slice", id));
	const isOwn = (line: string): boolean =>
		line !== "" &&
		(!line.endsWith("}") ||
			(line.includes(valueIn("feature", feature)) &&
				own.some((slice) => line.includes(slice))));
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
	/** Its contracts, and whatever else of it the answer depends on. */
	readonly contracts: readonly string[];
	readonly about: readonly unknown[];
};

const orNull = <T>(read: () => T): T | null => {
	try {
		return read();
	} catch {
		return null;
	}
};

/** The answer kept for `slice`, else the one that `judge` gives, then kept. Null, and
    nothing is judged or kept, for a slice that no proof line is of. */
export const gapCache = <T>(slice: Slice, judge: () => T | null): T | null => {
	const { commonDir, feature, id, contracts, about } = slice;
	const lines = orNull(() => proofLines(commonDir, feature, contracts));
	if (lines?.length === 0) return null;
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
