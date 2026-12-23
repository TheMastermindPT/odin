// tests/review-report.test.mjs: the strict reader of a reviewer's report
// (skills/_shared/review-report.mjs). Whatever it cannot read whole is `unreadable`,
// never 0 blockers, and a report proves its read by the packet's line count and last line.

import { describe, expect, it } from "vitest";
import {
	packetFacts,
	reportedPacket,
	reportProof,
	reviewReport,
} from "../skills/_shared/review-report.mjs";
import {
	CODE,
	COVERAGE,
	HEADER,
	outcome,
	pairReport,
	row,
	VERIFIER,
	verifierReport,
} from "./helpers/review-fixtures.mjs";

const COMMIT = "a".repeat(40);
const LAST = '- 2026-11-20: the developer said "keep `x|y`".';
const PACKET = `# Review packet\n\nbody\n\n${LAST}\n`;
const facts = packetFacts(PACKET);
const packet = {
	sha: facts.packet_sha256,
	lines: facts.lines,
	last: LAST,
	commit: COMMIT,
};
const CLEAN = {
	inspection: "completed",
	blockers: 0,
	concerns: 0,
	suggestions: 0,
	needs_run: 0,
};

describe("a pair reviewer's table", () => {
	it("a header with no rows is 0 of each; rows are counted by severity", () => {
		expect(reviewReport(CODE, pairReport(packet))).toEqual(CLEAN);
		const rows = ["blocker", "`concern`", "**concern**", "suggestion"].map(
			(s) => row(s),
		);
		expect(reviewReport(COVERAGE, pairReport(packet, { rows }))).toEqual({
			...CLEAN,
			blockers: 1,
			concerns: 2,
			suggestions: 1,
		});
	});

	it("the marker alone stands for the table, prose around it does not", () => {
		const marked = `${outcome(packet)}\nneeds-run: none\n\n_No findings._\n`;
		expect(reviewReport(CODE, marked)).toEqual(CLEAN);
		for (const said of ["No findings of note, but B2 is wrong.", "All good."])
			expect(
				reviewReport(CODE, `${outcome(packet)}\n${said}\n`).inspection,
			).toBe("unreadable");
	});

	it.each([
		["no table", outcome(packet)],
		[
			"a header with no line under it",
			pairReport(packet, { table: HEADER.split("\n")[0] }),
		],
		["an unknown severity", pairReport(packet, { rows: [row("critical")] })],
		["a short row", pairReport(packet, { rows: ["| s1 | a:1 | concern |"] })],
		["text after the table", `${pairReport(packet)}\nOne more: B2 is wrong.\n`],
		["two tables", `${pairReport(packet)}\n${HEADER}\n`],
		["no outcome", pairReport(packet).replace(/^- \*\*Inspection.*$/m, "")],
	])("%s is unreadable", (_, text) => {
		expect(reviewReport(CODE, text).inspection).toBe("unreadable");
	});

	it("a blocker in a table that cannot be read whole is still counted", () => {
		const rows = [row("blocker"), row("critical")];
		expect(reviewReport(CODE, pairReport(packet, { rows }))).toMatchObject({
			inspection: "unreadable",
			blockers: 1,
		});
	});

	it("a raw pipe in the finding does not hide the severity", () => {
		const rows = [row("concern", "`a || b` is read as a")];
		expect(reviewReport(CODE, pairReport(packet, { rows }))).toEqual({
			...CLEAN,
			concerns: 1,
		});
	});

	it.each(["incomplete", "unavailable", "broken"])(
		"an inspection that is %s stays so with an empty table",
		(inspection) => {
			const text = pairReport(packet, { inspection: `${inspection}: a log` });
			expect(reviewReport(CODE, text)).toMatchObject({ inspection });
			// Said once anywhere, it holds over a `completed` beside it.
			const both = `Inspection: completed.\n${text}`;
			expect(reviewReport(CODE, both)).toMatchObject({ inspection });
		},
	);
});

