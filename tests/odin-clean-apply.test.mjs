// tests/odin-clean-apply.test.mjs: `odin clean --apply` (Q6 B) deletes exactly what the
// dry run lists. A cross or evidence run folder holding a `wt` worktree goes through git
// (cross-worktree.ts removeRuns), everything else through rmSync without following a
// link. Each item is checked again (age and link) right before its delete; one that
// changed is kept with the reason `changed`. A failed delete is a diagnostic, verdict
// uncertain, exit 0, the item kept with the reason `delete-failed`, never dropped.
//
// node:fs is wrapped only so a chosen rmSync fails. Every case runs on a temp git
// repository and an injected temp root and clock (helpers/clean-fixtures.mjs).

import { existsSync, rmSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyPlan, cleanCommand, planClean, runClean } from "../src/clean.ts";
import { envelopeSchema, toEnvelope } from "../src/contract.ts";
import { openRun } from "../src/cross-worktree.ts";
import {
	age,
	cleanFixtures,
	folder,
	link,
	NOW,
	oldClutter,
	paths,
	SESSION,
} from "./helpers/clean-fixtures.mjs";
import { git } from "./helpers/git-fixtures.mjs";
import { validate } from "./helpers/json-schema.ts";
import { scaled } from "./helpers/timeout.mjs";

const failing = vi.hoisted(() => ({ suffix: "", read: "", code: "EACCES" }));

vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal();
	const rmSync = (path, options) => {
		const shown = String(path).replaceAll("\\", "/");
		if (failing.suffix !== "" && shown.endsWith(failing.suffix))
			throw Object.assign(new Error(`EBUSY: resource busy, '${shown}'`), {
				code: "EBUSY",
			});
		return real.rmSync(path, options);
	};
	const readdirSync = (path, options) => {
		const shown = String(path).replaceAll("\\", "/");
		if (failing.read !== "" && shown.endsWith(failing.read))
			throw Object.assign(
				new Error(`${failing.code}: cannot read '${shown}'`),
				{
					code: failing.code,
				},
			);
		return real.readdirSync(path, options);
	};
	const fs = { ...real, rmSync, readdirSync };
	return { ...fs, default: fs };
});

const TIMEOUT = scaled(90_000);
const { clean, setup } = cleanFixtures("odin-clean-apply-");
afterEach(() => {
	failing.suffix = "";
	failing.read = "";
	failing.code = "EACCES";
	clean();
});

const envelopeOf = (result) => toEnvelope(cleanCommand, result);

/** The worktree paths git lists for the repository at `top`, `/`-separated. */
const worktrees = (top) =>
	git(top, "worktree", "list", "--porcelain")
		.split("\n")
		.filter((line) => line.startsWith("worktree "))
		.map((line) => line.slice("worktree ".length).replaceAll("\\", "/"));

/** A real run of `area` (a detached worktree under `<common>/odin/<area>/<id>/wt`),
    aged `hours`, its owner marker gone (the run made by this live process would
    otherwise be kept as running); returns its folder. */
const agedRun = (top, area, hours) => {
	const { run } = openRun(top, git(top, "rev-parse", "HEAD"), area);
	rmSync(join(run.dir, "owner.json"));
	return age(run.dir, hours);
};

