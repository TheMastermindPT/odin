// tests/odin-run-trials-asked.test.mjs: the morning after a night that built s2 on s1 and s3
// on s2 (src/run-trial-end.ts, night-notes.ts). The rules behind every case: the developer is
// asked from the lowest slice up; a yes to an unchanged contract keeps every proof and moves
// the feature's branch to that work; a drop takes with it what stands on it; and the question
// says what the slice does and what else is checked out. What the night left is made without
// its sessions (builtTrial). `odin run` settles a trial at its start, which the cases with
// `run` show; the others call that step alone. The real `claude` is never called.

import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recordApproval } from "../skills/_shared/approval.mjs";
import { runCli } from "../src/cli.ts";
import { planAt } from "../src/run-decision.ts";
import { openTrial } from "../src/run-trial.ts";
import { settleTrial } from "../src/run-trial-end.ts";
import { isOldTrial, trialsIn } from "../src/trial-branch.ts";
import { commit, S1, S2, sliceText } from "./helpers/next-fixtures.mjs";
import {
	accept,
	approveS2,
	branchOf,
	builtTrial,
	DOC,
	inSession,
	isThere,
	pick,
	provenOn,
	s1Proven,
	s2Proven,
	TRIAL,
	tip,
} from "./helpers/night-fixtures.mjs";
import { atCall, nightOff, nightOn, run } from "./helpers/run-window.mjs";
import { git, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-run-trials-asked-");
afterEach(clean);

const S3 = ".odin/artifacts/features/alpha/slices/03-s3.md";
const THIRD = "trial/alpha-s3";

/** The morning after a night that built s2 on s1 and s3 on s2. */
const morning = () => {
	const w = builtTrial(temp(), { later: "[s2, s3]" });
	put(w.main, S3, sliceText({ ...DOC, contracts: ["s3-v1"] }));
	expect(openTrial(w.dir, "s3")).toEqual({ branch: THIRD });
	const T = inSession(w, "s3", () => commit(w.dir, "src/c.mjs", "c\n", "s3"));
	provenOn(w, { file: S3, slice: "s3-v1", base: w.Z, commit: T });
	return { ...w, T };
};
const approveThird = (w) =>
	expect(recordApproval(join(w.main, S3), ["s3-v1"], w.main).decision).toBe(
		"recorded",
	);
/** What `odin run` asks next, after it settled the trials. */
const settled = (w) => {
	settleTrial(w.dir);
	const { state, label, lead, decisionNotes } = planAt(w.dir, []);
	return { state, label, lead, notes: decisionNotes.join(" ") };
};

it(
	"each is asked from the lowest up, and a yes to it keeps all its proofs",
	() => {
		const w = morning();
		accept(w, S1, w.Y);
		const contract = settled(w);
		expect(contract.state).toBe("approve");
		expect(contract.notes).toContain("s2 is a trial of the night");
		expect(contract.notes).toContain("built s3 on it");
		approveS2(w);
		expect(settled(w)).toMatchObject({
			state: "accept-owed",
			label: "alpha s2",
		});
		expect(tip(w, "feat/s1")).toBe(w.Z);
		expect(isThere(w, TRIAL)).toBe(false);
		expect(tip(w, THIRD)).toBe(w.T);
		expect(accept(w, S2, w.Z).data.decision).toBe("recorded");
		expect(settled(w).notes).toContain("s3 is a trial of the night");
		approveThird(w);
		expect(settled(w)).toMatchObject({
			state: "accept-owed",
			label: "alpha s3",
			// Also the last one, with no trial left, says what it does.
			lead: expect.stringMatching(/^s3 does this: /),
		});
		expect(tip(w, "feat/s1")).toBe(w.T);
		expect(accept(w, S3, w.T).data.decision).toBe("recorded");
	},
	TIMEOUT,
);

describe("the question", () => {
	const questionOf = (stop) =>
		JSON.parse(stop.data.asked).questions[0].question;

	it(
		"about s1 begins with what it does, and says that the app holds the later work too",
		() => {
			const w = morning();
			const question = questionOf(run(w));
			expect(question).toMatch(
				/^s1 does this: .*\nalpha s1: do you accept the result\? Its proofs are complete, and its reviews found no problem\./,
			);
			for (const noise of ["odin accept", "reviewer", w.Y.slice(0, 7)])
				expect(question).not.toContain(noise);
			expect(question).toContain("holds the night's work on s2 and s3 too");
			expect(question).toContain("git switch feat/s1 shows s1 alone");
		},
		TIMEOUT,
	);

	it(
		"about a contract lists what it promises, and says once that it is a trial",
		() => {
			const w = morning();
			accept(w, S1, w.Y);
			const stop = run(w);
			const question = questionOf(stop);
			expect(question).toContain(
				"\nalpha: do you approve this contract?\nIt promises:\n- It works.\n- It works.\nA yes covers",
			);
			expect(question).not.toContain("odin approve");
			expect(question).not.toContain(w.Z.slice(0, 7));
			// In the terminal each of them has a line too.
			expect(stop.text).toContain("\n   - It works.\n");
			expect(question).toContain(`A yes covers ${S2}. s2 is a trial`);
			expect(question.split("is a trial of the night")).toHaveLength(2);
			expect(question).not.toContain("Procedure #");
		},
		TIMEOUT,
	);
});

it(
	"a choice of s2 turned round is changed there, and makes s3 old: its question says so before",
	() => {
		const w = morning();
		nightOn(w.main);
		const words = ["--what=Which first?", "--took=old", "--instead=new"];
		const more = ["--why=as today", "--undo=a line", "--rests-above=no"];
		const args = ["night", "took", "--slice=s2", "--kind=product"];
		runCli([...args, ...words, ...more], { cwd: w.dir });
		nightOff(w.main);
		accept(w, S1, w.Y);
		const stop = run(w);
		expect(stop.data.asked).toContain(
			"The night built s3 on s2: when you turn this round, it is put on the changed s2 and owes its proofs again.",
		);
		pick(w, stop, "2. Turn it round");
		let branch;
		const changes = atCall(w, 1, () => {
			branch = branchOf(w.dir);
			commit(w.dir, "src/b.mjs", "new\n", "s2 turned");
			w.claude.end();
		});
		run(w, ["--max-steps", "1"], { during: [changes] });
		expect(branch).toBe(TRIAL);
		const third = trialsIn(w.dir).find(({ slice }) => slice.id === "s3");
		expect(isOldTrial(third)).toBe(true);
	},
	TIMEOUT,
);

describe("the lowest of two trials", () => {
	it(
		"dropped takes the other with it",
		() => {
			const w = morning();
			accept(w, S1, w.Y);
			const { exitCode, text } = pick(w, run(w), "3. Drop the trial");
			expect(exitCode).toBe(0);
			for (const sha of [w.Z, w.T]) expect(text).toContain(sha.slice(0, 7));
			expect([TRIAL, THIRD].some((name) => isThere(w, name))).toBe(false);
			expect(branchOf(w.dir)).toBe("feat/s1");
			expect(settled(w).notes).not.toContain("trial of the night");
		},
		TIMEOUT,
	);

	it(
		"on an s1 that changed since is put on the new one, and the other after it, one at a time",
		() => {
			const w = morning();
			git(w.dir, "switch", "-q", "feat/s1");
			w.F = commit(w.dir, "src/a.mjs", "export const a = 3;\n", "s1 again");
			s1Proven(w, w.F);
			accept(w, S1, w.F);
			approveS2(w);
			settleTrial(w.dir);
			const Z = tip(w, "feat/s1");
			expect(git(w.main, "rev-parse", `${Z}^`)).toBe(w.F);
			expect(tip(w, THIRD)).toBe(w.T);
			s2Proven(w, Z);
			expect(accept(w, S2, Z).data.decision).toBe("recorded");
			expect(settled(w).notes).toContain("built on an old s2");
			approveThird(w);
			settleTrial(w.dir);
			const T = tip(w, "feat/s1");
			expect(git(w.main, "rev-parse", `${T}^`)).toBe(Z);
			expect(git(w.main, "show", "--name-only", "--format=", T)).toBe(
				"src/c.mjs",
			);
		},
		TIMEOUT,
	);

	it(
		"whose move was cut off after the branch moved is moved to the end by the next run",
		() => {
			const w = morning();
			accept(w, S1, w.Y);
			approveS2(w);
			git(w.main, "update-ref", "refs/heads/feat/s1", w.Z);
			expect(run(w).data.asked).toContain("s2: do you accept the result?");
			expect(isThere(w, TRIAL)).toBe(false);
			expect(tip(w, "feat/s1")).toBe(w.Z);
			expect(tip(w, THIRD)).toBe(w.T);
			expect(git(w.dir, "status", "--porcelain")).toBe("");
		},
		TIMEOUT,
	);
});
