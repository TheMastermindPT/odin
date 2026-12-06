// odin-ratchet-export.test.ts: how a rule ratchet exports HEAD's blobs for ast-grep
// (Graduate-to-Rule S1, round 1). Every wanted blob goes into ONE flat folder as
// `f<n>.<ext>` and each rule copy as `r<n>.yml`; an index maps each flat name back to
// its git path. So any git path survives: folders that differ only in case, a Windows
// reserved name, a backslash in a name. A path with a `.` or `..` part is never written
// anywhere: it is unsure. A hit on a file Odin did not export, for a rule Odin did not
// write, or outside the rule's own files is broken, never dropped. Seams: runCli
// in-process; trees built with `git mktree` (tests/helpers/git-tree.ts); the fake
// ast-grep on a test PATH.

import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanupEvidenceFixtures, evidenceRepo } from "./helpers/evidence.ts";
import { useFakeAstGrep } from "./helpers/fake-ast-grep.ts";
import { commitTree } from "./helpers/git-tree.ts";
import {
	policyFiles,
	ratchet,
	rowOf,
	ruleEntry,
	ruleText,
} from "./helpers/rule-ratchet.ts";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);

afterEach(() => {
	vi.unstubAllEnvs();
	cleanupEvidenceFixtures();
});

/** A repository whose HEAD tree is exactly `files` plus `policy`; the policy is in the
    working tree too, where `odin ratchet` reads the config. */
const treeRepo = (
	files: Record<string, string | Buffer>,
	policy = policyFiles([ruleEntry("no-evil")], {
		"no-evil": ruleText("no-evil"),
	}),
) => {
	const r = evidenceRepo();
	r.commit("chore: policy\n", policy);
	commitTree(r.dir, { ...files, ...policy });
	return r;
};

describe("the flat export: every git path survives", () => {
	it.each<{ name: string; files: Record<string, string>; where: string[] }>([
		{
			name: "two folders that differ only in case are two files",
			files: { "Src/a.ts": "evil(1)\n", "src/a.ts": "evil(2)\n" },
			where: ["Src/a.ts:1", "src/a.ts:1"],
		},
		{
			name: "a Windows reserved name and a backslash in a name are counted like any file",
			files: { "nul.ts": "evil(1)\n", "a\\b.ts": "evil(2)\n" },
			where: ["a\\b.ts:1", "nul.ts:1"],
		},
	])(
		"$name",
		({ files, where }) => {
			useFakeAstGrep();
			const { env } = ratchet(treeRepo(files).dir);
			expect(rowOf(env, "no-evil")).toMatchObject({
				count: 2,
				where,
				unsure: [],
			});
		},
		TIMEOUT,
	);

	it(
		"a .. tree entry is never written outside the temp folder: it is unsure",
		() => {
			const { calls } = useFakeAstGrep();
			const r = treeRepo({
				"..\\..\\escape.ts": "evil(1)\n",
				"../up.ts": "evil(2)\n",
				"src/a.ts": "evil(3)\n",
			});
			const { env } = ratchet(r.dir);
			expect(rowOf(env, "no-evil")).toMatchObject({
				count: 1,
				where: ["src/a.ts:1"],
				unsure: ["../up.ts", "..\\..\\escape.ts"],
				state: "not baselined",
			});
			const cwd = calls()[0]?.cwd ?? "";
			for (const dir of [tmpdir(), dirname(tmpdir()), dirname(cwd)])
				for (const name of ["escape.ts", "up.ts"])
					expect(existsSync(join(dir, name)), join(dir, name)).toBe(false);
		},
		TIMEOUT,
	);

	it(
		"the exported names are flat f<n>.<ext>, the extension lower-cased, and the rule copies r<n>.yml",
		() => {
			const { calls } = useFakeAstGrep();
			const r = treeRepo({ "src/deep/A.TS": "evil(1)\n" });
			const { env } = ratchet(r.dir);
			expect(rowOf(env, "no-evil")).toMatchObject({
				count: 1,
				where: ["src/deep/A.TS:1"],
			});
			expect(Object.keys(calls()[0]?.files ?? {})).toEqual(["f0.ts"]);
			expect(calls()[0]?.rules[0]).toMatchObject({ files: ["f0.ts"] });
		},
		TIMEOUT,
	);
});

