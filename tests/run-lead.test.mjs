// run-lead.test.mjs: which listed session counts as the tech lead (src/run-lead.ts) when a
// row's process is not what the row says: another user's, or a pid given out again. The
// process calls are injected; the rows of real sessions are in odin-run.test.mjs.
//
//   npx vitest run tests/run-lead.test.mjs

import { afterEach, describe, expect, it, vi } from "vitest";
import { leadOf } from "../src/run-lead.ts";
import { commonDirOf, ignoredOdinRepo, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);
const { temp, clean } = temps("odin-lead-");
afterEach(() => {
	vi.restoreAllMocks();
	clean();
});

const LISTED_AT = Date.parse("2026-01-05T10:00:00Z");
const LATER = LISTED_AT + 60 * 60_000;

/** The lead among `rows`, all in one repository, with `starts` by pid: when the system
    says each process began. Every pid runs. */
const leadWith = (rows, starts = {}) => {
	const dir = ignoredOdinRepo(temp());
	vi.spyOn(process, "kill").mockReturnValue(true);
	const asked = [];
	const lead = leadOf(
		rows.map((row) => ({ cwd: dir, startedAt: LISTED_AT, ...row })),
		commonDirOf(dir),
		(pid) => {
			asked.push(pid);
			return starts[pid] ?? null;
		},
	);
	return { lead, asked };
};

describe("a listed tech lead whose process is not plain to see", () => {
	it(
		"another user's process (EPERM) runs: its session is the lead",
		() => {
			const dir = ignoredOdinRepo(temp());
			vi.spyOn(process, "kill").mockImplementation(() => {
				throw Object.assign(new Error("not permitted"), { code: "EPERM" });
			});
			const rows = [{ name: "tech lead", cwd: dir, pid: 41 }];
			expect(leadOf(rows, commonDirOf(dir))).toEqual({ name: "tech lead" });
		},
		TIMEOUT,
	);

	it.each(["old tech lead", "tech lead"])(
		"of two, the one whose pid was given out again is dropped (%s)",
		(name) => {
			const rows = [
				{ name, pid: 41 },
				{ name: "tech lead", pid: 42 },
			];
			const { lead } = leadWith(rows, { 41: LATER, 42: LISTED_AT - 5_000 });
			expect(lead).toEqual({ name: "tech lead" });
		},
		TIMEOUT,
	);

	it.each([
		["began about when the row says", { 41: LISTED_AT + 20_000 }],
		["has a start the system does not say", {}],
		["began later, both of them", { 41: LATER, 42: LATER }],
	])(
		"two stay two when the process %s",
		(_name, starts) => {
			const rows = [
				{ name: "tech lead", pid: 41 },
				{ name: "old tech lead", pid: 42 },
			];
			expect(leadWith(rows, starts).lead.why).toMatch(
				/^2 open sessions .*"tech lead" .* and "old tech lead"/,
			);
		},
		TIMEOUT,
	);

	it(
		"a row with no start time is never dropped",
		() => {
			const rows = [
				{ name: "tech lead", pid: 41, startedAt: undefined },
				{ name: "old tech lead", pid: 42 },
			];
			expect(leadWith(rows, { 41: LATER }).lead.why).toMatch(/^2 open/);
		},
		TIMEOUT,
	);

	it(
		"one alone stays the lead, and the system is not asked when it began",
		() => {
			const { lead, asked } = leadWith([{ name: "tech lead", pid: 41 }], {
				41: LATER,
			});
			expect(lead).toEqual({ name: "tech lead" });
			expect(asked).toEqual([]);
		},
		TIMEOUT,
	);
});
