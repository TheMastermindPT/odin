// tests/odin-next-rows.test.mjs: `odin next` rows only records reach (odin-next-v1):
// accept-again, accept-before-validate (a feature's fast lane, and a flat design's own
// question), validation-failed with the newest report deciding, not-green, an unsure
// row, two reviews that disagree, the order of the slice rows, the scope matched by
// whole path segment, a flat design's --slice checked, and a preflight check that
// throws told apart from no runner.

import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { approvedCopyDir } from "../skills/_shared/approval-copies.mjs";
import {
	approved,
	commit,
	INTENT,
	next,
	passedAt,
	preflightAt,
	redAt,
	review,
	S1,
	short,
	sliceText,
	validation,
	world,
} from "./helpers/next-fixtures.mjs";
import { recordAcceptance } from "./helpers/said-yes.mjs";
import { git, ignoredOdinRepo, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-next-rows-");
afterEach(clean);

const DESIGN = ".odin/artifacts/designs/x.md";

/** s1 gate-passed and accepted at Y, a clear review at Y. */
const reviewed = () => {
	const w = world(temp());
	passedAt(w.dir, w.Y);
	recordAcceptance(`${w.dir}/${S1}`, w.Y, w.dir);
	review(w.dir, "r", { branch: "feat/s1", commit: w.Y });
	return w;
};

describe("acceptance rows", () => {
	it(
		"an acceptance voided by an amend owes its proofs first, then asks to accept again",
		() => {
			const w = world(temp());
			passedAt(w.dir, w.Y);
			recordAcceptance(`${w.dir}/${S1}`, w.Y, w.dir);
			git(w.dir, "commit", "-q", "--amend", "--allow-empty", "-m", "amended");
			expect(next(w.dir).envelope.data.state).toBe("preflight-owed");
			passedAt(w.dir, git(w.dir, "rev-parse", "HEAD"));
			const { exitCode, envelope } = next(w.dir);
			expect(exitCode).toBe(1);
			expect(envelope.data).toMatchObject({
				state: "accept-again",
				who: "human",
			});
			expect(envelope.data.gate.state).toBe("void");
			expect(envelope.next).toMatch(
				/^none \(the developer accepts s1 again: .*; ask with odin accept --check, one call for each commit and the questions in one panel\)$/,
			);
		},
		TIMEOUT,
	);

	it(
		"a fast slice never accepted, with a clear review at the head, is accepted before validate",
		() => {
			const w = world(temp(), {
				intent: { lane: "fast" },
				slice: { lane: "fast", buildBranch: "feat/alpha" },
			});
			passedAt(w.dir, w.Y);
			review(w.dir, "r", { branch: "feat/alpha", commit: w.Y });
			const { exitCode, envelope } = next(w.dir);
			expect(exitCode).toBe(1);
			expect(envelope.data.state).toBe("accept-before-validate");
			expect(envelope.next).toBe(
				`none (the developer accepts s1 at ${short(w.Y)}, then odin accept for each)`,
			);
		},
		TIMEOUT,
	);
});

describe("validation rows: the newest report decides", () => {
	it(
		"a failed report is validation-failed, exit 1",
		() => {
			const w = reviewed();
			validation(w.dir, "v", { parent: INTENT, verdict: "fail" });
			const { exitCode, envelope } = next(w.dir);
			expect(exitCode).toBe(1);
			expect(envelope.data.state).toBe("validation-failed");
			expect(envelope.next).toBe(
				"none (the developer settles the failed validation .odin/artifacts/validation/v.md)",
			);
		},
		TIMEOUT,
	);

	it.each([
		{
			title:
				"an older pass beside a newer fail is the fail, and says the pass is older",
			reports: [
				["z-old", "pass", "2026-12-01T10:00:00Z"],
				["a-new", "fail", "2026-12-02T10:00:00Z"],
			],
			state: "validation-failed",
			evidence: [
				".odin/artifacts/validation/a-new.md: verdict fail (newest)",
				".odin/artifacts/validation/z-old.md: verdict pass (older)",
			],
		},
		{
			title: "an older fail beside a newer pass asks to confirm the pass",
			reports: [
				["a-old", "fail", "2026-12-01T10:00:00Z"],
				["z-new", "pass", "2026-12-02T10:00:00Z"],
			],
			state: "pr-confirm",
			evidence: [
				".odin/artifacts/validation/z-new.md: verdict pass (newest)",
				".odin/artifacts/validation/a-old.md: verdict fail (older)",
			],
		},
	])(
		"$title",
		({ reports, state, evidence }) => {
			const w = reviewed();
			for (const [name, verdict, date] of reports)
				validation(w.dir, name, { parent: INTENT, verdict, date });
			const { exitCode, envelope } = next(w.dir);
			expect(exitCode).toBe(1);
			expect(envelope.data.state).toBe(state);
			expect(envelope.data.gate.evidence).toEqual(evidence);
		},
		TIMEOUT,
	);
});

describe("slice rows: broken, then failed, then missing", () => {
	it.each([
		{
			title:
				"a pin that failed at the candidate is not-green: a person decides",
			fields: { kind: "pin" },
			state: "proof-failed",
			said: () => "none (a person decides on B1: not-green (failed))",
		},
		{
			title: "an uncertain run's row is unsure: a person reads it",
			fields: { verdict: "uncertain" },
			state: "gate-broken",
			said: (Y) =>
				`none (a person reads B1 at ${short(Y)}: unsure (uncertain))`,
		},
	])(
		"$title, exit 1",
		({ fields, state, said }) => {
			const w = world(temp());
			if (fields.kind === "pin")
				approved(
					w.dir,
					S1,
					sliceText().replace(
						"- Example: 1 -> 1.",
						"- Example: 1 -> 1.\n  - Expected red: none — refactor pin",
					),
					["parse-v1"],
				);
			preflightAt(w.dir, w.Y);
			redAt(w.dir, w.Y, "B1", fields);
			const { exitCode, envelope } = next(w.dir);
			expect(exitCode).toBe(1);
			expect(envelope.data.state).toBe(state);
			expect(envelope.next).toBe(said(w.Y));
		},
		TIMEOUT,
	);

	it(
		"a failed row with no preflight line is the failure, never preflight-owed",
		() => {
			const w = world(temp());
			redAt(w.dir, w.Y, "B1", { bucket: "passed" });
			const { exitCode, envelope } = next(w.dir);
			expect(exitCode).toBe(1);
			expect(envelope.data.state).toBe("proof-failed");
		},
		TIMEOUT,
	);

	it(
		"a broken row beside a failed one and a changes-required preflight is the broken one",
		() => {
			const w = world(temp());
			preflightAt(w.dir, w.Y, "changes-required");
			redAt(w.dir, w.Y, "B1", { bucket: "passed" });
			redAt(w.dir, w.Y, "B2", { verdict: "broken" });
			const { envelope } = next(w.dir);
			expect(envelope.data.state).toBe("gate-broken");
			expect(envelope.next).toBe(
				`none (a person reads B2 at ${short(w.Y)}: broken (s))`,
			);
		},
		TIMEOUT,
	);

	it(
		"a broken preflight comes before a broken row",
		() => {
			const w = world(temp());
			preflightAt(w.dir, w.Y, "broken");
			redAt(w.dir, w.Y, "B2", { verdict: "broken" });
			const { envelope } = next(w.dir);
			expect(envelope.next).toBe(
				`none (a person reads the broken preflight at ${short(w.Y)}: s)`,
			);
		},
		TIMEOUT,
	);
});

describe("refusals", () => {
	it(
		"two reviews of the head that disagree are broken, exit 2",
		() => {
			const w = reviewed();
			review(w.dir, "r2", {
				branch: "feat/s1",
				commit: w.Y,
				status: "blocked",
			});
			const { exitCode, envelope } = next(w.dir);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toBe(
				`cannot tell the review of ${short(w.Y)}: merge_status clear and blocked`,
			);
		},
		TIMEOUT,
	);

	it(
		"a broken sibling feature alpha2 never stops feature alpha",
		() => {
			const w = world(temp());
			passedAt(w.dir, w.Y);
			const other = approved(
				w.dir,
				".odin/artifacts/features/alpha2/slices/01-z.md",
				sliceText({
					contracts: ["z-v1"],
					branch: "feat/other",
					buildBranch: "feat/other",
				}),
				["z-v1"],
			);
			const copies = approvedCopyDir(other);
			const sidecar = readdirSync(copies).find((f) => f.endsWith(".json"));
			writeFileSync(join(copies, sidecar), "{torn");
			const { exitCode, envelope } = next(w.dir);
			expect(exitCode).toBe(1);
			expect(envelope.data.state).toBe("review-or-accept");
		},
		TIMEOUT,
	);

	it(
		"a preflight check that throws is broken, exit 2, never no runner",
		() => {
			const w = world(temp());
			preflightAt(w.dir, w.Y);
			put(w.dir, ".odin/config.json", '{"reprove": {"shadow": "bogus"}}');
			const { exitCode, envelope } = next(w.dir);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(/^cannot tell the reprove-red lines/);
		},
		TIMEOUT,
	);
});

describe("a flat design", () => {
	/** Flat design x with `contracts`, two commits past main on feat/x. */
	const designWorld = (contracts) => {
		const dir = ignoredOdinRepo(temp());
		const X = git(dir, "rev-parse", "HEAD");
		const text = sliceText({ contracts, branch: "feat/x", buildBranch: "" });
		approved(dir, DESIGN, text, contracts);
		git(dir, "switch", "-q", "-c", "feat/x");
		commit(dir, "src/a.mjs", "a\n", "one");
		const H = commit(dir, "src/b.mjs", "b\n", "two");
		return { dir, X, H };
	};

	it(
		"--slice naming no contract of the design is broken, exit 2",
		() => {
			const d = designWorld(["x-v1"]);
			const { exitCode, envelope } = next(d.dir, ["--slice", "bogus"]);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toBe(
				`${DESIGN} has no Test Contract bogus: it has x-v1`,
			);
		},
		TIMEOUT,
	);

	it(
		"--slice is passed on to the preflight call",
		() => {
			const d = designWorld(["x-v1", "x-v2"]);
			const { exitCode, envelope } = next(d.dir, ["--slice", "x-v2"]);
			expect(exitCode).toBe(0);
			expect(envelope.next).toBe(
				`odin preflight --slice-file ${DESIGN} --slice x-v2 --base ${d.X} --candidate ${d.H}`,
			);
		},
		TIMEOUT,
	);

	it(
		"a clear review at the head asks for the acceptance until a report exists",
		() => {
			const d = designWorld(["x-v1"]);
			passedAt(d.dir, d.H, { feature: null, slice: "x-v1" });
			review(d.dir, "r", { branch: "feat/x", commit: d.H });
			const asked = next(d.dir);
			expect(asked.exitCode).toBe(1);
			expect(asked.envelope.data.state).toBe("accept-before-validate");
			expect(asked.envelope.next).toBe(
				`none (the developer records the acceptance of ${DESIGN} at ${short(d.H)} in its Developer Context, then /odin:validate ${DESIGN})`,
			);
			validation(d.dir, "v", { parent: DESIGN, verdict: "pass" });
			expect(next(d.dir).envelope.data.state).toBe("pr-confirm");
		},
		TIMEOUT,
	);
});
