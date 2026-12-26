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
	odin,
	passedAt,
	S1,
	S2,
	sliceText,
	world,
} from "./helpers/next-fixtures.mjs";
import {
	git,
	gitDirOf,
	ignoredOdinRepo,
	put,
	temps,
} from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-next-contract-");
afterEach(clean);

const REPEATED = "- **Behavior B1**: It never works.\n";
const UNREAD = "- **Behaviour B4**: It opens.\n";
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
			const { dir } = world(temp());
			rmSync(join(dir, ".odin/evidence"), { recursive: true });
			put(dir, S1, second("in-review", REPEATED));
			put(dir, INTENT, sliceText({ status: "in-review" }));
			expect(next(dir).envelope).toMatchObject({
				next: `/odin:design ${S1}`,
				data: { state: "contract-invalid" },
			});
			put(dir, S1, second("in-progress", REPEATED));
			expect(next(dir).envelope.data.state).toBe("approve");
		},
		TIMEOUT,
	);

	const CLAUSE = "  - Test: the unit tests cover it\n";
	/** What `next` says, and that `odin status` says the same. */
	const saidIn = (dir) => {
		const { envelope } = next(dir);
		const { action, reason } = odin(dir, ["status"]).envelope.data.next;
		expect(action).toBe(envelope.data.state);
		expect(reason).toBe(envelope.data.reason);
		return envelope;
	};
	/** `odin approve check` as the design guide words it. */
	const checkOf = (dir, file, slice) =>
		odin(dir, ["approve", "check", file, "--slice", slice]).envelope.data;
	/** An error of the check as the reason of the step has it. */
	const inReason = (error) =>
		error
			.replace(/^(Test Contract \S+) line \d+: /, "$1: ")
			.split(/ \(the other|; if/)[0];

	it.each([
		["an unreadable Test clause", CLAUSE, 1],
		["a repeated ID", REPEATED, 1],
		["two faults", REPEATED + UNREAD, 2],
	])(
		"with %s it is said, and odin approve check refuses the same",
		(_, line, count) => {
			const { dir } = world(temp());
			put(dir, S2, second("in-review", line));
			const { next: step, data } = saidIn(dir);
			expect(data.state).toBe("contract-invalid");
			const file = step.replace("/odin:design ", "");
			const { decision, errors } = checkOf(dir, file, "s2-v1");
			expect([decision, errors.length]).toEqual(["invalid", count]);
			for (const error of errors)
				expect(data.reason).toContain(inReason(error));
		},
		TIMEOUT,
	);

	it.each([
		["a doubt", DOUBTED],
		["a question left for the developer", "TODO ask me when\n"],
	])(
		"with %s it is not said: the developer is asked",
		(_, line) => {
			const { dir } = world(temp());
			put(dir, S2, second("in-review", line));
			expect(saidIn(dir).data.state).toBe("approve");
		},
		TIMEOUT,
	);

	it.each([
		["unreadable Test clause", CLAUSE],
		["repeated ID", REPEATED],
	])(
		"an approved contract with an old %s can be approved again when another line changes",
		(_, line) => {
			const { dir } = builtWith(line);
			put(dir, S1, adding(sliceText({ branch: "feat/other" }), line));
			expect(saidIn(dir).data.state).toBe("re-approve");
			expect(checkOf(dir, S1, "parse-v1").decision).toBe("ask");
		},
		TIMEOUT,
	);

	it(
		"a flat design is asked about as before: its later contracts may be unwritten",
		() => {
			const dir = ignoredOdinRepo(temp());
			git(dir, "switch", "-q", "-c", "feat/x");
			const design = sliceText({
				contracts: ["x-1"],
				branch: "feat/x",
				buildBranch: "",
				status: "in-review",
			});
			const later = "### Test Contract: x-2\n\nNot written yet.\n";
			put(
				dir,
				".odin/artifacts/designs/x.md",
				design.replace("\n## Write set", `\n${later}\n## Write set`),
			);
			expect(next(dir).envelope.data.state).toBe("approve");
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
				"parse-v1: B1 repeats the ID of another behavior, so one test would stand for both.";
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
		"a yes kept for the commit before the fault was told still records the acceptance",
		() => {
			const w = builtWith(REPEATED);
			const id = "0a0a0a0a.d";
			put(
				gitDirOf(w.dir),
				"odin/last-answer.json",
				JSON.stringify({
					at: new Date().toISOString(),
					session_id: "s",
					worktree: w.dir,
					questions: [
						{
							header: id,
							question_sha256: "0".repeat(64),
							answer: "1. Accept",
						},
					],
					decision: {
						...{ id, state: "review-or-accept", feature: "alpha" },
						...{ file: realPosix(w.s1), asks: "accept", grants: "accept" },
						commits: [w.Y],
					},
				}),
			);
			expect(asked(w.dir).id).not.toBe(id);
			const { data } = accept(w.dir, S1, "--commit", w.Y).envelope;
			expect(data).toMatchObject({
				decision: "recorded",
				provenance: { questions: [{ header: id }] },
			});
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