describe("odin clean --apply", () => {
	it(
		"deletes exactly what the dry run listed and leaves everything else",
		(ctx) => {
			const fx = setup();
			const listed = oldClutter(fx);
			const recent = folder(`${fx.tempRoot}/odin-rr-recent`, 2);
			const other = folder(`${fx.tempRoot}/other-thing`, 99);
			const drafts = folder(`${fx.odin}/issues`, 99);
			const target = folder(`${fx.base}/elsewhere`, 99);
			const linked = link(ctx, target, `${fx.tempRoot}/odin-gh-link`);
			const dry = envelopeOf(runClean([], fx.at)).envelope;
			const { envelope, exitCode } = envelopeOf(runClean(["--apply"], fx.at));
			expect(exitCode).toBe(0);
			expect(envelope.verdict).toBe("acceptable");
			expect(validate(envelope, envelopeSchema(cleanCommand))).toEqual([]);
			expect(envelope.data.applied).toBe(true);
			expect(paths(envelope.data.items)).toEqual(paths(dry.data.items));
			expect(paths(envelope.data.items)).toEqual([...listed].sort());
			expect(envelope.data.kept).toEqual(dry.data.kept);
			for (const path of listed) expect(existsSync(path), path).toBe(false);
			for (const path of [recent, other, drafts, linked])
				expect(existsSync(path), path).toBe(true);
			expect(existsSync(join(target, "f.txt"))).toBe(true);
			expect(envelope.summary).toContain("deleted");
		},
		TIMEOUT,
	);

	it(
		"removes a cross or evidence run's worktree through git, then the run folder",
		() => {
			const fx = setup();
			const cross = agedRun(fx.top, "cross", 30);
			const evidence = agedRun(fx.top, "evidence", 30);
			expect(worktrees(fx.top)).toEqual(
				expect.arrayContaining([`${cross}/wt`, `${evidence}/wt`]),
			);
			const { envelope } = envelopeOf(runClean(["--apply"], fx.at));
			expect(envelope.verdict).toBe("acceptable");
			expect(paths(envelope.data.items)).toEqual([cross, evidence].sort());
			expect(existsSync(cross)).toBe(false);
			expect(existsSync(evidence)).toBe(false);
			expect(worktrees(fx.top)).toEqual([fx.top]);
		},
		TIMEOUT,
	);

	it(
		"checks each item again right before its delete: one that changed is kept",
		(ctx) => {
			const fx = setup();
			const touched = folder(`${fx.tempRoot}/odin-rr-touched`, 30);
			const swapped = folder(`${fx.tempRoot}/odin-rr-swapped`, 30);
			const gone = folder(`${fx.tempRoot}/odin-rr-gone`, 30);
			const still = folder(`${fx.tempRoot}/odin-rr-still`, 30);
			const plan = planClean(["--apply"], fx.at);
			expect(paths(plan.items)).toEqual([touched, swapped, gone, still].sort());
			utimesSync(join(touched, "f.txt"), new Date(NOW), new Date(NOW));
			const target = folder(`${fx.base}/elsewhere`, 99);
			rmSync(swapped, { recursive: true });
			link(ctx, target, swapped);
			rmSync(gone, { recursive: true });
			const done = applyPlan(plan, fx.at);
			expect(paths(done.items)).toEqual([still]);
			expect(done.kept).toEqual(
				[touched, swapped, gone]
					.sort()
					.map((path) => ({ path, kind: "temp", reason: "changed" })),
			);
			expect(existsSync(touched)).toBe(true);
			expect(existsSync(swapped)).toBe(true);
			expect(existsSync(join(target, "f.txt"))).toBe(true);
			expect(existsSync(still)).toBe(false);
		},
		TIMEOUT,
	);

	it(
		"CR11: an unreadable candidate in planning is kept as unreadable with a diagnostic, verdict uncertain; the others go on",
		() => {
			const fx = setup();
			const locked = folder(`${fx.tempRoot}/odin-rr-locked`, 30);
			const fine = folder(`${fx.tempRoot}/odin-gh-fine`, 30);
			failing.read = "/odin-rr-locked";
			for (const args of [[], ["--apply"]]) {
				const { envelope, exitCode } = envelopeOf(runClean(args, fx.at));
				expect(exitCode).toBe(0);
				expect(envelope.verdict).toBe("uncertain");
				expect(validate(envelope, envelopeSchema(cleanCommand))).toEqual([]);
				expect(paths(envelope.data.items)).toEqual([fine]);
				expect(envelope.data.kept).toEqual([
					{ path: locked, kind: "temp", reason: "unreadable" },
				]);
				expect(envelope.diagnostics.join("\n")).toContain(locked);
				expect(envelope.diagnostics.join("\n")).toContain("EACCES");
			}
			expect(existsSync(locked)).toBe(true);
			expect(existsSync(fine)).toBe(false);
		},
		TIMEOUT,
	);

	it(
		"CR11: a candidate unreadable at apply time is kept as unreadable; deletions before and after it are still reported",
		() => {
			const fx = setup();
			const [a, b, c] = ["a", "b", "c"].map((name) =>
				folder(`${fx.tempRoot}/odin-rr-${name}`, 30),
			);
			const plan = planClean(["--apply"], fx.at);
			failing.read = "/odin-rr-b";
			const done = applyPlan(plan, fx.at);
			expect(paths(done.items)).toEqual([a, c]);
			expect(done.kept).toEqual([
				{ path: b, kind: "temp", reason: "unreadable" },
			]);
			expect(done.diagnostics.join("\n")).toContain(b);
			expect(existsSync(b)).toBe(true);
		},
		TIMEOUT,
	);

	it(
		"CR11: a candidate that vanished while planning is changed, with no diagnostic",
		() => {
			const fx = setup();
			const gone = folder(`${fx.tempRoot}/odin-rr-gone`, 30);
			failing.read = "/odin-rr-gone";
			failing.code = "ENOENT";
			const { envelope } = envelopeOf(runClean([], fx.at));
			expect(envelope.verdict).toBe("acceptable");
			expect(envelope.data.kept).toEqual([
				{ path: gone, kind: "temp", reason: "changed" },
			]);
			expect(envelope.diagnostics).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"CR12: a guarded folder swapped for a link after planning keeps the item as link; the outside folder is never deleted",
		(ctx) => {
			const fx = setup();
			const seen = `${fx.odin}/guidance-seen`;
			const item = folder(`${seen}/${SESSION}`, 30);
			const plan = planClean(["--apply"], fx.at);
			expect(paths(plan.items)).toEqual([item]);
			const outside = `${fx.base}/outside`;
			const child = folder(`${outside}/${SESSION}`, 30);
			rmSync(seen, { recursive: true });
			link(ctx, outside, seen);
			const done = applyPlan(plan, fx.at);
			expect(done.items).toEqual([]);
			expect(done.kept).toEqual([
				{ path: item, kind: "seen-session", reason: "link" },
			]);
			expect(existsSync(join(child, "f.txt"))).toBe(true);
		},
		TIMEOUT,
	);

	it.for([
		["a temp folder", (fx) => folder(`${fx.tempRoot}/odin-rr-stuck`, 30)],
		["a run folder", (fx) => agedRun(fx.top, "cross", 30)],
	])(
		"a failed delete of %s is a diagnostic: verdict uncertain, exit 0, the item kept",
		([, make]) => {
			const fx = setup();
			const stuck = make(fx);
			const fine = folder(`${fx.tempRoot}/odin-gh-fine`, 30);
			failing.suffix = stuck.slice(stuck.lastIndexOf("/"));
			const { envelope, exitCode } = envelopeOf(runClean(["--apply"], fx.at));
			expect(exitCode).toBe(0);
			expect(envelope.verdict).toBe("uncertain");
			expect(validate(envelope, envelopeSchema(cleanCommand))).toEqual([]);
			expect(paths(envelope.data.items)).toEqual([fine]);
			expect(envelope.data.kept).toEqual([
				expect.objectContaining({ path: stuck, reason: "delete-failed" }),
			]);
			expect(envelope.diagnostics.join("\n")).toContain(stuck);
			expect(envelope.diagnostics.join("\n")).toContain("EBUSY");
			expect(existsSync(stuck)).toBe(true);
			expect(existsSync(fine)).toBe(false);
		},
		TIMEOUT,
	);
});
