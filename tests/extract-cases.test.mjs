// extract-cases.test.mjs: the private-pack case extractor (evals/harness/
// extract-cases.mjs). A temporary repository holds a bug fix and a clean commit; the
// extractor writes a bug case at the fix's parent with the fix's files, lines and
// subject, a clean control at the clean commit, splits holdout cases apart, and refuses
// an --out inside the Odin repository.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parseNumstat } from "../evals/harness/extract-cases.mjs";
import { cleanupZoo, zooFolder, zooRepo } from "./fixtures/zoo/repo.mjs";

afterEach(cleanupZoo);

const ODIN_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ODIN_ROOT, "evals", "harness", "extract-cases.mjs");

const run = (...args) =>
	spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf-8" });

/** A repository with a base, a bug fix and a clean commit: their SHAs. */
const history = () => {
	const repo = zooRepo();
	repo.put(
		"src/page.mjs",
		[
			"export const page = (rows, n, size) =>",
			"\trows.slice(n * size + 1, (n + 1) * size);",
			"",
		].join("\n"),
	);
	repo.put("README.md", "app\n");
	const base = repo.commit("base");
	repo.put(
		"src/page.mjs",
		[
			"export const page = (rows, n, size) =>",
			"\trows.slice(n * size, (n + 1) * size);",
			"",
		].join("\n"),
	);
	const fix = repo.commit("fix: the page offset skipped a row");
	repo.put("README.md", "app\n\nPages hold `size` rows.\n");
	const clean = repo.commit("docs: say what a page holds");
	return { repo, base, fix, clean };
};

/** Writes the fix list and runs the extractor into a fresh pack folder. */
const extract = (repo, fixes, out = join(zooFolder(), "pack")) => {
	const list = join(zooFolder(), "fixes.json");
	writeFileSync(list, JSON.stringify(fixes));
	return { out, res: run("--repo", repo.dir, "--fixes", list, "--out", out) };
};

const readCase = (path) => JSON.parse(readFileSync(path, "utf-8"));

