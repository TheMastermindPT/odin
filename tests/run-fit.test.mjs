// tests/run-fit.test.mjs: how a question of `odin run` is made to fit in the dialog
// (src/run-fit.ts). The rules behind every case: the one limit is that of question-size.ts;
// what a yes covers is never cut; and whatever else is, but what the slice does, the question
// says so and where the whole is. Whole questions of a night are in odin-run-night-long.

import { describe, expect, it } from "vitest";
import { QUESTION_MAX } from "../src/question-size.ts";
import { cutBetween, fitted } from "../src/run-fit.ts";

const FILE = "/r/.odin/artifacts/features/shop/slices/02-orders.md";
const LEAD = "s2 does this: it adds. To try it: open the page.";
const HAND =
	"No session of odin run is known to have made these commits on trial/a-s2, so they may be yours: abc1234 my fix. To drop the trial keeps them.";
const ask = (words) => {
	const text = fitted({
		...{ lead: LEAD, text: "shop s2: do you approve this contract?" },
		...{ scope: { contracts: { [FILE]: "text" } }, notes: [] },
		...words,
	});
	expect(text.length).toBeLessThanOrEqual(QUESTION_MAX);
	return text;
};
const promises = (count) =>
	Array.from(
		{ length: count },
		(_, i) => `- B${i + 1}: ${"the order is kept ".repeat(6).trim()}`,
	);
const listed = (count) =>
	[
		"shop s2: do you approve this contract?",
		"It promises:",
		...promises(count),
	].join("\n");

describe("a question after a night", () => {
	it("that fits has every part on its place, word for word", () => {
		expect(ask({ text: listed(1), notes: ["One.", "Two."] })).toBe(
			`${LEAD}\n${listed(1)}\nA yes covers .odin/artifacts/features/shop/slices/02-orders.md. One. Two.`,
		);
	});

	it("gives up what the slice does before anything else", () => {
		const text = ask({
			lead: "word ".repeat(200),
			text: listed(8),
			notes: [HAND],
		});
		expect(text).toContain(listed(8));
		expect(text).toContain(HAND);
		expect(text).not.toContain("shortened");
		expect(text).toMatch(
			/^(?:word )+word\.\.\. \(the rest is in its slice file\)\nshop s2: /,
		);
	});

	it("says where it stands what the slice does, when nothing of it fits", () => {
		const text = ask({
			text: listed(11),
			notes: [HAND],
			lead: "word ".repeat(99),
		});
		expect(text).toContain(listed(11));
		expect(text).toMatch(/^What it does is in its slice file\.\nshop s2: /);
	});

	it("keeps what may be the developer's own and every promise, and drops tails of notes", () => {
		const choice = `Finding #1 taken in the night: ${"a long story ".repeat(70)}`;
		const text = ask({ text: listed(6), notes: [choice, HAND] });
		expect(text).toContain(listed(6));
		expect(text).toContain("so they may be yours: abc1234 my fix.");
		expect(text).toContain("The notes are shortened: odin next");
	});

	it("says how many promises it does not show, and to read the file", () => {
		const text = ask({ text: listed(40), notes: [HAND] });
		const shown = promises(40).filter((line) => text.includes(line)).length;
		expect(shown).toBeGreaterThan(3);
		expect(text).toContain(
			`\n- and ${40 - shown} more that are not shown here: read the files below before you answer\nA yes covers .odin/`,
		);
	});

	it("says that the words on a result are cut, and where they are whole", () => {
		const missing = "src/a-long-name.mjs, ".repeat(90);
		const text = ask({
			text: `shop s2: do you accept the result? Its proofs are complete. But no reviewer read what changed since: ${missing}`,
			scope: {},
		});
		expect(text).toContain("But no reviewer read what changed since");
		expect(text).toMatch(/\(cut: odin next in that worktree says the rest\)$/);
	});
});

it("one whose files do not fit is a stop with the command that comes next", () => {
	const contracts = Object.fromEntries(
		Array.from({ length: 40 }, (_, i) => [
			FILE.replace("orders", `${i}-${"orders-".repeat(10)}`),
			"text",
		]),
	);
	expect(() => ask({ text: listed(3), scope: { contracts } })).toThrow(
		expect.objectContaining({
			name: "Stopped",
			message: expect.stringContaining("do not fit in one question"),
			next: expect.stringMatching(/^odin approve check .*; odin approve check/),
		}),
	);
});

it("what changed since a choice was turned round is cut in the middle, and says so", () => {
	const where = "git log shows the rest";
	const text = cutBetween({
		...{ before: "Changed: ", middle: "a file, ".repeat(400) },
		...{ after: ". Is that it?", where },
	});
	expect(text.length).toBeLessThanOrEqual(QUESTION_MAX);
	expect(text).toMatch(/^Changed: a file.* \(cut: .*\)\. Is that it\?$/);
	const short = { before: "a ", middle: "b", after: " c", where };
	expect(cutBetween(short)).toBe("a b c");
});
