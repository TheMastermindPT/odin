// packet-left-out.test.ts: the note after a packet's intent excerpt that says what the
// excerpt leaves out (src/packet-left-out.ts): the decisions the slice does not cite, by
// id and short title, and the headings of the dropped sections, each list bounded with
// a count for the rest.

import { describe, expect, it } from "vitest";
import {
	type LeftOutDecision,
	leftOutNote,
	titleOf,
} from "../src/packet-left-out.ts";
import type { PacketModel } from "../src/packet-model.ts";
import { intentSection } from "../src/packet-sections.ts";

const PATH = ".odin/artifacts/features/alpha/intent.md";
const INTENT = `---
status: ready
---

# Alpha

## Intent

Carts reject an item at capacity.

## Decisions

- **D1**: checked before insert.
`;
const DROPPED =
	"\n- **D2**: Shared carts wait. Why.\n\n## Slices\n\n- s2: other\n";

/** Section 3 for an intent.md of `text` and a slice that cites D1. */
const sectionFor = (text: string) => {
	const bytes = Buffer.byteLength(text);
	// intentSection reads nothing of the model but these files.
	const model = {
		located: {
			feature: "alpha",
			intent: { rel: PATH, text, bytes },
			slice: { text: "Follows D1.\n" },
		},
	} as unknown as PacketModel;
	return intentSection(model, []);
};

describe("intentSection: what the note is built from", () => {
	it("says nothing was left out only when the whole body is there", () => {
		const { body, data } = sectionFor(INTENT);
		expect(body).toMatch(/nothing but the frontmatter of `[^`]+intent\.md`\.$/);
		expect(data.left_out).toEqual({ decisions: [], sections: [] });
		expect(sectionFor(INTENT + DROPPED).body).not.toContain("nothing but");
	});

	it("the note comes after the excerpt, which is as it was, and is not in excerpt_bytes", () => {
		const { body, data } = sectionFor(INTENT + DROPPED);
		const excerpt = body.slice(0, body.indexOf("\n\n**Left out"));
		const paragraphs = [
			"### Alpha",
			"#### Intent",
			"Carts reject an item at capacity.",
			"#### Decisions",
			"- **D1**: checked before insert.",
			"\n(1 decision(s) this slice does not cite left out)",
		];
		expect(excerpt).toBe(paragraphs.join("\n\n"));
		expect(data).toEqual({
			bytes: Buffer.byteLength(INTENT + DROPPED),
			excerpt_bytes: Buffer.byteLength(excerpt),
			left_out: { decisions: ["D2"], sections: ["## Slices"] },
		});
	});

	it("an excerpt with nothing in it still names what was dropped", () => {
		const { body, status } = sectionFor("## Slices\n\n- s2: other\n");
		expect(status).toBe("not-available");
		expect(body).toContain("- 1 section(s): ## Slices");
	});

	it("a heading inside a code fence is no dropped section", () => {
		const fence = "\n## Example\n\n```md\n### Test Contract: s9\n```\n";
		const { data } = sectionFor(INTENT + fence + DROPPED);
		expect(data.left_out?.sections).toEqual(["## Slices"]);
	});
});

const decisions = (count: number, title = "short"): LeftOutDecision[] =>
	Array.from({ length: count }, (_, i) => ({ id: `D${i + 1}`, title }));

describe("titleOf: a decision's short title", () => {
	it.each([
		["- **D2**: Shared carts wait. The long why.", "D2", "Shared carts wait"],
		["- **D2: Shared carts wait.** The long why.", "D2", "Shared carts wait"],
		["- **D2** — **Shared carts wait**: the why", "D2", "Shared carts wait"],
		["### D2: Shared carts wait", "D2", "Shared carts wait"],
		["1. D2 - Shared carts wait", "D2", "Shared carts wait"],
		["- `D2` Use `src/cart.ts` only", "D2", "Use src/cart.ts only"],
		["- [D2] (2026) Shared carts", "D2", "(2026) Shared carts"],
		["- **D2**: Keep v1.2 files. Why.", "D2", "Keep v1.2 files"],
		["- **D2**:", "D2", ""],
	])("%s", (line, id, title) => {
		expect(titleOf(line, id)).toBe(title);
	});

	it("a long one is cut at a word, with an ellipsis", () => {
		const title = titleOf(`- **D2**: ${"word ".repeat(40)}`, "D2");
		expect(title.length).toBeLessThanOrEqual(61);
		expect(title).toMatch(/word…$/);
	});
});

describe("leftOutNote", () => {
	it("names the file, each decision and each heading", () => {
		const note = leftOutNote("features/alpha/intent.md", {
			decisions: [
				{ id: "D2", title: "Shared carts wait" },
				{ id: "D4", title: "" },
			],
			headings: ["## Slices", "## Deferred Work"],
		});
		expect(note).toBe(
			[
				"**Left out of this excerpt** (read it in `features/alpha/intent.md`, under the heading named):",
				"",
				"- 2 decision(s) this slice does not cite, under Decisions: D2 Shared carts wait; D4",
				"- 2 section(s): ## Slices; ## Deferred Work",
			].join("\n"),
		);
	});

	it("one kind alone gives one line", () => {
		const note = leftOutNote("i.md", {
			decisions: [],
			headings: ["## Slices"],
		});
		expect(note).toContain("- 1 section(s): ## Slices");
		expect(note).not.toContain("decision");
	});

	it("nothing left out is said only when both lists are empty", () => {
		expect(leftOutNote("i.md", { decisions: [], headings: [] })).toBe(
			"**Left out of this excerpt:** nothing but the frontmatter of `i.md`.",
		);
	});

	it("long lists are bounded, and the rest is counted", () => {
		const note = leftOutNote("i.md", {
			decisions: decisions(100, "t".repeat(60)),
			headings: Array.from(
				{ length: 50 },
				(_, i) => `## H${i} ${"h".repeat(300)}`,
			),
		});
		expect(note).toContain("- 100 decision(s)");
		expect(note).toContain("; and 80 more");
		expect(note).toContain("- 50 section(s)");
		expect(note).toContain("; and 38 more");
		expect(Buffer.byteLength(note)).toBeLessThan(3 * 1024);
	});

	it("a list just at its bound has no count of more", () => {
		const note = leftOutNote("i.md", {
			decisions: decisions(20),
			headings: [],
		});
		expect(note).toContain("D20 short");
		expect(note).not.toContain("more");
	});
});
