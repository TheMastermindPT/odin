// tests/store-prior.test.mjs: unit and CLI tests for `store.mjs prior`
// (deterministic prior-review lookup for architectural-review Step 2.3).

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import * as store from "../skills/_shared/store.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const STORE = join(HERE, "..", "skills", "_shared", "store.mjs");
const REVIEWS_REL = ".odin/artifacts/architecture-reviews";

const dirs = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function mkRepo() {
	const root = mkdtempSync(join(tmpdir(), "store-prior-"));
	dirs.push(root);
	return root;
}

function writeReview(root, filename, content, storeJson = undefined) {
	const dir = join(root, ...REVIEWS_REL.split("/"));
	mkdirSync(dir, { recursive: true });
	const mdPath = join(dir, filename);
	writeFileSync(mdPath, content, "utf-8");
	if (storeJson !== undefined) {
		const jsonPath = mdPath.replace(/\.md$/, ".json");
		writeFileSync(
			jsonPath,
			typeof storeJson === "string" ? storeJson : JSON.stringify(storeJson),
			"utf-8",
		);
	}
	return mdPath;
}

function runPriorCli(args, cwd = process.cwd()) {
	return spawnSync(process.execPath, [STORE, "prior", ...args], {
		cwd,
		encoding: "utf-8",
	});
}

