// tests/odin-run-no-contract.test.mjs: what the night does after the developer said no to a
// contract (src/run-said.ts, run-shift.ts). The rules behind every case: it is no trial until
// a later yes, and with words of what to change it goes to its design once. The real
// `claude` is never called.

import { afterEach, expect, it } from "vitest";
import { S1, S2, sliceText } from "./helpers/next-fixtures.mjs";
import {
	accept,
	branchOf,
	DOC,
	intentReviews,
	isThere,
	pick,
	TRIAL,
	waitingWorld,
} from "./helpers/night-fixtures.mjs";
import { atCall, nightOn, run, turn } from "./helpers/run-window.mjs";
import { put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-no-contract-");
afterEach(clean);

const NO = "2. Request changes";
const evening = () => waitingWorld(temp(), { night: false });
const prompts = (w) => w.claude.calls().map(({ prompt }) => prompt);
const contract = () => {
	const w = evening();
	put(w.main, S2, sliceText(DOC));
	intentReviews(w);
	return w;
};

it(
	"it is never built as a trial",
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
	"with words it goes to its design, and is no trial after that either",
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
	"one that they changed themselves since goes to no session, and is no trial",
	() => {
		const w = contract();
		pick(w, run(w), NO, `${NO}: old files stay readable`);
		put(w.main, S2, sliceText({ ...DOC, ids: ["B1"] }));
		nightOn(w.main);
		const stop = run(w, [], { most: 30_000 });
		expect(prompts(w)).toEqual([]);
		expect(stop.data.state).toBe("approve");
		expect(isThere(w, TRIAL)).toBe(false);
	},
	TIMEOUT,
);

it(
	"a no that they gave to the session which asked stands as well",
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
