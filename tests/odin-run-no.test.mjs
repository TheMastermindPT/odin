// tests/odin-run-no.test.mjs: what the night does after the developer said no, or not now
// (src/run-said.ts, run-shift.ts). The rules behind every case: a no stands until a later
// yes; the night works on the change that they named and never past it; and what they put
// off, or cut off themselves, is not started. The real `claude` is never called.

import { rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { result, tool } from "./helpers/fake-claude.mjs";
import { commit, S1, S2, sliceText } from "./helpers/next-fixtures.mjs";
import {
	accept,
	branchOf,
	DOC,
	intentReviews,
	isThere,
	pick,
	s1Proven,
	TRIAL,
	waitingWorld,
} from "./helpers/night-fixtures.mjs";
import { atCall, nightOn, run, turn } from "./helpers/run-window.mjs";
import { put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-no-");
afterEach(clean);

const NO = "2. Request changes";
const evening = () => waitingWorld(temp(), { night: false });
const prompts = (w) => w.claude.calls().map(({ prompt }) => prompt);

describe("a no to the result of a slice", () => {
	it(
		"without words of what to change: the night starts nothing, and builds nothing on it",
		() => {
			const w = evening();
			pick(w, run(w), NO);
			nightOn(w.main);
			const stop = run(w);
			expect(prompts(w)).toEqual([]);
			expect(stop.data.state).toBe("accept-owed");
		},
		TIMEOUT,
	);

	it(
		"with them: the night makes that change, once, and stops there",
		() => {
			const w = evening();
			pick(w, run(w), NO, `${NO}: the sum must round down`);
			nightOn(w.main);
			const changes = atCall(w, 1, () => {
				s1Proven(w, commit(w.dir, "src/a.mjs", "export const a = 2;\n", "s1"));
				w.claude.end();
			});
			const stop = run(w, [], { during: [changes] });
			expect(prompts(w)).toEqual([`/odin:implement ${w.main}/${S1}`]);
			expect(w.claude.calls()[0].system).toContain("the sum must round down");
			expect(stop.data.state).toBe("accept-owed");
			run(w);
			expect(prompts(w)).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"is over once they accept it",
		() => {
			const w = evening();
			pick(w, run(w), NO);
			expect(accept(w, S1, w.Y).data.decision).toBe("refused");
			w.Y = commit(w.dir, "src/a.mjs", "export const a = 2;\n", "s1");
			s1Proven(w, w.Y);
			pick(w, run(w), "1. Accept");
			expect(accept(w, S1, w.Y).data.decision).toBe("recorded");
			nightOn(w.main);
			run(w, ["--max-steps", "1"], { during: turn(w, 1) });
			expect(prompts(w)[0]).toMatch(/^\/odin:design .* s2$/);
		},
		TIMEOUT,
	);
});

describe("a no to a contract", () => {
	const contract = () => {
		const w = evening();
		put(w.main, S2, sliceText(DOC));
		intentReviews(w);
		return w;
	};

	it(
		"is never built as a trial",
		() => {
			const w = contract();
			pick(w, run(w), NO);
			nightOn(w.main);
			const stop = run(w);
			expect(prompts(w)).toEqual([]);
			expect(stop.data.state).toBe("approve");
			expect(branchOf(w.dir)).toBe("feat/s1");
		},
		TIMEOUT,
	);

	it(
		"with words goes to its design, and is no trial after that either",
		() => {
			const w = contract();
			pick(w, run(w), NO, `${NO}: old files stay readable`);
			nightOn(w.main);
			const changes = atCall(w, 1, () => {
				put(w.main, S2, sliceText({ ...DOC, ids: ["B1"] }));
				intentReviews(w);
				w.claude.end();
			});
			const stop = run(w, [], { during: [changes] });
			expect(prompts(w)).toEqual([`/odin:design ${w.main}/${S2}`]);
			expect(w.claude.calls()[0].system).toContain("old files stay readable");
			expect(stop.data.state).toBe("approve");
			expect(isThere(w, TRIAL)).toBe(false);
		},
		TIMEOUT,
	);

	it(
		"that they gave to the session which asked stands as well",
		() => {
			const w = evening();
			accept(w, S1, w.Y);
			const asks = `ODIN-QUESTION {"questions":[{"question":"Approve s2?","header":"s2","multiSelect":false,"options":[{"label":"Approve"},{"label":"Request changes"}]}]}`;
			const first = run(w, [], { during: turn(w, 1, asks) });
			const revises = atCall(w, 2, () => {
				put(w.main, S2, sliceText(DOC));
				intentReviews(w);
				w.claude.end();
			});
			nightOn(w.main);
			const stop = run(
				w,
				[`--answer-to=${first.data.id}`, "--answer=Request changes"],
				{ during: [revises] },
			);
			expect(stop.data.state).toBe("approve");
			expect(prompts(w)).toHaveLength(2);
			expect(isThere(w, TRIAL)).toBe(false);
		},
		TIMEOUT,
	);
});

describe("work that the developer put off or cut off", () => {
	const WRITES = tool("Write", { file_path: "src/a.mjs" });
	const breaksOff = (w, how) => {
		accept(w, S1, w.Y);
		const lines = [WRITES, ...(how.lines ?? [])];
		run(w, [], {
			during: [atCall(w, 1, () => w.claude.stop({ ...how, lines }))],
		});
	};
	const ERROR = { lines: [result("API Error: 500", { is_error: true })] };

	it(
		"is not started after Not now",
		() => {
			const w = evening();
			breaksOff(w, ERROR);
			rmSync(w.claude.transcripts, { recursive: true });
			const stop = run(w);
			expect(stop.data.state).toBe("interrupted");
			pick(w, stop, "2. Not now");
			nightOn(w.main);
			expect(run(w).data.state).toBe("interrupted");
			expect(prompts(w)).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"is not resumed when they stopped its session themselves",
		() => {
			const w = evening();
			breaksOff(w, { status: 130 });
			nightOn(w.main);
			expect(run(w).data.state).toBe("interrupted");
			expect(prompts(w)).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"but one that an error ended by day is resumed at night",
		() => {
			const w = evening();
			breaksOff(w, ERROR);
			nightOn(w.main);
			run(w, ["--max-steps", "1"], { during: turn(w, 2) });
			expect(w.claude.calls()[1].turn).toBe("--resume");
		},
		TIMEOUT,
	);
});
