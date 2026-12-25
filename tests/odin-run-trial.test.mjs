// tests/odin-run-trial.test.mjs: a slice that the night builds before the developer approved
// its contract (src/run-trial.ts). The rules behind every case: it is an ordinary slice file
// that stays unapproved, on a branch of its own, and nothing reads it as approved or
// accepted; it starts only after a contract review that every reader ended without a
// blocker; and once the developer approves it unchanged, its proofs count, since commit and
// contract are the same. The real `claude` is never called.

import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recordApproval } from "../skills/_shared/approval.mjs";
import { reviewShard } from "../skills/_shared/review-record.mjs";
import { contractHash } from "../skills/_shared/test-contract.mjs";
import {
	commit,
	next,
	odin,
	passedAt,
	S1,
	S2,
	sliceText,
} from "./helpers/next-fixtures.mjs";
import { ROLES, reviewedAt } from "./helpers/review-fixtures.mjs";
import {
	atCall,
	build,
	nightOff,
	nightOn,
	run,
	turn,
	twoWorktrees,
} from "./helpers/run-window.mjs";
import { commonDirOf, git, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-trial-");
afterEach(clean);

const TRIAL = "trial/alpha-s2";
const DOC = { contracts: ["s2-v1"], buildBranch: "", status: "in-review" };

/** Slice s1 proven, with clear reviews, not accepted; s2 is planned; the night is on. */
const world = () => {
	const w = twoWorktrees(temp(), { intent: { later: "[s2]" } });
	build(w);
	const Y = git(w.dir, "rev-parse", "HEAD");
	const X = git(w.main, "rev-parse", "HEAD");
	passedAt(w.main, Y, { base: X });
	reviewedAt(w.main, { slice: "parse-v1", file: S1, base: X, commit: Y });
	nightOn(w.main);
	return { ...w, X, Y };
};

/** What the hook keeps of a review of the contract, by each of `roles`. */
const intentReviews = (w, roles = ROLES, fields = {}) => {
	const file = reviewShard(commonDirOf(w.dir), w.dir);
	mkdirSync(dirname(file), { recursive: true });
	for (const role of roles)
		appendFileSync(
			file,
			`${JSON.stringify({
				...{ schema: 1, at: new Date().toISOString(), kind: "review", role },
				...{ agent_id: role, via: "stop", packet_sha256: null, mode: "intent" },
				...{ candidate: null, read: "unknown-packet", result: "read" },
				...{ doubt: null, inspection: "complete", blockers: 0, concerns: 1 },
				...{ suggestions: 0, needs_run: 0, ...fields },
			})}\n`,
		);
};

/** The nth call writes the contract of s2, and `review` is what its readers said. */
const designs = (w, n, review = () => intentReviews(w)) =>
	atCall(w, n, () => {
		put(w.main, S2, sliceText(DOC));
		review();
		w.claude.end();
	});

/** The nth call builds s2, proves it and has it reviewed. */
const builds = (w, n) =>
	atCall(w, n, () => {
		const Z = commit(w.dir, "src/b.mjs", "b\n", "s2");
		const contract = contractHash(s2Text(w), "s2-v1");
		passedAt(w.main, Z, { slice: "s2-v1", base: w.Y, contract });
		reviewedAt(w.main, { slice: "s2-v1", file: S2, base: w.Y, commit: Z });
		w.claude.end();
	});

const branchOf = (dir) => git(dir, "branch", "--show-current");
const tip = (w, branch) => git(w.main, "rev-parse", branch);
const isThere = (w, branch) => git(w.main, "branch", "--list", branch) !== "";
const s2Text = (w) => readFileSync(join(w.main, S2), "utf-8");
const approve = (w) =>
	expect(recordApproval(join(w.main, S2), ["s2-v1"], w.main).decision).toBe(
		"recorded",
	);
const accept = (w, file, sha) =>
	odin(w.main, ["accept", file, "--commit", sha]).envelope;

/** The night that designs s2 and builds it as a trial, and its commit. */
const trialNight = () => {
	const w = world();
	const stop = run(w, [], { during: [designs(w, 1), builds(w, 2)] });
	return { ...w, stop, Z: git(w.dir, "rev-parse", "HEAD") };
};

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
		["no reader said anything", () => {}],
		["one reader is missing", (w) => intentReviews(w, ROLES.slice(1))],
		[
			"a reader found a blocker",
			(w) => {
				intentReviews(w);
				intentReviews(w, [ROLES[1]], { blockers: 1 });
			},
		],
		[
			"a reader did not finish",
			(w) => intentReviews(w, ROLES, { inspection: "incomplete" }),
		],
	])(
		"never when %s: the contract goes back to a session, and then waits",
		(_, review) => {
			const w = world();
			const again = (n) => designs(w, n, () => review(w));
			const stop = run(w, [], { during: [again(1), again(2), again(3)] });
			expect(
				w.claude
					.calls()
					.slice(1)
					.map((c) => c.prompt),
			).toEqual(Array(2).fill(`/odin:design ${w.main}/${S2}`));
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

	it(
		"does not move a feature's branch that went on without it",
		() => {
			const w = trialNight();
			nightOff(w.main);
			accept(w, S1, w.Y);
			git(w.main, "switch", "-q", "feat/s1");
			const F = commit(w.main, "docs/n.md", "n\n", "more");
			git(w.main, "switch", "-q", "main");
			approve(w);
			const stop = run(w);
			expect(stop.exitCode).toBe(2);
			expect(stop.told).toContain("feat/s1 went on");
			expect(tip(w, "feat/s1")).toBe(F);
			expect(tip(w, TRIAL)).toBe(w.Z);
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
