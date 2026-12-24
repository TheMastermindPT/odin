// tests/odin-proof-log.test.mjs: proof-log-v1, the writer: each judged run of `odin
// reprove-red` or `odin preflight` appends one line to its worktree's shard,
// `<git-common-dir>/odin/proof/<cycleShardId>.jsonl`, naming its slice and each named
// test's exact behaviour (B1). A broken run keeps its slice and tests; a usage error
// writes nothing; a failed append never changes a verdict (B2). Concurrent appends stay
// whole lines (B10). A commit's slice is the one its acceptance record names, or the
// one whose build branch head it is with no acceptance record (stacked slices), and each
// test keeps its own two-sided word.

import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { appendShardLine } from "../skills/_shared/shard-line.mjs";
import { appendProof } from "../src/proof-log.ts";
import { showProof } from "../src/proof-show.ts";
import {
	clean as cleanEarlier,
	feature,
	sliceText,
	testLine,
} from "./helpers/earlier-slices.mjs";
import {
	idOf,
	odin,
	proofDir,
	records,
	redRuns,
	report,
	reprove,
	SIDE,
	SLICE_FILE,
	shards,
	sliceRepo,
	TEST_FILE,
} from "./helpers/proof-fixtures.mjs";
import { git, gitDirOf, initRepo, put, temps } from "./helpers/status.mjs";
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
					contract: expect.stringMatching(/^[0-9a-f]{64}$/),
					base: r.X,
					commit: r.Y,
					outcome: "red",
					tests: [
						{
							id: idOf("B13: adds"),
							behaviour: "B13",
							bucket: "failed",
							reason: "expected 2, got 0",
							two_sided: "red",
							two_sided_why: null,
						},
					],
					green_half: "green",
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
					preflight: { findings: 0, unchecked: 1, unread: [] },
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

