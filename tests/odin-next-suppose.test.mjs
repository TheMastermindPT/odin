// tests/odin-next-suppose.test.mjs: what `odin next` would name if the developer had said
// yes (`--suppose-accepted`, `--suppose-approved <slice>`). The rules behind every case: it
// is a question, so nothing is written and the answer without it stays the same; only a
// slice whose proofs are complete and whose reviews are clear is supposed accepted; and
// what was supposed is always told.

import { readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { acceptYes } from "./helpers/accept-fixtures.mjs";
import {
	approved,
	commit,
	INTENT,
	next,
	passedAt,
	S1,
	S2,
	sliceText,
	world,
} from "./helpers/next-fixtures.mjs";
import { reviewedAt } from "./helpers/review-fixtures.mjs";
import { put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-next-suppose-");
afterEach(clean);

const ACCEPTED = "--suppose-accepted";
const APPROVED = ["--suppose-approved", "s2"];
const S2_DOC = { contracts: ["s2-v1"], buildBranch: "", status: "in-review" };

/** Slice s1 built, proven and not accepted, with `blockers` in its reviews. */
const waiting = ({ later, blockers = 0 } = {}) => {
	const w = world(temp(), { intent: { later } });
	passedAt(w.dir, w.Y, { base: w.X });
	const s1 = { slice: "parse-v1", file: S1, base: w.X, commit: w.Y };
	reviewedAt(w.dir, s1, blockers);
	return w;
};

/** The step `odin next ...args` names, and what it supposed. */
const stepOf = (dir, ...args) => {
	const { exitCode, envelope } = next(dir, args);
	const { data, diagnostics } = envelope;
	return {
		exitCode,
		state: data?.state ?? envelope.summary,
		next: envelope.next,
		supposed: diagnostics.filter((line) => line.startsWith("supposed: ")),
	};
};
const files = (dir) => readdirSync(join(dir, ".odin"), { recursive: true });

describe("a slice that waits for its acceptance", () => {
	it(
		"is passed when it is supposed accepted: the design of the next one comes, with its commit told",
		() => {
			const w = waiting({ later: "[s2]" });
			const before = files(w.dir);
			expect(stepOf(w.dir)).toMatchObject({
				exitCode: 1,
				state: "accept-owed",
				supposed: [],
			});
			const step = stepOf(w.dir, ACCEPTED);
			expect(step).toMatchObject({
				exitCode: 0,
				state: "slice-owed",
				next: `/odin:design ${INTENT} s2`,
			});
			expect(step.supposed).toEqual([
				expect.stringMatching(
					new RegExp(`^supposed: s1 at ${w.Y} .*not accepted`),
				),
			]);
			expect(stepOf(w.dir).state).toBe("accept-owed");
			expect(files(w.dir)).toEqual(before);
		},
		TIMEOUT,
	);

	it.each([
		["a blocker is open", { blockers: 1 }],
		["a proof is missing", { proof: false }],
	])(
		"is not passed when %s",
		(_, { blockers, proof = true }) => {
			const w = waiting({ later: "[s2]", blockers });
			if (!proof) commit(w.dir, "src/a.mjs", "export const a = 2;\n", "more");
			expect(stepOf(w.dir, ACCEPTED)).toEqual(stepOf(w.dir));
		},
		TIMEOUT,
	);

	it(
		"is the base of an approved slice built on it, and stays the first question of the day",
		() => {
			const w = waiting();
			const doc = { contracts: ["s2-v1"] };
			approved(w.dir, S2, sliceText(doc), ["s2-v1"]);
			expect(stepOf(w.dir, ACCEPTED)).toMatchObject({
				state: "build-owed",
				next: `/odin:implement ${S2}`,
			});
			const Z = commit(w.dir, "src/b.mjs", "b\n", "s2");
			const owed = stepOf(w.dir, ACCEPTED);
			expect(owed.state).toBe("preflight-owed");
			expect(owed.next).toContain(`--base ${w.Y} --candidate ${Z}`);
			passedAt(w.dir, Z, { slice: "s2-v1", base: w.Y });
			const s2 = { slice: "s2-v1", file: S2, base: w.Y, commit: Z };
			reviewedAt(w.dir, s2);
			expect(stepOf(w.dir, ACCEPTED).state).toBe("deep-review-owed");
			const day = stepOf(w.dir);
			expect(day.state).toBe("accept-owed");
			expect(day.next).toContain("accepts s1 at");
			// The yes for s1 still finds its own proofs, below the commit of s2.
			const { envelope } = acceptYes(w.dir, S1, "--commit", w.Y);
			expect(envelope.data.decision).toBe("recorded");
			expect(stepOf(w.dir).next).toContain("accepts s2 at");
		},
		TIMEOUT,
	);
});

describe("a contract that waits for its approval", () => {
	it(
		"is built next when it is supposed approved, and is not approved for that",
		() => {
			const w = waiting();
			put(w.dir, S2, sliceText(S2_DOC));
			const before = files(w.dir);
			expect(stepOf(w.dir, ACCEPTED).state).toBe("approve");
			const step = stepOf(w.dir, ACCEPTED, ...APPROVED);
			expect(step).toMatchObject({
				exitCode: 0,
				state: "build-owed",
				next: `/odin:implement ${S2}`,
			});
			expect(step.supposed.join("\n")).toMatch(/s2 .*not approved/);
			expect(files(w.dir)).toEqual(before);
			expect(stepOf(w.dir).state).toBe("approve");
		},
		TIMEOUT,
	);

	it(
		"when it is built and proven, still waits for the developer",
		() => {
			const w = waiting();
			put(w.dir, S2, sliceText({ ...S2_DOC, buildBranch: "feat/s1" }));
			const Z = commit(w.dir, "src/b.mjs", "b\n", "s2");
			passedAt(w.dir, Z, { slice: "s2-v1", base: w.Y });
			const s2 = { slice: "s2-v1", file: S2, base: w.Y, commit: Z };
			reviewedAt(w.dir, s2);
			expect(stepOf(w.dir, ACCEPTED, ...APPROVED)).toMatchObject({
				exitCode: 1,
				state: "accept-owed",
			});
		},
		TIMEOUT,
	);

	it.each([
		["not finished yet", { status: "in-progress" }, "draft"],
		["there no more", null, /no slice s2/],
	])(
		"is not supposed approved when it is %s",
		(_, doc, state) => {
			const w = waiting();
			if (doc !== null) put(w.dir, S2, sliceText({ ...S2_DOC, ...doc }));
			expect(stepOf(w.dir, ACCEPTED, ...APPROVED).state).toEqual(
				typeof state === "string" ? state : expect.stringMatching(state),
			);
		},
		TIMEOUT,
	);

	it(
		"approved before and changed since is asked again, whatever is supposed",
		() => {
			const w = waiting();
			approved(w.dir, S2, sliceText({ contracts: ["s2-v1"] }), ["s2-v1"]);
			put(w.dir, S2, sliceText({ contracts: ["s2-v1"], ids: ["B1"] }));
			expect(stepOf(w.dir, ACCEPTED, ...APPROVED).state).toBe("re-approve");
		},
		TIMEOUT,
	);
});
