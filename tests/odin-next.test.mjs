// tests/odin-next.test.mjs: `odin next` inside one slice (odin-next-v1, B1 to B7): the
// proof joined by contract id at the full candidate sha, a failed or broken gate, an
// owed or stale red, the review-or-accept question, the workflow stops a context
// lookup would have refused, and the fast lane's records.

import { afterEach, describe, expect, it } from "vitest";
import { recordAcceptance } from "../skills/_shared/acceptance.mjs";
import { runPreflight } from "../skills/_shared/slice-preflight.mjs";
import { envelopeSchema } from "../src/contract.ts";
import { nextCommand } from "../src/next.ts";
import { validate } from "./helpers/json-schema.ts";
import {
	approved,
	commit,
	FEATURE,
	INTENT,
	next,
	passedAt,
	perform,
	preflightAt,
	preflightOf,
	redAt,
	review,
	S1,
	S2,
	short,
	sliceText,
	withRunner,
	world,
} from "./helpers/next-fixtures.mjs";
import { temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-next-");
afterEach(clean);

/** `odin next` in `dir`: the exit code, the envelope (schema-checked) and its data. */
const run = (dir, args) => {
	const { exitCode, envelope } = next(dir, args);
	expect(validate(envelope, envelopeSchema(nextCommand))).toEqual([]);
	return { exitCode, envelope, data: envelope.data };
};

const lastLine = (envelope) => envelope.diagnostics.at(-1);

describe("B1: proof is joined by contract id at the full candidate sha", () => {
	it(
		"a preflight line under the file id does not count",
		() => {
			const w = world(temp());
			preflightAt(w.dir, w.Y, "acceptable", { slice: "s1" });
			const { exitCode, envelope, data } = run(w.dir);
			expect(exitCode).toBe(0);
			expect(data).toMatchObject({
				scope: "feature",
				feature: "alpha",
				slice: "s1",
				contract: "parse-v1",
				slice_file: S1,
				state: "preflight-owed",
				who: "command",
				gate: {
					name: "preflight",
					state: "pending",
					evidence: [
						`proof: no preflight line for alpha parse-v1 at ${short(w.Y)}`,
					],
				},
			});
			expect(envelope.next).toBe(preflightOf(w));
			expect(lastLine(envelope)).toBe(`NEXT: ${preflightOf(w)}`);
		},
		TIMEOUT,
	);

	it(
		"a slice file with two Test Contracts is broken, exit 2",
		() => {
			const w = world(temp(), { slice: { contracts: ["parse-v1", "other"] } });
			const { exitCode, envelope } = run(w.dir);
			expect(exitCode).toBe(2);
			expect(envelope.data).toBeNull();
			expect(envelope.summary).toMatch(/^cannot tell the contract of /);
			expect(envelope.next).toMatch(/^none \(/);
		},
		TIMEOUT,
	);
});

describe("B2: a failed preflight names the skill that fixes it", () => {
	it(
		"changes-required is agent work on the slice file",
		() => {
			const w = world(temp());
			preflightAt(w.dir, w.Y, "changes-required", {
				preflight: { findings: 2, unchecked: 0 },
			});
			const { exitCode, envelope, data } = run(w.dir);
			expect(exitCode).toBe(0);
			expect(data).toMatchObject({ state: "preflight-failed", who: "agent" });
			expect(data.gate.state).toBe("failed");
			expect(data.gate.evidence.join(" ")).toMatch(
				/t\.jsonl line \d+: .*2 findings/,
			);
			expect(envelope.next).toBe(`/odin:implement ${S1}`);
		},
		TIMEOUT,
	);
});

describe("B3: broken or unsure comes before missing", () => {
	it(
		"a broken preflight at the candidate stops for a person, exit 1",
		() => {
			const w = world(temp());
			preflightAt(w.dir, w.Y, "broken", { summary: "runner timed out" });
			const { exitCode, envelope, data } = run(w.dir);
			expect(exitCode).toBe(1);
			expect(data).toMatchObject({ state: "gate-broken", who: "human" });
			expect(envelope.next).toBe(
				`none (a person reads the broken preflight at ${short(w.Y)}: runner timed out)`,
			);
		},
		TIMEOUT,
	);

	it(
		"a red that passed at the candidate is a failed proof, exit 1",
		() => {
			const w = world(temp());
			preflightAt(w.dir, w.Y);
			redAt(w.dir, w.Y, "B1", {
				tests: [
					{
						id: "tests/a.test.mjs::B1: adds",
						behaviour: "B1",
						bucket: "passed",
						two_sided: null,
						two_sided_why: null,
					},
				],
			});
			const { exitCode, data, envelope } = run(w.dir);
			expect(exitCode).toBe(1);
			expect(data.state).toBe("proof-failed");
			expect(envelope.next).toBe(
				"none (a person decides on B1: not-red (passed))",
			);
		},
		TIMEOUT,
	);
});

describe("B4: an owed or stale red names the line preflight would", () => {
	/** B1 proven at Y, B2 only at the older X. */
	const staleWorld = () => {
		const w = world(temp());
		preflightAt(w.dir, w.Y);
		redAt(w.dir, w.Y, "B1");
		redAt(w.dir, w.X, "B2");
		return w;
	};

	it(
		"a real reprove-red run of preflight's own line proves B1 and B2, both in one file",
		() => {
			const w = world(temp());
			withRunner(w.dir);
			const Y2 = commit(w.dir, "src/a.mjs", "export const a = 1;\n", "impl");
			expect(perform(w.dir, run(w.dir).envelope.next).exitCode).toBe(0);
			const first = run(w.dir);
			expect(first.data).toMatchObject({ state: "red-owed", who: "command" });
			expect(first.envelope.next).toMatch(
				/^odin reprove-red .*B1: adds.*B2: subtracts/,
			);
			expect(first.data.gate.evidence).toEqual([
				`B1: no red at ${short(Y2)}`,
				`B2: no red at ${short(Y2)}`,
			]);
			const ran = perform(w.dir, first.envelope.next);
			expect(ran.envelope.verdict).toBe("acceptable");
			expect(run(w.dir).data.state).toBe("review-or-accept");
		},
		TIMEOUT,
	);

	it(
		"after a run of B1 alone only B2 is owed",
		() => {
			const w = world(temp());
			withRunner(w.dir);
			const Y2 = commit(w.dir, "src/a.mjs", "export const a = 1;\n", "impl");
			expect(perform(w.dir, run(w.dir).envelope.next).exitCode).toBe(0);
			const { calls } = runPreflight({
				artifact: `${w.dir}/${S1}`,
				slice: "parse-v1",
				base: w.X,
				candidate: Y2,
				cwd: w.dir,
			});
			const { line } = calls.find((c) => c.line.includes("::B1: adds"));
			const ran = perform(w.dir, `odin reprove-red ${line}`);
			expect(ran.envelope.verdict).toBe("acceptable");
			const { envelope, data } = run(w.dir);
			expect(data.gate.evidence).toEqual([`B2: no red at ${short(Y2)}`]);
			expect(envelope.next).toMatch(/^odin reprove-red .*B2: subtracts/);
			expect(envelope.next).not.toContain("B1: adds");
		},
		TIMEOUT,
	);

	it(
		"with a runner, a red proven only at an older commit is stale: preflight's line for B2",
		() => {
			const w = staleWorld();
			withRunner(w.dir);
			const plan = runPreflight({
				artifact: `${w.dir}/${S1}`,
				slice: "parse-v1",
				base: w.X,
				candidate: w.Y,
				cwd: w.dir,
			});
			const { line } = plan.calls.find((c) =>
				c.line.includes("::B2: subtracts"),
			);
			expect(line).toContain(" -- ");
			const { exitCode, envelope, data } = run(w.dir);
			expect(exitCode).toBe(0);
			expect(data).toMatchObject({ state: "red-owed", who: "command" });
			expect(data.gate.state).toBe("stale");
			expect(data.gate.evidence).toEqual([
				`B2: red proven at ${short(w.X)}, not at ${short(w.Y)}`,
			]);
			expect(envelope.next).toBe(
				`odin reprove-red --slice-file ${S1} --slice parse-v1 ${line}`,
			);
		},
		TIMEOUT,
	);

	it(
		"with no runner known, it is agent work on the slice file",
		() => {
			const w = staleWorld();
			const { exitCode, envelope, data } = run(w.dir);
			expect(exitCode).toBe(0);
			expect(data).toMatchObject({ state: "red-owed", who: "agent" });
			expect(envelope.next).toBe(`/odin:implement ${S1}`);
		},
		TIMEOUT,
	);
});

describe("B5: gates passing never imply a review ran", () => {
	it(
		"a stacked s2 waits while s1 is asked about at its own commit",
		() => {
			const w = world(temp());
			passedAt(w.dir, w.Y);
			approved(w.dir, S2, sliceText({ contracts: ["s2-v1"] }), ["s2-v1"]);
			commit(w.dir, "src/b.mjs", "b\n", "s2");
			const { exitCode, envelope, data } = run(w.dir);
			expect(exitCode).toBe(1);
			expect(data).toMatchObject({ state: "review-or-accept", slice: "s1" });
			expect(envelope.next).toBe(
				`none (odin next cannot tell whether the candidate review of s1 at ${short(w.Y)} ran: run /odin:implement ${S1} to review it, or the developer accepts it, then odin accept)`,
			);
		},
		TIMEOUT,
	);
});

describe("B6: workflow stops a context lookup refuses are never exit 2", () => {
	it(
		"no build_branch is build-owed",
		() => {
			const w = world(temp(), { slice: { buildBranch: "" } });
			const { exitCode, envelope, data } = run(w.dir, ["--feature", "alpha"]);
			expect(exitCode).toBe(0);
			expect(data.state).toBe("build-owed");
			expect(envelope.next).toBe(`/odin:implement ${S1}`);
		},
		TIMEOUT,
	);

	it(
		"a head equal to its base is build-owed",
		() => {
			const w = world(temp(), { build: false });
			const { exitCode, data } = run(w.dir);
			expect(exitCode).toBe(0);
			expect(data.state).toBe("build-owed");
		},
		TIMEOUT,
	);

	it(
		"s1 accepted with s2 not yet branched is build-owed for s2",
		() => {
			const w = world(temp());
			recordAcceptance(`${w.dir}/${S1}`, w.Y, w.dir);
			approved(
				w.dir,
				S2,
				sliceText({ contracts: ["s2-v1"], buildBranch: "" }),
				["s2-v1"],
			);
			const { exitCode, envelope, data } = run(w.dir);
			expect(exitCode).toBe(0);
			expect(data).toMatchObject({ state: "build-owed", slice: "s2" });
			expect(envelope.next).toBe(`/odin:implement ${S2}`);
		},
		TIMEOUT,
	);

	it(
		"every slice accepted with no review asks: another slice or finish",
		() => {
			const w = world(temp());
			recordAcceptance(`${w.dir}/${S1}`, w.Y, w.dir);
			const { exitCode, envelope, data } = run(w.dir);
			expect(exitCode).toBe(1);
			expect(data.state).toBe("more-or-finish");
			expect(envelope.next).toBe(
				`none (the developer decides: another slice with /odin:design ${FEATURE}, or /odin:deep-review)`,
			);
		},
		TIMEOUT,
	);
});

describe("B7: the fast lane reaches its end only through records", () => {
	const fastWorld = () => {
		const fast = { lane: "fast", buildBranch: "feat/alpha" };
		return world(temp(), {
			intent: { lane: "fast" },
			slice: fast,
		});
	};

	it(
		"fast slices never chain with exit 0, and the end goes through acceptance",
		() => {
			const w = fastWorld();
			passedAt(w.dir, w.Y);
			approved(
				w.dir,
				S2,
				sliceText({
					contracts: ["s2-v1"],
					lane: "fast",
					buildBranch: "feat/alpha",
				}),
				["s2-v1"],
			);
			const first = run(w.dir);
			expect(first.exitCode).toBe(1);
			expect(first.data).toMatchObject({
				state: "continue-or-accept",
				lane: "fast",
			});
			expect(first.envelope.next).toBe(
				`none (accept s1 with odin accept, or continue to s2 with /odin:implement ${S2})`,
			);

			const Z = commit(w.dir, "src/b.mjs", "b\n", "s2");
			passedAt(w.dir, Z, { slice: "s2-v1" });
			const end = run(w.dir);
			expect(end.exitCode).toBe(1);
			expect(end.data.state).toBe("more-or-finish");
			expect(end.envelope.next).toBe(
				`none (the developer accepts the combined result at ${short(Z)}, or drafts another slice)`,
			);

			recordAcceptance(`${w.dir}/${S1}`, Z, w.dir);
			recordAcceptance(`${w.dir}/${S2}`, Z, w.dir);
			review(w.dir, "r", { branch: "feat/alpha", commit: Z });
			const after = run(w.dir);
			expect(after.exitCode).toBe(0);
			expect(after.envelope.next).toBe(`/odin:validate ${INTENT}`);
		},
		TIMEOUT,
	);

	it(
		"a missing Lane: line reads normal and stops at review-or-accept",
		() => {
			const w = world(temp(), {
				intent: { lane: "fast" },
				slice: { lane: null, buildBranch: "feat/alpha" },
			});
			passedAt(w.dir, w.Y);
			const { exitCode, data } = run(w.dir);
			expect(exitCode).toBe(1);
			expect(data.lane).toBe("normal");
			expect(data.lane_from).toEqual(
				expect.arrayContaining([
					`intent lane: fast`,
					`slice Lane: line: missing`,
				]),
			);
			expect(data.state).toBe("review-or-accept");
		},
		TIMEOUT,
	);
});

describe("the envelope", () => {
	it(
		"--schema prints the next envelope schema",
		() => {
			const w = world(temp());
			const { exitCode, envelope } = next(w.dir, ["--schema"]);
			expect(exitCode).toBe(0);
			expect(envelope.title).toBe("odin next envelope (contract 1)");
		},
		TIMEOUT,
	);
});
