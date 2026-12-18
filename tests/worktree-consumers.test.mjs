// tests/worktree-consumers.test.mjs — the four readers of `git worktree list
// --porcelain` (merge-cleanup.mjs, import-guard.mjs checkoutFolders, check-linux.mjs
// checkoutState, review-range.mjs) pinned through their public entry points, on one
// real repository holding a worktree of every shape and on a bare clone. check-linux
// takes its spawnSync as an argument, so it is also pinned on the text fixtures. The
// pins held on each reader's own parsing; they still hold once each reads the text
// through skills/_shared/worktrees.mjs parseWorktreePorcelain.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkoutState } from "../scripts/dev/check-linux.mjs";
import { checkoutFolders } from "../skills/_shared/import-guard.mjs";
import { realPath, realPosix } from "../skills/_shared/real-path.mjs";
import { git } from "./helpers/git-fixtures.mjs";
import { scaled } from "./helpers/timeout.mjs";
import {
	bareRepo,
	PORCELAIN,
	worktreeRepo,
} from "./helpers/worktree-fixtures.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MERGE_CLEANUP = join(ROOT, "skills", "_shared", "merge-cleanup.mjs");
const REVIEW_RANGE = join(
	ROOT,
	"skills",
	"deep-review",
	"_helpers",
	"review-range.mjs",
);
const TIMEOUT = scaled(120_000);

const TMP = realPosix(mkdtempSync(join(tmpdir(), "odin-wt-consumers-")));
let wt;
let bare;
beforeAll(() => {
	wt = worktreeRepo(`${TMP}/repo`);
	bare = bareRepo(`${TMP}/bare`);
}, TIMEOUT);
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

// The gh stand-in: prints STUB_OUT.
const STUB = `${TMP}/gh-stub.mjs`;
writeFileSync(STUB, 'process.stdout.write(process.env.STUB_OUT ?? "");\n');

/** merge-cleanup's stdout for `branch`, run in `cwd`, its pull request merged at the
    main checkout's HEAD. */
const cleanupPlan = (cwd, branch) => {
	const head = git(wt.main, "rev-parse", "HEAD");
	const res = spawnSync(process.execPath, [MERGE_CLEANUP, "--branch", branch], {
		cwd,
		encoding: "utf-8",
		env: {
			...process.env,
			ODIN_GH_SCRIPT: STUB,
			STUB_OUT: JSON.stringify({
				state: "MERGED",
				mergedAt: "2026-11-01T00:00:00Z",
				headRefOid: head,
			}),
		},
	});
	expect(res.stderr).toBe("");
	return res.stdout;
};

/** review-range's `worktree:` and `note:` lines for `scope`, run in `cwd`. */
const reviewRange = (cwd, scope) => {
	const out = spawnSync(process.execPath, [REVIEW_RANGE, scope], {
		cwd,
		encoding: "utf-8",
	}).stdout;
	const field = (name) =>
		new RegExp(`^${name}:\\s+(.*)$`, "m").exec(out)?.[1] ?? null;
	return { worktree: field("worktree"), note: field("note") };
};

/** A spawnSync stand-in for check-linux: a linked worktree's git answers, with
    `list` as the `worktree list --porcelain` output. */
const linkedExec = (list) => (_command, args) => {
	const answers = {
		"rev-parse --git-dir": "/x/.git/worktrees/a\n",
		"rev-parse --git-common-dir": "/x/.git\n",
		"status --porcelain": "",
		"rev-parse --abbrev-ref HEAD": "feat/a\n",
		"rev-parse HEAD": "abc\n",
		"worktree list --porcelain": list,
	};
	return { status: 0, stdout: answers[args.join(" ")] ?? "", stderr: "" };
};

const LINKED = "this is a linked worktree; run it from the main checkout";

describe("worktree readers: pinned on a real repository", () => {
	it(
		"import-guard checkoutFolders lists every worktree's real folder, main first, bare and prunable kept",
		() => {
			expect(checkoutFolders(wt.main)).toEqual(
				[wt.main, wt.a, wt.det, wt.gone, wt.lock, wt.lock2, wt.orphan].map(
					(p) => realPath(p),
				),
			);
			expect(checkoutFolders(bare.wt1)).toEqual(
				[bare.bare, bare.wt1].map((p) => realPath(p)),
			);
		},
		TIMEOUT,
	);

	it(
		"check-linux names the main checkout (the first listed) from a linked worktree, a bare one included",
		() => {
			expect(checkoutState(spawnSync, wt.a)).toEqual({
				broken: `${LINKED} (${wt.main})`,
			});
			expect(checkoutState(spawnSync, bare.wt1)).toEqual({
				broken: `${LINKED} (${bare.bare})`,
			});
		},
		TIMEOUT,
	);

	it(
		"merge-cleanup lists the worktree of a linked, locked or prunable branch, and none for a branch nowhere checked out",
		() => {
			for (const [branch, path] of [
				["feat/a", wt.a],
				["feat/lock", wt.lock],
				["feat/lock2", wt.lock2],
				["feat/gone", wt.gone],
			])
				expect(cleanupPlan(wt.main, branch), branch).toContain(
					`\ncommand: odin preserve --worktree ${path} --remove\n`,
				);
			git(wt.main, "branch", "feat/free");
			expect(cleanupPlan(wt.main, "feat/free")).not.toContain("worktree");
			expect(cleanupPlan(wt.a, "feat/a")).toContain(
				"\nblocked: the branch's worktree is the current directory\n",
			);
		},
		TIMEOUT,
	);

	it(
		"review-range refuses a branch checked out in another worktree, naming it, a prunable one included",
		() => {
			for (const [branch, path] of [
				["feat/a", wt.a],
				["feat/lock", wt.lock],
				["feat/gone", wt.gone],
			]) {
				const got = reviewRange(wt.main, branch);
				expect(got.worktree, branch).toBe(path);
				expect(got.note, branch).toContain(
					`branch ${branch} is checked out in another worktree (${path})`,
				);
			}
		},
		TIMEOUT,
	);
});

describe("worktree readers: check-linux on the text fixtures", () => {
	it("names the first listed worktree: main, a bare one, under CRLF too; none listed, no name", () => {
		const main = (list) => checkoutState(linkedExec(list), "/x").broken;
		expect(main(PORCELAIN.mainAndLinked)).toBe(`${LINKED} (C:/r/main)`);
		expect(main(PORCELAIN.crlf)).toBe(`${LINKED} (C:/r/main)`);
		expect(main(PORCELAIN.bare)).toBe(`${LINKED} (C:/r/bare.git)`);
		expect(main(PORCELAIN.unborn)).toBe(`${LINKED} (C:/r/main)`);
		expect(main("")).toBe(LINKED);
	});
});
