// tests/odin-run-trial.test.mjs: a slice that the night builds before the developer approved
// its contract (src/run-trial.ts). The rules behind every case: it is an ordinary slice file
// that stays unapproved, on a branch of its own, and nothing reads it as approved or
// accepted; and by day there is none. When it does not start at all is in
// odin-run-trial-unread.test.mjs, the first slice of a feature in
// odin-run-trial-first.test.mjs, and the morning in odin-run-trials-asked.test.mjs. The real
// `claude` is never called.

import { afterEach, expect, it } from "vitest";
import { next, S1, S2, sliceText } from "./helpers/next-fixtures.mjs";
import {
	accept,
	approveS2,
	branchOf,
	builds,
	builtTrial,
	DOC,
	designs,
	intentReviews,
	s2Text,
	TRIAL,
	tip,
	waitingWorld,
} from "./helpers/night-fixtures.mjs";
import { nightOff, run, turn } from "./helpers/run-window.mjs";
import { put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-trial-");
afterEach(clean);

/** The contract of s2 stands there, read by all; s1 waits, and the night is on. */
const written = () => {
	const w = waitingWorld(temp());
	put(w.main, S2, sliceText(DOC));
	intentReviews(w);
	return w;
};

it(
	"the night builds it on a branch of its own, tells the session what it is, and stops when it is proven",
	() => {
		const w = waitingWorld(temp());
		const stop = run(w, [], { during: [designs(w, 1), builds(w, 2)] });
		const [design, work, ...more] = w.claude.calls();
		expect(more).toEqual([]);
		expect(design.prompt).toMatch(/^\/odin:design .* s2$/);
		expect(work.prompt).toBe(`/odin:implement ${w.main}/${S2}`);
		expect(work.system).toMatch(/s2 is not approved: .* a trial/);
		// The question it stops at is about the slice below the trial, never the trial's.
		expect(stop.data).toMatchObject({
			stopped: "person",
			asked: expect.stringContaining("s1: do you accept the result?"),
		});
		expect(branchOf(w.dir)).toBe(TRIAL);
		expect(tip(w, "feat/s1")).toBe(w.Y);
		expect(tip(w, TRIAL)).not.toBe(w.Y);
		expect(s2Text(w)).toContain(`build_branch: ${TRIAL}\n`);
	},
	TIMEOUT,
);

it(
	"nothing reads it as approved or accepted",
	() => {
		const w = builtTrial(temp());
		expect(next(w.dir).envelope.data.state).toBe("approve");
		expect(accept(w, S2, w.Z).data).toMatchObject({
			decision: "refused",
			reason: "its contract has no approval",
		});
	},
	TIMEOUT,
);

it(
	"by day nobody builds it",
	() => {
		const w = written();
		nightOff(w.main);
		run(w);
		expect(w.claude.calls()).toEqual([]);
		expect(branchOf(w.dir)).toBe("feat/s1");
	},
	TIMEOUT,
);

it(
	"a question of its session is left to the morning like any other",
	() => {
		const w = written();
		const aside = `ODIN-QUESTION {"aside":true,"questions":[{"question":"Which?","header":"Q","multiSelect":false,"options":[{"label":"A"},{"label":"B"}]}]}`;
		const stop = run(w, [], { during: turn(w, 1, aside) });
		expect(stop.data).toMatchObject({ stopped: "question" });
		expect(branchOf(w.dir)).toBe(TRIAL);
	},
	TIMEOUT,
);

it(
	"approved with a changed behaviour, it owes its proofs again",
	() => {
		const w = builtTrial(temp());
		accept(w, S1, w.Y);
		put(w.main, S2, s2Text(w).replace("1 -> 1", "1 -> 2"));
		approveS2(w);
		expect(next(w.dir).envelope.next).toContain("odin preflight");
		expect(accept(w, S2, w.Z).data.decision).toBe("refused");
	},
	TIMEOUT,
);
