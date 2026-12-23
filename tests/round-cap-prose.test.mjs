// tests/round-cap-prose.test.mjs: how many review rounds a slice and a feature get is
// stated once, in candidate-workflow.md **Lanes**. Every other guide repeats its numbers
// or points to it. The caps are read from Lanes, and the scan catches the usual number
// wordings ("2 fix rounds", "2-round cap", "after 2 rounds", "one more round"); a cap in
// other words gets past it.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WORKFLOW = "skills/_shared/candidate-workflow.md";
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const joined = (text) => text.replace(/\s+/g, " ");

const lanes = joined(read(WORKFLOW).split("\n## Lanes\n")[1].split("\n## ")[0]);
const capIn = (pattern) => Number(lanes.match(pattern)?.[1]);
const CAPS = {
	slice: capIn(/After (\d+) fix rounds?, with a blocker still open/),
	intent: capIn(/Intent review gets at most (\d+) round/),
	deepReview: capIn(/Deep-review has its own cap: after (\d+) fix round/),
};

/** Every guide but the owner of the rule, and the code that enforces the deep-review cap. */
const PLACES = [
	...["skills", "agents"].flatMap((folder) =>
		readdirSync(join(ROOT, folder), { recursive: true })
			.map((name) => `${folder}/${String(name).replaceAll("\\", "/")}`)
			.filter((rel) => rel.endsWith(".md") && rel !== WORKFLOW),
	),
	"src/next-state.ts",
];

/** Where a plain "fix round" is one of a deep-review. */
const DEEP_REVIEW_PLACE =
	/^(skills\/(deep-review|implement)\/|src\/next-state\.ts$)/;
const WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5 };
const NUMBER = "(\\d+|one|two|three|four|five)";
/** Each wording of a count, with the number Lanes allows for it in the place `rel`. */
const placeCap = (rel) =>
	DEEP_REVIEW_PLACE.test(rel) ? CAPS.deepReview : CAPS.slice;
const WORDINGS = [
	["-round cap", () => CAPS.slice],
	[" intent rounds?", () => CAPS.intent],
	[" (?:fix|review|candidate) rounds?", placeCap],
	// Past a cap the developer allows one round at a time.
	[" more (?:(?:fix|intent|review|candidate) )?rounds?", () => 1],
	[" rounds?", placeCap, "after "],
].map(([words, cap, before = ""]) => ({
	pattern: new RegExp(`\\b${before}${NUMBER}${words}\\b`, "gi"),
	cap,
}));

/** The round counts `text` states that Lanes does not, as `<place>: <words>`. */
const wrongCaps = (rel, text) =>
	WORDINGS.flatMap(({ pattern, cap }) =>
		[...joined(text).matchAll(pattern)]
			.filter(
				([, count]) =>
					(WORDS[count.toLowerCase()] ?? Number(count)) !== cap(rel),
			)
			.map(([words]) => `${rel}: ${words}`),
	);

/** The paragraphs that send reviews out again after a blocker. */
const RERUN =
	/\b(?:re-?run|repeat)\b[^.]*\b(?:reviews?|role)\b[^.]*\bblocker|round with blockers, re-run/i;
const rerunParagraphs = (rel) =>
	read(rel)
		.split("\n")
		.filter((line) => RERUN.test(line));

