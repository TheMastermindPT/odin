// tests/odin-run-trial-unread.test.mjs: the night builds no contract that its readers did not
// pass (src/run-trial.ts). The rule behind both cases: it goes back to a session, then it
// waits for the developer, and the run says why once. Every way in which a contract counts as
// not read is in run-contract-read.test.mjs. The real `claude` is never called.

import { afterEach, expect, it } from "vitest";
import { S2, sliceText } from "./helpers/next-fixtures.mjs";
import {
	DOC,
	designs,
	intentReviews,
	isThere,
	TRIAL,
	waitingWorld,
} from "./helpers/night-fixtures.mjs";
import { ROLES } from "./helpers/review-fixtures.mjs";
import { run, turn } from "./helpers/run-window.mjs";
import { put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-trial-unread-");
afterEach(clean);

it(
	"with a blocker a session has two tries, then it waits, and the run says why",
	() => {
		const w = waitingWorld(temp());
		const blocked = () => {
			intentReviews(w, [ROLES[1]], { blockers: 1 });
			intentReviews(w, [ROLES[0], ROLES[2]]);
		};
		put(w.main, S2, sliceText(DOC));
		blocked();
		const again = (n) => designs(w, n, blocked);
		const stop = run(w, [], { during: [again(1), again(2)] });
		expect(w.claude.calls().map((c) => c.prompt)).toEqual(
			Array(2).fill(`/odin:design ${w.main}/${S2}`),
		);
		const why = `not built: ${ROLES[1]} found 1 blocker`;
		expect(stop.said.filter((line) => line.includes(why))).toHaveLength(1);
		expect(isThere(w, TRIAL)).toBe(false);
	},
	TIMEOUT,
);

it(
	"one that cannot be recorded goes to a session to repair, a few times, and is no trial",
	() => {
		const w = waitingWorld(temp());
		put(w.main, S2, sliceText({ ...DOC, ids: ["B1", "B1"] }));
		intentReviews(w);
		const during = [1, 2, 3, 4].flatMap((n) => turn(w, n));
		const stop = run(w, [], { during });
		expect(w.claude.calls().map((c) => c.prompt)).toEqual(
			Array(2).fill(`/odin:design ${S2}`),
		);
		expect(stop.data.state).toBe("contract-invalid");
		expect(isThere(w, TRIAL)).toBe(false);
	},
	TIMEOUT,
);

it(
	"a session that brought no report on it is not followed by a second one",
	() => {
		const w = waitingWorld(temp());
		put(w.main, S2, sliceText(DOC));
		const stop = run(w, [], { during: turn(w, 1) });
		expect(w.claude.calls()).toHaveLength(1);
		expect(stop.said.join("\n")).toContain(
			"not built: no reviewer's report names this text",
		);
		expect(isThere(w, TRIAL)).toBe(false);
	},
	TIMEOUT,
);
