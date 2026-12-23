import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
	deepReviewCorpus,
	deepReviewRef,
	pointerTo,
} from "./helpers/deep-review-refs.mjs";

// Deep-review by lane (S13): prompt regressions that inspect files, not agent compliance.
const repo = fileURLToPath(new URL("../", import.meta.url));
const read = (path) => readFileSync(join(repo, path), "utf8");
const joined = (text) => text.replace(/\s+/g, " ");
const linesOf = (text) => text.split(/\r?\n/);

const deepReview = read("skills/deep-review/SKILL.md");
const deepReviewJoined = joined(deepReview);
const deepReviewLines = linesOf(deepReview);
const implement = read("skills/implement/SKILL.md");
const workflow = read("skills/_shared/candidate-workflow.md");

const lineWith = (needle) =>
	deepReviewLines.filter((line) => line.includes(needle));

// W4-T1 A: a rule moved to a reference is pinned there, and SKILL.md points at it.
const SCOPE = deepReviewRef("scope-and-lanes.md");
const PROMPTS = deepReviewRef("core-prompts.md");
const ARTIFACT = deepReviewRef("artifact-and-presentation.md");
const CORPUS = deepReviewCorpus();
const pointsTo = (file, section) =>
	expect.soft(deepReviewJoined).toMatch(pointerTo(file, section));

describe("deep-review depth by lane", () => {
	it("deep-review takes the higher of the passed lane and the diff lane", () => {
		const hint = deepReviewLines.find((line) => /^argument-hint:/.test(line));
		expect(hint).toContain("lane=");
		for (const phrase of [
			/`lane=<lane>`/,
			/lane\.mjs --range/,
			/lane\.mjs --working/,
			/higher of the passed `lane=<lane>` token and `lane\.mjs`/i,
			/`fast` → light, `normal` \(or an older `rigorous`\) → full/,
		]) {
			expect.soft(deepReviewJoined).toMatch(phrase);
		}
		pointsTo("scope-and-lanes.md", "Broken lane");
		for (const phrase of [
			/`broken passed lane: <value>`/,
			/A missing or broken lane means `normal` \(full depth\), never `fast`/i,
		]) {
			expect.soft(joined(SCOPE)).toMatch(phrase);
		}
		expect(deepReview).toMatch(/^Depth: +\{light \| full\}/m);
		expect.soft(hint).toContain("design=");
		pointsTo("scope-and-lanes.md", "Argument tokens");
		expect.soft(joined(SCOPE)).toMatch(/`design=<design-path>`/);
		const trailing = lineWith("pre-rendered trailing sections");
		expect(trailing).toHaveLength(1);
		expect.soft(trailing[0]).toContain("Reconciliation Notes");
	});

	it("the advisory simpler-design surface is counted, capped and never blocks", () => {
		const surfaces = read("skills/deep-review/references/quality-surfaces.md");
		const numbered = [...surfaces.matchAll(/^\s+(\d{1,2})\.\s+\*\*/gm)].map(
			(m) => Number(m[1]),
		);
		expect(numbered).toEqual(
			Array.from({ length: numbered.length }, (_, i) => i + 1),
		);
		expect(numbered.at(-1)).toBe(15);
		pointsTo("core-prompts.md", "Quality and Security lenses");
		expect(PROMPTS).toContain(`full ${numbered.length}-surface block`);
		expect(PROMPTS).toContain(`apply the ${numbered.length} surfaces`);
		expect(surfaces).toMatch(
			/^\s+15\. \*\*Simpler design\*\* \(advisory;[^)]*\) — .*This surface never blocks\.$/m,
		);
		expect(read("skills/deep-review/references/severity-model.md")).toMatch(
			/Simpler design\* \(surface 15\)[^\n]*Never 🟡 or 🔴/,
		);
		expect(deepReviewJoined).toMatch(
			/Read `references\/artifact-and-presentation\.md` §Finding IDs, annotations and section rules before filling the store/,
		);
		expect(ARTIFACT).toMatch(/`\[advisory\]` — surface 15/);
		expect(read("agents/diff-analyst.md")).toMatch(
			/except in a row for a caller-supplied surface that asks for a simpler alternative/,
		);
	});

	it("the lens prompts keep one placeholder site each, beside its substitution rule (W4-T1 A)", () => {
		const lines = PROMPTS.split(/\r?\n/);
		for (const [token, source] of [
			["{{QUALITY_SURFACES}}", "references/quality-surfaces.md"],
			["{{SECURITY_SINKS}}", "references/security-sinks.md"],
		]) {
			expect(lines.filter((line) => line === `  ${token}`)).toHaveLength(1);
			expect(joined(PROMPTS)).toContain(
				`Read \`${source}\`, strip its leading \`<!-- -->\` comment, and substitute the remainder for the \`${token}\` line below`,
			);
			expect(deepReview).toContain(token);
			expect(deepReview.split(/\r?\n/)).not.toContain(`  ${token}`);
		}
	});

	it("the fast lane runs gates, one Quality agent per shard and the claim-verifier", () => {
		pointsTo("scope-and-lanes.md", "Light depth");
		for (const phrase of [
			/In the fast lane \(light\), dispatch no `integration-scanner`, no `precedent-locator`, no Security lens, no sink-candidate sweep and no Wave-3 agent/i,
			/one Quality `diff-analyst` per shard/i,
			/`skipped \(fast lane\)`/,
		]) {
			expect.soft(joined(SCOPE)).toMatch(phrase);
		}
		for (const phrase of [
			/deterministic pre-wave gates run in every lane/i,
			/claim verification runs in every lane/i,
		]) {
			expect.soft(deepReviewJoined).toMatch(phrase);
		}
		// W4-T1 A: the Important Notes checklist that restated these gates was cut;
		// the step lines that own them carry the fast-lane exception.
		const owners = [
			"**Wait for `integration-scanner`, the peer-mirror agent",
			"At light depth (fast lane) skip all of Step 4",
		].map((needle) => lineWith(needle));
		for (const lines of owners) {
			expect(lines).toHaveLength(1);
			expect.soft(lines[0]).toMatch(/fast lane/i);
		}
		const scanner = lineWith("**Agent — Integration map**");
		expect(scanner).toHaveLength(1);
		expect.soft(scanner[0]).toContain("not dispatched in the fast lane");
		// odin#33 R5: at full depth the integration map and the interaction sweep
		// are dispatched agents, never an inline orchestrator stand-in.
		for (const pinned of [
			"**Agent — Integration map** (full depth; not dispatched in the fast lane; never substitute an inline orchestrator trace for cost or convenience):",
			"Otherwise spawn ONE `interaction-sweeper` in parallel with 4a (at full depth, never substitute an inline orchestrator sweep for cost or convenience):",
		])
			expect.soft(deepReview).toContain(pinned);
	});

	it("the precedent hard gate names the fast-lane exception", () => {
		const gateLines = deepReviewLines.filter(
			(line) =>
				line.includes("hard gate") ||
				line.includes("MUST NOT begin until the Precedents"),
		);
		expect(gateLines.length).toBeGreaterThan(0);
		expect(gateLines.filter((line) => !/fast lane/i.test(line))).toEqual([]);
		expect(deepReviewJoined).toMatch(/`precedents: skipped \(fast lane\)`/);
		const weighting = linesOf(
			read("skills/deep-review/references/severity-model.md"),
		).filter((line) => line.includes("Severity weighting"));
		expect(weighting).toHaveLength(1);
		expect(weighting[0]).toMatch(/fast lane/i);
	});

	it("has no depth above full: the heavy reviews run per slice in the normal lane", () => {
		// W4-T1 T3: a removed rule must not come back in a reference file either.
		for (const { file, text } of CORPUS) {
			expect.soft(joined(text), file).not.toMatch(/\*\*Rigorous\*\*/);
			expect.soft(joined(text), file).not.toMatch(/In the rigorous lane/i);
		}
		for (const needle of [
			"docs-only and test-only shards skip Security",
			"fewer than 4 total observations",
			"**Wait for every shard lens to complete**",
		]) {
			const lines = lineWith(needle);
			expect(lines).toHaveLength(1);
			expect.soft(lines[0]).not.toContain("rigorous");
		}
	});
});

