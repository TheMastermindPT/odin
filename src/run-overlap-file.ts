// run-overlap-file.ts: the small JSON files the pair check keeps in the run's folder
// (run-overlap.ts, run-overlap-watch.ts). A file that is not there is null; one that
// cannot be read stops the run with why, never counts as nothing kept.
//
// Importable: readJson, writeJson.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Stopped } from "./run-step.ts";

export const readJson = (file: string): unknown => {
	try {
		return JSON.parse(readFileSync(file, "utf-8"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw new Stopped(`cannot read ${file}: ${String(error)}`);
	}
};

export const writeJson = (
	folder: string,
	name: string,
	value: unknown,
): void => {
	mkdirSync(folder, { recursive: true });
	writeFileSync(join(folder, name), `${JSON.stringify(value)}\n`);
};
