// tests/odin-next-later.test.mjs: what `odin next` says once every slice file is accepted
// and the intent's `later_slices` names more (skills/_shared/later-slices.mjs), and which
// base a first slice gets when `main` and `origin/HEAD` are not at one commit.

import { afterEach, describe, expect, it } from "vitest";
import { recordAcceptance } from "../skills/_shared/acceptance.mjs";
import { inspectApproval } from "../skills/_shared/approval.mjs";
import { laterSlices } from "../skills/_shared/later-slices.mjs";
import { validateArtifact } from "../skills/_shared/validate-artifact.mjs";
import { postBuild } from "../src/next-state.ts";
import {
	approved,
	commit,
	INTENT,
	intentText,
	next,
	originAt,
	passedAt,
	review,
	S1,
	S2,
	short,
	sliceText,
	world,
} from "./helpers/next-fixtures.mjs";
import { git, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-next-later-");
afterEach(clean);

/** Feature alpha, s1 accepted, its intent with `later_slices: <later>`. */
const accepted = (later) => {
	const w = world(temp(), { intent: { later } });
	recordAcceptance(`${w.dir}/${S1}`, w.Y, w.dir);
	return w;
};

const told = (w) => {
	const { exitCode, envelope } = next(w.dir);
	return {
		exitCode,
		state: envelope.data?.state,
		next: envelope.next,
		envelope,
	};
};

describe("after an accepted slice", () => {
	it(
		"the first later slice with no file is designed next, by an agent",
		() => {
			const w = accepted("[s2, s3]");
			const step = told(w);
			expect(step).toMatchObject({
				exitCode: 0,
				state: "slice-owed",
				next: `/odin:design ${INTENT} s2`,
			});
			expect(step.envelope.data).toMatchObject({
				who: "agent",
				stage: "design",
			});
			approved(
				w.dir,
				S2,
				sliceText({ contracts: ["s2-v1"], buildBranch: "" }),
				["s2-v1"],
			);
			expect(told(w).next).toBe(`/odin:implement ${S2}`);
		},
		TIMEOUT,
	);

	it.each([
		["is missing", undefined],
		["is empty", "[]"],
		["is used up", '["s1"]'],
		["is used up, in other letters", "[S1]"],
		["is used up, written as the file name", "[01-s1]"],
	])(
		"the developer is asked when the field %s",
		(_, later) => {
			expect(told(accepted(later))).toMatchObject({
				exitCode: 1,
				state: "more-or-finish",
			});
		},
		TIMEOUT,
	);

	it.each([
		"",
		"s2",
		"[s2",
		"[s2,, s3]",
		"[s2, S2]",
		"[s2, 02-s2]",
		"[02-S2, s2]",
		'["s 2"]',
		"[../s2]",
		"none",
	])(
		"a field that cannot be read (%j) is broken, never empty",
		(later) => {
			const w = accepted("[s2]");
			put(w.dir, INTENT, intentText({ later }));
			const { exitCode, envelope } = told(w);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(/cannot tell the later slices/);
			expect(envelope.next).toContain(INTENT);
		},
		TIMEOUT,
	);

	it(
		"a slice that is not accepted yet comes first",
		() => {
			const w = world(temp(), { intent: { later: "[s2]" } });
			passedAt(w.dir, w.Y);
			expect(told(w).state).toBe("review-or-accept");
		},
		TIMEOUT,
	);

	it(
		"a clear review of the head does not end a feature with slices to come; a blocked one is fixed first",
		() => {
			const w = accepted("[s2]");
			review(w.dir, "r", { branch: "feat/s1", commit: w.Y });
			expect(told(w).state).toBe("slice-owed");
			review(w.dir, "r", { branch: "feat/s1", commit: w.Y, status: "blocked" });
			expect(told(w).state).toBe("review-blocked");
			const F = commit(
				w.dir,
				"docs/n.md",
				"n\n",
				"fix",
				"Review: .odin/artifacts/reviews/r.md",
			);
			recordAcceptance(`${w.dir}/${S1}`, F, w.dir);
			expect(told(w).state).toBe("deep-review-owed");
		},
		TIMEOUT,
	);
});

describe("past the last slice, while the intent plans another", () => {
	const COMMITS = ["base", "Y", "F1", "F2"];
	/** The step at the last of `commits` (COMMITS order), its reviews as `[sha, status]`,
	    `fixes` the fix commits after the slice's own. */
	const stepAt = (head, reviews, { fixes = 0, ...end } = {}) =>
		postBuild(
			{
				reviews: () =>
					reviews.map(([sha, status]) => ({ file: `${sha}.md`, sha, status })),
				validations: () => [{ file: "v.md", verdict: "pass", date: "1" }],
				reaches: (from, to) => COMMITS.indexOf(from) <= COMMITS.indexOf(to),
				fixesSinceSliceCommit: () => fixes,
				workOf: (sha) => sha,
			},
			{
				kind: "feature",
				doc: INTENT,
				folder: "alpha",
				base: "base",
				head,
				fast: false,
				toAccept: [],
				later: "s2",
				...end,
			},
		);

	it("a blocked review that a later one cleared holds nothing up", () => {
		const cleared = [
			["Y", "blocked"],
			["F1", "clear"],
		];
		expect(stepAt("F1", cleared, { fixes: 1 }).state).toBe("slice-owed");
		expect(stepAt("F2", cleared, { fixes: 1 }).state).toBe("slice-owed");
	});

	it("a block after the clear review, or beside it, still does", () => {
		const again = [
			["Y", "clear"],
			["F1", "blocked"],
		];
		expect(stepAt("F2", again, { fixes: 0 }).state).toBe("deep-review-owed");
		const both = [
			["Y", "blocked"],
			["Y", "clear"],
		];
		expect(stepAt("F2", both).state).toBe("deep-review-owed");
	});

	it("at the review cap the choice is the next design, not the validation", () => {
		const blocked = [["Y", "blocked"]];
		const cap = stepAt("F2", blocked, { fixes: 2 });
		expect(cap.state).toBe("review-cap");
		expect(cap.next).toBe(
			`none (the developer decides: /odin:deep-review once more, or /odin:design ${INTENT} s2 with the last fix round recorded as unreviewed)`,
		);
		expect(
			stepAt("F2", blocked, { fixes: 2, toAccept: ["s1"] }).next,
		).toContain(`or accept s1 at F2 and /odin:design ${INTENT} s2 with`);
	});

	it.each([true, false])(
		"slices that wait for acceptance: it names them and the planned one (fast %s)",
		(fast) => {
			const asked = stepAt("Y", [], { fast, toAccept: ["s0", "s1"] });
			expect(asked.state).toBe("more-or-finish");
			expect(asked.next).toBe(
				`none (the developer accepts s0, s1 at Y with odin accept, and then /odin:design ${INTENT} s2 comes; or designs s2 first)`,
			);
		},
	);
});

describe("the field itself", () => {
	it("is a one-line list, with or without quotes", () => {
		expect(laterSlices(undefined)).toEqual([]);
		expect(laterSlices("[]")).toEqual([]);
		expect(laterSlices("[ s2, \"s3-cards\", 's4' ]")).toEqual([
			"s2",
			"s3-cards",
			"s4",
		]);
		expect(() => laterSlices("")).toThrow(/one line/);
	});

	it(
		"added or changed later, it keeps the approval of the intent",
		() => {
			const w = world(temp());
			for (const later of ["[s2, s3]", "[s3]"]) {
				put(w.dir, INTENT, intentText({ later }));
				const { state } = inspectApproval(`${w.dir}/${INTENT}`);
				expect(["matches", "append-only"]).toContain(state);
			}
		},
		TIMEOUT,
	);

	it("is checked when the intent is approved", () => {
		const dir = temp();
		const errorsOf = (later) =>
			validateArtifact(put(dir, INTENT, intentText({ later })), dir).errors;
		expect(errorsOf("[s2]")).toEqual([]);
		expect(errorsOf("")).toEqual([expect.stringMatching(/later_slices/)]);
	});
});

describe("the base of a first slice when main and origin/HEAD are apart", () => {
	/** s1 built on a branch that holds one commit of `main` that origin has not (or, the
	    other way round, one of origin that `main` has not). */
	const apart = (ahead) => {
		const w = world(temp(), { build: false });
		const N = commit(w.dir, "docs/n.md", "n\n", "a document");
		originAt(w.dir, ahead === "main" ? w.X : N);
		if (ahead === "main") git(w.dir, "branch", "-f", "main", N);
		const Y = commit(w.dir, "src/a.mjs", "a\n", "s1");
		return { ...w, N, Y };
	};

	it.each([
		["main", "origin/HEAD"],
		["origin/HEAD", "main"],
	])(
		"%s ahead of %s: the newer merge-base counts, and is told",
		(ahead, behind) => {
			const w = apart(ahead);
			const { exitCode, envelope } = told(w);
			expect(exitCode).toBe(0);
			expect(envelope.data.state).toBe("preflight-owed");
			expect(envelope.diagnostics).toContain(
				`base: ${short(w.N)}, the merge-base with ${ahead}; the one with ${behind} (${short(w.X)}) is older, and the commits between the two are not judged`,
			);
		},
		TIMEOUT,
	);

	it.each([
		["", false],
		[", also with the proofs of an older base on record", true],
	])(
		"neither holds the other: it stops, and asks for nothing odin next cannot take%s",
		(_, isProven) => {
			const w = apart("main");
			git(w.dir, "switch", "-q", "-c", "theirs", w.X);
			const T = commit(w.dir, "docs/t.md", "t\n", "theirs");
			// The feature merged into T's line: a merge of T into the feature would be a
			// merge of the target, which odin next looks under.
			git(w.dir, "merge", "-q", "--no-edit", "feat/s1");
			git(w.dir, "switch", "-q", "-C", "feat/s1");
			originAt(w.dir, T);
			if (isProven)
				passedAt(w.dir, git(w.dir, "rev-parse", "HEAD"), { base: w.X });
			const { exitCode, envelope } = told(w);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toContain(short(T));
			expect(envelope.summary).toContain(short(w.N));
			expect(envelope.next).toMatch(/bring main and origin\/HEAD together/);
			expect(envelope.next).not.toMatch(/pass|--base/);
		},
		TIMEOUT,
	);

	it(
		"a main that holds the candidate itself is passed over for the older one once a gate judged that; before it, nothing is built",
		() => {
			const w = world(temp());
			originAt(w.dir, w.X);
			git(w.dir, "branch", "-f", "main", w.Y);
			expect(told(w).state).toBe("build-owed");
			passedAt(w.dir, w.Y);
			const { state, envelope } = told(w);
			expect(state).toBe("review-or-accept");
			expect(envelope.diagnostics).toContain(
				`base: ${short(w.X)}, the merge-base with origin/HEAD; the one with main (${short(w.Y)}) is the candidate itself`,
			);
		},
		TIMEOUT,
	);
});
