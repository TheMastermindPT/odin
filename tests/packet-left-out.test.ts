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
const sectionFor = (text: string, forCross = false) => {
	const bytes = Buffer.byteLength(text);
	// intentSection reads nothing of the model but these.
	const model = {
		options: { forCross },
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
		expect(data.left_out).toEqual({
			decisions: [],
			sections: [],
			section_count: 0,
		});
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
			left_out: {
				decisions: ["D2"],
				sections: ["## Slices"],
				section_count: 1,
			},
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

	it("--for-cross: ids and counts only, so no part of a title or heading is sent", () => {
		const text = `${INTENT}\n- **D2**: Private title.\n\n## Slices for Private\n`;
		const { body, data } = sectionFor(text, true);
		expect(JSON.stringify([body, data])).not.toContain("Private");
		expect(body).toContain("under Decisions: D2\n");
		expect(body).toMatch(
			/- 1 section\(s\), headings not shown for --for-cross$/,
		);
		expect(data.left_out).toEqual({
			decisions: ["D2"],
			sections: null,
			section_count: 1,
		});
	});
});

describe("intentSection: which decisions the excerpt keeps", () => {
	/** The excerpt and the left-out data for a Decisions section of `lines`. */
	const decided = (...lines: string[]) => {
		const { body, data } = sectionFor(
			["## Decisions", "", ...lines, "", "## Architecture", "", "ARCH"].join(
				"\n",
			),
		);
		const excerpt = body.slice(0, body.indexOf("\n\n**Left out"));
		return { excerpt, left: data.left_out };
	};
	const FENCE = ["```md", "- **D7**: SAMPLE", "## Test Contract: fake", "```"];

	it("a fence in a cited decision stays whole, and nothing after it is lost", () => {
		const { excerpt, left } = decided(
			"- **D1**: FIRST",
			...FENCE,
			"- **D3**: THIRD",
			"- Every cart: GENERAL",
		);
		expect(excerpt).toContain(["- **D1**: FIRST", ...FENCE].join("\n"));
		for (const kept of ["GENERAL", "ARCH"]) expect(excerpt).toContain(kept);
		expect(left).toMatchObject({ decisions: ["D3"], sections: [] });
	});

	it("a fence in an uncited decision goes with it", () => {
		const { excerpt, left } = decided("- **D2**: X", ...FENCE, "- **D1**: Y");
		expect(excerpt).not.toContain("SAMPLE");
		expect(excerpt).toContain("- **D1**: Y");
		expect(excerpt).toContain("ARCH");
		expect(left).toMatchObject({ decisions: ["D2"], sections: [] });
	});

	it("what stands under an uncited heading goes with it, a cited decision there stays", () => {
		const { excerpt, left } = decided(
			"### D2: Other",
			"- OTHER-BULLET",
			"#### Why",
			"- OTHER-WHY",
			"- **D1**: CITED-BULLET",
			"### General",
			"- GENERAL-BULLET",
			"### D1: Cited",
			"- CITED-HEADING-BULLET",
		);
		expect(excerpt).not.toContain("OTHER");
		expect(excerpt).not.toContain("Why");
		for (const kept of [
			"CITED-BULLET",
			"GENERAL-BULLET",
			"CITED-HEADING-BULLET",
			"(1 decision(s) this slice does not cite left out)",
		])
			expect(excerpt).toContain(kept);
		expect(left?.decisions).toEqual(["D2"]);
	});

	it("a decision and the options it rejected are named once", () => {
		const text = `${INTENT}
### D2: Shared carts wait

Why.

- **D2.R1**, a lock file: rejected.
- **D2.R2**, a queue: rejected.
`;
		const { body, data } = sectionFor(text);
		expect(data.left_out?.decisions).toEqual(["D2"]);
		expect(body).toMatch(/- 1 decision\(s\).*: D2 Shared carts wait$/m);
		expect(body).toContain("(1 decision(s) this slice does not cite left out)");
		expect(body).not.toContain("a lock file");
	});

	it("a bullet with no id after an uncited bullet is a decision of its own", () => {
		const { excerpt } = decided("- **D2**: OTHER", "- GENERAL-BULLET");
		expect(excerpt).toContain("GENERAL-BULLET");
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
		["- [D2] Shared carts", "D2", "Shared carts"],
		["- **D2:** Shared carts", "D2", "Shared carts"],
		["- **D2**: Keep v1.2 files. Why.", "D2", "Keep v1.2 files"],
		[
			"- **D2**: Use a cache, e.g. an LRU. Why",
			"D2",
			"Use a cache, e.g. an LRU",
		],
		["- **D2**: Read `src/**/*.md` only. Why", "D2", "Read src/**/*.md only"],
		["- **D2: Read `src/**/*.md` only.** Why", "D2", "Read src/**/*.md only"],
		["- **D2**: Keep *all* carts", "D2", "Keep all carts"],
		// Not clearly a title: the id alone.
		["- **D2**:", "D2", ""],
		["- **D1–D4**: Shared", "D1", ""],
		["- **D1 – D4**: Shared", "D1", ""],
		["- D1 to D4: Shared", "D1", ""],
		["- **D2, D3**: Shared", "D2", ""],
		["- **D2** and **D3**: Shared", "D2", ""],
		["- **D2** (was D1): Carts wait", "D2", ""],
		["- **D2**: Read src/**/*.md only", "D2", ""],
		["- **D2**: An `open span", "D2", ""],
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

	it("a Developer Context heading, in any case, is to be read last", () => {
		const headings = ["## Developer Context", "## DEVELOPER context (old)"];
		const note = leftOutNote("i.md", { decisions: [], headings });
		expect(note).toContain(
			"## Developer Context (only after your own view); ## DEVELOPER context (old) (only after your own view)",
		);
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