describe("a hit Odin cannot place is broken, never dropped", () => {
	const hit = (ruleId: string, file: string) =>
		JSON.stringify([
			{ ruleId, file, range: { start: { line: 0, column: 0 } } },
		]);

	it.each([
		{
			name: "a hit on a file Odin did not export",
			stdout: hit("no-evil", "elsewhere.ts"),
			says: "ast-grep reported a file Odin did not export: elsewhere.ts",
		},
		{
			name: "a hit for a rule Odin did not write",
			stdout: hit("ghost", "f0.ts"),
			says: "ast-grep reported a rule Odin did not write: ghost",
		},
	])(
		"$name",
		({ stdout, says }) => {
			useFakeAstGrep({ FAKE_SG_STDOUT: stdout });
			const { exitCode, env } = ratchet(
				treeRepo({ "src/a.ts": "evil(1)\n" }).dir,
			);
			expect(exitCode).toBe(2);
			expect(env.summary).toContain(says);
		},
		TIMEOUT,
	);

	it(
		"a hit on an exported file outside the rule's own files",
		() => {
			useFakeAstGrep({ FAKE_SG_STDOUT: hit("no-evil", "f0.ts") });
			const r = treeRepo(
				{ "lib/x.ts": "evil(1)\n", "src/a.ts": "evil(2)\n" },
				policyFiles(
					[ruleEntry("no-evil", ["src/**"]), ruleEntry("lib-evil", ["lib/**"])],
					{ "no-evil": ruleText("no-evil"), "lib-evil": ruleText("lib-evil") },
				),
			);
			const { exitCode, env } = ratchet(r.dir);
			expect(exitCode).toBe(2);
			expect(env.summary).toContain(
				"ast-grep reported lib/x.ts for no-evil, outside its files",
			);
		},
		TIMEOUT,
	);
});

