// tests/review-report.test.mjs: a reviewer's report is what its one fixed line says
// (skills/_shared/review-report.mjs). A finding or a check in its own shape can contradict
// that line, prose never does. The packet's line count and last line prove that it was read whole.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	openLines,
	packetFacts,
	readProof,
	reviewReport,
} from "../skills/_shared/review-report.mjs";
import {
	CODE,
	HEADER,
	packetIn,
	ROLES,
	reportOf,
	resultLine,
	row,
	VERIFIER,
} from "./helpers/review-fixtures.mjs";

const COMMIT = "a".repeat(40);
const LAST = '- 2026-11-20: the developer said "keep `x|y`".';
const TEXT = `# Review packet\n\nbody\n\n${LAST}\n`;
const facts = packetFacts(TEXT);
const packet = packetIn(TEXT, facts.packet_sha256, COMMIT);
const CLEAN = {
	mode: "candidate",
	candidate: COMMIT,
	packet_sha256: packet.sha,
	inspection: "complete",
	blockers: 0,
	concerns: 0,
	suggestions: 0,
	needs_run: 0,
	open_choices: 0,
	small_choices: 0,
	lines: packet.lines,
	last: LAST,
	result: "read",
	doubt: null,
};

describe("the result line", () => {
	it.each(ROLES)("is what a report of %s came to", (role) => {
		const own = reportOf(role, packet, { smallChoices: 0 });
		expect(reviewReport(own)).toEqual(CLEAN);
		const counts = { blockers: 2, concerns: 1, suggestions: 3, needsRun: 4 };
		expect(reviewReport(reportOf(role, packet, counts))).toMatchObject({
			result: "read",
			blockers: 2,
			concerns: 1,
			suggestions: 3,
			needs_run: 4,
		});
	});

	it.each(ROLES)(
		"the form agents/%s.md shows is the one that is read",
		(role) => {
			const agent = readFileSync(
				new URL(`../agents/${role}.md`, import.meta.url),
				"utf-8",
			);
			const shown = /^odin-review: .*$/m.exec(agent)?.[0] ?? "";
			const filled = shown
				.replace("<commit>", COMMIT)
				.replace("<sha256>", packet.sha)
				.replace("<n>", String(packet.lines))
				.replace("<last line>", LAST);
			expect(reviewReport(filled)).toEqual({ ...CLEAN, concerns: 1 });
			expect(agent).toContain("## The result line");
			expect(agent).toMatch(
				/An optional (?:test or )?run is a (?:`suggestion`|suggestion)/,
			);
		},
	);

	it("a line that does not say how many choices are open is read, and tells no number", () => {
		const of = (openChoices, smallChoices = 0) =>
			reviewReport(resultLine(packet, { openChoices, smallChoices }));
		expect(of(null)).toEqual({ ...CLEAN, open_choices: null });
		expect(of(0, null)).toEqual({ ...CLEAN, small_choices: null });
		expect(of(2, 3)).toEqual({ ...CLEAN, open_choices: 2, small_choices: 3 });
		expect(of("some")).toMatchObject({ result: "no-result-line" });
	});

	it("never counts fewer open choices than the report names", () => {
		const prose = [
			"- open-choice (counted): cents or units - both - recommended: cents",
			"1. **`open-choice (small)`**: which of two ties is first - a, b",
			"open-choice (small): none",
			"No line is an open-choice (small): this one.",
		].join("\n");
		const report = reportOf(CODE, packet, { prose });
		expect(reviewReport(report)).toEqual({
			...CLEAN,
			open_choices: 1,
			small_choices: 1,
		});
		expect(openLines(report)).toEqual([
			{ kind: "counted", said: "cents or units - both - recommended: cents" },
			{ kind: "small", said: "which of two ties is first - a, b" },
		]);
	});

	it("may stand in backticks or a fence", () => {
		const line = resultLine(packet, { smallChoices: 0 });
		for (const shown of [`\`${line}\``, `\`\`\`text\n${line}\n\`\`\``])
			expect(reviewReport(`Mode: candidate.\n\n${shown}\n`)).toEqual(CLEAN);
	});

	it("an intent review of an inline packet names no commit and no packet", () => {
		const none = { sha: "none", lines: 0, last: "", commit: "none" };
		expect(reviewReport(resultLine(none, { mode: "intent" }))).toMatchObject({
			result: "read",
			mode: "intent",
			candidate: null,
			packet_sha256: null,
		});
	});

	const line = resultLine(packet);
	it.each([
		["none", ""],
		["two", `${line}\n${line}`],
		["one quoted before it", `As asked, \`odin-review: ...\`.\n${line}`],
		["text after it", `${line}\nOne more thing.`],
		["an unknown word", line.replace("=complete", "=mostly")],
		["a count that is no number", line.replace("blockers=0", "blockers=few")],
		["a field left out", line.replace(" needs-run=0", "")],
		["a short commit", line.replace(COMMIT, COMMIT.slice(0, 7))],
	])("%s is no-result-line", (_, end) => {
		expect(reviewReport(`Mode: candidate.\n\n${end}\n`)).toMatchObject({
			result: "no-result-line",
			packet_sha256: null,
			blockers: 0,
		});
	});
});

