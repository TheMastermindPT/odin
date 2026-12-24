// tests/review-report.test.mjs: a reviewer's report is what its one fixed line says
// (skills/_shared/review-report.mjs). The rest of it can only bring doubt: it never makes a
// report clean. The packet's line count and last line prove that it was read whole.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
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
	lines: packet.lines,
	last: LAST,
	result: "read",
	doubt: null,
};

describe("the result line", () => {
	it.each(ROLES)("is what a report of %s came to", (role) => {
		expect(reviewReport(reportOf(role, packet))).toEqual(CLEAN);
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

	it("may stand in backticks or a fence", () => {
		const line = resultLine(packet);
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

describe("a text that says more than its line is a doubt", () => {
	it.each([
		["blocker", "- Decisions: WARNING: V1 a - b - c:1; VIOLATION V2 d - e"],
		["blocker", "- Decisions: WARNING: V1 a - b - c:1; violation: V2 d - e"],
		["blocker", "1. **V1** (Decisions, violation): drops the last item"],
		["blocker", "- **blocker**: src/a.mjs:4 loses data"],
		["blocker", `| id | severity |\n| --- | --- |\n| B1 | blocker |`],
		["blocker", row("`blocker`")],
		["blocker", "No blocker in the first file. A blocker in the second one."],
		[
			"blocker",
			"- **Blocker:** no lock is held around the write, data is lost",
		],
		[
			"blocker",
			"| id | severity | finding |\n| B1 | blocker | No test covers it |",
		],
		["blocker", "- H1: confirmed. The change does not remove the blocker"],
		["blocker", "Prior findings: 0 of 2 blockers are fixed"],
		["blocker", "0 blockers fixed, no blockers were removed"],
		["blocker", "No blockers reported before are fixed"],
		["blocker", "Blockers: none, but the write loses data"],
		["blocker", "Blockers:\nnone of the writes is locked"],
		["blocker", "It is not a blocker"],
		["failed", "Result: `failed`"],
		["failed", "Result is **failed**: src/a.mjs:4 loses data"],
		["failed", "The result was failed"],
		["partial", "I did not read sections 5 to 8."],
		["partial", "I could not fully inspect the tests"],
		["partial", "Inspection: `completed` for a.mjs only; b was not inspected"],
		["partial", "**Packet read only in part (sections 1 to 3):** 12 lines"],
		["partial", "- Inspection: incomplete, a log is missing"],
		["partial", "The packet was unavailable after line 40"],
		["needs-run", "- H3: open, needs-run: the e2e suite settles it"],
		["needs-run", "Needs run: the e2e suite"],
		["needs-run", "## needs-run\n\n- the e2e suite"],
	])("%s: %s", (doubt, prose) => {
		const text = reportOf(CODE, packet, { prose });
		expect(reviewReport(text)).toMatchObject({ result: "contradicts", doubt });
	});

	it.each([
		"No blocker and no concern. (0 blockers, 2 concerns) No violations.",
		"No blockers found. 0 violations reported, no blocker found",
		"**Blockers:** none.\nViolations: 0\n| blockers: 0 | concerns: 1 |",
		"Nothing here is non-blocking.",
		"needs-run: none. `needs-run:` 0. **needs-run:** None",
		"A partial index and an incomplete list are both handled in `src/a.mjs`.",
		"## needs-run\n\nnone",
		HEADER,
	])("a denial or a word about the code is none: %s", (prose) => {
		expect(
			reviewReport(reportOf(VERIFIER, packet, { prose })).doubt,
		).toBeNull();
	});

	it("what the line admits is no contradiction", () => {
		const prose =
			"Result: failed\n- **blocker**: x\nInspection: incomplete\nneeds-run: y";
		const line = { blockers: 1, inspection: "incomplete", needsRun: 1 };
		expect(
			reviewReport(reportOf(CODE, packet, { prose, ...line })),
		).toMatchObject({ result: "read", doubt: null });
	});

	it("a report with no line still tells of its blocker", () => {
		expect(reviewReport("- **blocker**: src/a.mjs:4")).toMatchObject({
			result: "no-result-line",
			doubt: "blocker",
		});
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