describe("extract-cases", () => {
	it("writes a bug case at the fix's parent, with its files, lines and subject", () => {
		const { repo, base, fix } = history();
		const { out, res } = extract(repo, [
			{ id: "BUG-1", fix_sha: fix, kind: "bug" },
		]);
		expect(res.status, res.stderr).toBe(0);
		const kase = readCase(join(out, "cases", "BUG-1.json"));
		expect(kase).toMatchObject({
			id: "BUG-1",
			kind: "bug",
			ref: base,
			fix_sha: fix,
		});
		expect(kase.ground_truth.subject).toBe(
			"fix: the page offset skipped a row",
		);
		expect(kase.ground_truth.files).toEqual([
			{
				path: "src/page.mjs",
				added: 1,
				deleted: 1,
				hunks: [{ old_start: 2, old_lines: 1, new_start: 2, new_lines: 1 }],
			},
		]);
	});

	it("writes a clean control at the commit itself, with no ground-truth defect", () => {
		const { repo, clean } = history();
		const { out, res } = extract(repo, [
			{ id: "CLEAN-1", fix_sha: clean, kind: "clean" },
		]);
		expect(res.status, res.stderr).toBe(0);
		const kase = readCase(join(out, "cases", "CLEAN-1.json"));
		expect(kase).toMatchObject({ id: "CLEAN-1", kind: "clean", ref: clean });
		expect(kase.ground_truth).toEqual({ files: [] });
	});

	it("sends a holdout case to holdout/, never cases/", () => {
		const { repo, fix, clean } = history();
		const { out, res } = extract(repo, [
			{ id: "BUG-1", fix_sha: fix, kind: "bug", holdout: true },
			{ id: "CLEAN-1", fix_sha: clean, kind: "clean" },
		]);
		expect(res.status, res.stderr).toBe(0);
		expect(existsSync(join(out, "holdout", "BUG-1.json"))).toBe(true);
		expect(existsSync(join(out, "cases", "BUG-1.json"))).toBe(false);
		expect(existsSync(join(out, "cases", "CLEAN-1.json"))).toBe(true);
	});

	it("refuses an --out inside the Odin repository, writing nothing", () => {
		const { repo, fix } = history();
		const out = join(ODIN_ROOT, "evals", "w4d-pack-must-not-exist");
		const { res } = extract(
			repo,
			[{ id: "BUG-1", fix_sha: fix, kind: "bug" }],
			out,
		);
		expect(res.status).toBe(2);
		expect(res.stderr).toMatch(/inside the Odin repository/);
		expect(existsSync(out)).toBe(false);
	});

	// Each list names commits by role ("fix", "clean" or a raw sha) and is broken with
	// the reason shown, writing nothing.
	it.each([
		[
			"an entry git cannot resolve",
			[
				{ id: "BUG-1", fix_sha: "fix", kind: "bug" },
				{ id: "BUG-2", fix_sha: "0".repeat(40), kind: "bug" },
			],
			/broken: .*BUG-2/,
		],
		[
			"one id listed twice",
			[
				{ id: "BUG-1", fix_sha: "fix", kind: "bug" },
				{ id: "BUG-1", fix_sha: "clean", kind: "clean" },
			],
			/BUG-1: listed twice/,
		],
		[
			"two ids that differ only in case",
			[
				{ id: "Auth-1", fix_sha: "fix", kind: "bug", holdout: true },
				{ id: "auth-1", fix_sha: "clean", kind: "clean" },
			],
			/auth-1: listed twice/i,
		],
	])("is broken, writing nothing, on %s", (_, list, why) => {
		const shas = history();
		const fixes = list.map((e) => ({
			...e,
			fix_sha: shas[e.fix_sha] ?? e.fix_sha,
		}));
		const { out, res } = extract(shas.repo, fixes);
		expect(res.status).toBe(1);
		expect(res.stderr).toMatch(why);
		expect(existsSync(out)).toBe(false);
	});

	it.each([
		["a missing id", [{ fix_sha: "HEAD", kind: "bug" }]],
		["a null id", [{ id: null, fix_sha: "HEAD", kind: "bug" }]],
		["a number id", [{ id: 7, fix_sha: "HEAD", kind: "bug" }]],
		["a null entry", [null]],
		[
			"two id-less entries",
			[
				{ fix_sha: "HEAD", kind: "bug" },
				{ fix_sha: "HEAD", kind: "clean" },
			],
		],
	])("is broken, writing nothing, on %s", (_, fixes) => {
		const { repo } = history();
		const { out, res } = extract(repo, fixes);
		expect(res.status).toBe(1);
		expect(res.stderr).toMatch(/broken: /);
		expect(existsSync(out)).toBe(false);
	});

	it("keeps a renamed and edited file in ground_truth.files, as a delete and an add", () => {
		const { repo } = history();
		repo.git("mv", "src/page.mjs", "src/pages.mjs");
		repo.put(
			"src/pages.mjs",
			[
				"export const page = (rows, n, size) =>",
				"\trows.slice(n * size, (n + 1) * size);",
				"export const pages = (rows, size) => Math.ceil(rows.length / size);",
				"",
			].join("\n"),
		);
		const fix = repo.commit("fix: rename the page module and count pages");
		const { out, res } = extract(repo, [
			{ id: "BUG-R", fix_sha: fix, kind: "bug" },
		]);
		expect(res.status, res.stderr).toBe(0);
		const { files } = readCase(join(out, "cases", "BUG-R.json")).ground_truth;
		expect(files.map((f) => [f.path, f.added, f.deleted])).toEqual([
			["src/page.mjs", 0, 2],
			["src/pages.mjs", 3, 0],
		]);
		expect(files.every((f) => f.hunks.length > 0)).toBe(true);
	});

	it("moves a case out of holdout/ when a re-run clears its holdout flag, and back", () => {
		const { repo, fix } = history();
		const out = join(zooFolder(), "pack");
		const flip = (holdout) =>
			extract(repo, [{ id: "BUG-1", fix_sha: fix, kind: "bug", holdout }], out)
				.res;
		expect(flip(true).status).toBe(0);
		expect(flip(false).status).toBe(0);
		expect(existsSync(join(out, "holdout", "BUG-1.json"))).toBe(false);
		expect(existsSync(join(out, "cases", "BUG-1.json"))).toBe(true);
		expect(flip(true).status).toBe(0);
		expect(existsSync(join(out, "cases", "BUG-1.json"))).toBe(false);
		expect(existsSync(join(out, "holdout", "BUG-1.json"))).toBe(true);
	});

	it.each([
		["a flipped holdout flag", false],
		["the same folder", true],
	])(
		"a re-run under another letter case leaves only the new name, across %s (L7)",
		(_, firstHoldout) => {
			const { repo, fix } = history();
			const out = join(zooFolder(), "pack");
			const once = (id, holdout) =>
				extract(repo, [{ id, fix_sha: fix, kind: "bug", holdout }], out).res;
			expect(once("Auth-1", firstHoldout).status).toBe(0);
			expect(once("auth-1", true).status).toBe(0);
			const names = (dir) =>
				existsSync(join(out, dir)) ? readdirSync(join(out, dir)) : [];
			expect(names("cases")).toEqual([]);
			expect(names("holdout")).toEqual(["auth-1.json"]);
		},
	);
});

describe("parseNumstat", () => {
	it("reads plain -z records, skipping the empty tail", () => {
		expect(parseNumstat("1\t2\ta.mjs\0-\t-\tlogo.png\0", "fix X")).toEqual([
			{ path: "a.mjs", added: 1, deleted: 2 },
			{ path: "logo.png", added: 0, deleted: 0 },
		]);
	});

	it("is broken on a record with no path, such as git's rename form", () => {
		expect(() => parseNumstat("3\t1\t\0old.mjs\0new.mjs\0", "fix X")).toThrow(
			/fix X: git gave a file record with no path/,
		);
	});
});
