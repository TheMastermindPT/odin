// tests/night-choices.test.mjs: what a night chose without the developer (src/night-choices.ts,
// night-took.ts, night-notes.ts). The rules behind every case: a choice stands in the
// question where the developer says yes, never only in a list; and one that cannot be read
// is told.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recordAcceptance } from "../skills/_shared/acceptance.mjs";
import { runCli } from "../src/cli.ts";
import {
	commit,
	next,
	odin,
	passedAt,
	S1,
	S2,
	short,
	sliceText,
	world,
} from "./helpers/next-fixtures.mjs";
import { nightOff, nightOn } from "./helpers/run-window.mjs";
import { commonDirOf, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-night-choices-");
afterEach(clean);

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

describe("a choice that the night took", () => {
	it(
		"stands in the accept question, product choices first, with the commits that rest on it",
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
				`Product choice #2 taken in the night without you: Do old files stay readable? Taken: sum every item. Instead of: leave it. Why: the reviewer showed the wrong total. To undo it: one line; on it rest ${short(Y)}.`,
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
		"is told no more once the slice was accepted after it, and never with another slice",
		() => {
			const w = proven();
			took(w.dir);
			put(w.dir, S2, sliceText({ contracts: ["s2-v1"], status: "in-review" }));
			expect(notesOf(w.dir)).toEqual([]);
			recordAcceptance(w.s1, w.Y, w.dir);
			took(w.dir, { slice: "s2", what: "How a row is named" });
			expect(notesOf(w.dir)).toEqual([
				expect.stringContaining("How a row is named"),
			]);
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