// Each child imports the writer, says `ready`, then waits for `go` on stdin; then it
// appends LOOP lines in a tight loop through the shard writer appendProof uses, and one
// through appendProof itself. With no timing sleep, every child writes at once, so a
// read-modify-write writer loses lines on every run.
const CHILDREN = 24;
const LOOP = 150;
const CHILD = String.raw`
import { appendShardLine } from ${JSON.stringify(new URL("../skills/_shared/shard-line.mjs", import.meta.url).href)};
import { appendProof } from ${JSON.stringify(new URL("../src/proof-log.ts", import.meta.url).href)};
const [cwd, sliceFile, commit, n, shard, loop] = process.argv.slice(1);
const record = (i) => ({ schema: 1, n: Number(n), i, pad: "x".repeat(2000) });
process.stdout.write("ready\n");
process.stdin.once("data", () => {
	for (let i = 0; i < Number(loop); i++) appendShardLine(shard, record(i));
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
		`${CHILDREN} child processes appending at once leave every line whole, none lost`,
		async () => {
			const r = sliceRepo(temp(), redRuns(["B1: adds"]));
			const sliceFile = join(r.dir, SLICE_FILE());
			const shard = join(proofDir(r.dir), `${cycleShardId(r.dir)}.jsonl`);
			const children = await Promise.all(
				Array.from({ length: CHILDREN }, (_, n) =>
					startChild([r.dir, sliceFile, r.Y, String(n), shard, String(LOOP)]),
				),
			);
			for (const { child } of children) child.stdin.end("go\n");
			const outputs = await Promise.all(children.map(finished));
			expect(outputs.every((o) => o.endsWith("done\n"))).toBe(true);
			expect(shards(r.dir)).toEqual([`${cycleShardId(r.dir)}.jsonl`]);
			const lines = readFileSync(shard, "utf-8").split("\n");
			expect(lines.at(-1)).toBe("");
			// Each record is written as `\n<json>\n`: every line is that JSON whole, or
			// the empty line before it.
			const written = lines.slice(0, -1);
			expect(written.filter((line) => line === "")).toHaveLength(
				written.length / 2,
			);
			const parsed = written
				.filter((line) => line !== "")
				.map((line) => JSON.parse(line));
			expect(parsed).toHaveLength(CHILDREN * (LOOP + 1));
			expect(parsed.every((record) => record.schema === 1)).toBe(true);
			const looped = new Set(
				parsed.filter((p) => p.n !== undefined).map((p) => `${p.n}/${p.i}`),
			);
			expect(looped.size).toBe(CHILDREN * LOOP);
			const proved = new Set(
				parsed.filter((p) => p.tests).map((p) => p.tests[0].id),
			);
			expect(proved.size).toBe(CHILDREN);
		},
		TIMEOUT,
	);
});

describe("B1 and B11: a commit's slice comes from real acceptance records", () => {
	afterEach(cleanEarlier);

	/** s1 approved, built at Y and accepted there; s2 on the same build_branch, built on
	    top at Y2 with no acceptance. Both name B1 in tests/a.test.mjs. */
	const stacked = () => {
		const f = feature();
		const runs = redRuns(["B1: adds"]);
		put(f.dir, "side.mjs", SIDE);
		put(f.dir, "side.json", JSON.stringify(runs.baseRun));
		git(f.dir, "add", "-A");
		git(f.dir, "commit", "-q", "-m", "runner");
		const X = f.head();
		const line = testLine("B1", "B1: adds", TEST_FILE);
		const front = "build_branch: feat/demo\n";
		f.approve(1, sliceText(1, line, { front }));
		const Y = f.build(1, {
			"side.json": JSON.stringify(runs.commitRun),
			[TEST_FILE]: 'it("B1: adds", () => {});\n',
		}).candidate;
		f.accept(1, Y);
		f.approve(2, sliceText(2, line, { front }));
		const Y2 = f.build(2, { "more.txt": "s2\n" }).candidate;
		return { dir: f.dir, X, Y, Y2 };
	};

	it(
		"a reworked slice whose acceptance went void after an amend still matches its build branch head",
		() => {
			const f = feature();
			const runs = redRuns(["B1: adds"]);
			put(f.dir, "side.mjs", SIDE);
			put(f.dir, "side.json", JSON.stringify(runs.baseRun));
			git(f.dir, "add", "-A");
			git(f.dir, "commit", "-q", "-m", "runner");
			const X = f.head();
			const line = testLine("B1", "B1: adds", TEST_FILE);
			f.approve(1, sliceText(1, line, { front: "build_branch: feat/demo\n" }));
			const Y = f.build(1, {
				"side.json": JSON.stringify(runs.commitRun),
				[TEST_FILE]: 'it("B1: adds", () => {});\n',
			}).candidate;
			f.accept(1, Y);
			put(f.dir, "more.txt", "rework\n");
			git(f.dir, "add", "-A");
			git(f.dir, "commit", "-q", "--amend", "--no-edit");
			const amended = f.head();
			reprove(f.dir, { X, Y: amended }, ["B1: adds"]);
			expect(records(f.dir)).toEqual([
				expect.objectContaining({
					feature: "demo",
					slice: "s1",
					commit: amended,
				}),
			]);
		},
		TIMEOUT,
	);

	it(
		"a run on the stacked slice's head records s2, not null, while the accepted commit stays s1",
		() => {
			const r = stacked();
			reprove(r.dir, { X: r.Y, Y: r.Y2 }, ["B1: adds"]);
			reprove(r.dir, { X: r.X, Y: r.Y }, ["B1: adds"]);
			const [onTop, accepted] = records(r.dir);
			expect(onTop).toMatchObject({
				feature: "demo",
				slice: "s2",
				commit: r.Y2,
			});
			expect(onTop.tests[0].behaviour).toBe("B1");
			// Only its acceptance record names Y: its build branch head is Y2 now.
			expect(accepted).toMatchObject({
				feature: "demo",
				slice: "s1",
				commit: r.Y,
			});
			expect(accepted.tests[0].behaviour).toBe("B1");
		},
		TIMEOUT,
	);
});

/** Rewrites the Test Contract heading of the file at `rel` to name `ids`. */
const contractsAs = (dir, rel, ids) => {
	const file = join(dir, rel);
	const text = readFileSync(file, "utf-8");
	const [head, rest] = text.split("### Test Contract: s1\n");
	const extra = ids
		.slice(1)
		.map((id) => `\n### Test Contract: ${id}\n\n- **Behavior B9**: Other.\n`)
		.join("");
	writeFileSync(file, `${head}### Test Contract: ${ids[0]}\n${rest}${extra}`);
};

