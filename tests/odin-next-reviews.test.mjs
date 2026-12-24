// tests/odin-next-reviews.test.mjs: when `odin next` still sees a review or a validation.
//   - A fix accepted again on an earlier slice only: the reviews of the last slice's range
//     stay in it, and the fix commit is not a later slice's work.
//   - `.odin/` in git: a commit of Odin's own records (src/record-commits.ts) makes no
//     review, validation or proof old; a commit that touches anything else does.
//   - The fast lane once every slice is accepted.

import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { recordAcceptance } from "../skills/_shared/acceptance.mjs";
import { postBuild } from "../src/next-state.ts";
import { isRecordCommit, workUnder } from "../src/record-commits.ts";
import {
	approved,
	commit,
	INTENT,
	next,
	odin,
	passedAt,
	perform,
	preflightAt,
	redAt,
	review,
	S1,
	S2,
	short,
	sliceText,
	validation,
	withRunner,
	world,
} from "./helpers/next-fixtures.mjs";
import { git, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-next-reviews-");
afterEach(clean);

const S3 = ".odin/artifacts/features/alpha/slices/03-s3.md";
const VALIDATE = `/odin:validate ${INTENT}`;
const fixOf = (name) => `Review: .odin/artifacts/reviews/${name}.md`;

const stateOf = (dir, args) => next(dir, args).envelope.data?.state;
const headOf = (dir) => git(dir, "rev-parse", "HEAD");
const accept = (dir, slice, sha) =>
	recordAcceptance(join(dir, slice), sha, dir);

/** Slice `contract` in the file `rel`, approved, built on feat/s1 on files of its own. */
const planned = (dir, rel, contract, { file, lane = "normal" }) =>
	approved(
		dir,
		rel,
		sliceText({ contracts: [contract], lane }).replace("src/a.mjs", file),
		[contract],
	);

/** Two slices on feat/s1, each proven and accepted at its own commit, Y and Y2. */
const twoSlices = ({ intent = {}, lane = "normal", proofs = true } = {}) => {
	const w = world(temp(), { intent: { lane, ...intent }, slice: { lane } });
	if (proofs) passedAt(w.dir, w.Y, { base: w.X });
	accept(w.dir, S1, w.Y);
	planned(w.dir, S2, "s2-v1", { file: "src/b.mjs", lane });
	const Y2 = commit(w.dir, "src/b.mjs", "b\n", "s2");
	if (proofs) passedAt(w.dir, Y2, { slice: "s2-v1", base: w.Y });
	accept(w.dir, S2, Y2);
	return { ...w, Y2 };
};

const reviewAt = (dir, name, sha, status) =>
	review(dir, name, { branch: "feat/s1", commit: sha, status });

/** twoSlices, a blocked review r1 at Y2, and its fix F in s1's write-set only, s1
    accepted again there and s2 still at Y2. */
const fixedEarlier = (options) => {
	const w = twoSlices(options);
	reviewAt(w.dir, "r1", w.Y2, "blocked");
	const F = commit(w.dir, "src/a.mjs", "fixed\n", "fix", fixOf("r1"));
	accept(w.dir, S1, F);
	return { ...w, F };
};

describe("a fix accepted again on an earlier slice only", () => {
	it.each([
		["with", true],
		["without", false],
	])(
		"%s preflights on record, the chain goes on: a second review, the cap, validation, the PR",
		(_, proofs) => {
			const w = fixedEarlier({ proofs });
			expect(stateOf(w.dir)).toBe("deep-review-owed");
			reviewAt(w.dir, "r2", w.F, "blocked");
			expect(stateOf(w.dir)).toBe("review-cap");
			reviewAt(w.dir, "r2", w.F, "clear");
			expect(next(w.dir).envelope.next).toBe(VALIDATE);
			validation(w.dir, "v", { parent: INTENT, verdict: "fail" });
			expect(stateOf(w.dir)).toBe("validation-failed");
			validation(w.dir, "v", { parent: INTENT, verdict: "pass" });
			expect(stateOf(w.dir)).toBe("pr-confirm");
		},
		TIMEOUT,
	);

	it(
		"an open blocker comes before the design of a planned slice",
		() => {
			const w = fixedEarlier({ intent: { later: "[s3]" } });
			expect(stateOf(w.dir)).toBe("deep-review-owed");
			reviewAt(w.dir, "r2", w.F, "blocked");
			expect(stateOf(w.dir)).toBe("review-cap");
			reviewAt(w.dir, "r2", w.F, "clear");
			expect(stateOf(w.dir)).toBe("slice-owed");
		},
		TIMEOUT,
	);

	it(
		"--slice of the last slice sees the reviews too",
		() => {
			const w = fixedEarlier();
			reviewAt(w.dir, "r2", w.F, "blocked");
			expect(stateOf(w.dir, ["--slice", "s2"])).toBe("review-cap");
		},
		TIMEOUT,
	);

	it(
		"a second fix, on the last slice, keeps the blocked review of the first one",
		() => {
			const w = fixedEarlier();
			reviewAt(w.dir, "r2", w.F, "blocked");
			const F2 = commit(w.dir, "src/b.mjs", "fixed\n", "fix 2", fixOf("r2"));
			accept(w.dir, S2, F2);
			const { envelope } = next(w.dir);
			expect(envelope.data.state).toBe("review-cap");
			expect(envelope.data.gate.evidence.join()).toContain("r2.md");
		},
		TIMEOUT,
	);

	it(
		"in the fast lane, before the last slice is accepted, too",
		() => {
			const w = world(temp(), {
				intent: { lane: "fast" },
				slice: { lane: "fast" },
			});
			passedAt(w.dir, w.Y, { base: w.X });
			planned(w.dir, S2, "s2-v1", { file: "src/b.mjs", lane: "fast" });
			const Y2 = commit(w.dir, "src/b.mjs", "b\n", "s2");
			passedAt(w.dir, Y2, { slice: "s2-v1", base: w.Y });
			// Each fix round has its contract, so the proofs at Y2 still stand.
			const rounds = ["r1", "r2"].map(
				(r, i) =>
					`\n#### Test Contract: fix${i + 1}\n\n${fixOf(r)}\n\n- **Behavior B${i + 8}**: It holds.\n  - Example: 1 -> 1.\n`,
			);
			put(
				w.dir,
				S2,
				`${sliceText({ contracts: ["s2-v1"], lane: "fast" }).replace("src/a.mjs", "src/b.mjs")}${rounds.join("")}`,
			);
			reviewAt(w.dir, "r1", Y2, "blocked");
			const F = commit(w.dir, "src/a.mjs", "fixed\n", "fix", fixOf("r1"));
			accept(w.dir, S1, F);
			reviewAt(w.dir, "r2", F, "blocked");
			const F2 = commit(w.dir, "src/b.mjs", "again\n", "fix 2", fixOf("r2"));
			for (const [slice, at, base, b] of [
				["fix1", F, Y2, "B8"],
				["fix2", F2, F, "B9"],
			]) {
				preflightAt(w.dir, at, "acceptable", { slice, base });
				redAt(w.dir, at, b, { slice, base, test: `tests/f.test.mjs::${b}` });
			}
			// s1 stands at F, past s2's own work: the review of F is still in s2's range.
			expect(stateOf(w.dir)).toBe("review-cap");
		},
		TIMEOUT,
	);
});

describe("the slice after such a fix", () => {
	/** fixedEarlier, its fix reviewed clear, and s3 approved on the same branch. */
	const withThird = () => {
		const w = fixedEarlier();
		reviewAt(w.dir, "r2", w.F, "clear");
		planned(w.dir, S3, "s3-v1", { file: "src/c.mjs" });
		return w;
	};

	it(
		"is not built by the fix commit, and starts at it",
		() => {
			const w = withThird();
			const owed = next(w.dir).envelope;
			expect(owed.data.state).toBe("build-owed");
			expect(owed.next).toBe(`/odin:implement ${S3}`);
			const C = commit(w.dir, "src/c.mjs", "c\n", "s3");
			const named = next(w.dir).envelope;
			expect(named.data.state).toBe("preflight-owed");
			for (const line of [
				named.next,
				`odin preflight --slice-file ${S3} --slice s3-v1 --candidate ${C}`,
			])
				expect(perform(w.dir, line).envelope.data).toMatchObject({
					base: w.F,
					candidate: C,
				});
		},
		TIMEOUT,
	);

	/** The third slice built on what is there, proven and accepted at its commit. */
	const acceptThird = (w) => {
		const C = commit(w.dir, "src/c.mjs", "c\n", "s3");
		passedAt(w.dir, C, { slice: "s3-v1", base: w.F });
		accept(w.dir, S3, C);
		return C;
	};

	it(
		"once accepted, still starts at the fix: its first fix round is reviewed again, no cap",
		() => {
			const w = withThird();
			const C = acceptThird(w);
			// The clear review of the fix was before this slice.
			expect(stateOf(w.dir)).toBe("more-or-finish");
			reviewAt(w.dir, "r3", C, "blocked");
			expect(stateOf(w.dir)).toBe("review-blocked");
			accept(
				w.dir,
				S3,
				commit(w.dir, "src/c.mjs", "fixed\n", "fix 2", fixOf("r3")),
			);
			expect(stateOf(w.dir)).toBe("deep-review-owed");
		},
		TIMEOUT,
	);

	it(
		"once accepted, does not close the block whose fix nobody reviewed",
		() => {
			const w = fixedEarlier();
			planned(w.dir, S3, "s3-v1", { file: "src/c.mjs" });
			acceptThird(w);
			const { envelope } = next(w.dir);
			expect(envelope.data.state).toBe("deep-review-owed");
			expect(envelope.data.gate.evidence.join()).toContain("r1.md");
		},
		TIMEOUT,
	);

	it(
		"keeps its own commits made before the fix in its range",
		() => {
			const w = twoSlices();
			reviewAt(w.dir, "r1", w.Y2, "blocked");
			planned(w.dir, S3, "s3-v1", { file: "src/c.mjs" });
			commit(w.dir, "src/c.mjs", "c\n", "s3");
			const F = commit(w.dir, "src/a.mjs", "fixed\n", "fix", fixOf("r1"));
			accept(w.dir, S1, F);
			const { envelope } = next(w.dir);
			expect(envelope.next).toContain(`--base ${w.Y2} --candidate ${F}`);
		},
		TIMEOUT,
	);
});

/** Feature alpha with `.odin/` in git, on feat/s1 past a main that has it too: base X,
    s1 not built. */
const trackedWorld = (options = {}) => {
	const w = world(temp(), { ...options, build: false });
	put(w.dir, ".gitignore", "node_modules/\n");
	git(w.dir, "add", "-A");
	git(w.dir, "commit", "-q", "-m", "track .odin");
	const X = headOf(w.dir);
	git(w.dir, "branch", "-f", "main", X);
	return { ...w, X };
};

const TESTS = 'it("B1: adds", () => {});\nit("B2: subtracts", () => {});\n';

/** Commits every file that changed; returns the new HEAD. */
const commitAll = (dir, ...message) => {
	git(dir, "add", "-A");
	git(dir, "commit", "-q", ...message.flatMap((m) => ["-m", m]));
	return headOf(dir);
};

/** trackedWorld with s1 built at Y, proven and accepted, the record committed (R). */
const trackedAccepted = () => {
	const w = trackedWorld();
	const Y = commit(w.dir, "tests/a.test.mjs", TESTS, "s1");
	passedAt(w.dir, Y, { base: w.X });
	accept(w.dir, S1, Y);
	return { ...w, Y, R: commitAll(w.dir, "record the acceptance") };
};

const report = (dir, name, { at, verdict = "pass", date = "2026-12-01" }) => {
	const path = validation(dir, name, { parent: INTENT, verdict, date });
	writeFileSync(
		path,
		`---\ndate: ${date}\nauthor: a\ncommit: c\nrepository: r\nstatus: ready\nverdict: ${verdict}\nparent: "${INTENT}"\n---\n\n- Review input: \`candidate_revision\`: \`${at}\`\n`,
	);
};

describe("with .odin/ in git, a commit of Odin's records only", () => {
	it(
		"keeps a clear review, and then the validation, whatever commits follow it",
		() => {
			const w = trackedAccepted();
			reviewAt(w.dir, "r", w.R, "clear");
			expect(next(w.dir).envelope.next).toBe(VALIDATE);
			const R2 = commitAll(w.dir, "the review");
			expect(next(w.dir).envelope.next).toBe(VALIDATE);
			report(w.dir, "v", { at: R2 });
			commitAll(w.dir, "the validation");
			const { envelope } = next(w.dir);
			expect(envelope.data.state).toBe("pr-confirm");
			// The report names R2, not the head: the question says which commits will do.
			expect(envelope.next).toContain(
				`${w.Y.slice(0, 12)} or a later commit that only adds Odin's own records`,
			);
		},
		TIMEOUT,
	);

	it(
		"keeps a blocked review blocked, and its fix round counted",
		() => {
			const w = trackedAccepted();
			reviewAt(w.dir, "r", w.R, "blocked");
			commitAll(w.dir, "the review");
			expect(stateOf(w.dir)).toBe("review-blocked");
			const F = commit(w.dir, "docs/n.md", "n\n", "fix", fixOf("r"));
			accept(w.dir, S1, F);
			commitAll(w.dir, "record it");
			expect(stateOf(w.dir)).toBe("deep-review-owed");
			reviewAt(w.dir, "r2", headOf(w.dir), "blocked");
			commitAll(w.dir, "the second review");
			expect(stateOf(w.dir)).toBe("review-cap");
			// A second fix over the committed record of the first: two rounds, not one.
			const F2 = commit(w.dir, "docs/n.md", "n2\n", "fix 2", fixOf("r2"));
			accept(w.dir, S1, F2);
			commitAll(w.dir, "record it again");
			const { envelope } = next(w.dir);
			expect(envelope.data.state).toBe("review-cap");
			expect(envelope.data.reason).toMatch(/^2 fix rounds ran/);
		},
		TIMEOUT,
	);

	it(
		"never lets a clear review over the same work pass a blocked one",
		() => {
			const w = trackedAccepted();
			reviewAt(w.dir, "r", w.R, "blocked");
			const R2 = commitAll(w.dir, "the review");
			reviewAt(w.dir, "r2", R2, "clear");
			const { exitCode, envelope } = next(w.dir);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(/merge_status (clear and|blocked and)/);
		},
		TIMEOUT,
	);

	it.each([
		["the code", "src/a.mjs", "a\n"],
		["Odin's configuration", ".odin/config.json", "{}\n"],
		["a rule", ".odin/rules/r.yml", "id: r\n"],
		["a folder of the same name elsewhere", "docs/.odin/artifacts/x.md", "x\n"],
	])(
		"is not one that touches %s as well: the review is owed again",
		(_, file, text) => {
			const w = trackedAccepted();
			reviewAt(w.dir, "r", w.R, "clear");
			commit(w.dir, file, text, "the review and more");
			expect(stateOf(w.dir)).toBe("deep-review-owed");
		},
		TIMEOUT,
	);

	it(
		"keeps the validation of a merge of the target, and the review under it",
		() => {
			const w = trackedAccepted();
			reviewAt(w.dir, "r", w.R, "clear");
			report(w.dir, "v", { at: w.R });
			commitAll(w.dir, "the reports");
			git(w.dir, "switch", "-q", "main");
			commit(w.dir, "src/other.mjs", "o\n", "other");
			git(w.dir, "switch", "-q", "feat/s1");
			git(w.dir, "merge", "-q", "--no-ff", "--no-edit", "main");
			const M = headOf(w.dir);
			expect(next(w.dir).envelope.next).toBe(VALIDATE);
			report(w.dir, "v2", { at: M, date: "2026-12-02" });
			commitAll(w.dir, "the second report");
			expect(stateOf(w.dir)).toBe("pr-confirm");
		},
		TIMEOUT,
	);

	it(
		"keeps the proofs of a slice, for odin next and odin accept alike",
		() => {
			const w = trackedWorld();
			const Y = commit(w.dir, "tests/a.test.mjs", TESTS, "s1");
			passedAt(w.dir, Y, { base: w.X });
			put(w.dir, ".odin/evidence/features/alpha/red.log", "red\n");
			const E = commitAll(w.dir, "the evidence");
			expect(stateOf(w.dir)).toBe("review-or-accept");
			const { envelope } = odin(w.dir, ["accept", S1, "--check"]);
			expect(envelope.data).toMatchObject({ decision: "ready", commit: E });
		},
		TIMEOUT,
	);

	it(
		"builds no slice: the approved plan alone is build-owed",
		() => {
			const w = trackedAccepted();
			planned(w.dir, S2, "s2-v1", { file: "src/b.mjs" });
			commitAll(w.dir, "plan s2");
			expect(next(w.dir).envelope.next).toBe(`/odin:implement ${S2}`);
		},
		TIMEOUT,
	);

	it(
		"keeps the review of a flat design",
		() => {
			const w = trackedWorld();
			const design = ".odin/artifacts/designs/x.md";
			const text = sliceText({
				contracts: ["x-v1"],
				branch: "feat/x",
				buildBranch: "",
			});
			git(w.dir, "switch", "-q", "-c", "feat/x");
			approved(w.dir, design, text, ["x-v1"]);
			commitAll(w.dir, "the design");
			expect(stateOf(w.dir)).toBe("build-owed");
			const H = commit(w.dir, "src/a.mjs", "a\n", "one");
			passedAt(w.dir, H, { feature: null, slice: "x-v1" });
			expect(stateOf(w.dir)).toBe("flat-decision");
			reviewAt(w.dir, "r", H, "clear");
			put(
				w.dir,
				".odin/artifacts/reviews/r.md",
				`---\ndate: d\nauthor: a\nbranch: feat/x\ncommit: ${H}\nrepository: r\nstatus: ready\nmerge_status: clear\n---\n`,
			);
			commitAll(w.dir, "the review");
			expect(stateOf(w.dir)).toBe("accept-before-validate");
		},
		TIMEOUT,
	);
});

describe("which commits only add records", () => {
	it(
		"a move out of the code, a fix commit, an empty commit and a merge are none",
		() => {
			const w = trackedAccepted();
			const isRecord = () => isRecordCommit(w.dir, headOf(w.dir));
			expect(isRecord()).toBe(true);
			expect(workUnder(w.dir, headOf(w.dir))).toBe(w.Y);
			git(w.dir, "mv", "tests/a.test.mjs", ".odin/evidence/a.test.mjs");
			commitAll(w.dir, "a test moved into the evidence");
			expect(isRecord()).toBe(false);
			put(w.dir, ".odin/artifacts/n.md", "n\n");
			commitAll(w.dir, "fix", fixOf("r"));
			expect(isRecord()).toBe(false);
			git(w.dir, "commit", "-q", "--allow-empty", "-m", "nothing");
			expect(isRecord()).toBe(false);
			git(w.dir, "switch", "-q", "-c", "side");
			put(w.dir, ".odin/artifacts/s.md", "s\n");
			commitAll(w.dir, "side");
			git(w.dir, "switch", "-q", "feat/s1");
			git(w.dir, "merge", "-q", "--no-ff", "--no-edit", "side");
			expect(isRecord()).toBe(false);
		},
		TIMEOUT,
	);
});

describe("slices accepted on stacked branches", () => {
	/** s1 at Y on feat/s1 and s2 at Y2 on feat/s2 above it, accepted; r1 blocked at Y2;
	    its fix F on feat/s1, where s1 is accepted again. feat/s1 is checked out. */
	const stacked = () => {
		const w = world(temp());
		passedAt(w.dir, w.Y, { base: w.X });
		accept(w.dir, S1, w.Y);
		git(w.dir, "switch", "-q", "-c", "feat/s2");
		approved(
			w.dir,
			S2,
			sliceText({ contracts: ["s2-v1"], buildBranch: "feat/s2" }).replace(
				"src/a.mjs",
				"src/b.mjs",
			),
			["s2-v1"],
		);
		const Y2 = commit(w.dir, "src/b.mjs", "b\n", "s2");
		passedAt(w.dir, Y2, { slice: "s2-v1", base: w.Y, branch: "feat/s2" });
		accept(w.dir, S2, Y2);
		review(w.dir, "r1", { branch: "feat/s2", commit: Y2, status: "blocked" });
		git(w.dir, "switch", "-q", "feat/s1");
		const F = commit(w.dir, "src/a.mjs", "fixed\n", "fix", fixOf("r1"));
		accept(w.dir, S1, F);
		return { ...w, Y2, F };
	};

	it(
		"a head without one of them reaches no review, validation or PR, on either branch",
		() => {
			const w = stacked();
			reviewAt(w.dir, "r2", w.F, "clear");
			validation(w.dir, "v", { parent: INTENT, verdict: "pass" });
			const onFirst = next(w.dir);
			expect(onFirst.exitCode).toBe(1);
			expect(onFirst.envelope.data).toMatchObject({
				state: "slices-apart",
				who: "human",
			});
			expect(onFirst.envelope.next).toContain(`s2 at ${short(w.Y2)}`);

			git(w.dir, "switch", "-q", "feat/s2");
			review(w.dir, "r3", { branch: "feat/s2", commit: w.Y2 });
			const onSecond = next(w.dir).envelope;
			expect(onSecond.data.state).toBe("slices-apart");
			expect(onSecond.next).toContain(`s1 at ${short(w.F)}`);
			expect(onSecond.next).not.toContain("s2 at");
		},
		TIMEOUT,
	);

	it(
		"a merge of the two brings the chain back, the blocker first",
		() => {
			const w = stacked();
			git(w.dir, "switch", "-q", "feat/s2");
			git(w.dir, "merge", "-q", "--no-ff", "--no-edit", "feat/s1");
			expect(stateOf(w.dir)).toBe("deep-review-owed");
			review(w.dir, "r2", { branch: "feat/s2", commit: headOf(w.dir) });
			expect(next(w.dir).envelope.next).toBe(VALIDATE);
		},
		TIMEOUT,
	);

	it(
		"work merged another way, its branch deleted, holds nothing up",
		() => {
			const w = stacked();
			git(w.dir, "switch", "-q", "feat/s2");
			git(w.dir, "branch", "-q", "-D", "feat/s1");
			expect(stateOf(w.dir)).toBe("review-blocked");
		},
		TIMEOUT,
	);
});

describe("a bare preflight before a later slice is built", () => {
	it.each([
		["at the slice's base", false],
		["at the fix of an earlier slice", true],
	])(
		"%s, it builds nothing: build-owed before and after",
		(_, isFixed) => {
			const w = isFixed ? fixedEarlier() : twoSlices();
			if (isFixed) reviewAt(w.dir, "r2", w.F, "clear");
			planned(w.dir, S3, "s3-v1", { file: "src/c.mjs" });
			expect(stateOf(w.dir)).toBe("build-owed");
			expect(odin(w.dir, ["preflight"]).exitCode).toBe(2);
			expect(stateOf(w.dir)).toBe("build-owed");
			const C = commit(w.dir, "src/c.mjs", "c\n", "s3");
			expect(next(w.dir).envelope.next).toContain(
				`--base ${isFixed ? w.F : w.Y2} --candidate ${C}`,
			);
		},
		TIMEOUT,
	);
});

describe("a commit that changes an approved contract", () => {
	/** `rel` with its first Behavior changed, or a line added to its Developer Context. */
	const edited = (dir, rel, isContract) => {
		const text = readFileSync(join(dir, rel), "utf-8");
		return isContract
			? text.replace("It works.", "It works twice.")
			: `${text}- 2026-12-01: a note.\n`;
	};

	it.each([
		["the intent", INTENT, "alpha"],
		["a slice file", S1, "parse-v1"],
	])(
		"in %s makes the review old; a line of Developer Context does not",
		(_, rel, id) => {
			const w = trackedAccepted();
			reviewAt(w.dir, "r", w.R, "clear");
			put(w.dir, rel, edited(w.dir, rel, false));
			commitAll(w.dir, "a note");
			expect(next(w.dir).envelope.next).toBe(VALIDATE);
			approved(w.dir, rel, edited(w.dir, rel, true), [id]);
			const C = commitAll(w.dir, "the contract");
			expect(isRecordCommit(w.dir, C)).toBe(false);
			if (rel === S1) {
				passedAt(w.dir, C, { base: w.X });
				accept(w.dir, S1, C);
			}
			expect(stateOf(w.dir)).toBe("deep-review-owed");
		},
		TIMEOUT,
	);
});

describe("many record commits", () => {
	/** How many git processes `run` starts. */
	const gitRuns = (dir, run) => {
		const trace = join(dir, ".git", "trace.log").replaceAll("\\", "/");
		vi.stubEnv("GIT_TRACE", trace);
		try {
			run();
		} finally {
			vi.unstubAllEnvs();
		}
		const text = readFileSync(trace, "utf-8");
		rmSync(trace);
		return text.split("\n").filter((l) => /trace: built-in: git /.test(l))
			.length;
	};

	it(
		"cost no more git calls than a few",
		() => {
			const w = trackedAccepted();
			reviewAt(w.dir, "r", w.R, "clear");
			commitAll(w.dir, "the review");
			const few = gitRuns(w.dir, () => next(w.dir));
			for (let i = 0; i < 25; i++) {
				put(w.dir, ".odin/evidence/n.md", `${i}\n`);
				commitAll(w.dir, `record ${i}`);
			}
			const many = gitRuns(w.dir, () =>
				expect(next(w.dir).envelope.next).toBe(VALIDATE),
			);
			expect(many - few).toBeLessThan(5);
		},
		TIMEOUT,
	);

	it(
		"a submodule git is told to ignore is still a change",
		() => {
			const w = trackedAccepted();
			put(
				w.dir,
				".gitmodules",
				'[submodule "lib"]\n\tpath = lib\n\turl = ./lib\n\tignore = all\n',
			);
			git(w.dir, "add", "-A");
			const link = (sha) =>
				git(w.dir, "update-index", "--add", "--cacheinfo", `160000,${sha},lib`);
			link(w.X);
			git(w.dir, "commit", "-q", "-m", "lib");
			put(w.dir, ".odin/artifacts/n.md", "n\n");
			git(w.dir, "add", ".odin");
			link(w.Y);
			git(w.dir, "commit", "-q", "-m", "a record and the submodule");
			expect(isRecordCommit(w.dir, headOf(w.dir))).toBe(false);
		},
		TIMEOUT,
	);
});

describe("a flat design whose evidence is committed after every step", () => {
	it(
		"proves its work once",
		() => {
			const w = trackedWorld();
			withRunner(w.dir);
			git(w.dir, "switch", "-q", "-c", "feat/x");
			approved(
				w.dir,
				".odin/artifacts/designs/x.md",
				sliceText({
					contracts: ["x-v1"],
					branch: "feat/x",
					buildBranch: "",
				}),
				["x-v1"],
			);
			commitAll(w.dir, "the design");
			put(w.dir, "tests/a.test.mjs", TESTS);
			const H = commit(w.dir, "src/a.mjs", "export const a = 1;\n", "impl");
			const states = [];
			for (let i = 0; i < 3; i++) {
				const { envelope } = next(w.dir);
				states.push(envelope.data.state);
				expect(envelope.next).toContain(H);
				const ran = perform(w.dir, envelope.next);
				expect(ran.exitCode, ran.envelope.summary).toBe(0);
				put(w.dir, `.odin/evidence/step-${i}.md`, "done\n");
				commitAll(w.dir, "the evidence");
			}
			expect(states).toEqual(["preflight-owed", "red-owed", "red-owed"]);
			expect(stateOf(w.dir)).toBe("flat-decision");
		},
		TIMEOUT,
	);
});

describe("a review blocked at the commit a slice is accepted at", () => {
	it(
		"is not forgotten when the next slice is built without its fix",
		() => {
			const w = twoSlices();
			reviewAt(w.dir, "r1", w.Y2, "blocked");
			planned(w.dir, S3, "s3-v1", { file: "src/c.mjs" });
			const C = commit(w.dir, "src/c.mjs", "c\n", "s3");
			passedAt(w.dir, C, { slice: "s3-v1", base: w.Y2 });
			accept(w.dir, S3, C);
			const { envelope } = next(w.dir);
			expect(envelope.data.state).toBe("deep-review-owed");
			expect(envelope.data.gate.evidence.join()).toContain("r1.md");
		},
		TIMEOUT,
	);

	it(
		"nor when only a commit of records lies between the review and that commit",
		() => {
			const w = trackedAccepted();
			reviewAt(w.dir, "r1", w.R, "blocked");
			const R2 = commitAll(w.dir, "record the review");
			accept(w.dir, S1, R2);
			planned(w.dir, S2, "s2-v1", { file: "src/b.mjs" });
			const base = commitAll(w.dir, "record the acceptance and the plan");
			const C = commit(w.dir, "src/b.mjs", "b\n", "s2");
			passedAt(w.dir, C, { slice: "s2-v1", base });
			accept(w.dir, S2, C);
			const { envelope } = next(w.dir);
			expect(envelope.data.state).toBe("deep-review-owed");
			expect(envelope.data.gate.evidence.join()).toContain("r1.md");
		},
		TIMEOUT,
	);
});

/** Another feature lands on main, and main is merged into the checked-out branch. */
const mergeTarget = (dir) => {
	const back = git(dir, "symbolic-ref", "--short", "HEAD");
	git(dir, "switch", "-q", "main");
	commit(dir, "src/other.mjs", "o\n", "other");
	git(dir, "switch", "-q", back);
	git(dir, "merge", "-q", "--no-ff", "--no-edit", "main");
	return headOf(dir);
};

describe("an open blocker under or on a clean merge of the target", () => {
	it(
		"found on the merge itself wins over the validation before it",
		() => {
			const w = twoSlices();
			reviewAt(w.dir, "r1", w.Y2, "clear");
			report(w.dir, "v", { at: w.Y2 });
			const M = mergeTarget(w.dir);
			expect(stateOf(w.dir)).toBe("validate-owed");
			reviewAt(w.dir, "r2", M, "blocked");
			expect(stateOf(w.dir)).toBe("review-blocked");
			report(w.dir, "v2", { at: M, date: "2026-12-02" });
			expect(stateOf(w.dir)).toBe("review-blocked");
		},
		TIMEOUT,
	);

	it(
		"found under the merge wins over a passing validation of the same work",
		() => {
			const w = twoSlices();
			reviewAt(w.dir, "r1", w.Y2, "blocked");
			report(w.dir, "v", { at: w.Y2 });
			const M = mergeTarget(w.dir);
			expect(stateOf(w.dir)).toBe("review-blocked");
			// A clear review of the merge, made later, settles it.
			reviewAt(w.dir, "r2", M, "clear");
			expect(stateOf(w.dir)).toBe("validate-owed");
		},
		TIMEOUT,
	);
});

describe("the fast lane, once every slice is accepted", () => {
	it(
		"names the deep review, and no acceptance that is on record",
		() => {
			const w = world(temp(), {
				intent: { lane: "fast" },
				slice: { lane: "fast" },
			});
			passedAt(w.dir, w.Y);
			const asked = next(w.dir).envelope;
			expect(asked.data.state).toBe("more-or-finish");
			expect(asked.next).toContain(
				`accepts the combined result at ${short(w.Y)}`,
			);
			accept(w.dir, S1, w.Y);
			const after = next(w.dir).envelope;
			expect(after.data.state).toBe("more-or-finish");
			expect(after.next).toMatch(/or \/odin:deep-review\)$/);
			expect(after.next).not.toContain("accepts");
		},
		TIMEOUT,
	);

	it("asks for the acceptance only while a slice waits for it", () => {
		const look = {
			reviews: () => [],
			validations: () => [],
			reaches: () => true,
			fixesSinceSliceCommit: () => 0,
			workOf: (sha) => sha,
		};
		const asked = (toAccept) =>
			postBuild(look, {
				kind: "feature",
				doc: INTENT,
				folder: "alpha",
				base: "c".repeat(40),
				head: "b".repeat(40),
				fast: true,
				toAccept,
				later: null,
			}).next;
		expect(asked(["s2"])).toContain("accepts the combined result at bbbbbbb");
		expect(asked([])).toContain("/odin:deep-review");
	});
});
