// tests/run-contract-read.test.mjs: when a contract counts as read before the night builds it
// (src/run-contract-read.ts): every reviewer, by the newest report of each, read the very
// text that stands there, whole and without a blocker; and what they said of product choices
// that it leaves open. The packets and reports are those of the real command and hook.

import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { openChoiceIn, whyUnread } from "../src/run-contract-read.ts";
import { readRepo } from "../src/status-git.ts";
import { S2, sliceText } from "./helpers/next-fixtures.mjs";
import { DOC, intentReviews, s2Text } from "./helpers/night-fixtures.mjs";
import { ROLES } from "./helpers/review-fixtures.mjs";
import { twoWorktrees } from "./helpers/run-window.mjs";
import { put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);
const { temp, clean } = temps("odin-run-contract-read-");
afterAll(clean);

let w;
let round = 0;
// One repository for all: another text of the contract, which nobody read, for each case.
beforeEach(() => {
	w ??= twoWorktrees(temp());
	round += 1;
	put(w.main, S2, sliceText(DOC).replace("1 -> 1", `1 -> ${round}0`));
});

const asked = (question) => question(readRepo(w.dir), join(w.main, S2));

describe("a contract is no reviewed one", () => {
	it.each([
		[
			"no reader said anything",
			() => {},
			"no reviewer's report names this text",
		],
		[
			"one reader is missing",
			() => intentReviews(w, ROLES.slice(1)),
			`no report of ${ROLES[0]} names this text`,
		],
		[
			"an example changed after all three read it",
			() => {
				intentReviews(w);
				put(w.main, S2, s2Text(w).replace("0.", "1."));
			},
			"no reviewer's report names this text",
		],
	])(
		"when %s, which one more session may mend",
		(_, review, why) => {
			review();
			expect(asked(whyUnread)).toEqual({ why, isUnnamed: true });
			expect(asked(openChoiceIn)).toBe(why);
		},
		TIMEOUT,
	);

	it.each([
		["found a blocker", { blockers: 1 }, "found 1 blocker"],
		[
			"did not finish",
			{ inspection: "incomplete" },
			"did not read it to the end",
		],
	])(
		"when the newest report of a reader %s",
		(_, fields, why) => {
			intentReviews(w);
			intentReviews(w, [ROLES[1]], fields);
			expect(asked(whyUnread)).toEqual({
				why: `${ROLES[1]} ${why}`,
				isUnnamed: false,
			});
		},
		TIMEOUT,
	);
});

describe("a contract that every reader read without a blocker", () => {
	it(
		"is a reviewed one, and leaves no choice open when each said so",
		() => {
			intentReviews(w);
			expect(asked(whyUnread)).toBe(null);
			expect(asked(openChoiceIn)).toBe(null);
		},
		TIMEOUT,
	);

	it.each([
		[
			2,
			"reported 2 open product choices in its contract that slices above rest on",
		],
		[
			null,
			"did not say whether its contract leaves a product choice open that slices above rest on",
		],
	])(
		"of which one reader says %s of open choices",
		(openChoices, why) => {
			intentReviews(w);
			intentReviews(w, [ROLES[2]], { openChoices });
			expect(asked(whyUnread)).toBe(null);
			expect(asked(openChoiceIn)).toBe(`${ROLES[2]} ${why}`);
		},
		TIMEOUT,
	);
});
