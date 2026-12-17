import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workflow = new URL(
	"../skills/_shared/candidate-workflow.md",
	import.meta.url,
);
const reviewIntegration = new URL(
	"../skills/_shared/review-and-integration.md",
	import.meta.url,
);

describe("candidate workflow authority", () => {
	it.each([
		["bounded intent", /Build authorization/, /Candidate acceptance/],
		["separate integration", /Integration authorization/, /target.*changed/i],
		["safe workspace", /not a command sandbox/, /uncommitted/],
		["complete identity", /base_commit/, /untracked/, /contract.*hash/i],
		["observed TDD", /Expected red/, /independent review\/refactor/i],
		[
			"honest gates",
			/unavailable/,
			/broken/,
			/block\s+readiness\s+or\s+acceptance/i,
		],
	])("preserves %s", (_name, ...obligations) => {
		const text = `${readFileSync(workflow, "utf8")}\n${readFileSync(reviewIntegration, "utf8")}`;
		for (const obligation of obligations) {
			expect(text).toMatch(obligation);
		}
	});
});

// "Joined text": every run of whitespace as one space, so wrapped phrases match.
const joined = (text) => text.replace(/\s+/g, " ");
const dispatchPath = new URL(
	"../skills/_shared/artifact-review-dispatch.md",
	import.meta.url,
);
const implementPath = new URL("../skills/implement/SKILL.md", import.meta.url);
const validatePath = new URL("../skills/validate/SKILL.md", import.meta.url);
const workflowTexts = () => [joined(readFileSync(workflow, "utf8"))];

