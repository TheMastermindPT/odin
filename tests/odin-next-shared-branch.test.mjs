// tests/odin-next-shared-branch.test.mjs: the base of a feature's first slice on a branch
// that also holds another feature (odin#135, src/slice-start.ts startPastOthers). It is the
// newest commit that a slice of the other feature was accepted at, never a base that only a
// preflight names, and the merge-base with the target where that commit may hold work of
// the slice itself or a review's blockers are still open.

import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	approved,
	commit,
	intentText,
	next,
	odin,
	passedAt,
	preflightAt,
	review,
	S2,
	short,
	sliceText,
	world,
} from "./helpers/next-fixtures.mjs";
import { reviewedAt } from "./helpers/review-fixtures.mjs";
import { recordAcceptance } from "./helpers/said-yes.mjs";
import { git, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-shared-branch-");
afterEach(clean);

const BETA = ".odin/artifacts/features/beta";
const B1 = `${BETA}/slices/01-b1.md`;
const OF_BETA = { feature: "beta", slice: "beta-v1" };
const TRAILER = "Odin-Slice: beta/beta-v1";

/** More lines than a fast slice may change. */
const LARGE = "line\n".repeat(400);

/** Feature alpha built on feat/s1 up to A, a commit too large for the fast lane, and
    accepted there unless told otherwise; then feature beta, whose first slice is approved
    for the same branch in the lane `lane`. */
const shared = ({ lane = "fast", isAccepted = true } = {}) => {
	const w = world(temp());
	const A = commit(w.dir, "src/large.mjs", LARGE, "alpha");
	if (isAccepted) recordAcceptance(w.s1, A, w.dir);
	approved(
		w.dir,
		`${BETA}/intent.md`,
		intentText({ branch: "feat/beta", lane }),
		["alpha"],
	);
	approved(w.dir, B1, sliceText({ contracts: ["beta-v1"], lane }), ["beta-v1"]);
	return { ...w, A };
};

/** A small commit of beta. */
const betaWork = (w, name = "b", ...message) =>
	commit(w.dir, `src/${name}.mjs`, `${name}\n`, "beta", ...message);

const nextOf = (w) => {
	const { envelope } = next(w.dir, ["--feature", "beta"]);
	return { ...envelope.data, next: envelope.next, said: envelope.diagnostics };
};

/** The base `odin next` names for the preflight that beta owes at its candidate. */
const baseOwed = (w) => {
	const asked = nextOf(w);
	expect(asked.state).toBe("preflight-owed");
	return /--base ([0-9a-f]{40}) /.exec(asked.next)?.[1];
};

describe("the first slice of a feature after an accepted one on the same branch", () => {
	it(
		"starts where the other was accepted: its lane stays fast, and the output says why",
		() => {
			const w = shared();
			const B = betaWork(w);
			expect(baseOwed(w)).toBe(w.A);
			passedAt(w.dir, B, { ...OF_BETA, base: w.A });
			const passed = nextOf(w);
			expect(passed.lane).toBe("fast");
			expect(passed.said).toContain(
				`base: ${short(w.A)}, where slice alpha/s1 of this branch was accepted`,
			);
		},
		TIMEOUT,
	);

	it(
		"a clean review on that base counts",
		() => {
			const w = shared({ lane: "normal" });
			const B = betaWork(w);
			const at = { base: w.A, commit: B };
			passedAt(w.dir, B, { ...OF_BETA, base: w.A });
			reviewedAt(w.dir, { ...OF_BETA, file: B1, ...at });
			expect(nextOf(w).state).toBe("accept-owed");
		},
		TIMEOUT,
	);

	it(
		"a bare preflight works the same base out",
		() => {
			const w = shared();
			betaWork(w);
			const { envelope } = odin(w.dir, ["preflight", "--slice-file", B1]);
			expect(envelope.data.base).toBe(w.A);
			expect(envelope.diagnostics[0]).toContain(
				`base ${short(w.A)} (from the acceptance of slice alpha/s1 on this branch)`,
			);
		},
		TIMEOUT,
	);

	it(
		"with no commit of its own yet its build is owed",
		() => {
			expect(nextOf(shared()).state).toBe("build-owed");
		},
		TIMEOUT,
	);
});

describe("what no later base hides", () => {
	it(
		"a preflight on a later base: the work before it still counts for the lane",
		() => {
			const w = shared();
			const late = commit(w.dir, "src/hidden.mjs", LARGE, "beta");
			const B = betaWork(w);
			passedAt(w.dir, B, { ...OF_BETA, base: late });
			expect(nextOf(w).lane).toBe("normal");
		},
		TIMEOUT,
	);

	it(
		"another feature that nobody accepted: its work is judged too",
		() => {
			const w = shared({ isAccepted: false });
			betaWork(w);
			expect(baseOwed(w)).toBe(w.X);
		},
		TIMEOUT,
	);

	it(
		"an acceptance whose earlier slice has none does not count",
		() => {
			const w = shared({ isAccepted: false });
			const s2 = sliceText({ contracts: ["s2-v1"] });
			recordAcceptance(approved(w.dir, S2, s2, ["s2-v1"]), w.A, w.dir);
			betaWork(w);
			expect(baseOwed(w)).toBe(w.X);
		},
		TIMEOUT,
	);

	it.each([
		["its trailer", [TRAILER], () => {}],
		[
			"its preflight",
			[],
			(w, B) => preflightAt(w.dir, B, "acceptable", { ...OF_BETA, base: w.A }),
		],
	])(
		"an acceptance given after work of the slice, told by %s, is passed over for an older one",
		(_, message, record) => {
			const w = shared();
			record(w, betaWork(w, "b", ...message));
			const C = commit(w.dir, "src/a.mjs", "a\n", "alpha again");
			const s2 = sliceText({ contracts: ["s2-v1"] });
			recordAcceptance(approved(w.dir, S2, s2, ["s2-v1"]), C, w.dir);
			betaWork(w, "more");
			expect(baseOwed(w)).toBe(w.A);
		},
		TIMEOUT,
	);

	it(
		"blockers of a review of the other feature stay open until a clear one",
		() => {
			const w = shared();
			const B = betaWork(w);
			passedAt(w.dir, B, { ...OF_BETA, base: w.A });
			const at = { branch: "feat/s1", commit: w.Y };
			review(w.dir, "r", { ...at, status: "blocked" });
			expect(nextOf(w).state).toBe("deep-review-owed");
			review(w.dir, "r2", { ...at, commit: B });
			expect(nextOf(w).state).not.toBe("deep-review-owed");
		},
		TIMEOUT,
	);
});

describe("the target merged into the branch", () => {
	const mergeMain = (w) => {
		git(w.dir, "switch", "-q", "main");
		const tip = commit(w.dir, "src/other.mjs", LARGE, "other");
		git(w.dir, "switch", "-q", "feat/s1");
		git(w.dir, "merge", "-q", "--no-ff", "--no-edit", "main");
		return { tip, merge: git(w.dir, "rev-parse", "HEAD") };
	};

	it(
		"before the slice: it starts at the merge",
		() => {
			const w = shared();
			const { merge } = mergeMain(w);
			betaWork(w);
			expect(baseOwed(w)).toBe(merge);
		},
		TIMEOUT,
	);

	it(
		"inside the slice: the merge-base stays, so what the target brought is not the slice's",
		() => {
			const w = shared();
			betaWork(w, "b", TRAILER);
			const { tip } = mergeMain(w);
			betaWork(w, "more", TRAILER);
			expect(baseOwed(w)).toBe(tip);
		},
		TIMEOUT,
	);
});

it(
	"the feature accepted first keeps its own base once the other is accepted too",
	() => {
		const w = shared();
		const B = betaWork(w);
		recordAcceptance(join(w.dir, B1), B, w.dir);
		const { envelope } = next(w.dir, ["--feature", "alpha"]);
		expect(envelope.status).not.toBe("broken");
		expect(envelope.diagnostics.join("\n")).not.toContain("was accepted");
	},
	TIMEOUT,
);
