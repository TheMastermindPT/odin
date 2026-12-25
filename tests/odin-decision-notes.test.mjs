// tests/odin-decision-notes.test.mjs: what a proof cannot settle and the developer must see
// before they accept (`decision_notes`): `odin next` and `odin accept` list it, and every
// acceptance that `odin run` asks for says it word for word, for one slice and for several.
// Its first use is the note on a file inside `src` written over the base as test support
// (src-support.mjs).

import { afterEach, describe, expect, it } from "vitest";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { decisionOf, planAt } from "../src/run-decision.ts";
import { accept, answer } from "./helpers/accept-fixtures.mjs";
import {
	approved,
	commit,
	next,
	passedAt,
	redAt,
	review,
	S1,
	S2,
	sliceText,
	world,
} from "./helpers/next-fixtures.mjs";
import { git, ignoredOdinRepo, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-decision-notes-");
afterEach(clean);

const ONE = "`src/one.ts` was written over the base as test support.";
const TWO = "`src/two.ts` was written over the base as test support.";

/** What `odin next` says in `dir`, and the question `odin run` asks for it there. */
const asked = (dir) => {
	const { data } = next(dir).envelope;
	const { id, asked: input } = decisionOf(realPosix(dir), planAt(dir, []));
	const { question } = JSON.parse(input).questions[0];
	return { state: data.state, notes: data.decision_notes, question, id };
};

/** Every gate of the contract at `sha` passed, its first red with `note` unless null. */
const provenAt = (dir, sha, note, fields = {}) => {
	passedAt(dir, sha, fields);
	if (note !== null)
		redAt(dir, sha, "B1", { ...fields, support_notes: [note] });
};

describe("the acceptance of one slice", () => {
	it(
		"holds the note, and another id than the question without it",
		() => {
			const w = world(temp());
			provenAt(w.dir, w.Y, null);
			const plain = asked(w.dir);
			expect(plain).toMatchObject({ state: "review-or-accept", notes: [] });
			provenAt(w.dir, w.Y, ONE);
			const told = asked(w.dir);
			expect(told).toMatchObject({ state: "review-or-accept", notes: [ONE] });
			expect(told.question).toBe(`${plain.question} ${ONE}`);
			// A yes to the question without the note is none to this one.
			expect(told.id).not.toBe(plain.id);
		},
		TIMEOUT,
	);

	it(
		"holds it too when an acceptance is void",
		() => {
			const w = world(temp());
			provenAt(w.dir, w.Y, ONE);
			answer(w.dir, "Accept s1?", "Accept");
			expect(accept(w.dir, S1, "--commit", w.Y).exitCode).toBe(0);
			const text = sliceText().replace("It works.", "It works well.");
			approved(w.dir, S1, text, ["parse-v1"]);
			provenAt(w.dir, w.Y, ONE);
			const told = asked(w.dir);
			expect(told).toMatchObject({ state: "accept-again", notes: [ONE] });
			expect(told.question).toContain(ONE);
		},
		TIMEOUT,
	);

	it(
		"odin accept lists it as odin next does, ready or refused",
		() => {
			const w = world(temp());
			provenAt(w.dir, w.Y, ONE);
			const check = () =>
				accept(w.dir, "--check", S1, "--commit", w.Y).envelope.data;
			expect(check()).toMatchObject({
				decision: "ready",
				decision_notes: [ONE],
			});
			redAt(w.dir, w.Y, "B2", { bucket: "passed" });
			expect(check()).toMatchObject({
				decision: "refused",
				decision_notes: [ONE],
			});
		},
		TIMEOUT,
	);
});

it(
	"one acceptance of several slices holds the notes of each",
	() => {
		const fast = { lane: "fast", buildBranch: "feat/alpha" };
		const w = world(temp(), { intent: { lane: "fast" }, slice: fast });
		provenAt(w.dir, w.Y, ONE);
		const second = sliceText({ ...fast, contracts: ["s2-v1"] });
		approved(w.dir, S2, second, ["s2-v1"]);
		const first = asked(w.dir);
		expect(first).toMatchObject({ state: "continue-or-accept", notes: [ONE] });
		expect(first.question).toContain(ONE);
		const Z = commit(w.dir, "src/b.mjs", "b\n", "s2");
		provenAt(w.dir, Z, TWO, { slice: "s2-v1" });
		const both = asked(w.dir);
		expect(both).toMatchObject({ state: "more-or-finish", notes: [ONE, TWO] });
		expect(both.question).toContain(`${ONE} ${TWO}`);
	},
	TIMEOUT,
);

it(
	"a flat design lists it with its decision, before and after the review",
	() => {
		const DESIGN = ".odin/artifacts/designs/x.md";
		const dir = ignoredOdinRepo(temp());
		const design = { contracts: ["x-v1"], branch: "feat/x", buildBranch: "" };
		approved(dir, DESIGN, sliceText(design), ["x-v1"]);
		git(dir, "switch", "-q", "-c", "feat/x");
		const H = commit(dir, "src/a.mjs", "a\n", "one");
		provenAt(dir, H, ONE, { feature: null, slice: "x-v1" });
		expect(next(dir).envelope.data).toMatchObject({
			state: "flat-decision",
			decision_notes: [ONE],
		});
		review(dir, "r", { branch: "feat/x", commit: H });
		expect(next(dir).envelope.data).toMatchObject({
			state: "accept-before-validate",
			decision_notes: [ONE],
		});
	},
	TIMEOUT,
);

it(
	"a step that asks for no acceptance lists none",
	() => {
		const w = world(temp());
		provenAt(w.dir, w.Y, ONE);
		put(w.dir, S1, sliceText().replace("It works.", "It works well."));
		const told = asked(w.dir);
		expect(told.state).toBe("re-approve");
		expect(told.question).not.toContain(ONE);
		const built = world(temp(), { build: false });
		expect(next(built.dir).envelope.data).toMatchObject({
			who: "agent",
			decision_notes: [],
		});
	},
	TIMEOUT,
);
