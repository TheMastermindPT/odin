// tests/guidance-staleness-reads.test.mjs — W3 F3b B4 (CR1, CR2): how
// src/guidance-staleness.ts reads the disk and git. A shadow guide whose stat fails
// with EACCES or ELOOP is that file's unknown reason, never a crash of the whole report
// (so `odin doctor` still returns its other checks); the stale scope's `git diff
// --stat` runs with GIT_NO_LAZY_FETCH=1, so a partial clone never fetches for it.
// node:fs statSync and node:child_process spawnSync are wrapped (vi.mock): the real
// call runs, except a planted stat error; every spawn's env is recorded.

import { afterEach, describe, expect, it, vi } from "vitest";
import { guidanceStaleness } from "../src/guidance-staleness.ts";
import { cleanupZoo, zooRepo } from "./fixtures/zoo/repo.mjs";
import { scaled } from "./helpers/timeout.mjs";

const failing = vi.hoisted(() => ({ suffix: null, code: null }));
const spawns = vi.hoisted(() => []);

vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal();
	const statSync = (path, options) => {
		const shown = String(path).replaceAll("\\", "/");
		if (failing.suffix !== null && shown.endsWith(failing.suffix))
			throw Object.assign(new Error(`${failing.code}: planted`), {
				code: failing.code,
			});
		return real.statSync(path, options);
	};
	return { ...real, statSync, default: { ...real, statSync } };
});

vi.mock("node:child_process", async (importOriginal) => {
	const real = await importOriginal();
	const spawnSync = (command, args, options) => {
		spawns.push({ args: [...(args ?? [])], env: options?.env });
		return real.spawnSync(command, args, options);
	};
	return { ...real, spawnSync, default: { ...real, spawnSync } };
});

const TIMEOUT = scaled(120_000);

afterEach(() => {
	failing.suffix = null;
	failing.code = null;
	spawns.length = 0;
	cleanupZoo();
});

const repoWith = (files) => {
	const repo = zooRepo();
	repo.put("README.md", "# app\n");
	for (const [path, text] of Object.entries(files)) repo.put(path, text);
	repo.commit("base");
	return repo;
};

describe("guidance staleness: reads", () => {
	for (const code of ["EACCES", "ELOOP"])
		it(
			`CR1: a shadow guide whose stat fails with ${code} is that file's unknown reason; the others are still judged`,
			() => {
				const repo = repoWith({
					".odin/guidance/src/architecture.md": "# src\n",
					".odin/guidance/lib/architecture.md": "# lib\n",
				});
				failing.suffix = ".odin/guidance/src/architecture.md";
				failing.code = code;
				const report = guidanceStaleness(repo.dir);
				expect(report.status).toBe("ok");
				const of = (path) => report.files.find((f) => f.path === path);
				expect(of(".odin/guidance/src/architecture.md")).toMatchObject({
					state: "unknown",
				});
				expect(of(".odin/guidance/src/architecture.md").why).toContain(code);
				expect(of(".odin/guidance/lib/architecture.md")).toMatchObject({
					state: "fresh",
				});
			},
			TIMEOUT,
		);

	it(
		"CR2: the stale scope's git diff --stat runs with GIT_NO_LAZY_FETCH=1",
		() => {
			const repo = repoWith({ "src/AGENTS.md": "# src\n", "src/a.ts": "0\n" });
			for (let i = 0; i < 21; i++) {
				repo.put("src/a.ts", `export const v = ${i};\n`);
				repo.commit(`change ${i}`);
			}
			spawns.length = 0;
			const report = guidanceStaleness(repo.dir);
			expect(report.status).toBe("ok");
			expect(report.files[0]).toMatchObject({ state: "stale" });
			const diffs = spawns.filter(
				(s) => s.args.includes("diff") && s.args.includes("--stat"),
			);
			expect(diffs).toHaveLength(1);
			expect(diffs[0].env?.GIT_NO_LAZY_FETCH).toBe("1");
		},
		TIMEOUT,
	);

	it(
		"CR3 (W3 F6 B6): every history or tree read runs with GIT_NO_LAZY_FETCH=1",
		() => {
			const repo = repoWith({
				"AGENTS.md": "# root\n",
				"src/AGENTS.md": "# src\n",
				"src/a.ts": "0\n",
			});
			repo.put("lib/b.ts", "export const b = 0;\n");
			repo.commit("a new top-level folder");
			for (let i = 0; i < 21; i++) {
				repo.put("src/a.ts", `export const v = ${i};\n`);
				repo.commit(`change ${i}`);
			}
			spawns.length = 0;
			const report = guidanceStaleness(repo.dir);
			expect(report.status).toBe("ok");
			// The subcommand: the first word past git's options (`-c <setting>`).
			const subOf = (s) =>
				s.args.find((a, i) => !a.startsWith("-") && s.args[i - 1] !== "-c");
			const history = spawns.filter((s) =>
				["log", "rev-list", "diff", "cat-file"].includes(subOf(s)),
			);
			expect(new Set(history.map(subOf))).toEqual(
				new Set(["log", "rev-list", "diff", "cat-file"]),
			);
			const fetching = history.filter((s) => s.env?.GIT_NO_LAZY_FETCH !== "1");
			expect(fetching.map((s) => s.args.join(" "))).toEqual([]);
		},
		TIMEOUT,
	);
});
