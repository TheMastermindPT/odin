// tests/odin-proof-log.test.mjs: proof-log-v1, the writer: each judged run of `odin
// reprove-red` or `odin preflight` appends one line to its worktree's shard,
// `<git-common-dir>/odin/proof/<cycleShardId>.jsonl`, naming its slice and each named
// test's exact behaviour (B1). A broken run keeps its slice and tests; a usage error
// writes nothing; a failed append never changes a verdict (B2). Concurrent appends stay
// whole lines (B10).

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { appendProof } from "../src/proof-log.ts";
import {
	idOf,
	odin,
	proofDir,
	records,
	redRuns,
	report,
	reprove,
	SLICE_FILE,
	shards,
	sliceRepo,
} from "./helpers/proof-fixtures.mjs";
import { git, gitDirOf, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-proof-log-");
afterEach(clean);

const VERSION = JSON.parse(
	readFileSync(
		new URL("../.claude-plugin/plugin.json", import.meta.url),
		"utf-8",
	),
).version;

describe("B1: a judged run appends exactly one line with its slice and exact behaviours", () => {
	it(
		"a red run of `B13: adds` is one red line for alpha s1 B13, never B1",
		() => {
			const r = sliceRepo(temp(), redRuns(["B13: adds"]));
			const run = reprove(r.dir, r, ["B13: adds"]);
			expect(run.envelope.verdict).toBe("acceptable");
			expect(shards(r.dir)).toEqual([`${cycleShardId(r.dir)}.jsonl`]);
			expect(records(r.dir)).toEqual([
				{
					schema: 1,
					odin: VERSION,
					at: expect.any(String),
					kind: "red",
					verdict: "acceptable",
					summary: run.envelope.summary,
					worktree: expect.any(String),
					branch: "feat/s1",
					feature: "alpha",
					slice: "s1",
					base: r.X,
					commit: r.Y,
					outcome: "red",
					tests: [
						{
							id: idOf("B13: adds"),
							behaviour: "B13",
							bucket: "failed",
							reason: "expected 2, got 0",
							two_sided: null,
							two_sided_why: null,
						},
					],
					preflight: null,
				},
			]);
		},
		TIMEOUT,
	);

	it(
		"--expect green is a pin line; a title no ID names is unmapped",
		() => {
			const passing = {
				code: 0,
				report: report({ "B3: sum holds": true, "adds nothing": true }),
			};
			const r = sliceRepo(temp(), { baseRun: passing, commitRun: passing });
			reprove(
				r.dir,
				r,
				["B3: sum holds", "adds nothing"],
				["--expect", "green"],
			);
			const [line] = records(r.dir);
			expect(line).toMatchObject({ kind: "pin", verdict: "acceptable" });
			expect(line.tests.map((t) => [t.behaviour, t.bucket])).toEqual([
				["B3", "passed"],
				["unmapped", "passed"],
			]);
		},
		TIMEOUT,
	);

	it(
		"a commit that is no slice's head or accepted commit has slice null",
		() => {
			const r = sliceRepo(temp(), redRuns(["B1: adds"]));
			git(r.dir, "switch", "-q", "-c", "other");
			put(r.dir, "more.txt", "z\n");
			git(r.dir, "add", "-A");
			git(r.dir, "commit", "-q", "-m", "z");
			const Z = git(r.dir, "rev-parse", "HEAD");
			reprove(r.dir, { X: r.X, Y: Z }, ["B1: adds"]);
			const [line] = records(r.dir);
			expect(line).toMatchObject({ slice: null, commit: Z });
			expect(line.tests[0].behaviour).toBe("unmapped");
		},
		TIMEOUT,
	);

	it(
		"with no plugin.json the version is unknown",
		() => {
			const r = sliceRepo(temp(), redRuns(["B1: adds"]));
			const result = {
				status: "ok",
				exitCode: 0,
				verdict: "acceptable",
				summary: "reprove-red red",
				data: {
					outcome: "red",
					tests: [{ id: idOf("B1: adds"), bucket: "failed", reason: null }],
				},
			};
			const diagnostic = appendProof({
				cwd: r.dir,
				proof: {
					kind: "red",
					slice: { file: join(r.dir, SLICE_FILE()), id: "s1" },
					tests: [idOf("B1: adds")],
				},
				verdict: "acceptable",
				commit: r.Y,
				base: r.X,
				result,
				pluginJson: join(temp(), "no-plugin.json"),
			});
			expect(diagnostic).toBeNull();
			expect(records(r.dir)[0].odin).toBe("unknown");
		},
		TIMEOUT,
	);

	it(
		"a partial preflight is one preflight line: uncertain, 0 findings, 1 unchecked",
		() => {
			const r = sliceRepo(temp(), redRuns(["B1: adds"]));
			put(
				r.dir,
				SLICE_FILE(),
				`### Test Contract: s1

- **Behavior B1**: It adds.
  - Test: \`B1: adds\` -> \`tests/a.test.mjs\`
- **Behavior B2**: The old suite still passes.
  - Test: every existing title in \`tests/a.test.mjs\`, run unchanged.
  - Expected red: none - pin
`,
			);
			git(r.dir, "commit", "-q", "-am", "partial");
			const run = odin(r.dir, [
				"preflight",
				"--slice-file",
				SLICE_FILE(),
				"--base",
				r.X,
				"--candidate",
				"HEAD",
			]);
			expect(run.envelope.verdict).toBe("uncertain");
			expect(records(r.dir)).toEqual([
				expect.objectContaining({
					kind: "preflight",
					verdict: "uncertain",
					feature: "alpha",
					slice: "s1",
					outcome: "partial",
					tests: [],
					preflight: { findings: 0, unchecked: 1 },
				}),
			]);
		},
		TIMEOUT,
	);
});

describe("B2: a broken run keeps its slice and tests; a write failure never changes a verdict", () => {
	it(
		"a timed-out run is one broken line naming s1 and its test, bucket null",
		() => {
			const runs = redRuns(["B13: adds"]);
			const r = sliceRepo(temp(), {
				baseRun: { ...runs.baseRun, sleep: 5 },
				commitRun: runs.commitRun,
			});
			const run = reprove(r.dir, r, ["B13: adds"], ["--timeout", "1"]);
			expect(run.exitCode).toBe(2);
			expect(records(r.dir)).toEqual([
				expect.objectContaining({
					verdict: "broken",
					slice: "s1",
					outcome: null,
					tests: [
						{
							id: idOf("B13: adds"),
							behaviour: "B13",
							bucket: null,
							reason: null,
							two_sided: null,
							two_sided_why: null,
						},
					],
				}),
			]);
		},
		TIMEOUT,
	);

	it(
		"an unknown option writes nothing",
		() => {
			const r = sliceRepo(temp(), redRuns(["B1: adds"]));
			const run = reprove(r.dir, r, ["B1: adds"], ["--frobnicate"]);
			expect(run.exitCode).toBe(2);
			expect(shards(r.dir)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"with proof a plain file the verdict is unchanged, verdicts.jsonl is written and one diagnostic says why",
		() => {
			const r = sliceRepo(temp(), redRuns(["B1: adds"]));
			put(proofDir(r.dir), "../proof", "a file, not a folder");
			const run = reprove(r.dir, r, ["B1: adds"]);
			expect(run.exitCode).toBe(0);
			expect(run.envelope.verdict).toBe("acceptable");
			const verdicts = readFileSync(
				join(gitDirOf(r.dir), "odin", "verdicts.jsonl"),
				"utf-8",
			);
			expect(verdicts.trim().split("\n")).toHaveLength(1);
			expect(
				run.envelope.diagnostics.filter((d) =>
					d.startsWith("proof not recorded: cannot write "),
				),
			).toHaveLength(1);
		},
		TIMEOUT,
	);
});

// Each child imports appendProof, says `ready`, then waits for `go` on stdin before
// appending once: all 20 append together, with no timing sleep.
const CHILD = String.raw`
import { appendProof } from ${JSON.stringify(new URL("../src/proof-log.ts", import.meta.url).href)};
const [cwd, sliceFile, commit, n] = process.argv.slice(1);
process.stdout.write("ready\n");
process.stdin.once("data", () => {
	const diagnostic = appendProof({
		cwd,
		proof: { kind: "red", slice: { file: sliceFile, id: "s1" }, tests: ["tests/a.test.mjs::B1: adds " + n] },
		verdict: "acceptable",
		commit,
		base: null,
		result: { status: "ok", exitCode: 0, verdict: "acceptable", summary: "x".repeat(4000), data: { outcome: "red", tests: [] } },
	});
	process.stdout.write(diagnostic === null ? "done\n" : diagnostic + "\n");
	process.exit(0);
});
`;

/** Starts a child; resolves with it once it says `ready`. */
const startChild = (args) =>
	new Promise((resolve, reject) => {
		const child = spawn(
			process.execPath,
			["--input-type=module", "-e", CHILD, ...args],
			{ stdio: ["pipe", "pipe", "inherit"] },
		);
		let out = "";
		child.stdout.setEncoding("utf-8");
		child.stdout.on("data", (chunk) => {
			out += chunk;
			if (out.includes("ready\n")) resolve({ child, output: () => out });
		});
		child.on("error", reject);
		child.on("exit", (code) => {
			if (!out.includes("ready\n")) reject(new Error(`child exited ${code}`));
		});
	});

const finished = ({ child, output }) =>
	new Promise((resolve) => {
		if (child.exitCode !== null) resolve(output());
		child.on("exit", () => resolve(output()));
	});

describe("B10: concurrent appends stay whole", () => {
	it(
		"20 child processes appending at once leave exactly 20 schema-1 lines",
		async () => {
			const r = sliceRepo(temp(), redRuns(["B1: adds"]));
			const sliceFile = join(r.dir, SLICE_FILE());
			const children = await Promise.all(
				Array.from({ length: 20 }, (_, n) =>
					startChild([r.dir, sliceFile, r.Y, String(n)]),
				),
			);
			for (const { child } of children) child.stdin.end("go\n");
			const outputs = await Promise.all(children.map(finished));
			expect(outputs.every((o) => o.endsWith("done\n"))).toBe(true);
			expect(shards(r.dir)).toHaveLength(1);
			const text = readFileSync(
				join(proofDir(r.dir), shards(r.dir)[0]),
				"utf-8",
			);
			const lines = text.split("\n");
			expect(lines.at(-1)).toBe("");
			expect(lines.slice(0, -1)).toHaveLength(20);
			const tests = lines.slice(0, -1).map((line) => {
				const record = JSON.parse(line);
				expect(record.schema).toBe(1);
				return record.tests[0].id;
			});
			expect(new Set(tests).size).toBe(20);
		},
		TIMEOUT,
	);
});