describe("a finding or a check in its own shape that the line does not count", () => {
	it.each([
		["blocker", row("blocker")],
		["blocker", row("**`blocker`**")],
		["blocker", `| a \\| b | src/a.mjs:4 | Blocker | code-quality | x | y |`],
		["blocker", "1. **V1** (Decisions, violation): drops the last item"],
		["blocker", "### V2 (`Cross-slice`, `violation`): the join breaks"],
		["blocker", "- Decisions: VIOLATION: V1 a - b - c:1"],
		["blocker", "- Cross-slice: WARNING: V1 a - b; VIOLATION: V2 d - e"],
		["needs-run", "needs-run: the e2e suite, which confirms row 1"],
		["needs-run", "- **`needs-run:`** `node a.mjs` settles H3"],
	])("%s: %s", (doubt, prose) => {
		const text = reportOf(CODE, packet, { prose });
		expect(reviewReport(text)).toMatchObject({ result: "contradicts", doubt });
	});

	it.each([
		"No blockers or concerns. No blocker findings. No write-set violations.",
		"Did not read Developer Context before forming hypotheses.",
		"On empty input, `load()` did not read the header.",
		"Unchanged sibling files were not reviewed. Result: failed is handled.",
		"The CSP violation handler is right: a blocker is stored as `blocker`.",
		"needs-run lines: none. No needs-run lines. H3 needs a run.",
		"needs-run: none. Nothing depends on one.\n- `needs-run:` 0",
		"4. **`needs-run:` lines**\n\nneeds-run: none",
		"- Decisions: WARNING: V1 the write-set violation is told late - c:1",
		"1. **V1** (Decisions, warning): a violation is told late",
		"- Decisions: OK. No violation: V1 of the last round is fixed",
		"Prior V1 (Decisions, violation): fixed",
		row("concern", "a blocker | blocker | is lost"),
		HEADER.replace("| plan-loc", "| source | plan-loc") +
			`\n| code ${row("blocker")} fixed |`,
		HEADER,
	])(
		"prose, a warning and the table of an older round are none: %s",
		(prose) => {
			expect(
				reviewReport(reportOf(VERIFIER, packet, { prose })).doubt,
			).toBeNull();
		},
	);

	it("what the line admits is no contradiction", () => {
		const prose = `needs-run: y\n\n${row("blocker")}`;
		const line = { blockers: 1, needsRun: 1 };
		expect(
			reviewReport(reportOf(CODE, packet, { prose, ...line })),
		).toMatchObject({ result: "read", doubt: null });
	});

	it("a report with no line still tells of its blocker", () => {
		expect(reviewReport(row("blocker"))).toMatchObject({
			result: "no-result-line",
			doubt: "blocker",
		});
	});

	it.each(ROLES)("agents/%s.md shows a finding as it is read", (role) => {
		const agent = readFileSync(
			new URL(`../agents/${role}.md`, import.meta.url),
			"utf-8",
		);
		const shown =
			role === VERIFIER
				? /`(V<n> \(<category>, violation\): )/
						.exec(agent)?.[1]
						.replace("<n>", "1")
						.replace("<category>", "Decisions")
				: /^\| .* \| blocker \| .*$/m.exec(agent)?.[0];
		expect(shown).toBeDefined();
		expect(reviewReport(shown).doubt).toBe("blocker");
		expect(agent).toContain("one line each, starting `needs-run:`");
		expect(agent).toContain("A finding told only in prose is not seen");
	});
});

describe("the proof of a full read", () => {
	const proof = (told, of = facts) =>
		readProof(reviewReport(reportOf(CODE, { ...packet, ...told })), of);

	it("is the line count and the last line, in any quoting", () => {
		expect(proof({})).toBe("full");
		expect(proof({ last: `\`${LAST.replaceAll('"', '\\"')}\`` })).toBe("full");
	});

	it.each([
		["another line count", { lines: 99 }, "no-line-count"],
		["no line count", { lines: 0, last: "" }, "no-line-count"],
		["another last line", { last: "- 2026-11-20: agreed." }, "no-last-line"],
		["a cut last line", { last: `${LAST.slice(0, 20)}...` }, "no-last-line"],
		["no last line", { last: "" }, "no-last-line"],
	])("%s is none", (_, told, read) => {
		expect(proof(told)).toBe(read);
	});

	it("a packet that ends on a fence is known by its last words", () => {
		const fenced = packetFacts("# P\n\nthe last words\n```\n");
		const told = { lines: fenced.lines };
		expect(proof({ ...told, last: "```" }, fenced)).toBe("no-last-line");
		expect(proof({ ...told, last: "the last words" }, fenced)).toBe("full");
	});

	it("a packet with no letter at all is never proven read", () => {
		const empty = packetFacts("```\n");
		expect(proof({ lines: 1, last: "```" }, empty)).toBe("no-last-line");
	});
});