describe("store.mjs prior (findPriorReview + CLI)", () => {
	it("returns found:false when reviews directory does not exist or has no .md files", () => {
		const root = mkRepo();
		const resMissing = runPriorCli(["--target", "src/auth", "--root", root]);
		expect(resMissing.status).toBe(0);
		expect(resMissing.stderr).toBe("");
		expect(JSON.parse(resMissing.stdout)).toEqual({
			found: false,
			prior: null,
			checked: 0,
			skippedInProgress: 0,
		});

		const reviewsDir = join(root, ...REVIEWS_REL.split("/"));
		mkdirSync(reviewsDir, { recursive: true });
		writeFileSync(join(reviewsDir, "notes.txt"), "not a markdown review\n");
		const resEmpty = runPriorCli(["--target", "src/auth", "--root", root]);
		expect(resEmpty.status).toBe(0);
		expect(JSON.parse(resEmpty.stdout)).toEqual({
			found: false,
			prior: null,
			checked: 0,
			skippedInProgress: 0,
		});
	});

	it("prefers exact target match over containment match, normalizing POSIX slashes and ./", () => {
		const root = mkRepo();
		writeReview(
			root,
			"2026-08-01-parent.md",
			"---\ntarget: src\ndate: 2026-08-01\nstatus: ready\n---\n# Parent\n",
			{ schema: 1, findings: [{ id: "L0-01" }, { id: "L0-02" }] },
		);
		writeReview(
			root,
			"2026-07-15-exact.md",
			"---\ntarget: ./src/auth/\ndate: 2026-07-15\nstatus: ready\n---\n# Exact\n",
			{ schema: 1, findings: [{ id: "L0-01" }] },
		);

		const res = runPriorCli(["--target", "src\\auth\\", "--root", root]);
		expect(res.status).toBe(0);
		expect(JSON.parse(res.stdout)).toEqual({
			found: true,
			checked: 2,
			skippedInProgress: 0,
			prior: {
				artifact: `${REVIEWS_REL}/2026-07-15-exact.md`,
				store: `${REVIEWS_REL}/2026-07-15-exact.json`,
				target: "./src/auth/",
				date: "2026-07-15",
				status: "ready",
				findingCount: 1,
			},
		});
	});

	it("falls back to containment match and picks newest by last_updated || date, tie-breaking by filename", () => {
		const root = mkRepo();
		writeReview(
			root,
			"2026-06-01-a.md",
			"---\ntarget: src/api\ndate: 2026-06-01\nlast_updated: 2026-07-20\nstatus: ready\n---\n# A\n",
			{ schema: 1, findings: [{ id: "L0-01" }, { id: "L0-02" }] },
		);
		writeReview(
			root,
			"2026-07-10-b.md",
			"---\ntarget: src/api\ndate: 2026-07-10\nstatus: ready\n---\n# B\n",
			{ schema: 1, findings: [] },
		);

		// Containment match: target "src/api/users" contains "src/api"; A wins due to newer last_updated
		const first = store.findPriorReview(root, "src/api/users");
		expect(first.found).toBe(true);
		expect(first.prior.artifact).toBe(`${REVIEWS_REL}/2026-06-01-a.md`);
		expect(first.prior.findingCount).toBe(2);

		// Same date tie-break: higher filename wins
		const rootTie = mkRepo();
		writeReview(
			rootTie,
			"2026-07-01-01-auth.md",
			"---\ntarget: src/auth\ndate: 2026-07-01\nstatus: ready\n---\n# First\n",
		);
		writeReview(
			rootTie,
			"2026-07-01-02-auth.md",
			"---\ntarget: src/auth\ndate: 2026-07-01\nstatus: ready\n---\n# Second\n",
		);
		const tie = store.findPriorReview(rootTie, "src/auth");
		expect(tie.found).toBe(true);
		expect(tie.prior.artifact).toBe(`${REVIEWS_REL}/2026-07-01-02-auth.md`);
	});

	it("skips status: in-progress (reporting skippedInProgress) and skips --exclude", () => {
		const root = mkRepo();
		const currentPath = writeReview(
			root,
			"2026-08-10-current.md",
			"---\ntarget: lib/core\ndate: 2026-08-10\nstatus: ready\n---\n# Current\n",
			{ schema: 1, findings: [{ id: "L0-01" }] },
		);
		writeReview(
			root,
			"2026-08-05-wip.md",
			"---\ntarget: lib/core\ndate: 2026-08-05\nstatus: in-progress\n---\n# WIP\n",
		);
		writeReview(
			root,
			"2026-07-01-older.md",
			"---\ntarget: lib/core\ndate: 2026-07-01\nstatus: ready\n---\n# Older\n",
			{ schema: 1, findings: [{ id: "L0-01" }, { id: "L1-01" }] },
		);

		const res = runPriorCli([
			"--target",
			"lib/core",
			"--root",
			root,
			"--exclude",
			currentPath,
		]);
		expect(res.status).toBe(0);
		expect(JSON.parse(res.stdout)).toEqual({
			found: true,
			checked: 2,
			skippedInProgress: 1,
			prior: {
				artifact: `${REVIEWS_REL}/2026-07-01-older.md`,
				store: `${REVIEWS_REL}/2026-07-01-older.json`,
				target: "lib/core",
				date: "2026-07-01",
				status: "ready",
				findingCount: 2,
			},
		});
	});

	it("returns store:null and findingCount:null for a legacy .md without sibling .json", () => {
		const root = mkRepo();
		writeReview(
			root,
			"2026-05-01-legacy.md",
			"---\ntarget: packages/cli\ndate: 2026-05-01\nstatus: ready\n---\n# Legacy\n",
		);

		const res = runPriorCli(["--target", "packages/cli", "--root", root]);
		expect(res.status).toBe(0);
		expect(JSON.parse(res.stdout)).toEqual({
			found: true,
			checked: 1,
			skippedInProgress: 0,
			prior: {
				artifact: `${REVIEWS_REL}/2026-05-01-legacy.md`,
				store: null,
				target: "packages/cli",
				date: "2026-05-01",
				status: "ready",
				findingCount: null,
			},
		});
	});

	it("fails closed (exit 1) when ANY .md in the folder has missing or corrupt frontmatter", () => {
		const rootNoFm = mkRepo();
		writeReview(
			rootNoFm,
			"2026-07-01-good.md",
			"---\ntarget: src/a\ndate: 2026-07-01\nstatus: ready\n---\n# Good\n",
		);
		writeReview(rootNoFm, "2026-07-02-bad.md", "# No frontmatter at all\n");

		const res1 = runPriorCli(["--target", "src/other", "--root", rootNoFm]);
		expect(res1.status).toBe(1);
		expect(res1.stdout).toBe("");
		expect(res1.stderr).toMatch(
			/store prior:.*2026-07-02-bad\.md.*frontmatter/i,
		);

		const rootNoTarget = mkRepo();
		writeReview(
			rootNoTarget,
			"2026-07-03-missing-target.md",
			"---\ndate: 2026-07-03\nstatus: ready\n---\n# Missing target\n",
		);
		const res2 = runPriorCli(["--target", "src/a", "--root", rootNoTarget]);
		expect(res2.status).toBe(1);
		expect(res2.stdout).toBe("");
		expect(res2.stderr).toMatch(
			/store prior:.*2026-07-03-missing-target\.md.*frontmatter/i,
		);
	});

	it("fails closed (exit 1) when the winning match has a corrupt sibling .json", () => {
		const root = mkRepo();
		writeReview(
			root,
			"2026-07-01-corrupt.md",
			"---\ntarget: src/db\ndate: 2026-07-01\nstatus: ready\n---\n# Corrupt JSON\n",
			"{ not valid json",
		);

		const res = runPriorCli(["--target", "src/db", "--root", root]);
		expect(res.status).toBe(1);
		expect(res.stdout).toBe("");
		expect(res.stderr).toMatch(/store prior:.*2026-07-01-corrupt\.json/i);
	});

	it("exits 2 with usage when --target is missing", () => {
		const root = mkRepo();
		const res = runPriorCli(["--root", root]);
		expect(res.status).toBe(2);
		expect(res.stderr).toContain("usage:");
		expect(res.stderr).toContain("store.mjs prior --target");
	});

	it("does not false-match sibling prefixes like src/a against src/auth", () => {
		const root = mkRepo();
		writeReview(
			root,
			"2026-07-10-auth.md",
			"---\ntarget: src/auth\ndate: 2026-07-10\nstatus: ready\n---\n# Auth\n",
			{ schema: 1, findings: [{ id: "L0-01" }] },
		);

		const res = store.findPriorReview(root, "src/a");
		expect(res).toEqual({
			found: false,
			prior: null,
			checked: 1,
			skippedInProgress: 0,
		});
	});

	it("matches repo-root '.' against a subpath target (and vice versa) as containment fallback", () => {
		const rootWhole = mkRepo();
		writeReview(
			rootWhole,
			"2026-07-05-whole.md",
			"---\ntarget: .\ndate: 2026-07-05\nstatus: ready\n---\n# Whole repo\n",
			{ schema: 1, findings: [{ id: "L0-01" }] },
		);
		const subToRoot = store.findPriorReview(rootWhole, "src/auth");
		expect(subToRoot.found).toBe(true);
		expect(subToRoot.prior.artifact).toBe(`${REVIEWS_REL}/2026-07-05-whole.md`);

		const rootSub = mkRepo();
		writeReview(
			rootSub,
			"2026-07-06-sub.md",
			"---\ntarget: src/auth\ndate: 2026-07-06\nstatus: ready\n---\n# Subpath\n",
			{ schema: 1, findings: [{ id: "L0-01" }, { id: "L0-02" }] },
		);
		const rootToSub = store.findPriorReview(rootSub, ".");
		expect(rootToSub.found).toBe(true);
		expect(rootToSub.prior.artifact).toBe(`${REVIEWS_REL}/2026-07-06-sub.md`);
	});

	it("skips --exclude before parsing frontmatter, while non-excluded corrupt .md still fails closed", () => {
		const root = mkRepo();
		const incompletePath = writeReview(
			root,
			"2026-08-10-wip-broken.md",
			"# Half-written skeleton without frontmatter yet\n",
		);
		writeReview(
			root,
			"2026-07-01-ready.md",
			"---\ntarget: src/auth\ndate: 2026-07-01\nstatus: ready\n---\n# Ready\n",
			{ schema: 1, findings: [{ id: "L0-01" }] },
		);

		const ok = runPriorCli([
			"--target",
			"src/auth",
			"--root",
			root,
			"--exclude",
			incompletePath,
		]);
		expect(ok.status).toBe(0);
		expect(JSON.parse(ok.stdout)).toEqual({
			found: true,
			checked: 1,
			skippedInProgress: 0,
			prior: {
				artifact: `${REVIEWS_REL}/2026-07-01-ready.md`,
				store: `${REVIEWS_REL}/2026-07-01-ready.json`,
				target: "src/auth",
				date: "2026-07-01",
				status: "ready",
				findingCount: 1,
			},
		});

		// Adding another non-excluded corrupt .md still fails closed with exit 1
		writeReview(root, "2026-07-15-corrupt.md", "# Corrupt sibling review\n");
		const fail = runPriorCli([
			"--target",
			"src/auth",
			"--root",
			root,
			"--exclude",
			incompletePath,
		]);
		expect(fail.status).toBe(1);
		expect(fail.stdout).toBe("");
		expect(fail.stderr).toMatch(
			/store prior:.*2026-07-15-corrupt\.md.*frontmatter/i,
		);
	});

	it("rejects unclosed quoted target values while allowing valid quoted and unquoted targets", () => {
		const rootDouble = mkRepo();
		writeReview(
			rootDouble,
			"2026-07-20-unclosed-double.md",
			'---\ntarget: "src/auth\ndate: 2026-07-20\nstatus: ready\n---\n# Bad double quote\n',
		);
		const resDouble = runPriorCli([
			"--target",
			"src/auth",
			"--root",
			rootDouble,
		]);
		expect(resDouble.status).toBe(1);
		expect(resDouble.stdout).toBe("");
		expect(resDouble.stderr).toMatch(
			/store prior:.*2026-07-20-unclosed-double\.md.*frontmatter/i,
		);

		const rootSingle = mkRepo();
		writeReview(
			rootSingle,
			"2026-07-21-unclosed-single.md",
			"---\ntarget: 'src/auth\ndate: 2026-07-21\nstatus: ready\n---\n# Bad single quote\n",
		);
		const resSingle = runPriorCli([
			"--target",
			"src/auth",
			"--root",
			rootSingle,
		]);
		expect(resSingle.status).toBe(1);
		expect(resSingle.stdout).toBe("");
		expect(resSingle.stderr).toMatch(
			/store prior:.*2026-07-21-unclosed-single\.md.*frontmatter/i,
		);

		const rootValid = mkRepo();
		writeReview(
			rootValid,
			"2026-07-22-quoted.md",
			'---\ntarget: "src/auth"\ndate: 2026-07-22\nstatus: ready\n---\n# Quoted\n',
			{ schema: 1, findings: [{ id: "L0-01" }] },
		);
		writeReview(
			rootValid,
			"2026-07-21-unquoted.md",
			"---\ntarget: src/auth\ndate: 2026-07-21\nstatus: ready\n---\n# Unquoted\n",
		);
		const resValid = runPriorCli(["--target", "src/auth", "--root", rootValid]);
		expect(resValid.status).toBe(0);
		expect(JSON.parse(resValid.stdout)).toEqual({
			found: true,
			checked: 2,
			skippedInProgress: 0,
			prior: {
				artifact: `${REVIEWS_REL}/2026-07-22-quoted.md`,
				store: `${REVIEWS_REL}/2026-07-22-quoted.json`,
				target: "src/auth",
				date: "2026-07-22",
				status: "ready",
				findingCount: 1,
			},
		});
	});
});