describe("needs-run", () => {
	it.each([
		["- `needs-run:` none", 0],
		["**needs-run:** None.", 0],
		["## needs-run\n\nnone", 0],
		["needs-run: none new, the e2e run stays owed", 1],
		["- needs-run: the e2e suite (row 1)\n- needs-run: the build", 2],
		["## 4. `needs-run:` lines\n\n- the e2e suite\n- the build", 2],
	])("%j is %i", (lines, count) => {
		const text = `${outcome(packet)}\n${lines}\n\npolish: none\n\n${HEADER}\n`;
		expect(reviewReport(CODE, text).needs_run).toBe(count);
	});
});

describe("the slice-verifier's three rows", () => {
	it("OK and WARNING rows are no blocker", () => {
		expect(reviewReport(VERIFIER, verifierReport(packet))).toEqual(CLEAN);
		const warned = { cross: "WARNING: V1 x - y - a:1; V2 z - y - b:2" };
		expect(reviewReport(VERIFIER, verifierReport(packet, warned))).toEqual({
			...CLEAN,
			concerns: 2,
		});
	});

	it("each violation is a blocker, also behind an OK or a warning", () => {
		const text = verifierReport(packet, {
			decisions: "VIOLATION: V1 a - b - c:1; V2 a - b - c:2 | WARNING: V3 d",
			cross: "OK; VIOLATION: V4 e",
		});
		expect(reviewReport(VERIFIER, text)).toMatchObject({
			inspection: "completed",
			blockers: 3,
			concerns: 1,
		});
	});

	it.each(["INCOMPLETE", "UNAVAILABLE", "BROKEN"])(
		"a row that is %s is what the inspection is",
		(word) => {
			const text = verifierReport(packet, { research: `${word}: no log` });
			expect(reviewReport(VERIFIER, text).inspection).toBe(word.toLowerCase());
		},
	);

	it.each([
		["a missing row", verifierReport(packet).replace("- Research: OK\n", "")],
		[
			"a row that says nothing known",
			verifierReport(packet, { cross: "fine" }),
		],
		["an OK with a but", verifierReport(packet, { cross: "OK, but B2 fails" })],
		["text after the rows", `${verifierReport(packet)}\nB2 is wrong.\n`],
		["a pair table instead", pairReport(packet)],
	])("%s is unreadable", (_, text) => {
		expect(reviewReport(VERIFIER, text).inspection).toBe("unreadable");
	});
});

describe("what a report says of its packet", () => {
	const proof = (text, fields = {}) =>
		reportProof(text, { ...facts, ...fields });

	it("the hash beside its name, one only", () => {
		expect(reportedPacket(pairReport(packet))).toBe(packet.sha);
		expect(reportedPacket("no hash here")).toBeNull();
		expect(reportedPacket(`see ${packet.sha}`)).toBeNull();
		const two = `${pairReport(packet)}\npacket_sha256: ${"b".repeat(64)}`;
		expect(reportedPacket(two)).toBeNull();
	});

	it("the line count and the last line, however it is quoted, prove a full read", () => {
		expect(proof(pairReport(packet))).toEqual({
			mode: "candidate",
			candidate: COMMIT,
			read: "full",
		});
		const requoted = { ...packet, last: `\`${LAST.replaceAll('"', '\\"')}\`` };
		expect(proof(pairReport(requoted)).read).toBe("full");
	});

	it.each([
		["another line count", { lines: 99 }, "no-line-count"],
		["another last line", { last: "- 2026-11-20: agreed." }, "no-last-line"],
		["a cut last line", { last: `${LAST.slice(0, 20)}...` }, "no-last-line"],
	])("%s does not", (_, wrong, read) => {
		expect(proof(pairReport({ ...packet, ...wrong })).read).toBe(read);
	});

	it("the mode and the candidate are what the report says, or null", () => {
		const other = pairReport(
			{ ...packet, commit: "b".repeat(7) },
			{ mode: "intent" },
		);
		expect(proof(other)).toMatchObject({
			mode: "intent",
			candidate: "b".repeat(7),
		});
		expect(proof("nothing")).toEqual({
			mode: null,
			candidate: null,
			read: "no-line-count",
		});
	});
});
