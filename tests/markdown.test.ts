// markdown.test.ts — src/markdown.ts reads code fences with fences.mjs, so a heading inside
// a `~~~` fence is content, as inside a backtick one (contract C3).

import { describe, expect, it } from "vitest";
import {
	demoteHeadings,
	headingTitles,
	sectionsOf,
	unfencedLines,
} from "../src/markdown.ts";

const TEXT = [
	"## Real",
	"~~~md",
	"## Inside tilde",
	"```",
	"~~~",
	"## After",
].join("\n");

describe("markdown sections and tilde fences", () => {
	it("a heading inside a ~~~ fence is content, not a section", () => {
		expect(headingTitles(TEXT)).toEqual(["Real", "After"]);
		expect(sectionsOf(TEXT).map((s) => s.title)).toEqual(["", "Real", "After"]);
		expect(unfencedLines(TEXT)).toEqual(["## Real", "## After"]);
	});

	it("a heading inside a ~~~ fence is not demoted", () => {
		expect(demoteHeadings(TEXT)).toBe(
			[
				"#### Real",
				"~~~md",
				"## Inside tilde",
				"```",
				"~~~",
				"#### After",
			].join("\n"),
		);
	});
});
