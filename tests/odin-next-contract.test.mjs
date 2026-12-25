// tests/odin-next-contract.test.mjs: `odin next` asks the developer to approve only a text
// that can be recorded (src/next-parts.ts statusStop): another one is a session's step
// first. A fault in a contract approved before such checks is told where the developer
// accepts the work (`decision_notes`), and a doubt is not.

import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { contentHashOf } from "../skills/_shared/approval-match.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { decisionOf, planAt } from "../src/run-decision.ts";
import { accept, EVIDENCE } from "./helpers/accept-fixtures.mjs";
import {
	INTENT,
	next,
	passedAt,
	S1,
	S2,
	sliceText,
	world,
} from "./helpers/next-fixtures.mjs";
import { put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-next-contract-");
afterEach(clean);

const REPEATED = "- **Behavior B1**: It never works.\n";
const DOUBTED = "- **B7** moves to the next slice.\n";
/** `text` with `line` added at the end of its contract. */
const adding = (text, line) =>
	text.replace("\n## Write set", `${line}\n## Write set`);

const second = (status, line = "") =>
	adding(sliceText({ contracts: ["s2-v1"], status }), line);

describe("a text that cannot be recorded", () => {
	it(
		"is a session's step before the approval, and the approval once it is repaired",
		() => {
			const w = world(temp());
			put(w.dir, S2, second("in-review", REPEATED));
			const { exitCode, envelope } = next(w.dir);
			expect(exitCode).toBe(0);
			expect(envelope.next).toBe(`/odin:design ${S2}`);
			expect(envelope.data).toMatchObject({
				state: "contract-invalid",
				stage: "design",
				who: "agent",
				reason: expect.stringMatching(/02-s2\.md.*repeats the ID/),
			});
			put(w.dir, S2, second("in-review", DOUBTED));
			expect(next(w.dir).envelope.data.state).toBe("approve");
		},
		TIMEOUT,
	);

	it(
		"is one too when it waits beside the intent, or for a second approval",
		() => {
			const w = world(temp());
			put(w.dir, S1, adding(sliceText(), REPEATED));
			expect(next(w.dir).envelope).toMatchObject({
				next: `/odin:design ${S1}`,
				data: { state: "contract-invalid" },
			});
			const other = world(temp());
			rmSync(join(other.dir, ".odin/evidence"), { recursive: true });
			const { dir } = other;
			put(dir, S1, second("in-review", "TODO say when\n"));
			const intent = adding(sliceText({ status: "in-review" }), "");
			put(dir, INTENT, intent.replace("lane: normal", ""));
			expect(next(dir).envelope).toMatchObject({
				next: `/odin:design ${S1}`,
				data: { state: "contract-invalid" },
			});
		},
		TIMEOUT,
	);
});

/** World alpha whose slice was approved with `line` in its contract by an older odin, built
    and with every gate passed. */
const builtWith = (line) => {
	const w = world(temp());
	const text = adding(sliceText(), line);
	put(w.dir, S1, text);
	rmSync(join(w.dir, EVIDENCE), { recursive: true });
	const copy = `${EVIDENCE}/approved-${contentHashOf(text)}`;
	const recorded_at = "2026-11-20T10:00:00.000Z";
	put(w.dir, `${copy}.md`, text);
	put(w.dir, `${copy}.json`, JSON.stringify({ recorded_at }));
	passedAt(w.dir, w.Y);
	return w;
};

const asked = (dir) => {
	const { data } = next(dir).envelope;
	const { id, asked: input } = decisionOf(realPosix(dir), planAt(dir, []));
	const { question } = JSON.parse(input).questions[0];
	return { state: data.state, notes: data.decision_notes, question, id };
};

describe("a contract approved with a fault", () => {
	it(
		"says so in the acceptance, by odin next, its question and odin accept --check",
		() => {
			const w = builtWith(REPEATED);
			const said =
				"parse-v1: B1 stands twice in the contract, so one test may stand for two behaviors.";
			const told = asked(w.dir);
			expect(told).toMatchObject({ state: "review-or-accept", notes: [said] });
			expect(told.question).toContain(said);
			const { data } = accept(w.dir, "--check", S1, "--commit", w.Y).envelope;
			expect(data).toMatchObject({
				decision: "ready",
				decision_notes: [said],
			});
			// A line added above the contract changes no question that waits.
			put(
				w.dir,
				S1,
				adding(sliceText(), REPEATED).replace(
					"date: d",
					"date: d\nlast_updated: d",
				),
			);
			expect(asked(w.dir)).toEqual(told);
		},
		TIMEOUT,
	);

	it(
		"a doubt is not among them",
		() => {
			const { dir } = builtWith(DOUBTED);
			expect(asked(dir)).toMatchObject({
				state: "review-or-accept",
				notes: [],
			});
		},
		TIMEOUT,
	);
});
