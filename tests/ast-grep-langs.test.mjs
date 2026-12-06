// tests/ast-grep-langs.test.mjs: a gate on structural.mjs's ast-grep language table
// (skills/_shared/ast-grep-langs.mjs). When ast-grep is installed it runs the real binary
// with no --lang over one file per candidate extension, and the table must name exactly
// the extensions it reads: any disagreement fails, so a new ast-grep that adds or drops a
// language is caught. With no ast-grep on PATH there is nothing to check against.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import crossSpawn from "cross-spawn";
import { afterAll, describe, expect, it } from "vitest";
import {
	AST_GREP_ALL_EXTS,
	AST_GREP_CHECKED_VERSION,
} from "../skills/_shared/ast-grep-langs.mjs";
import { scaled } from "./helpers/timeout.mjs";

/** The ast-grep binary on PATH (`sg` only when it is ast-grep), or "". */
const binary = ["ast-grep", "sg"].find((bin) => {
	const r = crossSpawn.sync(bin, ["--version"], { encoding: "utf-8" });
	return !r.error && r.status === 0 && /ast-grep/i.test(`${r.stdout}`);
});

// Extensions a language parser might claim, beyond the table: a binary that starts
// reading one of them shows here as missing from the table.
const CANDIDATES = [
	"astro clj cmake cuh dart elm erl gleam gradle graphql groovy hx jl json5 jsonc",
	"less lhs m mdx ml mm phtml proto pyw r rake scss sql sv svelte tf tfvars toml",
	"txt v vim vue xml svg zig md markdown",
]
	.join(" ")
	.split(" ");

const dir = mkdtempSync(join(tmpdir(), "odin-ast-grep-langs-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("the ast-grep language table matches the installed binary (L6)", () => {
	it.skipIf(!binary)(
		"names every extension ast-grep reads with no --lang, and no other",
		() => {
			const exts = [...new Set([...AST_GREP_ALL_EXTS, ...CANDIDATES])];
			for (const ext of exts) writeFileSync(join(dir, `x.${ext}`), "a\n");
			const r = crossSpawn.sync(
				binary,
				["run", "--pattern", "$A", "--json=stream", "."],
				{ cwd: dir, encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 },
			);
			expect(r.status, r.stderr).toBe(0);
			const read = new Set(
				r.stdout
					.split("\n")
					.filter(Boolean)
					.map((line) => JSON.parse(line).file.replace(/^x\./, "")),
			);
			const version = crossSpawn
				.sync(binary, ["--version"], { encoding: "utf-8" })
				.stdout.trim();
			const note = `${version}; the table was checked against ast-grep ${AST_GREP_CHECKED_VERSION}`;
			expect(
				[...AST_GREP_ALL_EXTS].filter((ext) => !read.has(ext)).sort(),
				`in the table, not read by ${note}`,
			).toEqual([]);
			expect(
				[...read].filter((ext) => !AST_GREP_ALL_EXTS.has(ext)).sort(),
				`read by ${note}, missing from the table`,
			).toEqual([]);
		},
		scaled(60_000),
	);
});