describe("lane rules", () => {
	it("defines the lanes and what each one runs", () => {
		for (const text of workflowTexts()) {
			expect(text).toContain("## Lanes");
			for (const rule of [
				/`Lane:` line/,
				/lane\.mjs --paths/,
				/lane\.mjs --range/,
				/only raises the lane/i,
				/missing `Lane:` line, a missing feature lane, or a broken lane call means `normal`, never `fast`/i,
				/Every slice runs in one lane: `fast` or `normal`/,
				/older artifact's\s+`rigorous` reads as `normal`/i,
				/never words in file names/i,
				/the developer confirms it/i,
				/\| Workspace \| branch in the main working tree \| linked worktree \|/,
				/\| Intent review \| no \| yes \|/,
				/\| slice-verifier \| yes \| yes \|/,
				/\| Code\/coverage reviewer pair \| no \| yes \|/,
				/\| Per-slice human acceptance \| no \| yes \|/,
				/\| Deep-review depth \| light \| full \|/,
				/falls back to a linked worktree when the main working tree has uncommitted changes/i,
				/never stash/i,
				/deterministic checks[^.]*before[^.]*review agent/i,
				/skills\/_shared\/lane\.mjs/,
				/broken call never lowers a recorded lane/i,
				/`lane: broken:` diagnostic is kept/i,
				/A raise is recorded as an appended `## Developer Context` entry/i,
				/remaining steps follow the raised lane/i,
				/before dispatching any candidate-mode review agent/i,
				/wherever odin says accepted predecessor, fast means the gate-passed predecessor/i,
			]) {
				expect(text).toMatch(rule);
			}
		}
	});

	it("counts one intent round inside the cap and offers reopening the approach at the cap stop", () => {
		for (const text of workflowTexts()) {
			expect(text).toMatch(
				/Intent review gets at most 1 round, counted inside the 2-round cap/i,
			);
			expect(text).toMatch(
				/one more fix round[^.]*accept the post-round fixes as residual risk[^.]*pause[^.]*reopen the approach/i,
			);
			expect(text).toMatch(/skills\/_shared\/convergence\.mjs/);
			expect(text).toMatch(/`convergence: reopen`[^.]*first choice/i);
			expect(text).toMatch(/`convergence: broken:`[^.]*never[^.]*keep/i);
			expect(text).toMatch(/\| Approach check \| no \| yes \|/);
			expect(text).toMatch(/exit 2 is a broken gate that blocks/i);
			expect(text).toMatch(
				/`preflight: not run \(no slice commit\)`, never a pass/i,
			);
			expect(text).toMatch(/That round includes its confirming rerun/i);
			expect(text).toMatch(/Reopening the approach starts a new 2-round cap/i);
			expect(text).toMatch(/`convergence: not run \(one candidate round\)`/);
		}
		const preflightRef = joined(readFileSync(reviewIntegration, "utf8"));
		expect(preflightRef).toMatch(/skills\/_shared\/slice-preflight\.mjs/);
		expect(preflightRef).toMatch(
			/--artifact <brief> --slice <slice-id> --base <base> --candidate <candidate>/,
		);
		const revise = joined(
			readFileSync(
				new URL("../skills/revise/SKILL.md", import.meta.url),
				"utf8",
			),
		);
		expect(revise).toMatch(/within the shared \*\*Lanes\*\* round cap/i);
		const dispatch = joined(readFileSync(dispatchPath, "utf8"));
		expect(dispatch).toMatch(
			/an intent review that needed fixes counts as one of them; a clean intent review spends none/i,
		);
		expect(dispatch).toMatch(
			/start it with one of `fixed`, `dismissed`, `deferred`, `residual` or `follow-up`/,
		);
		expect(dispatch).toMatch(/skills\/_shared\/review-yield\.mjs/);
		const plan = joined(
			readFileSync(new URL("../skills/plan/SKILL.md", import.meta.url), "utf8"),
		);
		expect(plan).toMatch(
			/Rerun intent review only when the projection splits, merges or reorders slices/i,
		);
		expect(plan).toMatch(
			/The rerun stays inside the slice's one intent round/i,
		);
		const design = joined(
			readFileSync(
				new URL("../skills/design/SKILL.md", import.meta.url),
				"utf8",
			),
		);
		expect(design).toMatch(/Approach check/);
		expect(design).toMatch(/never blocks/i);
		expect(design).toMatch(
			/Only Verified rows count as verified upstream facts/,
		);
		expect(design).toMatch(/rerun stays inside the one intent round/i);
		const checkpoint = joined(
			readFileSync(
				new URL(
					"../skills/_shared/dimension-sweep-and-checkpoint.md",
					import.meta.url,
				),
				"utf8",
			),
		);
		for (const state of [
			"approach check: unavailable",
			"approach check: broken:",
			"approach check: not run (no rejected options)",
			"ungrounded: no citation",
		]) {
			expect(checkpoint).toContain(state);
		}
		expect(checkpoint).toMatch(/a missing row is never read as Verified/i);
		expect(checkpoint).toMatch(/`<decision>\.R<n>~RR<m>`/);
		expect(checkpoint).toMatch(/duplicate or unknown row ID[^.]*malformed/i);
	});

	it("caps fix loops at two rounds, then asks the developer", () => {
		const [text] = workflowTexts();
		expect(text).toMatch(/After 2 fix rounds, stop and ask the developer/i);
		expect(text).toMatch(/never start a third round/i);
		expect(text).toMatch(/never turns unresolved findings/i);
		expect(text).toMatch(
			/accept fixes made after the last round without a further review/i,
		);
		expect(text).toMatch(/stop and ask the developer with `ask_user_question`/);
		const dispatch = joined(readFileSync(dispatchPath, "utf8"));
		expect(dispatch).toMatch(/After 2 fix rounds/i);
		expect(dispatch).not.toMatch(/no fixed retry cap/i);
		expect(dispatch).toMatch(/never converts unresolved findings/i);
		expect(dispatch).toMatch(
			/pair runs for slice candidate reviews where the slice's lane requires it/i,
		);
	});

	it("stops the cascade after a 0-blocker candidate round: 1 targeted follow-up pass, then the developer", () => {
		// The full rule lives in artifact-review-dispatch.md; the workflow only points to it.
		const text = joined(readFileSync(workflow, "utf8"));
		const pointerStart = text.indexOf(
			"When a completed candidate round returns 0 blockers",
		);
		expect(pointerStart).toBeGreaterThan(-1);
		const pointer = text.slice(pointerStart);
		for (const duty of [
			/^When a completed candidate round returns 0 blockers \(0 pair `blocker` rows and 0 `slice-verifier` `VIOLATION` entries\)/,
			/default triage proposes `deferred` or `residual` for each concern and suggestion \(developer-confirmed\)/,
			/caps any opted-in follow-up to 1 targeted pass without starting a third round unasked/,
			/see `artifact-review-dispatch\.md` for the exact zero-blocker candidate pass/,
		]) {
			expect(pointer).toMatch(duty);
		}
		expect(text).not.toMatch(/un-rerun reviewer/);
		// The pointer follows the cap stop's residual-risk choice, and the cap stop
		// keeps its convergence step right after "never start a third round unasked."
		expect(pointerStart).toBeGreaterThan(
			text.indexOf("record the unreviewed delta as residual risk."),
		);
		expect(text).toContain(
			"never start a third round unasked. Before asking, run",
		);
		expect(pointerStart).toBeGreaterThan(text.indexOf("Before asking, run"));
		const dispatch = joined(readFileSync(dispatchPath, "utf8"));
		expect(dispatch).toMatch(
			/\*\*Zero-blocker candidate round\.\*\* When a completed candidate review returns 0 blockers \(0 `blocker` rows from the reviewer pair and 0 `VIOLATION` entries from `slice-verifier`\), propose `deferred` or `residual` as the default disposition for each concern and suggestion; the developer still confirms every row \(never invent a decision\)\./,
		);
		expect(dispatch).toMatch(
			/allow at most 1 follow-up pass: if no earlier fix round was spent, it counts toward the 2-round cap; if one was already spent \(an intent review that needed fixes, or an earlier candidate round; a clean intent review spends none\), ask the developer explicitly for one more round before starting \(never start a third round unasked\)\./,
		);
		expect(dispatch).toMatch(
			/For test-only follow-up edits, re-run `artifact-coverage-reviewer`; for production-code edits, re-run `artifact-code-reviewer` \(plus `artifact-coverage-reviewer` if coverage rows were also fixed\)\./,
		);
		expect(dispatch).toMatch(
			/In either case, also re-run `slice-verifier` whenever the write-set or contract-bound files changed\. Every re-run reviewer gets the same new frozen packet for the new candidate only, with no prior review rows passed in, except the code reviewer's fix packet \(section 1, \*\*Round 2 and later\*\*\)\./,
		);
		expect(dispatch).not.toMatch(/and the fixed rows/);
		expect(dispatch).not.toMatch(/and `slice-verifier` if the write-set/);
		expect(dispatch).toMatch(
			/Any mandatory reviewer not re-run keeps its earlier result as a review of the prior candidate, with the unreviewed delta recorded as residual risk\./,
		);
		expect(dispatch).toMatch(
			/After that pass, any remaining or newly raised finding goes straight to the developer with the cap choices; never start another round\./,
		);
		expect(dispatch).toMatch(
			/Outside the zero-blocker candidate pass, re-run every invalidated mandatory role on the same new frozen packet\./,
		);
		expect(dispatch).not.toMatch(/For rounds with blockers/);
		expect(dispatch).not.toMatch(/\. Re-run every invalidated mandatory role/);
		const validate = joined(readFileSync(validatePath, "utf8"));
		expect(validate).toContain(
			"stale reviews cannot approve a changed candidate. A mandatory reviewer intentionally kept from the prior candidate under the zero-blocker candidate pass (`artifact-review-dispatch.md`), with the unreviewed delta recorded as residual risk and the affected reviewer(s) fresh on the current revision, satisfies this match.",
		);
		// The zero-blocker rule sits after the clearance paragraph, before fresh evidence.
		expect(
			dispatch.indexOf("**Zero-blocker candidate round.**"),
		).toBeGreaterThan(
			dispatch.indexOf(
				"accepted concerns do not become a zero-findings review.",
			),
		);
		expect(dispatch.indexOf("**Zero-blocker candidate round.**")).toBeLessThan(
			dispatch.indexOf("After changes, the parent obtains fresh evidence"),
		);
	});

	it("ends each slice as one commit amended only while unpushed", () => {
		for (const text of workflowTexts()) {
			for (const rule of [
				/exactly one commit/i,
				/do not commit intermediate/i,
				/amend that commit while it is unpushed/i,
				/Never amend a pushed commit/i,
				/commit message carries the red and green evidence/i,
				/When commits are authorized, each slice ends as exactly one commit/i,
				/Without commit authority[^.]*frozen snapshot/i,
				/parent commit plus a digest of its complete working-tree patch/i,
				/fix after the slice commit was pushed is a stop/i,
			]) {
				expect(text).toMatch(rule);
			}
		}
		expect(joined(readFileSync(implementPath, "utf8"))).toMatch(
			/exactly one commit/i,
		);
	});

	it("drops the measured-refactor rule and keeps the advisory target", () => {
		for (const text of workflowTexts()) {
			for (const removed of [
				/record a baseline score for each touched file/,
				/declared threshold is met/,
				/no touched file regresses from its baseline/,
				/re-measure after each/,
			]) {
				expect(text).not.toMatch(removed);
			}
			expect(text).toMatch(/at least 9\.0/);
			expect(text).toMatch(/does not block on its own/i);
			expect(text).toMatch(
				/small behavior-preserving steps and rerun the relevant tests after each/i,
			);
		}
	});

	it("mutation runs once after the last review round", () => {
		// D35, verbatim (S24).
		const RUN_ONCE =
			"Mutation runs once, on the final candidate after the last review round's fixes or after the developer ends reviews; a run on an earlier candidate never counts for a later one.";
		const REUSE =
			"Validate reuses a recorded mutation run only when it ran on the revision being validated; otherwise it runs mutation once on that revision.";
		const count = (text, phrase) => text.split(phrase).length - 1;
		for (const text of workflowTexts()) {
			expect(count(text, RUN_ONCE)).toBe(1);
			const checks = text.indexOf("Available Quality Checks");
			const integration = text.indexOf("## Integration");
			expect(text.indexOf(RUN_ONCE)).toBeGreaterThan(checks);
			expect(text.indexOf(RUN_ONCE)).toBeLessThan(integration);
			expect(text).toContain(
				"Run the deterministic checks (tests, types, lint, and CodeScene where available) before dispatching any candidate-mode review agent.",
			);
		}
		const implement = joined(readFileSync(implementPath, "utf8"));
		const section3 = implement.slice(
			implement.indexOf("## 3."),
			implement.indexOf("## 4."),
		);
		expect(section3).toContain(RUN_ONCE);
		const validate = joined(readFileSync(validatePath, "utf8"));
		expect(validate).toContain(RUN_ONCE);
		expect(validate).toContain(REUSE);
	});

	it("accepts per slice only in the normal lane", () => {
		for (const text of workflowTexts()) {
			expect(text).toMatch(
				/In fast, a slice whose gates pass becomes the predecessor for the next slice without a human stop/i,
			);
			expect(text).toMatch(
				/accepts the combined result once before integration/i,
			);
			expect(text).toMatch(/In the normal lane, the human accepts each slice/i);
			expect(text).toMatch(/Every lane still stops for/i);
			expect(text).toMatch(
				/missing, failed, broken, unavailable, pending, or stale/i,
			);
		}
		const implement = joined(readFileSync(implementPath, "utf8"));
		expect(implement).toMatch(
			/In the normal lane, stop until the human accepts the exact candidate revision/i,
		);
		expect(implement).toMatch(
			/accepts the combined result once before integration/i,
		);
		expect(implement).toMatch(/workspace the lane requires/i);
		expect(implement).toContain("lane workspace setup");
		const asks = implement.match(/[^.]*ask the human to accept[^.]*\./gi) ?? [];
		expect(asks.filter((sentence) => !/normal lane/i.test(sentence))).toEqual(
			[],
		);
		const validate = joined(readFileSync(validatePath, "utf8"));
		expect(validate).toMatch(/normal slice[^.]*without[^.]*acceptance/i);
		expect(validate).toMatch(/in fast[^.]*combined result/i);
		expect(validate).not.toMatch(/if absent, report awaiting acceptance/i);
		expect(validate).toMatch(/acceptance the slice's lane requires is absent/i);
		expect(validate).toMatch(/included normal slice without its acceptance/i);
	});

	it("revise and the validation template follow the lane", () => {
		const revise = joined(
			readFileSync(
				new URL("../skills/revise/SKILL.md", import.meta.url),
				"utf8",
			),
		);
		expect(revise).not.toMatch(/exact-revision human acceptance/i);
		expect(revise).toMatch(/reviews and acceptance its lane requires/i);
		const template = joined(
			readFileSync(
				new URL("../skills/validate/templates/validation.md", import.meta.url),
				"utf8",
			),
		);
		expect(template).not.toMatch(/permission to advance/i);
		expect(template).toMatch(/acceptance the lane requires/i);
	});
});
