// fewer-stops-prose.test.mjs: prompt regressions for the procedural questions the
// developer is no longer asked (small points after a review with 0 blockers, the build of
// a contract just approved, a prep refactor the agent advises against), and for the
// decisions that must still reach them. They inspect files, not agent compliance.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { git, initRepo } from "./helpers/git-fixtures.mjs";

const read = (path) =>
	readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(
		/\s+/g,
		" ",
	);

/** The text of `path` from `start` up to `end`; both must be there. */
const between = (path, start, end) => {
	const text = read(path);
	const from = text.indexOf(start);
	const to = text.indexOf(end, from + start.length);
	expect(from, `${path}: ${start}`).toBeGreaterThan(-1);
	expect(to, `${path}: ${end}`).toBeGreaterThan(from);
	return text.slice(from, to);
};

const WORKFLOW = "skills/_shared/candidate-workflow.md";
const DISPATCH = "skills/_shared/artifact-review-dispatch.md";
const APPROVALS = "skills/_shared/briefs-and-approvals.md";

const expectAll = (text, sentences) => {
	for (const sentence of sentences) expect.soft(text).toContain(sentence);
};

describe("small points after a review with 0 blockers", () => {
	const round = () =>
		between(DISPATCH, "**Zero-blocker round.**", "After changes, the parent");

	it("the agent settles each one without a question and records who decided", () => {
		expectAll(round(), [
			"take your own recommended disposition for each one and go on without a question",
			"start every reason with `agent:` or `developer:`",
			"Never write your own choice down as the developer's",
			"each `slice-verifier` `WARNING` (give it its own row, `source` `verifier`, severity `concern`)",
		]);
		expect(read(DISPATCH)).toContain(
			"picked at triage, by the user or, in a **Zero-blocker round**, by the parent itself",
		);
		expect(round()).not.toMatch(/developer still confirms every row/);
	});

	it("the agent asks first about a contract, a behavior or a sensitive area", () => {
		expectAll(round(), [
			"**Ask the developer first**, whether you would fix the point or leave it, when its fix would change an approved contract, an approved behavior or a decision the developer made",
			"or a production line in a sensitive area (**the delta pass** lists them)",
		]);
	});

	it("a blocker, a proof gap or an incomplete inspection is never the agent's to settle", () => {
		expectAll(round(), [
			"**Never yours to settle:** a blocker, a required proof gap, or an incomplete, unavailable or broken inspection.",
			"Never lower a row's severity to make it a small point",
			"A `needs-run:` result that confirms a blocker makes its row a blocker",
		]);
	});

	it("the intent approval and the acceptance show every point and the delta", () => {
		expectAll(round(), [
			"fold the points into the one question that approves the contract",
			"naming every behavior example or Test line it changes",
			"At acceptance (in fast, the combined one) show every point, who decided it and what was done, the outcome of the delta pass, and the size and path of the unreviewed delta",
			"The unreviewed delta is only what no reviewer read: `none` when the pass read the diff, else the whole diff,",
		]);
		expect(read("skills/implement/SKILL.md")).toContain(
			"every small point settled under **Zero-blocker round**, who decided it and what was done, the outcome of the delta pass, the unreviewed delta,",
		);
	});

	const pass = () =>
		between(DISPATCH, "**The delta pass**", "At acceptance (in");

	it("fixes in production lines get one unasked pass, test-only fixes get none", () => {
		expectAll(pass(), [
			"When that diff changes a production line, dispatch one `artifact-code-reviewer` pass on the new candidate, about that diff only, before the acceptance question. Ask nobody for it.",
			"A production line is any changed line outside tests, documents and `.odin/`; when unsure, it is one.",
			"Test-only and document-only edits get no pass, unless the developer asks for one.",
			"once per slice candidate stage.",
			"A pass is no fix round: it does not count toward the 2-round cap and needs no developer when that cap is spent.",
		]);
		expect(read("skills/implement/SKILL.md")).toContain(
			"its delta pass done where due and the unreviewed delta recorded",
		);
		expect(read("skills/validate/SKILL.md")).toContain(
			"when the fixes changed a production line, a completed delta pass with 0 blockers behind every such fix (a retry counts, and so does the new pass for a fix the developer ordered)",
		);
	});

	it("no production fix is left unread once the pass has run", () => {
		expectAll(round(), [
			"A retry of a crashed pass on the same candidate is the same pass.",
			"Once the pass has run, fix no more production lines as small points, in a later round too: record them as `residual` or `deferred`.",
			"If the developer orders such a fix, at acceptance or before, run a new pass on that fix.",
			"else the whole diff, which then holds no production line",
			"a production fix they order gets its new pass before you ask for acceptance again",
		]);
	});

	it("the pass cannot loop: its small points are not fixed, and a blocker stops", () => {
		expectAll(pass(), [
			"Record its small points as `residual` or `deferred` (`agent:`) and show them at acceptance. Fix none of them",
			"**A blocker:** stop. It goes to the developer with the cap choices; never start another round yourself.",
			"It never counts as done, and section 3 applies: it blocks acceptance until a retry of the same pass completes.",
		]);
	});

	it("sensitive areas keep their extra reviewers, in the same one rule", () => {
		expectAll(pass(), [
			"a sensitive area: authentication or permissions, money, deleting or migrating stored data, concurrency, or a risk the feature's `lane_reasons` name",
			"Then add `artifact-coverage-reviewer` if coverage rows were also fixed, and `slice-verifier` when the write-set or contract-bound files changed.",
		]);
		expect(round()).not.toContain("**The exception**");
	});

	it("a deep-review's findings stay the developer's to pick", () => {
		expect(round()).toContain(
			"This rule covers slice reviews only: the findings of a clear deep-review stay the developer's to pick.",
		);
	});

	it("triage names the round as its one exception, and the workflow points to it", () => {
		expect(read(DISPATCH)).toContain(
			"never auto-apply or invent an apply/defer/dismiss decision. The one exception is **Zero-blocker round**, below.",
		);
		expect(read(WORKFLOW)).toContain(
			"the agent settles the small points; its fixes start no new round; `artifact-review-dispatch.md` (**Zero-blocker round**) says when to ask and when one pass reads them.",
		);
		expect(read(WORKFLOW)).not.toMatch(/developer-confirmed/);
		expect(read(WORKFLOW)).toContain(
			"no new round for a **Zero-blocker round** fix or a contract change the append-only check keeps",
		);
	});

	it("validate refuses a row the agent had no right to settle", () => {
		expect(read("skills/validate/SKILL.md")).toContain(
			"Nor does a row marked `agent:` that the round leaves to the developer.",
		);
	});
});

