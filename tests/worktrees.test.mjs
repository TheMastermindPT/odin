// tests/worktrees.test.mjs — skills/_shared/worktrees.mjs, the one reader of `git
// worktree list --porcelain`: parseWorktreePorcelain (pure; paths kept exactly as git
// printed them) on every shape git prints, CRLF included, and listWorktrees (the git
// call, paths made realPosix) on a real repository and a bare clone.

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { realPosix } from "../skills/_shared/real-path.mjs";
import {
	listWorktrees,
	parseWorktreePorcelain,
} from "../skills/_shared/worktrees.mjs";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { scaled } from "./helpers/timeout.mjs";
import {
	bareRepo,
	PORCELAIN,
	SHAS,
	worktreeRepo,
} from "./helpers/worktree-fixtures.mjs";

const TIMEOUT = scaled(120_000);
const TMP = realPosix(mkdtempSync(join(tmpdir(), "odin-worktrees-")));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

/** An entry with every flag off, `fields` set. */
const entry = (fields) => ({
	head: null,
	branch: null,
	detached: false,
	bare: false,
	locked: false,
	lockedReason: null,
	prunable: false,
	prunableReason: null,
	...fields,
});

const MAIN = entry({ path: "C:/r/main", head: SHAS.A, branch: "main" });

describe("parseWorktreePorcelain", () => {
	it("reads the main and a linked worktree, the path as printed (a space kept), refs/heads/ stripped", () => {
		expect(parseWorktreePorcelain(PORCELAIN.mainAndLinked)).toEqual([
			MAIN,
			entry({ path: "C:/r/wt a", head: SHAS.B, branch: "feat/a" }),
		]);
	});

	it("reads CRLF line ends as LF ones", () => {
		expect(parseWorktreePorcelain(PORCELAIN.crlf)).toEqual(
			parseWorktreePorcelain(PORCELAIN.mainAndLinked),
		);
	});

	it("reads a detached worktree: its HEAD, no branch", () => {
		expect(parseWorktreePorcelain(PORCELAIN.detached)[1]).toEqual(
			entry({ path: "C:/r/det", head: SHAS.B, detached: true }),
		);
	});

	it("reads a bare repository: no HEAD, no branch", () => {
		expect(parseWorktreePorcelain(PORCELAIN.bare)).toEqual([
			entry({ path: "C:/r/bare.git", bare: true }),
			entry({ path: "C:/r/wt1", head: SHAS.A, branch: "wt1" }),
		]);
	});

	it("reads locked with and without a reason", () => {
		const [, l1, l2] = parseWorktreePorcelain(PORCELAIN.locked);
		expect(l1).toEqual(
			entry({ path: "C:/r/l1", head: SHAS.A, branch: "l1", locked: true }),
		);
		expect(l2).toEqual(
			entry({
				path: "C:/r/l2",
				head: SHAS.A,
				branch: "l2",
				locked: true,
				lockedReason: "on a usb stick",
			}),
		);
	});

	it("reads a prunable worktree with git's reason, its branch kept", () => {
		expect(parseWorktreePorcelain(PORCELAIN.prunable)[1]).toEqual(
			entry({
				path: "C:/r/gone",
				head: SHAS.B,
				branch: "gone",
				prunable: true,
				prunableReason: "gitdir file points to non-existent location",
			}),
		);
	});

	it("reads an unborn worktree: a null HEAD, its branch known", () => {
		expect(parseWorktreePorcelain(PORCELAIN.unborn)[1]).toEqual(
			entry({ path: "C:/r/orphan", branch: "orphan" }),
		);
	});

	it("reads no text as no worktree, and a stanza without a worktree line is broken", () => {
		expect(parseWorktreePorcelain("")).toEqual([]);
		expect(() => parseWorktreePorcelain("HEAD abc\nbranch x\n\n")).toThrow(
			/no worktree line/,
		);
	});
});

describe("listWorktrees", () => {
	it(
		"lists every worktree of a real repository, main first, paths realPosix, each shape read",
		() => {
			const wt = worktreeRepo(`${TMP}/repo`);
			const list = listWorktrees(wt.a);
			expect(list.map((w) => w.path)).toEqual([
				wt.main,
				wt.a,
				wt.det,
				wt.gone,
				wt.lock,
				wt.lock2,
				wt.orphan,
			]);
			const by = Object.fromEntries(list.map((w) => [w.path, w]));
			expect(by[wt.main]).toMatchObject({ branch: "main", bare: false });
			expect(by[wt.a]).toMatchObject({
				branch: "feat/a",
				head: git(wt.a, "rev-parse", "HEAD"),
			});
			expect(by[wt.det]).toMatchObject({ detached: true, branch: null });
			expect(by[wt.gone]).toMatchObject({
				prunable: true,
				prunableReason: "gitdir file points to non-existent location",
			});
			expect(by[wt.lock]).toMatchObject({
				locked: true,
				lockedReason: "on a usb stick",
			});
			expect(by[wt.lock2]).toMatchObject({ locked: true, lockedReason: null });
			expect(by[wt.orphan]).toMatchObject({
				head: null,
				branch: "feat/orphan",
			});
		},
		TIMEOUT,
	);

	it(
		"lists a bare clone's bare entry first, then its worktree; outside git it throws",
		() => {
			const b = bareRepo(`${TMP}/bare`);
			expect(listWorktrees(b.wt1)).toEqual([
				entry({ path: b.bare, bare: true }),
				entry({
					path: b.wt1,
					head: git(b.wt1, "rev-parse", "HEAD"),
					branch: "wt1",
				}),
			]);
			expect(() => listWorktrees(TMP)).toThrow(/git worktree list failed/);
		},
		TIMEOUT,
	);

	it(
		"names a submodule by its working folder, from it and from a worktree linked to it",
		() => {
			const child = initRepo(`${TMP}/child`);
			const parent = initRepo(`${TMP}/parent`);
			const allow = ["-c", "protocol.file.allow=always"];
			git(parent, ...allow, "submodule", "--quiet", "add", child, "sub");
			const sub = `${parent}/sub`;
			const linked = `${TMP}/sub-linked`;
			git(sub, "worktree", "add", "-q", "-b", "feat/l", linked);
			for (const cwd of [sub, linked])
				expect(listWorktrees(cwd).map((w) => w.path)).toEqual([sub, linked]);
			expect(listWorktrees(parent).map((w) => w.path)).toEqual([parent]);
		},
		TIMEOUT,
	);

	it(
		"keeps what git printed when a separate git folder does not say where its files are",
		() => {
			mkdirSync(`${TMP}/sep`);
			git(`${TMP}/sep`, "init", "-q", "--separate-git-dir", `${TMP}/sepgit`);
			expect(listWorktrees(`${TMP}/sep`).map((w) => w.path)).toEqual([
				`${TMP}/sepgit`,
			]);
		},
		TIMEOUT,
	);
});
