import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { keepsBashAllowlist } from "../hooks/_shared.mjs";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const reviewers = [
	"slice-verifier",
	"artifact-code-reviewer",
	"artifact-coverage-reviewer",
];

// Guard the shipped prompt contract and registration, not model compliance.
describe("candidate reviewer contract", () => {
	it.each(reviewers)(
		"%s separates intent review from inspection of a frozen candidate",
		(name) => {
			const prompt = read(`agents/${name}.md`);
			expect(prompt).toMatch(/^tools: Read, Grep, Glob, Bash$/m);
			expect(prompt).toContain("workflow_path");
			expect(prompt).toMatch(/absolute path/i);
			expect(prompt).toContain("mode=intent");
			expect(prompt).toContain("mode=candidate");
			expect(prompt).toMatch(
				/intent[\s\S]*cannot claim[\s\S]*implementation correctness/i,
			);
			expect(prompt).toMatch(/actual diff[\s\S]*files[\s\S]*tests/i);
			expect(prompt).toContain("base_commit");
			expect(prompt).toContain("candidate_revision");
			expect(prompt).toMatch(/parent[\s\S]*read-only[\s\S]*Git/i);
			expect(prompt).not.toMatch(
				/current_slice_code|projected intermediate state|walk every (?:Phase|slice) code fence/i,
			);
			expect(prompt).toMatch(/incomplete[\s\S]*unavailable[\s\S]*broken/i);
		},
	);

	it("retains the slice rows and pair columns while separating inspection gaps", () => {
		const slice = read("agents/slice-verifier.md");
		expect(
			[...slice.matchAll(/^- (Decisions|Cross-slice|Research):/gm)].map(
				(match) => match[1],
			),
		).toEqual(["Decisions", "Cross-slice", "Research"]);
		expect(slice).toContain("INCOMPLETE:");
		expect(slice).toContain("UNAVAILABLE:");
		expect(slice).toContain("BROKEN:");

		for (const name of reviewers.slice(1)) {
			const prompt = read(`agents/${name}.md`);
			expect(prompt).toContain(
				"| plan-loc | codebase-loc | severity | dimension | finding | recommendation |",
			);
			expect(prompt).toMatch(
				/no-findings marker only after completed inspection/,
			);
			expect(prompt).toMatch(/diagnostics outside the findings table/);
		}
	});
});

describe("Claude frozen review dispatch", () => {
	it.each(["intent", "candidate"])(
		"sends the identical %s packet to both independent roles",
		(mode) => {
			const dispatch = read("skills/_shared/artifact-review-dispatch.md");
			const example = [
				...dispatch.matchAll(/^```(?:javascript|js)?\r?\n([\s\S]*?)\r?\n```/gm),
			]
				.map((match) => match[1])
				.find((code) => code.includes("Agent({"));
			expect(example, "executable reviewer dispatch example").toBeTypeOf(
				"string",
			);
			const packet = JSON.stringify({
				mode,
				workflow_path: "/plugin/skills/_shared/candidate-workflow.md",
				artifact_path: "/fixture/brief.md",
				repository_path: "/fixture/candidate",
				base_commit: "a".repeat(40),
				candidate_revision: mode === "candidate" ? "b".repeat(40) : null,
				evidence_paths: mode === "candidate" ? ["/fixture/green.log"] : [],
			});
			const calls = [];
			runInNewContext(
				example,
				{
					review_packet: packet,
					Agent: (input) => calls.push(input),
				},
				{ timeout: 1000 },
			);

			expect(calls.map((call) => call.subagent_type)).toEqual([
				"odin:artifact-code-reviewer",
				"odin:artifact-coverage-reviewer",
			]);
			expect(calls.map((call) => call.prompt)).toEqual([packet, packet]);
		},
	);

	it("a large packet may be handed over as a file, whose bytes and hash the parent checks before dispatch and after the reviews", () => {
		const dispatch = read("skills/_shared/artifact-review-dispatch.md");
		const rule = dispatch.match(/^\*\*A large packet\.\*\*.*$/m)?.[0] ?? "";
		expect(rule).toMatch(/16384 bytes.*smaller packet stays inline/);
		for (const name of ["packet_path", "packet_bytes", "packet_sha256"])
			expect(rule).toContain(`\`${name}\``);
		expect(rule).toMatch(/cannot compute a SHA-256/);
		expect(rule).toMatch(
			/right before dispatch and again after the last reviewer returns/,
		);
		expect(rule).toMatch(/missing, unreadable or different.*is `broken`/);
	});

	it.each([
		"agents/artifact-code-reviewer.md",
		"agents/artifact-coverage-reviewer.md",
		"agents/slice-verifier.md",
	])(
		"%s reads the whole packet file, checks its size, and calls anything less broken",
		(path) => {
			const text = read(path);
			expect(text).toMatch(
				/`packet_path`.*`wc -c <packet_path>`.*`packet_bytes`/,
			);
			expect(text).toMatch(/to its last line/);
			expect(text).toMatch(/the review is `broken`/);
			// The commands it names are ones its Bash allowlist lets through.
			const agent = path.slice("agents/".length, -".md".length);
			for (const command of [
				"wc -c C:/repo/packet.md",
				'rg -n "^## " C:/repo/packet.md',
			])
				expect(keepsBashAllowlist(agent, command)).toBe(true);
			expect(keepsBashAllowlist(agent, "sha256sum C:/repo/packet.md")).toBe(
				false,
			);
		},
	);

	it("blocks missing or broken mandatory reviews instead of falling back to ready", () => {
		const dispatch = read("skills/_shared/artifact-review-dispatch.md");
		expect(dispatch).toContain(
			"${CLAUDE_PLUGIN_ROOT}/skills/_shared/candidate-workflow.md",
		);
		expect(dispatch).toMatch(/incomplete[\s\S]*blocks ready\/acceptance/i);
		expect(dispatch).toMatch(/capability[^\n]*unavailable/i);
		expect(dispatch).toMatch(/crash[^\n]*malformed[^\n]*timeout[^\n]*broken/i);
		expect(dispatch).toMatch(/defects[^\n]*failed/i);
		expect(dispatch).toMatch(/inspection completion.*finding disposition/i);
		expect(dispatch).toMatch(/nonblocking concerns.*residual risk/i);
		expect(dispatch).toMatch(/fresh evidence[^\n]*new identity/i);
		expect(dispatch).toMatch(/defer[^\n]*dismiss[^\n]*waiv/i);
		expect(dispatch).not.toMatch(
			/proceeded to developer review without|Proceed to the triage-step regardless|at most two|max(?:imum)? (?:of )?2/i,
		);
	});
});
