// tests/odin-next-loop.test.mjs: `odin next` never loops (odin-next-v1). Each fixture
// is walked through every exit-0 command step: the step is run for real (`odin
// preflight`, `odin reprove-red` with a stand-in runner), and the next call must name a
// different step, until a stop for a person. A step whose effect does not move the
// records (a proof line under another slice id, an ambiguous bare preflight, a contract
// the preflight call drops) fails here.

import { afterEach, describe, expect, it } from "vitest";
import {
	approved,
	commit,
	next,
	perform,
	S2,
	sliceText,
	withRunner,
	world,
} from "./helpers/next-fixtures.mjs";
import { git, ignoredOdinRepo, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-next-loop-");
afterEach(clean);

const LIMIT = 8;

/** Walks `odin next` in `dir`, running each exit-0 command step, until a stop; each
    step must differ from the one before it and every run must not be broken. */
const walk = (dir, args = []) => {
	const steps = [];
	for (let i = 0; i < LIMIT; i++) {
		const { exitCode, envelope } = next(dir, args);
		const step = { exitCode, state: envelope.data?.state, next: envelope.next };
		if (exitCode !== 0) return { steps, stop: step };
		expect(step.next, JSON.stringify(steps)).not.toBe(steps.at(-1)?.next);
		steps.push(step);
		const ran = perform(dir, envelope.next);
		expect(ran.exitCode, `${envelope.next}: ${ran.envelope.summary}`).not.toBe(
			2,
		);
	}
	throw new Error(`no stop after ${LIMIT} steps: ${JSON.stringify(steps)}`);
};

/** Slice s1 of alpha built with its implementation: candidate Y2 adds `src/a.mjs`. */
const builtWorld = () => {
	const w = world(temp());
	withRunner(w.dir);
	const Y2 = commit(w.dir, "src/a.mjs", "export const a = 1;\n", "impl");
	return { ...w, Y2 };
};

describe("every exit-0 step moves the records", () => {
	it(
		"one slice: preflight, then a real reprove-red per behaviour, then the review question",
		() => {
			const w = builtWorld();
			const { steps, stop } = walk(w.dir);
			expect(steps.map((s) => s.state)).toEqual([
				"preflight-owed",
				"red-owed",
				"red-owed",
			]);
			expect(steps[1].next).toMatch(/^odin reprove-red .*B1: adds/);
			expect(stop).toMatchObject({ exitCode: 1, state: "review-or-accept" });
		},
		TIMEOUT,
	);

	it(
		"stacked slices on one branch never get a bare preflight that cannot pick",
		() => {
			const w = builtWorld();
			approved(w.dir, S2, sliceText({ contracts: ["s2-v1"] }), ["s2-v1"]);
			commit(w.dir, "src/b.mjs", "b\n", "s2");
			const { steps, stop } = walk(w.dir);
			expect(steps[0].next).toMatch(
				/^odin preflight --slice-file \.odin\/artifacts\/features\/alpha\/slices\/01-s1\.md /,
			);
			expect(stop.exitCode).toBe(1);
		},
		TIMEOUT,
	);

	it(
		"s1 preflighted at its own commit, then s2 stacked on top: s1's reds are proven at that commit",
		() => {
			const w = builtWorld();
			expect(perform(w.dir, next(w.dir).envelope.next).exitCode).toBe(0);
			approved(w.dir, S2, sliceText({ contracts: ["s2-v1"] }), ["s2-v1"]);
			commit(w.dir, "src/b.mjs", "b\n", "s2");
			const { steps, stop } = walk(w.dir);
			expect(steps.map((s) => s.state)).toEqual(["red-owed", "red-owed"]);
			expect(steps[0].next).toContain(`--commit ${w.Y2}`);
			expect(stop).toMatchObject({ exitCode: 1, state: "review-or-accept" });
		},
		TIMEOUT,
	);

	it(
		"a flat design with two contracts walks the one --slice names",
		() => {
			const dir = ignoredOdinRepo(temp());
			const design = ".odin/artifacts/designs/x.md";
			const text = sliceText({
				contracts: ["x-v1", "x-v2"],
				branch: "feat/x",
				buildBranch: "",
			});
			approved(dir, design, text, ["x-v1", "x-v2"]);
			git(dir, "switch", "-q", "-c", "feat/x");
			withRunner(dir);
			commit(
				dir,
				"tests/a.test.mjs",
				'it("B1: adds", () => {});\nit("B2: subtracts", () => {});\n',
				"tests",
			);
			commit(dir, "src/a.mjs", "export const a = 1;\n", "impl");
			const { steps, stop } = walk(dir, ["--slice", "x-v2"]);
			expect(steps[0].next).toContain("--slice x-v2");
			expect(steps.map((s) => s.state)).toEqual([
				"preflight-owed",
				"red-owed",
				"red-owed",
			]);
			expect(stop).toMatchObject({ exitCode: 1, state: "flat-decision" });
		},
		TIMEOUT,
	);
});