describe("approving a slice contract also authorizes its build", () => {
	const rule = () =>
		between(APPROVALS, "## Building On The Approval", "## Slice Candidate");

	it("Build authorization says so, and what it never covers", () => {
		expect(
			between(
				WORKFLOW,
				"- **Build authorization:**",
				"- **Candidate acceptance:**",
			),
		).toContain(
			"Approving a slice contract gives it too, when that question said so and named the workspace (`briefs-and-approvals.md`, **Building On The Approval**). It never covers a commit, push, merge, integration or acceptance.",
		);
		expect(read(WORKFLOW)).toContain(
			"Commit, push, merge, cherry-pick, and cleanup only when explicitly authorized.",
		);
	});

	it("the question names the workspace and offers approval without the build", () => {
		expectAll(rule(), [
			"the branch, the worktree path and the starting commit",
			"the build starts without another question",
			"Offer approving the contract without the build as its own option",
			"For a planning-only request, leave the build out of the question.",
			"Commit authority stays its own decision",
		]);
	});

	it("the build needs the written record, and asks again when it no longer fits", () => {
		expectAll(rule(), [
			"`Build authorized by the developer <date>: contract <slice-id>, approved copy <content_hash>, branch <branch>, worktree <path>, from <commit>`",
			"With that line, implement asks nothing more about the build or about creating that branch and worktree.",
			"Ask for build authorization when the line is missing, when the slice file or `intent.md` has a later approved copy, when the branch or the worktree is another one, or when a commit after the starting commit is not this slice's own.",
			"Write the line only from the developer's answer to a question that named the build.",
		]);
		expect(read(WORKFLOW)).toContain(
			"before creating a branch or worktree (unless a recorded build authorization names it) or making a GitHub write",
		);
	});

	it("the slice's own commit does not ask for the build again", () => {
		expectAll(rule(), [
			"The slice's own commit is the only one listed, and its first bracket is exactly `<feature-slug>/<slice-id>`, from the trailer `Odin-Slice: <feature-slug>/<slice-id>`",
			"Two commits, or any other bracket, means ask; a failed command is broken, never empty.",
		]);
		expect(read("skills/implement/SKILL.md")).toContain(
			"exactly one commit (shared **Lanes**), and the last paragraph of its message carries the trailer `Odin-Slice: <feature-slug>/<slice-id>`",
		);
		expect(read("skills/commit/SKILL.md")).toContain(
			"keep an `Odin-Slice:` or `Review:` trailer",
		);
	});

	it("the documented git log tells the slice's own commit from a look-alike", () => {
		const format = rule().match(/`git log --format='([^']+)'/)?.[1];
		const repo = mkdtempSync(join(tmpdir(), "odin-slice-trailer-"));
		const commit = (file, ...paragraphs) => {
			writeFileSync(join(repo, file), "x\n");
			git(repo, "add", file);
			git(repo, "commit", "-q", ...paragraphs.flatMap((p) => ["-m", p]));
		};
		try {
			initRepo(repo, { odin: true });
			commit(
				"a",
				"feat: totals",
				"Red: B1 failed",
				"Odin-Slice: cart/s1\nCo-Authored-By: T <t@example.com>",
			);
			commit("b", "chore: bump aws1 and s1 bucket");
			commit(".odin/c", "docs: approve s1");
			const log = git(
				repo,
				"log",
				`--format=${format}`,
				"HEAD~3..HEAD",
				"--",
				":(top)",
				":(top,exclude).odin",
			);
			expect(log.split("\n").map((line) => line.replace(/^\S+ /, ""))).toEqual([
				"chore: bump aws1 and s1 bucket [] []",
				"feat: totals [cart/s1] []",
			]);
		} finally {
			rmSync(repo, { recursive: true, force: true });
		}
	});

	it("both files have the Developer Context heading before the approval", () => {
		expect(rule()).toContain(
			"Give `intent.md` and the slice file their own `## Developer Context` heading, even with nothing under it, before you record the approval",
		);
		expect(read("skills/design/SKILL.md")).toContain(
			"every other section goes in `intent.md`, with its own `## Developer Context` heading, even when empty",
		);
		expect(read("skills/implement/SKILL.md")).toContain(
			"the research as `parent`, each with its own `## Developer Context` heading",
		);
	});

	it("commit authority has its own line, with its limits", () => {
		expectAll(rule(), [
			"`Commits authorized by the developer <date>: feature <slug>, branch <branch>`",
			"It covers the commits of this feature's slices on that branch",
			"It does not cover another branch or feature, a deep-review fix commit, a push, a merge or any cleanup.",
			"That question says that a yes covers one commit for each slice of this feature on that branch.",
			"Write it only from a yes to a question that named every slice of the feature.",
			"An answer about one slice covers that slice only",
			"never write the feature line, and ask again for the next slice",
		]);
	});

	it("each approval question covers the build, once", () => {
		expect(read("skills/revise/SKILL.md")).toContain(
			"The same question asks for the build of the revised contract (shared **Build authorization**); the earlier authorization covered the old one.",
		);
		expect(read("skills/design/SKILL.md")).toContain(
			"Ask nothing here: the user approves once, at step 5.",
		);
		expectAll(read("skills/implement/SKILL.md"), [
			"It says that the yes authorizes the build; then write the build line (**Building On The Approval**).",
			"The question says that the yes authorizes the build of those fixes on the reviewed branch; then write the build line for `fix<N>`",
		]);
	});

	it("design, revise, implement and plan point to the rule", () => {
		for (const skill of ["design", "revise", "implement", "plan"])
			expect
				.soft(read(`skills/${skill}/SKILL.md`), skill)
				.toContain("**Build authorization**");
		expect(read("skills/design/SKILL.md")).not.toMatch(
			/implement agrees the workspace and build authorization first/,
		);
		expect(read("skills/implement/SKILL.md")).toContain(
			"asks the developer only for what is not already recorded",
		);
	});
});

describe("Slice 0 is asked only when the agent recommends it", () => {
	it("design records the reason and goes on otherwise", () => {
		expectAll(read("skills/design/SKILL.md"), [
			'Ask the developer "Slice 0: prep refactor?" only when you recommend yes',
			"Otherwise ask nothing: record the `seam-fit:` line and your reason in Developer Context as your own choice, show both in the summary that confirms the approach, and go on.",
		]);
	});
});

describe("the new rules are plain", () => {
	it("no em dash in the approval rule", () => {
		expect(
			between(APPROVALS, "## Building On The Approval", "## Slice Candidate"),
		).not.toContain("—");
	});
});
