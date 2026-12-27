// tests/night-choices.test.mjs: what a night chose without the developer (src/night-choices.ts,
// night-took.ts, night-notes.ts). The rules behind every case: a choice stands in the
// question where the developer says yes, never only in a list; and one that cannot be read
// is told.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { recordAcceptance } from "../skills/_shared/acceptance.mjs";
import { runCli } from "../src/cli.ts";
import { addChoice, readChoices, ruleOn } from "../src/night-choices.ts";
import { whyNoneAbove } from "../src/night-rests.ts";
import {
	commit,
	INTENT,
	next,
	odin,
	passedAt,
	review,
	S1,
	S2,
	short,
	sliceText,
	validation,
	world,
} from "./helpers/next-fixtures.mjs";
import { nightOff, nightOn } from "./helpers/run-window.mjs";
import { commonDirOf, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-night-choices-");
afterEach(() => {
	vi.unstubAllEnvs();
	clean();
});

const TOLD = {
	slice: "s1",
	kind: "finding",
	what: "The sum drops the last item",
	took: "sum every item",
	instead: "leave it",
	why: "the reviewer showed the wrong total",
	undo: "one line",
};
const took = (dir, told = {}) =>
	runCli(
		[
			"night",
			"took",
			...Object.entries({ ...TOLD, ...told }).map(([k, v]) => `--${k}=${v}`),
		],
		{ cwd: dir },
	);
const failed = ({ text, exitCode }) => {
	expect(exitCode).toBe(2);
	return JSON.parse(text).summary;
};
const TESTS = 'it("B1: adds", () => {});\nit("B2: subtracts", () => {});\n';
const notesOf = (dir) => next(dir).envelope.data.decision_notes;

/** Slice s1 built and proven on feat/s1, with the night on. */
const proven = () => {
	const w = world(temp());
	passedAt(w.dir, w.Y, { base: w.X });
	nightOn(w.dir);
	return w;
};

describe("whether a slice may be built above a choice", () => {
	const asked = { feature: "alpha", slice: "s1", known: ["s1", "s2"] };
	const given = {
		...{ feature: "alpha", slice: "s1", instead: ["x"], branch: "b" },
		...{ what: "w", took: "t", why: "y", undo: "u", commit: null },
	};
	const above = (fields, ruling) => {
		const common = commonDirOf(world(temp(), { build: false }).dir);
		const n = addChoice(common, { ...given, kind: "product", ...fields });
		if (ruling !== undefined) ruleOn(common, n, ruling);
		return whyNoneAbove(common, asked);
	};
	const TURN = { ruled: "turn", to: "x", commit: null, contract: null };

	it("a small one, or one that they kept, lets it", () => {
		expect(above({ rests_above: false })).toBe(null);
		expect(above({ rests_above: true }, { ruled: "keep" })).toBe(null);
		expect(above({ slice: "s2" })).toBe(null);
		expect(above({ feature: "beta" })).toBe(null);
	});

	it.each(["finding", "procedure"])(
		"a %s that does not say whether slices rest on it does not",
		(kind) => {
			expect(above({ kind })).toContain("nobody said whether");
			expect(above({ kind, rests_above: false })).toBe(null);
		},
	);

	it.each([
		["that rests above", { rests_above: true }, undefined, "slices above rest"],
		["that does not say", {}, undefined, "nobody said whether"],
		[
			"of another kind that rests above",
			{ kind: "finding", rests_above: true },
			undefined,
			"slices above rest",
		],
		[
			"turned round",
			{ rests_above: false },
			TURN,
			"turned the choice #1 round",
		],
		["of a slice that nobody knows", { slice: "s9" }, undefined, "nobody said"],
	])("one %s does not", (_, fields, ruling, why) => {
		expect(above(fields, ruling)).toContain(why);
	});

	it("one that cannot be read does not", () => {
		expect(above({ rests_above: "no" })).toContain("cannot be read");
	});

	it("is said by the session with yes or no", () => {
		const w = proven();
		expect(failed(took(w.dir, { "rests-above": "maybe" }))).toContain(
			"--rests-above is yes or no",
		);
		for (const word of ["yes", "no"]) took(w.dir, { "rests-above": word });
		const { choices } = readChoices(commonDirOf(w.dir));
		expect(choices.map((one) => one.rests_above)).toEqual([true, false]);
	});
});

describe("a choice that the night took", () => {
	it(
		"stands in the accept question, product choices first, with how many commits rest on it",
		() => {
			const { dir, X } = world(temp(), { build: false });
			nightOn(dir);
			expect(took(dir, { kind: "procedure" })).toMatchObject({ exitCode: 0 });
			took(dir, { kind: "product", what: "Do old files stay readable?" });
			const Y = commit(dir, "tests/a.test.mjs", TESTS, "s1");
			passedAt(dir, Y, { base: X });
			took(dir);
			nightOff(dir);
			const [product, finding, procedure] = notesOf(dir);
			expect(product).toBe(
				`Product choice #2 taken in the night without you: Do old files stay readable? Taken: sum every item. Instead of: leave it. Why: the reviewer showed the wrong total. To undo it: one line; one commit rests on it.`,
			);
			expect(finding).toMatch(
				/^Finding #3 taken in the night without you: The sum drops the last item\. Taken: .*no commit rests on it\.$/,
			);
			expect(procedure).toMatch(/^Procedure #1 /);
			const { envelope } = odin(dir, ["accept", S1, "--commit", Y, "--check"]);
			expect(envelope.data.decision_notes).toEqual(notesOf(dir));
		},
		TIMEOUT,
	);

	it(
		"is told no more once the slice was accepted after it; one of another slice waits for the question about that one",
		() => {
			const w = proven();
			took(w.dir);
			put(w.dir, S2, sliceText({ contracts: ["s2-v1"], status: "in-review" }));
			expect(notesOf(w.dir)).toEqual([]);
			recordAcceptance(w.s1, w.Y, w.dir);
			took(w.dir, { slice: "s2", what: "How a row is named" });
			expect(notesOf(w.dir)).toEqual([
				expect.stringMatching(/^Finding #2 .*How a row is named/),
			]);
		},
		TIMEOUT,
	);

	it(
		"taken after the slice was accepted, it still comes before the pull request",
		() => {
			const w = proven();
			recordAcceptance(w.s1, w.Y, w.dir);
			review(w.dir, "r", { branch: "feat/s1", commit: w.Y });
			validation(w.dir, "v", { parent: INTENT, verdict: "pass" });
			expect(next(w.dir).envelope.next).toContain("/odin:pr");
			took(w.dir, { what: "The total is a string" });
			expect(notesOf(w.dir)[0]).toContain("The total is a string");
			expect(next(w.dir).envelope.next).toContain("/odin:pr");
			took(w.dir, { kind: "product", what: "Do old files stay readable?" });
			const { envelope } = next(w.dir);
			expect(envelope.next).not.toContain("/odin:pr");
			expect(envelope.data).toMatchObject({
				state: "night-choice",
				who: "human",
				night_choices: { open: [2] },
			});
		},
		TIMEOUT,
	);

	it(
		"that no session recorded shows as the commits of the night which nothing explains",
		() => {
			const w = proven();
			const at = (seconds) => Date.now() + seconds * 1000;
			/** A turn of `stage` in the night, from 5 s ago to 5 s ahead. */
			const turnOf = (label, stage) => {
				const step = { id: stage, turn: 1, label, stage, next: "n", key: "k" };
				const folder = join(commonDirOf(w.dir), "odin", "run", stage);
				mkdirSync(folder, { recursive: true });
				const lines = [
					{ event: "starting", since: at(-5), night: true, ...step },
					{
						...{ event: "ended", id: stage, turn: 1, outcome: "finished" },
						at: new Date(at(5)).toISOString(),
					},
				];
				const text = lines.map((line) => JSON.stringify(line)).join("\n");
				writeFileSync(join(folder, "steps.jsonl"), text);
			};
			turnOf("alpha", "deep-review");
			const fix = commit(w.dir, "src/a.mjs", "fixed\n", "a silent fix");
			passedAt(w.dir, fix, { base: w.X });
			const [note] = notesOf(w.dir);
			expect(note).toContain("listed as its sessions recorded them");
			expect(note).toContain(`${short(fix)} a silent fix`);
			took(w.dir, { kind: "procedure" });
			expect(notesOf(w.dir).join(" ")).not.toContain("a silent fix");
		},
		TIMEOUT,
	);

	it(
		"can be recorded after the night by a session whose turn began in it",
		() => {
			const { dir } = proven();
			nightOff(dir);
			vi.stubEnv("ODIN_RUN", "1");
			vi.stubEnv("ODIN_RUN_NIGHT", "1");
			expect(took(dir).exitCode).toBe(0);
		},
		TIMEOUT,
	);

	it(
		"for a slice that no file has is told all the same, and so is one that cannot be read",
		() => {
			const { dir } = proven();
			took(dir, { slice: "s9" });
			const folder = join(commonDirOf(dir), "odin", "night", "choices");
			writeFileSync(join(folder, "7.json"), "{ torn");
			const notes = notesOf(dir);
			expect(notes[0]).toContain("The sum drops the last item");
			expect(notes[1]).toMatch(/cannot be read.*7\.json/);
			const { text, exitCode } = runCli(["night", "choices"], { cwd: dir });
			expect(exitCode).toBe(1);
			expect(text).toMatch(/#1 .*alpha s9, finding, not looked at yet/);
		},
		TIMEOUT,
	);

	it(
		"is refused by day, without what else there was, when it is too long, or holds a secret",
		() => {
			const { dir } = proven();
			expect(failed(took(dir, { kind: "approval" }))).toContain("--kind");
			expect(failed(took(dir, { undo: " " }))).toContain("--undo");
			expect(failed(took(dir, { what: "a".repeat(301) }))).toContain("300");
			const key = `ghp_${"a1B2".repeat(9)}`;
			expect(failed(took(dir, { why: key }))).toContain("secret");
			nightOff(dir);
			expect(failed(took(dir))).toContain("the night is off");
			expect(notesOf(dir)).toEqual([]);
		},
		TIMEOUT,
	);
});
