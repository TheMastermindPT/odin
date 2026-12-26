// tests/odin-run-trial.test.mjs: a slice that the night builds before the developer approved
// its contract (src/run-trial.ts). The rules behind every case: it is an ordinary slice file
// that stays unapproved, on a branch of its own, and nothing reads it as approved or
// accepted; it starts only after a contract review that every reader ended without a
// blocker; and once the developer approves it unchanged, its proofs count, since commit and
// contract are the same. The real `claude` is never called.

import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recordApproval } from "../skills/_shared/approval.mjs";
import { INTENT, next, S1, S2, sliceText } from "./helpers/next-fixtures.mjs";
import {
	accept,
	approveS2 as approve,
	branchOf,
	builds,
	DOC,
	designs,
	intentReviews,
	isThere,
	trialNight as nightWithTrial,
	reviewsOf,
	s1Proven,
	s2Text,
	TRIAL,
	tip,
	waitingWorld,
} from "./helpers/night-fixtures.mjs";
import { ROLES } from "./helpers/review-fixtures.mjs";
import {
	atCall,
	build,
	nightOff,
	nightOn,
	run,
	turn,
	twoWorktrees,
} from "./helpers/run-window.mjs";
import { git, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-trial-");
afterEach(clean);

const world = () => waitingWorld(temp());
const trialNight = () => nightWithTrial(temp());

describe("the night builds a contract that nobody approved", () => {
	it(
		"on a branch of its own, tells the session what it is, and stops when it is proven",
		() => {
			const w = trialNight();
			const [design, work, ...more] = w.claude.calls();
			expect(more).toEqual([]);
			expect(design.prompt).toMatch(/^\/odin:design .* s2$/);
			expect(work.prompt).toBe(`/odin:implement ${w.main}/${S2}`);
			expect(work.system).toMatch(/s2 is not approved: .* a trial/);
			// The question it stops at is about the slice below the trial, never the trial's.
			expect(w.stop.data).toMatchObject({
				stopped: "person",
				asked: expect.stringContaining("s1: do you accept the result?"),
			});
			expect(branchOf(w.dir)).toBe(TRIAL);
			expect(tip(w, "feat/s1")).toBe(w.Y);
			expect(w.Z).not.toBe(w.Y);
			expect(s2Text(w)).toContain(`build_branch: ${TRIAL}\n`);
		},
		TIMEOUT,
	);

	it(
		"and nothing reads it as approved or accepted",
		() => {
			const w = trialNight();
			expect(next(w.dir).envelope.data.state).toBe("approve");
			expect(accept(w, S2, w.Z).data).toMatchObject({
				decision: "refused",
				reason: "its contract has no approval",
			});
			// Another run of the same night starts nothing over it.
			expect(run(w).data.asked).toContain("s1: do you accept the result?");
			expect(w.claude.calls()).toHaveLength(2);
			expect(git(w.main, "branch", "--list", "trial/*").trim()).toContain(
				TRIAL,
			);
		},
		TIMEOUT,
	);

	it.each([
		[
			"no reader said anything",
			() => {},
			{ more: 1, why: "no reviewer's report names this text" },
		],
		[
			"one reader is missing",
			(w) => intentReviews(w, ROLES.slice(1)),
			{ more: 1, why: `no report of ${ROLES[0]} names this text` },
		],
		[
			"a reader found a blocker",
			(w) => {
				intentReviews(w);
				intentReviews(w, [ROLES[1]], { blockers: 1 });
			},
			{ more: 2, why: `${ROLES[1]} found 1 blocker` },
		],
		[
			"an example changed after all three read it",
			(w) => {
				intentReviews(w);
				put(w.main, S2, s2Text(w).replace("1 -> 1", "1 -> 2"));
			},
			{ more: 1, why: "no reviewer's report names this text" },
		],
		[
			"a reader did not finish",
			(w) => intentReviews(w, ROLES, { inspection: "incomplete" }),
			{ more: 2, why: `${ROLES[0]} did not read it to the end` },
		],
	])(
		"never when %s: the contract goes back to a session, then waits, and the run says why",
		(_, review, { more, why }) => {
			const w = world();
			const again = (n) => designs(w, n, () => review(w));
			const stop = run(w, [], { during: [again(1), again(2), again(3)] });
			expect(
				w.claude
					.calls()
					.slice(1)
					.map((c) => c.prompt),
			).toEqual(Array(more).fill(`/odin:design ${w.main}/${S2}`));
			expect(stop.said.filter((l) => l.includes(`not built: ${why}`))).toEqual([
				expect.stringContaining("alpha s2"),
			]);
			expect(stop.data.state).toBe("approve");
			expect(branchOf(w.dir)).toBe("feat/s1");
			expect(isThere(w, TRIAL)).toBe(false);
		},
		TIMEOUT,
	);

	it(
		"never by day",
		() => {
			const w = world();
			nightOff(w.main);
			put(w.main, S2, sliceText(DOC));
			intentReviews(w);
			run(w);
			expect(w.claude.calls()).toEqual([]);
			expect(branchOf(w.dir)).toBe("feat/s1");
		},
		TIMEOUT,
	);
});

describe("the morning after a trial", () => {
	it(
		"asks for the slice before it first, then for the contract; approved unchanged, its proofs count and the feature's branch holds it",
		() => {
			const w = trialNight();
			nightOff(w.main);
			const first = run(w);
			expect(first.data.asked).toContain("s1: do you accept the result?");
			expect(accept(w, S1, w.Y).data.decision).toBe("recorded");
			const second = run(w);
			expect(second.data.state).toBe("approve");
			expect(second.data.asked).toContain(`s2 is a trial of the night`);
			expect(second.data.asked).toContain(w.Z.slice(0, 7));
			approve(w);
			const third = run(w);
			expect(third.data.asked).toContain("s2: do you accept the result?");
			expect(third.data.state).toBe("accept-owed");
			expect(branchOf(w.dir)).toBe("feat/s1");
			expect(tip(w, "feat/s1")).toBe(w.Z);
			expect(isThere(w, TRIAL)).toBe(false);
			expect(s2Text(w)).toContain("build_branch: feat/s1\n");
			expect(git(w.dir, "status", "--porcelain")).toBe("");
			expect(accept(w, S2, w.Z).data.decision).toBe("recorded");
			expect(w.claude.calls()).toHaveLength(2);
		},
		TIMEOUT,
	);

	it(
		"approved with a changed behaviour, it owes its proofs again",
		() => {
			const w = trialNight();
			nightOff(w.main);
			accept(w, S1, w.Y);
			put(w.main, S2, s2Text(w).replace("1 -> 1", "1 -> 2"));
			approve(w);
			const stop = run(w, ["--max-steps", "1"]);
			expect(stop.said.join("\n")).toContain("preflight");
			expect(accept(w, S2, w.Z).data.decision).toBe("refused");
		},
		TIMEOUT,
	);
});

describe("the first slice of a feature whose intent is approved", () => {
	/** s1 designed and never approved; the worktree is on the feature's own branch. */
	const unapproved = () => {
		const w = twoWorktrees(temp());
		const evidence = ".odin/evidence/features/alpha/slices/01-s1";
		rmSync(join(w.main, evidence), { recursive: true });
		put(w.main, S1, sliceText({ buildBranch: "", status: "in-review" }));
		git(w.dir, "switch", "-q", "-c", "feat/alpha");
		reviewsOf(w, { file: S1, slice: "parse-v1" });
		nightOn(w.main);
		w.X = git(w.dir, "rev-parse", "HEAD");
		return w;
	};
	const FIRST = "trial/alpha-s1";

	it(
		"is built as a trial on the feature's branch, and approved it is that branch",
		() => {
			const w = unapproved();
			const works = atCall(w, 1, () => {
				build(w);
				s1Proven(w, git(w.dir, "rev-parse", "HEAD"));
				w.claude.end();
			});
			const stop = run(w, [], { during: [works] });
			const [call] = w.claude.calls();
			expect(call.prompt).toBe(`/odin:implement ${w.main}/${S1}`);
			expect(call.system).toMatch(/s1 is not approved: .* a trial/);
			expect(branchOf(w.dir)).toBe(FIRST);
			expect(tip(w, "feat/alpha")).toBe(w.X);
			expect(stop.data.state).toBe("approve");
			expect(stop.data.asked).toContain("s1 is a trial of the night");
			nightOff(w.main);
			recordApproval(join(w.main, S1), ["parse-v1"], w.main);
			const next = run(w);
			expect(next.data.asked).toContain("s1: do you accept the result?");
			expect(branchOf(w.dir)).toBe("feat/alpha");
			expect(isThere(w, FIRST)).toBe(false);
			expect(tip(w, "feat/alpha")).not.toBe(w.X);
		},
		TIMEOUT,
	);

	it(
		"but not from a branch that is not the feature's",
		() => {
			const w = unapproved();
			git(w.dir, "switch", "-q", "feat/s1");
			const elsewhere = { buildBranch: "feat/s1", status: "in-review" };
			put(w.main, S1, sliceText(elsewhere));
			const stop = run(w, [], { most: 30_000 });
			expect(w.claude.calls()).toEqual([]);
			expect(stop.said.join("\n")).toContain("cannot be built as a trial");
		},
		TIMEOUT,
	);
});

describe("a design session of the night that changes the approved intent", () => {
	const added = (w, fill) => {
		const path = join(w.main, INTENT);
		const text = readFileSync(path, "utf-8");
		const [head] = text.split("## Developer Context");
		fill(path, text.replace(head, `${head}## Decisions\n\n- D9: new.\n\n`));
	};
	const reopens = (w, n) =>
		atCall(w, n, () => {
			put(w.main, S2, sliceText(DOC));
			intentReviews(w);
			w.intent = readFileSync(join(w.main, INTENT), "utf-8");
			added(w, (path, text) => writeFileSync(path, text));
			w.claude.end();
		});

	it(
		"is told once what it changed, takes it back, and the night goes on",
		() => {
			const w = world();
			const takesBack = atCall(w, 2, () => {
				writeFileSync(join(w.main, INTENT), w.intent);
				w.claude.end();
			});
			run(w, [], { during: [reopens(w, 1), takesBack, builds(w, 3)] });
			const [design, again, work] = w.claude.calls();
			expect(again).toMatchObject({ turn: "--resume", id: design.id });
			expect(again.prompt).toContain("intent.md");
			expect(again.prompt).toContain("D9: new.");
			expect(work.prompt).toBe(`/odin:implement ${w.main}/${S2}`);
		},
		TIMEOUT,
	);

	it(
		"when it leaves it so, the feature waits for the developer",
		() => {
			const w = world();
			const stop = run(w, [], { during: [reopens(w, 1), ...turn(w, 2)] });
			expect(stop.data.state).toBe("re-approve");
			expect(w.claude.calls()).toHaveLength(2);
			run(w);
			expect(w.claude.calls()).toHaveLength(2);
		},
		TIMEOUT,
	);
});

it(
	"a session of a trial that asks leaves its question to the morning like any other",
	() => {
		const w = world();
		const aside = `ODIN-QUESTION {"aside":true,"questions":[{"question":"Which?","header":"Q","multiSelect":false,"options":[{"label":"A"},{"label":"B"}]}]}`;
		const stop = run(w, [], { during: [designs(w, 1), ...turn(w, 2, aside)] });
		expect(stop.data).toMatchObject({ stopped: "question" });
		expect(branchOf(w.dir)).toBe(TRIAL);
	},
	TIMEOUT,
);
