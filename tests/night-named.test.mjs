// tests/night-named.test.mjs: a product choice that only a reader of a contract named reaches
// the developer (src/night-named.ts, skills/_shared/open-choices.mjs), in the question about
// that slice. The packets and reports are those of the real command and hook.

import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli.ts";
import { next, S1 } from "./helpers/next-fixtures.mjs";
import {
	accept,
	approveS2,
	builtTrial,
	intentReviews,
	pick,
} from "./helpers/night-fixtures.mjs";
import { ROLES, recorded } from "./helpers/review-fixtures.mjs";
import { nightOff, nightOn, run } from "./helpers/run-window.mjs";
import { commonDirOf, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-night-named-");
afterEach(() => {
	vi.unstubAllEnvs();
	clean();
});

const TIES = "the order of two entries with the same date - old or new first";
const EMPTY = "what an empty field shows - a dash or nothing";
const small = (what) => `- **open-choice (small):** ${what} - recommended: x`;
const LEAD = "The readers of the contract of s2 named what it leaves open";

/** The morning after a night that built s2, whose three readers each said `prose`, with
    s1 accepted: what is asked next is the contract of s2. */
const morning = (prose, { isNight = false } = {}) => {
	const review = (w) => {
		if (isNight) nightOn(w.main);
		for (const [i, role] of ROLES.entries())
			intentReviews(w, [role], { prose: prose[i] ?? "" });
		if (isNight) nightOff(w.main);
	};
	const w = builtTrial(temp(), { review });
	accept(w, S1, w.Y);
	return w;
};
const notesOf = (w) => next(w.dir).envelope.data.decision_notes.join(" ");
/** The night records the choice `what` of `kind` for s2. */
const took = (w, what, kind = "product") => {
	vi.stubEnv("ODIN_RUN", "1");
	vi.stubEnv("ODIN_RUN_NIGHT", "1");
	const given = ["--slice=s2", `--kind=${kind}`, "--rests-above=no"];
	const said = [`--what=${what}`, "--took=b", "--instead=c", "--why=d"];
	said.push("--undo=e");
	const { exitCode, text } = runCli(["night", "took", ...given, ...said], {
		cwd: w.dir,
	});
	expect(exitCode, text).toBe(0);
	vi.unstubAllEnvs();
};

describe("small choices that only the readers named", () => {
	it(
		"stand in the question about the contract, each line once, and are counted",
		() => {
			const w = morning([small(TIES), small(TIES), small(EMPTY)]);
			expect(recorded(w.dir).filter((r) => r.mode === "intent")).toEqual(
				ROLES.map((role) =>
					expect.objectContaining({ role, open_choices: 0, small_choices: 1 }),
				),
			);
			const { question } = JSON.parse(run(w).data.asked).questions[0];
			expect(question).toContain(`${LEAD}, in their own words: ${TIES}`);
			expect(question.split(TIES)).toHaveLength(2);
			expect(question).toContain(EMPTY);
			expect(question).toContain("No recorded choice of the night is clearly");
		},
		TIMEOUT,
	);

	it(
		"are told whatever else was recorded, until a recorded choice is about the same",
		() => {
			const w = morning([small(TIES), "", small(EMPTY)]);
			took(w, "The sum drops the last item", "finding");
			took(w, "What the header shows on a phone");
			took(w, "The order of the columns");
			expect(notesOf(w)).toContain(`in their own words: ${TIES}`);
			expect(notesOf(w)).toContain(EMPTY);
			took(w, "What does an empty field show, and what shows it?");
			expect(notesOf(w)).toContain(TIES);
			expect(notesOf(w)).not.toContain(EMPTY);
			took(w, "The order of TWO entries with the same date", "procedure");
			expect(notesOf(w)).not.toContain(LEAD);
		},
		TIMEOUT,
	);

	it(
		"are told again with the result, when the contract was read at night",
		() => {
			const w = morning([small(TIES)], { isNight: true });
			pick(w, run(w), "1. Approve");
			approveS2(w);
			const { question } = JSON.parse(run(w).data.asked).questions[0];
			expect(question).toContain("do you accept the result?");
			expect(question).toContain(TIES);
		},
		TIMEOUT,
	);

	it(
		"are told when the reader only counted them, or what it said cannot be read",
		() => {
			const w = builtTrial(temp(), {
				review: (at) => intentReviews(at, ROLES, { smallChoices: 2 }),
			});
			accept(w, S1, w.Y);
			expect(notesOf(w)).toContain("2 that they only counted");
			const folder = join(commonDirOf(w.dir), "odin", "night", "readers");
			for (const name of readdirSync(folder))
				writeFileSync(join(folder, name), "{ torn");
			expect(notesOf(w)).toContain("cannot be read, so look at its file");
		},
		TIMEOUT,
	);

	it(
		"are gone when the same reader reads the text again and names none",
		() => {
			const w = morning([small(TIES)]);
			expect(notesOf(w)).toContain(TIES);
			intentReviews(w, [ROLES[0]]);
			expect(notesOf(w)).not.toContain(LEAD);
		},
		TIMEOUT,
	);
});
