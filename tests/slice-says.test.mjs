// tests/slice-says.test.mjs: the words of a slice file that a question of the morning begins
// with (src/slice-says.ts): its two lines for the developer, else what its contract says
// first, and nothing that is made up.

import { describe, expect, it } from "vitest";
import { sliceSays } from "../src/slice-says.ts";

const CONTRACT =
	"### Test Contract: s1-v1\n\n- **B1: adds** the numbers of a list\n  - Example: 1 -> 1.\n";

describe("sliceSays", () => {
	it.each([
		["plain", "Does: You see the sum\nTry it: open the list, press Sum\n"],
		[
			"in a list, bold",
			"- **Does:** You see the sum.\n- **Try it:** open the list, press Sum.\n",
		],
	])("gives the two lines of the file, %s", (_, lines) => {
		expect(sliceSays("s1", `# Slice\n\n${lines}\n${CONTRACT}`)).toBe(
			"s1 does this: You see the sum. To try it: open the list, press Sum.",
		);
	});

	it("without them gives the first behavior, and says that the way to try it is missing", () => {
		const file = "- B1: adds two numbers\n- B2: subtracts\n";
		expect(sliceSays("s1", file)).toBe(
			"s1 does this: adds two numbers. Its file does not say how to try it.",
		);
		expect(sliceSays("s1", "# Slice\n")).toBe(
			"s1: its file does not say in one line what it does. Its file does not say how to try it.",
		);
	});

	it("cuts a text that is long", () => {
		const says = sliceSays("s1", `Does: ${"word ".repeat(200)}\nTry it: look`);
		expect(says.length).toBeLessThan(300);
		expect(says).toMatch(/word… To try it: look\.$/);
	});
});
