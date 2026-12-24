// project-text.ts: a project's own files, read for a proposal: one that cannot be read
// counts as not there.
//
// Importable: Rooted, textOf, Manifest, manifestOf.

import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Where the files are read: a folder. */
export type Rooted = { readonly root: string };

/** The text of `file` (from the root), or undefined when it cannot be read. */
export const textOf = ({ root }: Rooted, file: string): string | undefined => {
	try {
		return readFileSync(join(root, file), "utf-8");
	} catch {
		return undefined;
	}
};

export type Manifest = { readonly [key: string]: unknown };

/** The package.json in the folder, or null when it cannot be read or is no object. */
export const manifestOf = (at: Rooted): Manifest | null => {
	try {
		const parsed: unknown = JSON.parse(textOf(at, "package.json") ?? "");
		return typeof parsed === "object" ? (parsed as Manifest | null) : null;
	} catch {
		return null;
	}
};