describe("the round cap has one owner", () => {
	it("Lanes states the three caps", () => {
		expect(CAPS).toEqual({ slice: 2, intent: 1, deepReview: 1 });
		expect(lanes).toContain(
			`the fix-round cap (${CAPS.slice} for slice reviews, ${CAPS.deepReview} for deep-review)`,
		);
	});

	it("no other place states another number", () => {
		expect(PLACES.flatMap((rel) => wrongCaps(rel, read(rel)))).toEqual([]);
	});

	it.each([
		["skills/design/SKILL.md", "the one intent round", "the two intent rounds"],
		[
			"skills/_shared/artifact-review-dispatch.md",
			"After 2 fix rounds",
			"After 3 fix rounds",
		],
		["skills/deep-review/SKILL.md", "After 1 fix round", "After 2 fix rounds"],
		["src/next-state.ts", "allows one fix round", "allows two fix rounds"],
	])("a different number in %s is caught", (rel, now, wrong) => {
		const text = joined(read(rel));
		expect(text).toContain(now);
		expect(wrongCaps(rel, text.replace(now, wrong))).toHaveLength(1);
	});

	it.each([
		["3 review rounds", "2 review rounds"],
		["three candidate rounds", "two candidate rounds"],
		["after 3 rounds", "After 2 rounds"],
		["two more fix rounds", "one more fix round"],
		["2 more rounds", "1 more round"],
		["a 3-round cap", "a 2-round cap"],
	])("the scan catches %s and lets %s pass", (wrong, right) => {
		const place = "skills/plan/SKILL.md";
		expect(wrongCaps(place, `Stop at ${wrong}.`)).toHaveLength(1);
		expect(wrongCaps(place, `Stop at ${right}.`)).toEqual([]);
	});

	it("every place that sends reviews out again names Lanes beside it", () => {
		const found = PLACES.flatMap((rel) =>
			rerunParagraphs(rel).map((text) => ({ rel, text })),
		);
		expect(new Set(found.map(({ rel }) => rel))).toEqual(
			new Set([
				"skills/_shared/artifact-review-dispatch.md",
				"skills/design/SKILL.md",
				"skills/implement/SKILL.md",
				"skills/plan/SKILL.md",
				"skills/revise/SKILL.md",
			]),
		);
		expect(found.filter(({ text }) => !text.includes("**Lanes**"))).toEqual([]);
	});
});

describe("the places that had their own exception", () => {
	it.each(["design", "plan"])(
		"%s stops when the intent rerun still finds a blocker",
		(skill) => {
			expect(read(`skills/${skill}/SKILL.md`)).toMatch(
				/still finds a blocker, stop with the cap choices instead of starting another intent round/,
			);
		},
	);

	it("design reruns no review for an oracle edit or a zero-blocker fix alone", () => {
		const design = read("skills/design/SKILL.md");
		expect(design).not.toContain("an oracle edit reruns that review");
		expect(design).not.toContain("Rerun the affected reviews");
		expect(design).toContain(
			"If finalization changed reviewed intent beyond a **Zero-blocker round** fix, re-record the body hash and re-review before the flip; if the intent round is already spent, a blocker there is a stop with the cap choices.",
		);
	});

	it("revise resets the cap only for a reopened approach, a switch included", () => {
		const revise = read("skills/revise/SKILL.md");
		expect(revise).toContain(
			"Only reopening the approach starts a new cap. After any other revision the review still runs, but when the slice's intent round or both its rounds are already spent, a blocker in it is a stop with the cap choices, not a new round",
		);
		expect(revise).toContain(
			"the switch counts as reopening the approach, starting the new cap once, as the shared **Lanes** rules say",
		);
	});

	it("implement takes a round the developer accepted at the cap", () => {
		expect(read("skills/implement/SKILL.md")).toContain(
			"At the **Lanes** cap, a fix round the developer accepted without a further review also completes this gate; record it as an unreviewed delta with their words.",
		);
	});

	it("implement's closing step agrees with an answer of no deep-review", () => {
		const next = read("skills/implement/SKILL.md")
			.split("\n")
			.find((line) => line.startsWith("**Next step:**"));
		expect(next).toContain(
			"After a deep-review fix round for which the developer gave no yes to another deep-review, the next step is `/odin:validate <design-path> <range>` instead.",
		);
	});

	it("fixes from a pull request's comments count as a deep-review fix round", () => {
		expect(read("skills/deep-review/references/pr-triage.md")).toContain(
			"These fixes count as a deep-review fix round (**Lanes**): after the first one, the developer decides on another round and on another deep-review.",
		);
	});

	it("no guide starts a deep-review past its cap unasked", () => {
		expect(read("skills/implement/SKILL.md")).toContain(
			"After the first fix round of a blocked review, the next step runs deep-review again on the branch",
		);
		expect(read("skills/deep-review/SKILL.md")).toContain(
			"a third deep-review, even a targeted one, never starts unasked, nor one after fixes picked from a clear review.",
		);
		expect(read("skills/deep-review/references/optional-modes.md")).toContain(
			"After a second fix round, or after fixes picked from a clear review, run it only when the developer asks (`candidate-workflow.md`, **Lanes**).",
		);
	});
});
