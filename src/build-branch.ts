// build-branch.ts: writes the `build_branch` line of a slice file, which says on which branch
// the slice is built, for a trial's branch too (trial-branch.ts).
//
// Importable: writeBranch.

import { readFileSync } from "node:fs";
import { replaceFile } from "./odin-dir.ts";
import type { AbsPath, Markdown } from "./packet-types.ts";
import { Stopped } from "./run-step.ts";

const FRONT = /^(\uFEFF?---\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$))/;
const FIELD = /^build_branch:[^\r\n]*/m;

/** The frontmatter `fields` with `line` in place of their `build_branch`, or after them. */
const withField = (fields: Markdown, line: string, eol: string): Markdown =>
	FIELD.test(fields)
		? fields.replace(FIELD, () => line)
		: `${fields}${eol}${line}`;

/** Writes `branch` as the `build_branch` of the slice file, which is no part of what is
    approved (append-only.mjs). */
export const writeBranch = (file: AbsPath, branch: string): void => {
	const text = readFileSync(file, "utf-8");
	if (!FRONT.test(text))
		throw new Stopped(`${file} has no frontmatter to write in`);
	const line = `build_branch: ${branch}`;
	const changed = text.replace(FRONT, (_, open, fields: string, close) => {
		const eol = close.startsWith("\r") ? "\r\n" : "\n";
		return `${open}${withField(fields, line, eol)}${close}`;
	});
	if (changed !== text) replaceFile(file, changed);
};
