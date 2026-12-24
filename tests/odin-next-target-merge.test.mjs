// tests/odin-next-target-merge.test.mjs: the target branch merged into a feature branch
// (src/target-merge.ts). Such a merge takes no acceptance back, is no slice's candidate,
// brings no other feature's fix commits or files into a slice's range, and is validated
// itself: a report on the commit before it does not count.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recordAcceptance } from "../skills/_shared/acceptance.mjs";
import { targetMerges } from "../src/target-merge.ts";
import {
	approved,
	commit,
	greenAt,
	INTENT,
	next,
	odin,
	originAt,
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
	world,
} from "./helpers/next-fixtures.mjs";
import { git, status, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-target-merge-");
afterEach(clean);

const VALIDATE = `/odin:validate ${INTENT}`;

/** Another feature lands on main: a slice commit and a deep-review fix commit on `file`. */
const otherFeatureLands = (dir, file = "src/other.mjs") => {
	const back = git(dir, "symbolic-ref", "--short", "HEAD");
	git(dir, "switch", "-q", "main");
	commit(dir, file, "other 1\n", "other s1");
	const tip = commit(
		dir,
		file,
		"other 2\n",
		"other fix",
		"Review: .odin/artifacts/reviews/other.md",
	);
	git(dir, "switch", "-q", back);
	return tip;
};

/** Merges main into the checked-out branch; returns the merge commit. */
const mergeMain = (dir) => {
	git(dir, "merge", "-q", "--no-ff", "--no-edit", "main");
	return git(dir, "rev-parse", "HEAD");
};

/** The same, main's change to src/a.mjs conflicting and solved by hand; s1, whose file it
    is, has the run it then owes (odin-next-hand-merge.test.mjs). */
const mergeMainByHand = (dir) => {
	expect(() => mergeMain(dir)).toThrow();
	writeFileSync(join(dir, "src/a.mjs"), "both\n");
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "--no-edit");
	const M = git(dir, "rev-parse", "HEAD");
	expect(next(dir).envelope.data.state).toBe("red-owed");
	greenAt(dir, M, { base: git(dir, "rev-parse", "main") });
	return M;
};

const report = (dir, name, { at, verdict = "pass", date = "2026-12-01" }) => {
	const path = validation(dir, name, { parent: INTENT, verdict, date });
	const text = `---\ndate: ${date}\nauthor: a\ncommit: c\nrepository: r\nstatus: ready\nverdict: ${verdict}\nparent: "${INTENT}"\n---\n\n- Review input: \`slice_id\`: s1; \`candidate_revision\`: \`${at}\`; \`evidence_paths\`: none\n`;
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
};

/** s1 accepted, reviewed and validated at its head F on feat/s1. */
const validated = () => {
	const w = world(temp());
	const F = commit(w.dir, "src/a.mjs", "a\n", "s1 more");
	recordAcceptance(join(w.dir, S1), F, w.dir);
	review(w.dir, "r", { branch: "feat/s1", commit: F });
	report(w.dir, "v", { at: F });
	return { ...w, F };
};

describe("the target merged into an accepted, validated feature", () => {
	it(
		"keeps the acceptance and owes only the validation of the merge commit",
		() => {
			const w = validated();
			expect(next(w.dir).envelope.data.state).toBe("pr-confirm");
			otherFeatureLands(w.dir);
			const M = mergeMain(w.dir);

			const [slice] = status(w.dir).envelope.data.features[0].slices;
			expect(slice.acceptance).toMatchObject({
				state: "accepted",
				commit: w.F,
			});
			const owed = next(w.dir);
			expect(owed.exitCode).toBe(0);
			expect(owed.envelope.data.state).toBe("validate-owed");
			expect(owed.envelope.next).toBe(VALIDATE);

			report(w.dir, "v2", { at: M, date: "2026-12-02" });
			const asked = next(w.dir).envelope;
			expect(asked.data.state).toBe("pr-confirm");
			expect(asked.next).toContain(M.slice(0, 12));
		},
		TIMEOUT,
	);

	it(
		"sees a merge of origin's main that the local main does not hold yet",
		() => {
			const w = validated();
			const tip = otherFeatureLands(w.dir);
			originAt(w.dir, tip);
			mergeMain(w.dir);
			git(w.dir, "branch", "-f", "main", w.X);
			expect(next(w.dir).envelope.next).toBe(VALIDATE);
		},
		TIMEOUT,
	);

	it(
		"a merge solved by hand is reviewed once, then validated",
		() => {
			const w = validated();
			otherFeatureLands(w.dir, "src/a.mjs");
			const M = mergeMainByHand(w.dir);
			const owed = next(w.dir);
			expect(owed.exitCode).toBe(0);
			expect(owed.envelope.data.state).toBe("deep-review-owed");
			review(w.dir, "r2", { branch: "feat/s1", commit: M });
			expect(next(w.dir).envelope.next).toBe(VALIDATE);
		},
		TIMEOUT,
	);

	it(
		"a validation that failed on the merge is a person's, whatever passed before",
		() => {
			const w = validated();
			otherFeatureLands(w.dir);
			const M = mergeMain(w.dir);
			report(w.dir, "v2", { at: M, verdict: "fail", date: "2026-12-02" });
			expect(next(w.dir).envelope.data.state).toBe("validation-failed");
		},
		TIMEOUT,
	);

	it(
		"a second merge, when the target moved again, is validated again",
		() => {
			const w = validated();
			otherFeatureLands(w.dir);
			const M = mergeMain(w.dir);
			report(w.dir, "v2", { at: M, date: "2026-12-02" });
			otherFeatureLands(w.dir, "src/third.mjs");
			mergeMain(w.dir);
			expect(next(w.dir).envelope.next).toBe(VALIDATE);
		},
		TIMEOUT,
	);

	it(
		"fixes the developer left unreviewed are not asked about again",
		() => {
			const w = validated();
			const fix = commit(
				w.dir,
				"docs/n.md",
				"n\n",
				"fix",
				"Review: .odin/artifacts/reviews/r.md",
			);
			recordAcceptance(join(w.dir, S1), fix, w.dir);
			report(w.dir, "v2", { at: fix, date: "2026-12-02" });
			otherFeatureLands(w.dir);
			mergeMain(w.dir);
			expect(next(w.dir).envelope.next).toBe(VALIDATE);
		},
		TIMEOUT,
	);
});