describe("deep-review findings become fix commits", () => {
	it("deep-review routes findings to fix commits and a clear review to validate", () => {
		const next = deepReviewLines.filter((line) =>
			/^\s*\*\*Next step:\*\* `\/odin:([a-z-]+)/.test(line),
		);
		expect(next).toHaveLength(1);
		expect(next[0].match(/`\/odin:([a-z-]+)/)[1]).toBe("validate");
		expect(next[0]).toMatch(/run `\/clear` first, then this command/i);
		expect
			.soft(next[0])
			.toContain("`/odin:validate <design-path> <reviewed-range>`");
		// W4-T1 T3: the absence checks cover SKILL.md and every reference file.
		for (const { file, text } of CORPUS) {
			expect.soft(joined(text), file).not.toMatch(/fix plan/i);
			expect.soft(joined(text), file).not.toMatch(/After 2 fix rounds/i);
			expect
				.soft(joined(text), file)
				.not.toMatch(/odin:design "Address findings/);
			expect
				.soft(
					linesOf(text).filter((line) =>
						/start a fresh session with `\/new`/.test(line),
					),
					file,
				)
				.toEqual([]);
		}
		for (const phrase of [
			/`\/odin:implement <review-path>`/,
			/fix commits on the branch/i,
			/After 1 fix round[^.]*`Merge: blocked`[^.]*`ask_user_question`/i,
			/deep-review stays read-only/i,
			/without a `design=` token, validate asks for the contract/i,
		]) {
			expect.soft(deepReviewJoined).toMatch(phrase);
		}
		pointsTo("artifact-and-presentation.md", "Fix-round count");
		expect(joined(ARTIFACT)).toMatch(
			/Before presenting, count the fix commits on the branch since the last slice commit: .* --first-parent`, with `<last slice commit>\.\.<reviewed tip>` as the range/i,
		);
	});

	it("implement fixes review findings as fix commits and passes the lane on", () => {
		const implementJoined = joined(implement);
		for (const phrase of [
			/deep-review artifact/i,
			/verified 🔴 and 🟡 findings/,
			/one fix commit per round/i,
			/never amends a slice commit/i,
			/each behavior-changing fix starts with its own expected red/i,
			/A deep-review artifact has no approved copy/i,
			/recorded in the owning design's `## Developer Context`, is its approval/i,
			/In the normal lane, a fix commit voids the slice's acceptance/i,
		]) {
			expect.soft(implementJoined).toMatch(phrase);
		}
		const next = linesOf(implement).filter((line) =>
			/^\s*\*\*Next step:\*\*/.test(line),
		);
		expect(next).toHaveLength(1);
		expect(next[0]).toContain(
			"`/odin:deep-review <candidate-branch-or-range> lane=<lane> design=<design-path>`",
		);
		expect(next[0]).not.toMatch(/once the slice's gates pass/i);
		expect(implementJoined).not.toMatch(
			/once the lane's acceptance is recorded/i,
		);
	});

	it("implement writes and deep-review counts the Review trailer", () => {
		// S27-fix-commit-review-path, B117 (D31): the trailer is the one fix-commit marker.
		const WRITE = "its message carries the trailer `Review: <review-path>`";
		const COUNT = "carrying a `Review:` trailer";
		// S27 revision 1 (review 1 W2, W3): quoted for any shell, at both counts; a failed
		// count is broken, never 0 rounds.
		const LOG = "git log --format='%(trailers:key=Review,valueonly)' <range>";
		const OLD = [
			/names the review artifact and its fix round/i,
			/name a review artifact/i,
			/name the review artifact/i,
			/--format=%\(trailers/,
		];
		const check = (implementText, deepReviewText) => {
			const impl = joined(implementText);
			const deep = joined(deepReviewText);
			expect.soft(impl).toContain(WRITE);
			expect.soft(impl).toMatch(/a slice commit never carries it/i);
			expect.soft(deep.split(LOG).length - 1).toBe(2);
			expect.soft(deep.split(COUNT).length - 1).toBe(2);
			expect.soft(deep).toMatch(/a count command that fails is broken/i);
			expect.soft(deep).toMatch(/never read it as 0 rounds/i);
			// S27 review 2 R1, R2 (developer: fix wording, unreviewed): git reads trailers only
			// from the last paragraph; the quoting is proven for bash and PowerShell only.
			expect
				.soft(impl)
				.toMatch(
					/goes in the message's last paragraph, in the same block as any `Co-Authored-By:` line/i,
				);
			expect.soft(deep).toMatch(/quoted as shown, for bash and PowerShell/i);
			expect.soft(deep).not.toMatch(/in any shell/i);
			for (const old of OLD) {
				expect.soft(impl).not.toMatch(old);
				expect.soft(deep).not.toMatch(old);
			}
		};
		// W4-T1 A: the Step 8 count moved to its reference; SKILL.md points at it.
		pointsTo("artifact-and-presentation.md", "Fix-round count");
		check(implement, `${deepReview}\n${ARTIFACT}`);
	});

	it("implement, deep-review and validate state one review timing", () => {
		// S21-review-timing-wording, B114 (D30): one sentence, verbatim, in all three.
		const SENTENCE =
			"Deep-review and validate run over the whole feature's range, not per slice, after its last authorized slice (normal: after that slice's human acceptance).";
		const occurrences = (text) => joined(text).split(SENTENCE).length - 1;
		const nextStep = (text) =>
			linesOf(text).filter((line) => /^\s*\*\*Next step:\*\*/.test(line));
		const validate = read("skills/validate/SKILL.md");
		for (const text of [implement, deepReview, validate]) {
			expect.soft(occurrences(text)).toBe(1);
		}
		const implementNext = nextStep(implement);
		expect(implementNext).toHaveLength(1);
		expect(implementNext[0]).toContain(SENTENCE);
		expect(implementNext[0]).toContain(
			"`/odin:deep-review <candidate-branch-or-range> lane=<lane> design=<design-path>`",
		);
		expect(implementNext[0]).not.toMatch(/once the slice's gates pass/i);
		expect(nextStep(validate)[0]).toContain(SENTENCE);
		const scope = deepReviewLines.find((line) =>
			line.startsWith("`$ARGUMENTS` — scope:"),
		);
		expect(scope).toContain(SENTENCE);
	});

	it.each([["source", workflow]])(
		"the workflow puts deep-review before validate with separate fix commits (%s)",
		(_adapter, text) => {
			expect(text).toMatch(/^\| Deep-review depth \| light \| full \|$/m);
			expect(joined(text)).toMatch(/deep-review runs before validate/i);
			expect(joined(text)).toMatch(
				/Deep-review fixes are separate fix commits, one per fix round, that never amend a slice commit/i,
			);
			expect(joined(text)).toMatch(
				/deep-review has its own cap: after 1 fix round/i,
			);
			expect(joined(text)).toMatch(
				/blockers left after the fix-round cap \(2 for slice reviews, 1 for deep-review\)/i,
			);
		},
	);
});