describe("a commit's slice in the record is its Test Contract id, as every other line's", () => {
	it(
		"a run by commit names the contract, not the slice file id, and maps its tests",
		() => {
			const r = sliceRepo(temp(), redRuns(["B1: adds"]));
			contractsAs(r.dir, SLICE_FILE(), ["parse-v1"]);
			reprove(r.dir, r, ["B1: adds"]);
			const [line] = records(r.dir);
			expect(line).toMatchObject({ feature: "alpha", slice: "parse-v1" });
			expect(line.tests[0].behaviour).toBe("B1");
			const shown = odin(r.dir, ["proof", "show", "--slice", "parse-v1"]);
			expect(shown.envelope.data.rows).toEqual([
				expect.objectContaining({
					feature: "alpha",
					slice: "parse-v1",
					behaviour: "B1",
				}),
			]);
		},
		TIMEOUT,
	);

	it(
		"a slice file with two contracts records slice null, never its file id",
		() => {
			const r = sliceRepo(temp(), redRuns(["B1: adds"]));
			contractsAs(r.dir, SLICE_FILE(), ["parse-v1", "parse-v2"]);
			reprove(r.dir, r, ["B1: adds"]);
			const [line] = records(r.dir);
			expect(line).toMatchObject({ feature: "alpha", slice: null });
			expect(line.tests[0].behaviour).toBe("unmapped");
		},
		TIMEOUT,
	);

	it(
		"--slice-file and --slice name the place a shared commit cannot tell",
		() => {
			const r = sliceRepo(temp(), redRuns(["B1: adds"]));
			contractsAs(r.dir, SLICE_FILE(), ["parse-v1", "parse-v2"]);
			const run = reprove(
				r.dir,
				r,
				["B1: adds"],
				["--slice-file", SLICE_FILE(), "--slice", "parse-v1"],
			);
			expect(run.envelope.verdict).toBe("acceptable");
			const [line] = records(r.dir);
			expect(line).toMatchObject({ feature: "alpha", slice: "parse-v1" });
			expect(line.tests[0].behaviour).toBe("B1");
		},
		TIMEOUT,
	);

	it.each([
		{
			title: "--slice naming no contract of the file",
			extra: ["--slice-file", SLICE_FILE(), "--slice", "bogus"],
			summary: /^--slice bogus is no Test Contract of .*01-s1\.md: it has s1$/,
		},
		{
			title: "--slice without --slice-file",
			extra: ["--slice", "s1"],
			summary: /^--slice needs --slice-file/,
		},
	])(
		"$title is a usage error, exit 2, nothing run or recorded",
		({ extra, summary }) => {
			const r = sliceRepo(temp(), redRuns(["B1: adds"]));
			const run = reprove(r.dir, r, ["B1: adds"], extra);
			expect(run.exitCode).toBe(2);
			expect(run.envelope.summary).toMatch(summary);
			expect(shards(r.dir)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"--slice-file naming a slice the commit is not is exit 2, nothing recorded",
		() => {
			const r = sliceRepo(temp(), redRuns(["B1: adds"]));
			git(r.dir, "switch", "-q", "-c", "other");
			put(r.dir, "more.txt", "z\n");
			git(r.dir, "add", "-A");
			git(r.dir, "commit", "-q", "-m", "z");
			const Z = git(r.dir, "rev-parse", "HEAD");
			const run = reprove(
				r.dir,
				{ X: r.X, Y: Z },
				["B1: adds"],
				["--slice-file", SLICE_FILE()],
			);
			expect(run.exitCode).toBe(2);
			expect(run.envelope.summary).toBe(
				`--commit ${Z} is not slice s1's: neither its accepted commit nor its candidate (its candidate is ${r.Y})`,
			);
			expect(shards(r.dir)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a flat design whose branch head is the commit records its contract, feature null",
		() => {
			const r = sliceRepo(temp(), redRuns(["B1: adds"]));
			const design = ".odin/artifacts/designs/x.md";
			put(r.dir, design, readFileSync(join(r.dir, SLICE_FILE()), "utf-8"));
			git(r.dir, "rm", "-q", SLICE_FILE());
			contractsAs(r.dir, design, ["x-v1"]);
			reprove(r.dir, r, ["B1: adds"]);
			const [line] = records(r.dir);
			expect(line).toMatchObject({ feature: null, slice: "x-v1" });
			expect(line.tests[0].behaviour).toBe("B1");
		},
		TIMEOUT,
	);
});

describe("B6: both halves per test", () => {
	it(
		"each test keeps its own half's word when it differs from the run's",
		() => {
			const r = sliceRepo(temp(), {
				baseRun: {
					code: 1,
					report: report({ "B1: adds": false, "B2: subtracts": false }),
				},
				commitRun: {
					code: 1,
					report: report({ "B1: adds": true, "B2: subtracts": false }),
				},
			});
			reprove(r.dir, r, ["B1: adds", "B2: subtracts"]);
			const [line] = records(r.dir);
			expect(line.green_half).toBe("fails");
			expect(line.tests.map((t) => [t.behaviour, t.two_sided])).toEqual([
				["B1", "red"],
				["B2", "broken"],
			]);
		},
		TIMEOUT,
	);
});

/** A whole schema-1 record of alpha s1 naming the test `B<n>: t`, failed. */
const recordOf = (n) => ({
	schema: 1,
	odin: "0.3.0",
	at: "2026-12-17T10:00:00.000Z",
	kind: "red",
	verdict: "acceptable",
	summary: `record ${n}`,
	worktree: "/w",
	branch: null,
	feature: "alpha",
	slice: "s1",
	base: null,
	commit: "c".repeat(40),
	outcome: "red",
	tests: [
		{
			id: idOf(`B${n}: t`),
			behaviour: `B${n}`,
			bucket: "failed",
			reason: null,
			two_sided: null,
			two_sided_why: null,
		},
	],
	preflight: null,
});

/** One shard file as POSIX O_APPEND keeps it: each write reserves its range at the
    end at once, but its bytes may still be copying in while another writer looks at
    the file (a read is not ordered with a concurrent write). `inFlight(text)`
    reserves a write and returns the call that finishes copying it. */
const appendFile = () => {
	let bytes = Buffer.alloc(0);
	const writes = [];
	const reserve = (data) => {
		const at = bytes.length;
		bytes = Buffer.concat([bytes, Buffer.alloc(data.length)]);
		return () => data.copy(bytes, at);
	};
	let beforeWrite = () => {};
	return {
		writes,
		text: () => bytes.toString("utf-8"),
		inFlight: (text) => reserve(Buffer.from(text, "utf-8")),
		append: (text) => reserve(Buffer.from(text, "utf-8"))(),
		/** Runs `run` after the writer opens the shard and before it writes. */
		beforeWrite: (run) => {
			beforeWrite = run;
		},
		fs: {
			mkdir: () => {},
			lastByte: () => (bytes.length === 0 ? null : bytes[bytes.length - 1]),
			openAppend: () => {
				beforeWrite();
				return 7;
			},
			write: (_fd, data) => {
				writes.push(data.length);
				reserve(data)();
				return data.length;
			},
			close: () => {},
		},
	};
};

/** `odin proof show` over a shard holding `text`. */
const showText = (text) => {
	const dir = initRepo(`${temp()}/repo`);
	const shard = join(proofDir(dir), "wt-00000000.jsonl");
	mkdirSync(dirname(shard), { recursive: true });
	writeFileSync(shard, text);
	return showProof(dir, ["show"]);
};

describe("B10: the append is safe under POSIX O_APPEND interleavings", () => {
	it("a writer that looks while another write is still copying leaves both records readable", () => {
		const file = appendFile();
		file.append(`${JSON.stringify(recordOf(1))}\n`);
		const finish = file.inFlight(`\n${JSON.stringify(recordOf(2))}\n`);
		appendShardLine("/shard.jsonl", recordOf(3), file.fs);
		finish();
		const result = showText(file.text());
		expect(result.status).toBe("ok");
		expect(result.data.lines).toEqual([
			`alpha s1 B1: red proven at ${"c".repeat(12)}; green owed`,
			`alpha s1 B2: red proven at ${"c".repeat(12)}; green owed`,
			`alpha s1 B3: red proven at ${"c".repeat(12)}; green owed`,
		]);
	});

	it("a crashed writer's torn line landing between the look and the write never swallows the record", () => {
		const file = appendFile();
		file.append(`${JSON.stringify(recordOf(1))}\n`);
		file.beforeWrite(() => file.append('{"schema":1,"kind":"red","sli'));
		appendShardLine("/shard.jsonl", recordOf(3), file.fs);
		const whole = file
			.text()
			.split("\n")
			.filter((line) => line.startsWith('{"schema":1,"odin"'))
			.map((line) => JSON.parse(line).summary);
		expect(whole).toEqual(["record 1", "record 3"]);
	});

	it("a short write is an error and is never followed by a second write", () => {
		const file = appendFile();
		const fs = {
			...file.fs,
			write: (_fd, data) => {
				file.writes.push(data.length);
				return 10;
			},
		};
		expect(() => appendShardLine("/shard.jsonl", recordOf(1), fs)).toThrow(
			/^wrote 10 of \d+ bytes$/,
		);
		expect(file.writes).toHaveLength(1);
	});
});