describe("the target merged while a slice is not accepted", () => {
	it(
		"judges and accepts the slice at its own commit, not at the merge",
		() => {
			const w = world(temp());
			otherFeatureLands(w.dir);
			mergeMain(w.dir);
			const owed = next(w.dir).envelope;
			expect(owed.data.state).toBe("preflight-owed");
			const { envelope } = perform(w.dir, owed.next);
			expect(envelope.data).toMatchObject({ base: w.X, candidate: w.Y });
			expect(odin(w.dir, ["preflight"]).envelope.data.candidate).toBe(w.Y);
			// odin accept wants the reds the preflight lists, proven at the slice's commit.
			const owedReds = odin(w.dir, ["accept"]).envelope.data.owed;
			expect(owedReds.map((o) => o.what)).toEqual([
				`parse-v1 B1: no red at ${short(w.Y)}`,
				`parse-v1 B2: no red at ${short(w.Y)}`,
			]);
			for (const b of ["B1", "B2"]) redAt(w.dir, w.Y, b, { base: w.X });
			const accepted = odin(w.dir, ["accept"]).envelope;
			expect(accepted.data).toMatchObject({
				decision: "recorded",
				commit: w.Y,
			});
		},
		TIMEOUT,
	);

	it(
		"a slice built after the merge starts at the merge",
		() => {
			const w = validated();
			approved(
				w.dir,
				S2,
				sliceText({ contracts: ["s2-v1"], buildBranch: "feat/s1" }),
				["s2-v1"],
			);
			otherFeatureLands(w.dir);
			const M = mergeMain(w.dir);
			expect(next(w.dir).envelope.data.state).toBe("build-owed");
			const C = commit(
				w.dir,
				"tests/c.test.mjs",
				'it("B1: c", () => {});\nit("B2: d", () => {});\n',
				"s2",
			);
			for (const line of [next(w.dir).envelope.next, "odin preflight"])
				expect(perform(w.dir, line).envelope.data).toMatchObject({
					base: M,
					candidate: C,
				});
		},
		TIMEOUT,
	);

	it(
		"fast slices are accepted at their own last commit",
		() => {
			const w = world(temp(), {
				intent: { lane: "fast" },
				slice: { lane: "fast" },
			});
			passedAt(w.dir, w.Y);
			review(w.dir, "r", { branch: "feat/s1", commit: w.Y });
			otherFeatureLands(w.dir);
			mergeMain(w.dir);
			const { envelope } = next(w.dir);
			expect(envelope.data.state).toBe("accept-before-validate");
			expect(envelope.next).toContain(`accepts s1 at ${short(w.Y)},`);
		},
		TIMEOUT,
	);
});

describe("other merges stay as they were", () => {
	it(
		"a merge of a side branch is the slice's own work",
		() => {
			const w = world(temp());
			git(w.dir, "switch", "-q", "-c", "side", w.X);
			commit(w.dir, "src/side.mjs", "s\n", "side");
			git(w.dir, "switch", "-q", "feat/s1");
			git(w.dir, "merge", "-q", "--no-ff", "--no-edit", "side");
			const M = git(w.dir, "rev-parse", "HEAD");
			const { envelope } = odin(w.dir, ["preflight"]);
			expect(envelope.data).toMatchObject({ base: w.X, candidate: M });
			preflightAt(w.dir, M);
		},
		TIMEOUT,
	);

	it(
		"a merge on main itself is main's own history, not a merge of the target",
		() => {
			const w = world(temp());
			git(w.dir, "switch", "-q", "main");
			git(w.dir, "merge", "-q", "--no-ff", "--no-edit", "feat/s1");
			const M = git(w.dir, "rev-parse", "HEAD");
			expect(targetMerges(w.dir, M)).toBeNull();
		},
		TIMEOUT,
	);
});

describe("review round findings", () => {
	it(
		"a report on a merge solved by hand does not skip its deep review",
		() => {
			const w = validated();
			otherFeatureLands(w.dir, "src/a.mjs");
			const M = mergeMainByHand(w.dir);
			report(w.dir, "v2", { at: M, date: "2026-12-02" });
			expect(next(w.dir).envelope.data.state).toBe("deep-review-owed");
		},
		TIMEOUT,
	);

	it(
		"a reviewed commit on top of a clean merge owes its own validation",
		() => {
			const w = validated();
			otherFeatureLands(w.dir);
			mergeMain(w.dir);
			const C = commit(w.dir, "src/a.mjs", "a2\n", "after the merge");
			recordAcceptance(join(w.dir, S1), C, w.dir);
			review(w.dir, "r2", { branch: "feat/s1", commit: C });
			expect(next(w.dir).envelope.next).toBe(VALIDATE);
		},
		TIMEOUT,
	);

	it(
		"a report that names no commit git knows does not count on a merge",
		() => {
			const w = validated();
			otherFeatureLands(w.dir);
			mergeMain(w.dir);
			report(w.dir, "v2", { at: "abcdef1", date: "2026-12-02" });
			expect(next(w.dir).envelope.next).toBe(VALIDATE);
		},
		TIMEOUT,
	);
});
