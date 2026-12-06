// tests/cross-worktree.test.mjs — W3 F3b B4 (Q66): src/cross-worktree.ts openRun prunes
// the area's stale run folders first. A run folder another cross run removes between the
// listing and its stat (ENOENT) is already gone: never a throw out of openRun. node:fs
// readdirSync is wrapped (vi.mock) to list one such vanished name beside the real ones.

import { spawnSync } from "node:child_process";
import {
	existsSync,
	readdirSync,
	readFileSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { closeRun, openRun } from "../src/cross-worktree.ts";
import { git, initRepo, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const phantom = vi.hoisted(() => ({ name: null }));

vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal();
	const readdirSync = (path, options) => {
		const names = real.readdirSync(path, options);
		const shown = String(path).replaceAll("\\", "/");
		return phantom.name !== null &&
			shown.endsWith("/odin/cross") &&
			options === undefined
			? [...names, phantom.name]
			: names;
	};
	return { ...real, readdirSync, default: { ...real, readdirSync } };
});

const TIMEOUT = scaled(60_000);
const { temp, clean } = temps("odin-cross-wt-");
afterEach(() => {
	phantom.name = null;
	clean();
});

describe("cross-worktree: pruning stale runs", () => {
	it(
		"Q66: a run folder that vanishes between the listing and its stat is already gone",
		() => {
			const top = initRepo(`${temp()}/repo`);
			const rev = git(top, "rev-parse", "HEAD");
			const first = openRun(top, rev);
			expect(closeRun(top, first.run)).toEqual([]);
			phantom.name = "gone-0000";
			const { run, diagnostics } = openRun(top, rev);
			expect(diagnostics).toEqual([]);
			expect(closeRun(top, run)).toEqual([]);
		},
		TIMEOUT,
	);
});

/** Sets the mtime of `dir` and its direct children to two days ago. */
const ageTwoDays = (dir) => {
	const when = new Date(Date.now() - 48 * 3600_000);
	for (const name of readdirSync(dir)) utimesSync(join(dir, name), when, when);
	utimesSync(dir, when, when);
};

describe("cross-worktree: a live run is never stale (PR24 G1)", () => {
	it(
		"openRun writes owner.json; the stale sweep keeps an old run whose owner is alive here, and removes a dead one",
		() => {
			const top = initRepo(`${temp()}/repo`);
			const rev = git(top, "rev-parse", "HEAD");
			const live = openRun(top, rev).run;
			const marker = JSON.parse(
				readFileSync(join(live.dir, "owner.json"), "utf-8"),
			);
			expect(marker).toEqual({
				pid: process.pid,
				host: hostname(),
				started_at: expect.any(String),
			});
			const dead = openRun(top, rev).run;
			const deadPid = spawnSync(process.execPath, ["-e", ""]).pid;
			writeFileSync(
				join(dead.dir, "owner.json"),
				JSON.stringify({ ...marker, pid: deadPid }),
			);
			ageTwoDays(live.dir);
			ageTwoDays(dead.dir);
			const next = openRun(top, rev);
			expect(next.diagnostics).toEqual([]);
			expect(existsSync(live.dir)).toBe(true);
			expect(existsSync(dead.dir)).toBe(false);
			for (const run of [live, next.run]) closeRun(top, run);
		},
		TIMEOUT,
	);
});
