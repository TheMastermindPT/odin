// tests/private-evals-gone.test.mjs: the private eval cases live in the eval pack
// ODIN_EVAL_PACK names (evals/harness/eval-home.mjs), never in this repository. The four
// folders that held them are gone, and no committable file names one of them as a path
// in this repository. A line with an explicit pack reference (ODIN_EVAL_PACK,
// evalPackPath, or the word "pack" on its own, never "packet") names the pack's copy
// and is allowed. The folder names are built from
// parts here, so this file never holds one.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { committableFiles } from "./helpers/committable-files.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FOLDERS = [
	["evals", "cases"],
	["evals", "legacy"],
	["skills", "deep-review", "evals"],
	["skills", "architectural-review", "evals"],
].map((parts) => parts.join("/"));

/** A folder named as a path: not glued to a longer name on either side. The folder
    names hold only letters, `-` and `/`, so they need no regex escaping. */
const FOLDER_PATH = new RegExp(`(?<![\\w-])(?:${FOLDERS.join("|")})(?![\\w-])`);
/** The old harness reached the cases relative to itself. */
const RELATIVE_CASES = new RegExp(
	[`"\\.\\.", "cases"`, `\\.\\./cases/`].join("|"),
);
/** An explicit pack reference: the variable, the helper, or the word `pack` on its own
    (never `packet`, `package` or `backpack`). */
const SPEAKS_OF_PACK = /ODIN_EVAL_PACK|evalPackPath|\bpack\b/i;

/** Each `path:line` under `root` that names a private folder as a repository path. */
const repoPathMentions = (root) =>
	committableFiles(root).flatMap((path) => {
		const bytes = readFileSync(join(root, path));
		if (bytes.includes(0)) return [];
		return bytes
			.toString("utf-8")
			.split(/\r?\n/)
			.flatMap((line, i) =>
				(FOLDER_PATH.test(line) || RELATIVE_CASES.test(line)) &&
				!SPEAKS_OF_PACK.test(line)
					? [`${path}:${i + 1}`]
					: [],
			);
	});

describe("the private eval cases left the repository", () => {
	it("the four folders are gone from disk and from what git would commit", () => {
		for (const folder of FOLDERS)
			expect(existsSync(join(ROOT, folder)), folder).toBe(false);
		const inside = committableFiles(ROOT).filter((path) =>
			FOLDERS.some((folder) => path.startsWith(`${folder}/`)),
		);
		expect(inside).toEqual([]);
	});

	it(
		"no committable file names one of them as a path in this repository",
		() => {
			const hits = repoPathMentions(ROOT);
			expect(hits, hits.join("\n")).toEqual([]);
		},
		scaled(60_000),
	);

	it("the scanner tells a repository path from a pack path", () => {
		const line = `node run-eval.mjs --case ${FOLDERS[0]}/deep-review/DR-1.json`;
		expect(FOLDER_PATH.test(line) && !SPEAKS_OF_PACK.test(line)).toBe(true);
		const packLine = `--case "$ODIN_EVAL_PACK/${FOLDERS[0]}/deep-review/DR-1.json"`;
		expect(SPEAKS_OF_PACK.test(packLine)).toBe(true);
		expect(FOLDER_PATH.test(`see ${FOLDERS[3]}.json`)).toBe(true);
		expect(FOLDER_PATH.test(`${FOLDERS[0]}-extra/x`)).toBe(false);
		expect(FOLDER_PATH.test(`public-${FOLDERS[0]}`)).toBe(false);
		const relative = ['"..', '"cases"'].join('", ');
		expect(RELATIVE_CASES.test(`join(HERE, ${relative})`)).toBe(true);
	});

	it("A4: only an explicit pack reference allows a line; `packet` or `package` never does", () => {
		const path = `${FOLDERS[0]}/deep-review/DR-1.json`;
		for (const allowed of [
			`"$ODIN_EVAL_PACK/${path}"`,
			`evalPackPath("${path}")`,
			`the pack copy of ${path}`,
			`the Pack holds ${path}`,
		])
			expect(SPEAKS_OF_PACK.test(allowed), allowed).toBe(true);
		for (const blocked of [
			`the packet cites ${path}`,
			`package ${path}`,
			`backpack/${path}`,
		])
			expect(SPEAKS_OF_PACK.test(blocked), blocked).toBe(false);
	});
});
