// tests/odin-next-later.test.mjs: what `odin next` says once every slice file is accepted
// and the intent's `later_slices` names more (skills/_shared/later-slices.mjs), and which
// base a first slice gets when `main` and `origin/HEAD` are not at one commit.

import { afterEach, describe, expect, it } from "vitest";
import { recordAcceptance } from "../skills/_shared/acceptance.mjs";
import { inspectApproval } from "../skills/_shared/approval.mjs";
import { laterSlices } from "../skills/_shared/later-slices.mjs";
import { validateArtifact } from "../skills/_shared/validate-artifact.mjs";
import {
	approved,
	commit,
	INTENT,
	intentText,
	next,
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
	const originAt = (dir, sha) => {
		git(dir, "update-ref", "refs/remotes/origin/main", sha);
		git(
			dir,
			"symbolic-ref",
			"refs/remotes/origin/HEAD",
			"refs/remotes/origin/main",
		);
	};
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
				`base: ${short(w.N)}, the merge-base with ${ahead}; the one with ${behind} (${short(w.X)}) is older`,
			);
		},
		TIMEOUT,
	);

	it(
		"neither holds the other: it stops, and asks for nothing odin next cannot take",
		() => {
			const w = apart("main");
			git(w.dir, "switch", "-q", "-c", "theirs", w.X);
			const T = commit(w.dir, "docs/t.md", "t\n", "theirs");
			git(w.dir, "switch", "-q", "feat/s1");
			git(w.dir, "merge", "-q", "--no-edit", "theirs");
			originAt(w.dir, T);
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
		"the built work itself on a main that was not pushed is never taken as its own base",
		() => {
			const w = world(temp());
			originAt(w.dir, w.X);
			git(w.dir, "branch", "-f", "main", w.Y);
			const { exitCode, envelope } = told(w);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(/cannot work out the base/);
		},
		TIMEOUT,
	);
});
