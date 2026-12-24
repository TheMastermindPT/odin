// situation-sweep.test.mjs — wording pins for the intent-mode situation sweep in
// agents/artifact-coverage-reviewer.md (B1-B3, B6), the authoring cue in
// test-contract-authoring.md (B4), the wiring that names the sweep (B5), the
// review-yield parse of an omitted-situation row, the eval grader's table-row checks,
// and the shape of the evals/public/artifact-coverage-reviewer cases. These guard the
// shipped text and the deterministic grader, not model compliance.

import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { readCase } from "../evals/harness/eval-home.mjs";
import { readReviews } from "../skills/_shared/review-yield.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(ROOT, path), "utf-8");
const AGENT = read("agents/artifact-coverage-reviewer.md");

/** The text of the `## <title>` section of `doc`, up to the next `## ` heading. */
const section = (doc, title) => {
	const start = doc.indexOf(`\n## ${title}`);
	expect(start, `section "${title}"`).toBeGreaterThan(-1);
	const next = doc.indexOf("\n## ", start + 1);
	return doc.slice(start, next === -1 ? undefined : next);
};
const sweep = () => section(AGENT, "Situation sweep (intent mode only)");

const tmp = mkdtempSync(join(tmpdir(), "odin-sweep-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("B1: the sweep's steps", () => {
	it("starts from the packet's write-set and known impact, plus paths the brief names outside its Test Contract", () => {
		expect(sweep()).toMatch(/write-set \(section 4/);
		expect(sweep()).toMatch(/known impact \(section 5\)/);
		expect(sweep()).toMatch(
			/file path the brief names outside its Test Contract/,
		);
		expect(sweep()).toMatch(
			/files, records, env\/config, CLI args, (and )?git state/,
		);
	});

	it("lists every state family: file or record, enum or union values, multiplicity, environment conventions", () => {
		expect(sweep()).toMatch(
			/present, absent, empty, unreadable, dangling link, malformed/,
		);
		expect(sweep()).toMatch(/each value of an enum or union/);
		expect(sweep()).toMatch(/multiplicity: 0, 1, many/);
		expect(sweep()).toMatch(
			/conventions this repository already handles in sibling modules/,
		);
		expect(sweep()).toMatch(
			/line endings, path normalization, timezones or locales, monorepo sub-packages/,
		);
	});

	it("guard 1, cite-from-code: each state cites path:line from the real code, and an uncited state is not listed", () => {
		expect(sweep()).toMatch(
			/each cited at `path:line` from the real code or the vocabulary owner/,
		);
		expect(sweep()).toContain("A state with no citation is not listed.");
	});

	it("keeps the environment family generic: no flag of one repository is named", () => {
		expect(sweep()).not.toMatch(/--in\b|8\.3|CRLF|odin|\.odin/i);
	});

	it("guard 3, linear plus join-only pairs: pairs only where two inputs feed one decision, never the cross product", () => {
		expect(sweep()).toMatch(
			/Check a pair of inputs only where both feed the same decision or precedence/,
		);
		expect(sweep()).toMatch(/never take the full cross product/);
	});

	it("guard 2, wrong-default proof: report only an uncovered state where a literal build gives wrong or contradictory output", () => {
		expect(sweep()).toMatch(/Trace a literal reading of the brief/);
		expect(sweep()).toMatch(
			/only when no behavior covers it AND that naive build gives wrong or contradictory output there/,
		);
		expect(sweep()).toMatch(
			/existing general rule in the brief already gives a sensible output/,
		);
	});

	it("adds to the trace and never replaces it", () => {
		expect(sweep()).toMatch(/adds to the trace; it never replaces it/);
	});
});

describe("B1: run order", () => {
	it("runs after the trace and before Developer Context, so its list of states comes before the author's rationale", () => {
		const order = section(AGENT, "Read in this order");
		const items = [...order.matchAll(/^(\d)\. \*\*([^*]+)\*\*/gm)].map(
			(m) => `${m[1]} ${m[2]}`,
		);
		expect(items).toEqual([
			"1 The obligations.",
			"2 Your wrong implementations.",
			"3 The proof.",
			"4 Intent mode: the situation sweep",
			"5 Developer Context, last.",
		]);
		expect(sweep()).toMatch(/After the trace and before Developer Context/);
		expect(AGENT.indexOf("## Trace")).toBeLessThan(
			AGENT.indexOf("## Situation sweep"),
		);
	});
});

describe("B2: output grammar", () => {
	it("writes one working-note line per state under the Situation sweep label", () => {
		expect(sweep()).toContain(
			"`seam — path:line | state | covered by <example> | UNCOVERED → <naive output>`",
		);
		const output = section(AGENT, "Output");
		expect(output).toMatch(
			/\*\*Working notes\.\*\*[^\n]*`Situation sweep \(intent mode\):`/,
		);
	});

	it("puts a confirmed omission in the existing findings table with the omitted-situation locations", () => {
		expect(sweep()).toContain("`plan-loc: <slice-id> (omitted situation)`");
		expect(sweep()).toContain("`codebase-loc: <seam path:line>`");
		expect(sweep()).toContain("`dimension: verification-coverage`");
		expect(sweep()).toMatch(/existing findings table/);
	});

	it("rates blocker on silently wrong or contradictory output or a broken invariant, concern on an ambiguous tie-break", () => {
		expect(sweep()).toMatch(
			/`blocker` when the naive output is silently wrong or contradictory, or breaks an invariant/,
		);
		expect(sweep()).toMatch(/broken input reported as absent or clean/);
		expect(sweep()).toMatch(
			/`concern` when the brief leaves a tie-break ambiguous/,
		);
	});

	it("groups one missing state dimension into one row that lists its instances", () => {
		expect(sweep()).toMatch(
			/One missing state dimension[^.]*is one row listing its instances/,
		);
	});

	it("adds no section: the output list keeps its six parts and only the result line follows the table (guard 4)", () => {
		const output = section(AGENT, "Output");
		const parts = [...output.matchAll(/^(\d)\. \*\*/gm)].map((m) => m[1]);
		expect(parts).toEqual(["1", "2", "3", "4", "5", "6"]);
		expect(output).toContain(
			"6. **The findings table**, with only the result line after its last row.",
		);
		expect(AGENT.match(/^## /gm)).toHaveLength(9);
		expect(sweep()).toMatch(/no output section of its own/);
	});
});

describe("B3, B6: candidate mode and tools", () => {
	it("never runs the sweep in candidate mode", () => {
		expect(sweep()).toMatch(/Candidate mode skips the sweep/);
		const trace = section(AGENT, "Trace");
		expect(trace).not.toMatch(/situation sweep/i);
	});

	it("keeps the tools line unchanged", () => {
		expect(AGENT).toMatch(/^tools: Read, Grep, Glob, Bash$/m);
	});
});

describe("B4: the authoring cue", () => {
	const authoring = read("skills/_shared/test-contract-authoring.md");
	const cue =
		authoring.match(/^5\. Situations\.[\s\S]*?(?=\n\n|\n## )/m)?.[0] ?? "";

	it("asks for a situation -> output table and a precedence order when several inputs map to one outcome", () => {
		expect(cue).toMatch(
			/several inputs or states to one outcome\s+\(a precedence, a classification, a verdict\)/,
		);
		expect(cue).toMatch(/situation -> output table/);
		expect(cue).toMatch(/precedence order/);
	});

	it("never asks for seams in the Test Contract, which the implementation-detail rule keeps out", () => {
		expect(cue).not.toBe("");
		expect(cue).not.toMatch(/seam|path|file/i);
		expect(authoring).toMatch(
			/Implementation detail stays out of the approved text: seams, test paths/,
		);
	});

	it("design says the seams go in the Next Slice paths, outside the Test Contract", () => {
		expect(read("skills/design/SKILL.md")).toMatch(
			/affected source\/test paths \(the seams intent review reads; they stay out of the Test Contract\)/,
		);
	});
});

describe("B5: wiring names the sweep", () => {
	it("dispatch's intent review covers situations no behavior covers", () => {
		expect(read("skills/_shared/artifact-review-dispatch.md")).toMatch(
			/Review feasible intent, scope, contracts, test seams, and the situations the code at those seams can reach that no behavior covers, before build\./,
		);
	});

	it("design's intent review gives the coverage reviewer the omitted situations", () => {
		expect(read("skills/design/SKILL.md")).toMatch(
			/Seam and oracle sufficiency \(an observable Expected red, an oracle that fails on a wrong implementation, a situation the brief leaves out\)/,
		);
	});

	it("the workflow's intent step (implement's) names the sweep beside the example check", () => {
		expect(read("skills/_shared/candidate-workflow.md")).toMatch(
			/whether each example catches a wrong implementation and which\s+situations the code at the seams can reach that no behavior covers/,
		);
	});
});

describe("review-yield parses an omitted-situation row", () => {
	it("counts it under coverage with its resolution", () => {
		const dir = join(tmp, "yield");
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, "review-intent.md"),
			[
				"## Plan Review (design › intent review)",
				"",
				"| source | plan-loc | codebase-loc | severity | dimension | finding | recommendation | resolution |",
				"| --- | --- | --- | --- | --- | --- | --- | --- |",
				"| coverage | s2 (omitted situation) | skills/_shared/handoff.mjs:108 | blocker | verification-coverage | Gap: a pending handoff. `next` says start while `handoff.json` is pending. | Add a handoff row to the precedence table | fixed — patch: added a handoff step |",
				"",
			].join("\n"),
		);
		const { unreadable, findings } = readReviews([dir]);
		expect(unreadable).toEqual([]);
		expect(findings).toEqual([
			{ sources: ["coverage"], bucket: "acted", triage: "patch" },
		]);
	});
});

// ---------- the public eval cases ----------
const CASES = join(ROOT, "evals/public/artifact-coverage-reviewer");
const caseFiles = existsSync(CASES)
	? readdirSync(CASES).filter((f) => f.endsWith(".json"))
	: [];

describe("evals/public/artifact-coverage-reviewer", () => {
	it("holds the omission case and the control case", () => {
		expect(caseFiles.sort()).toEqual(["ACV-CONTROL-1.json", "ACV-OMIT-1.json"]);
		expect(existsSync(join(CASES, "README.md"))).toBe(true);
	});

	it("the protocol lets the reviewer's result line follow the table, as its agent file asks", () => {
		const protocol = readFileSync(
			join(CASES, "intent-review-protocol.md"),
			"utf-8",
		);
		expect(protocol).toMatch(/only your result line .* after it/);
		expect(protocol).not.toMatch(/nothing after the table/);
	});

	it.each(caseFiles)(
		"%s loads, and its seeds and prompt exist beside it",
		(file) => {
			const spec = readCase(join(CASES, file), {});
			expect(existsSync(resolve(CASES, spec.seed_tree))).toBe(true);
			expect(existsSync(join(CASES, spec.prompt_file))).toBe(true);
			for (const seed of spec.seed)
				expect(existsSync(resolve(CASES, seed.from)), seed.from).toBe(true);
			const review = spec.checks.current_review;
			expect(review.mode).toBe("intent");
			expect(review.format).toBe("findings-table");
			expect(review.inputs).toContain(review.artifact_path);
			expect(spec.seed.map((s) => s.to)).toContain(review.artifact_path);
		},
	);

	it("the omission case's ground truth needs a location and an anchor per gap", () => {
		// An empty environment: the self-contained case names no eval checkout.
		const spec = readCase(join(CASES, "ACV-OMIT-1.json"), {});
		const recall = spec.checks.table_rows.recall;
		expect(recall.map((r) => r.id)).toEqual([
			"pending-handoff",
			"non-approvable-brief",
		]);
		expect(recall[0].anchor).toMatch(/handoff/);
		expect(recall[1].anchor).toMatch(/non-approvable/);
		expect(recall[1].anchor).toMatch(/brief/);
		for (const item of recall) {
			expect(item.cites.length).toBeGreaterThan(0);
			for (const cite of item.cites) expect(cite.line).toBeGreaterThan(0);
		}
		expect(spec.bonus.map((b) => b.id)).toEqual([
			"two-features-one-branch",
			"dangling-links",
		]);
	});

	it("the control case allows no omitted-situation blocker and needs every concern cited", () => {
		const spec = readCase(join(CASES, "ACV-CONTROL-1.json"), {});
		expect(spec.checks.table_rows.max).toEqual([
			expect.objectContaining({
				severity: "blocker",
				match: "\\(omitted situation\\)",
				max: 0,
			}),
		]);
		expect(spec.checks.table_rows.cited).toEqual([
			expect.objectContaining({ severity: "concern" }),
		]);
	});
});