describe("a blob ast-grep would skip is unsure, never counted clean (F3)", () => {
	const LATIN = Buffer.from([
		...Buffer.from("// caf"),
		0xe9,
		0x0a,
		...Buffer.from("evil(2)\n"),
	]);
	const LFS =
		"version https://git-lfs.github.com/spec/v1\noid sha256:4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393\nsize 12345\n";

	it.each([
		{
			name: "a blob that is not strict UTF-8",
			path: "src/latin.ts",
			blob: LATIN,
		},
		{ name: "a Git LFS pointer", path: "src/big.ts", blob: LFS },
		{
			name: "a Git LFS pointer with CRLF line ends",
			path: "src/big.ts",
			blob: LFS.replaceAll("\n", "\r\n"),
		},
	])(
		"$name",
		({ path, blob }) => {
			const { calls } = useFakeAstGrep();
			const r = treeRepo({ "src/a.ts": "evil(1)\n", [path]: blob });
			const { env } = ratchet(r.dir);
			expect(rowOf(env, "no-evil")).toMatchObject({
				count: 1,
				where: ["src/a.ts:1"],
				unsure: [path],
			});
			expect(Object.keys(calls()[0]?.files ?? {})).toEqual(["f0.ts"]);
		},
		TIMEOUT,
	);

	it(
		"F11: a blob of 2 MiB and 1 byte is over the limit: unsure, never exported",
		() => {
			const { calls } = useFakeAstGrep();
			const big = `evil(2)\n${"x".repeat(2 * 1024 * 1024 + 1 - 8)}`;
			expect(Buffer.byteLength(big)).toBe(2 * 1024 * 1024 + 1);
			const r = treeRepo({ "src/a.ts": "evil(1)\n", "src/big.ts": big });
			const { env } = ratchet(r.dir);
			expect(rowOf(env, "no-evil")).toMatchObject({
				count: 1,
				where: ["src/a.ts:1"],
				unsure: ["src/big.ts"],
			});
			expect(Object.keys(calls()[0]?.files ?? {})).toEqual(["f0.ts"]);
		},
		TIMEOUT,
	);

	it(
		"an empty blob is not exported (ast-grep skips it, and it holds no hit) and is no unsure",
		() => {
			const { calls } = useFakeAstGrep();
			const r = treeRepo({ "src/a.ts": "evil(1)\n", "src/empty.ts": "" });
			const { env } = ratchet(r.dir);
			expect(rowOf(env, "no-evil")).toMatchObject({ count: 1, unsure: [] });
			expect(Object.keys(calls()[0]?.files ?? {})).toEqual(["f0.ts"]);
		},
		TIMEOUT,
	);

	it(
		"the scan asks ast-grep for its file summary",
		() => {
			const { calls } = useFakeAstGrep();
			ratchet(treeRepo({ "src/a.ts": "evil(1)\n" }).dir);
			expect(calls()[0]?.args.join(" ")).toContain("--inspect summary");
		},
		TIMEOUT,
	);

	it.each<{ name: string; env: Record<string, string>; says: string }>([
		{
			name: "more files scanned than Odin exported",
			env: { FAKE_SG_SCANNED: "2" },
			says: "ast-grep scanned 2 file(s) and skipped 0; Odin exported 1",
		},
		{
			name: "a file skipped",
			env: { FAKE_SG_SKIPPED: "1" },
			says: "ast-grep scanned 1 file(s) and skipped 1; Odin exported 1",
		},
	])(
		"a scan whose file summary does not match the export is broken: $name",
		({ env: fake, says }) => {
			useFakeAstGrep(fake);
			const { exitCode, env } = ratchet(
				treeRepo({ "src/a.ts": "evil(1)\n" }).dir,
			);
			expect(exitCode).toBe(2);
			expect(env.summary).toContain(says);
		},
		TIMEOUT,
	);

	it(
		"a scan that prints no file summary is uncertain: every rule uncounted, never broken, never 0",
		() => {
			useFakeAstGrep({ FAKE_SG_NO_SUMMARY: "1" });
			const r = treeRepo(
				{ "src/a.ts": "evil(1)\n" },
				policyFiles([ruleEntry("no-evil"), ruleEntry("other")], {
					"no-evil": ruleText("no-evil"),
					other: ruleText("other"),
				}),
			);
			const { exitCode, env } = ratchet(r.dir);
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("uncertain");
			for (const id of ["no-evil", "other"]) {
				expect(rowOf(env, id)).toMatchObject({
					count: null,
					state: "uncertain",
					uncounted:
						"cannot prove every file was scanned (ast-grep printed no file summary)",
				});
				expect(env.diagnostics).toContain(
					`ratchet ${id}: cannot prove every file was scanned (ast-grep printed no file summary)`,
				);
			}
		},
		TIMEOUT,
	);
});

describe("hidden paths are counted (F9)", () => {
	it(
		"a file under a dot folder is exported flat, so ast-grep never sees it as hidden",
		() => {
			const { calls } = useFakeAstGrep();
			const r = treeRepo({
				".storybook/a.ts": "evil(1)\n",
				".github/x/b.ts": "evil(2)\n",
			});
			const { env } = ratchet(r.dir);
			expect(rowOf(env, "no-evil")).toMatchObject({
				count: 2,
				where: [".github/x/b.ts:1", ".storybook/a.ts:1"],
			});
			expect(Object.keys(calls()[0]?.files ?? {}).sort()).toEqual([
				"f0.ts",
				"f1.ts",
			]);
		},
		TIMEOUT,
	);
});

describe("a dotfile is no language's file (F7)", () => {
	it(
		"a file named .ts or dir/.py is not TypeScript or Python: not exported, not counted",
		() => {
			const { calls } = useFakeAstGrep();
			const r = treeRepo({
				".ts": "evil(1)\n",
				"src/.ts": "evil(2)\n",
				"dir/.py": "evil(3)\n",
				"src/a.ts": "evil(4)\n",
			});
			const { env } = ratchet(r.dir);
			expect(rowOf(env, "no-evil")).toMatchObject({
				count: 1,
				where: ["src/a.ts:1"],
				unsure: [],
			});
			expect(Object.keys(calls()[0]?.files ?? {})).toEqual(["f0.ts"]);
		},
		TIMEOUT,
	);
});
