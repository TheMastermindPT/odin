// tests/helpers/proof-fixtures.mjs: throwaway repositories for the proof record tests
// (proof-log-v1). A repository holds feature `alpha`, slice `s1` (contract IDs B1, B2,
// B3 as a refactor pin, and B13) built on branch `feat/s1`: base X, head Y. A stand-in
// runner (`side.mjs`) reads `side.json` from the folder it runs in, so the base and the
// commit each give their own report, exit code and wait.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runCli } from "../../src/cli.ts";
import { git, initRepo, put } from "./status.mjs";

export const SLICE_FILE = (feature = "alpha") =>
	`.odin/artifacts/features/${feature}/slices/01-s1.md`;

const CONTRACT = `---
date: d
author: a
commit: c
branch: feat/s1
repository: r
build_branch: feat/s1
status: in-progress
---

# Slice s1

### Test Contract: s1

- **Behavior B1**: It adds.
  - Example: 1 + 1 -> 2.
- **Behavior B2**: It subtracts.
  - Example: 2 - 1 -> 1.
- **Behavior B3**: The old sum still holds.
  - Example: sum unchanged.
  - Expected red: none - refactor pin
- **Behavior B13**: It adds many.
  - Example: 1 + 1 + 1 -> 3.
`;

// `side.json`: `{ code, report, sleep?, counter?, breakFrom?, breakOn? }`. With
// `counter` (a file outside the copy) it counts its runs there and, on the runs
// `breakOn` lists (else from run `breakFrom` on), writes no report and exits 1.
export const SIDE = `import { existsSync, readFileSync, writeFileSync } from "node:fs";
const spec = JSON.parse(readFileSync("side.json", "utf-8"));
let broken = false;
if (spec.counter) {
	const count = (existsSync(spec.counter) ? Number(readFileSync(spec.counter, "utf-8")) : 0) + 1;
	writeFileSync(spec.counter, String(count));
	broken = spec.breakOn ? spec.breakOn.includes(count) : count >= spec.breakFrom;
}
if (spec.sleep) await new Promise((done) => setTimeout(done, spec.sleep * 1000));
const report = process.argv.slice(2).find((arg) => arg.startsWith("--junitxml="))?.slice(11);
if (report && spec.report && !broken) writeFileSync(report, spec.report);
process.exit(broken ? 1 : spec.code);
`;

export const TEST_FILE = "tests/a.test.mjs";
export const idOf = (title) => `${TEST_FILE}::${title}`;

const FAILURE = '<failure message="expected 2, got 0">trace</failure>';

/** A JUnit report: each title failing (`false`) or passing (`true`). */
export const report = (cases) =>
	`<?xml version="1.0" encoding="utf-8"?><testsuites><testsuite name="t">${Object.entries(
		cases,
	)
		.map(
			([title, passes]) =>
				`<testcase classname="${TEST_FILE}" name="${title}">${passes ? "" : FAILURE}</testcase>`,
		)
		.join("")}</testsuite></testsuites>`;

/** A repository on `main` whose branch `feat/s1` adds slice s1 of `feature`: base X
    runs as `baseRun`, head Y as `commitRun` (side.json each). Leaves `main` checked out
    when `leave` is "main", else `feat/s1`. */
export const sliceRepo = (
	root,
	{ feature = "alpha", baseRun, commitRun, leave = "feat/s1" },
) => {
	const dir = initRepo(`${root}/repo`);
	put(dir, "side.mjs", SIDE);
	put(dir, "side.json", JSON.stringify(baseRun));
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", "base");
	const X = git(dir, "rev-parse", "HEAD");
	git(dir, "switch", "-q", "-c", "feat/s1");
	put(dir, "side.json", JSON.stringify(commitRun));
	put(dir, SLICE_FILE(feature), CONTRACT);
	put(dir, TEST_FILE, 'it("B1: adds", () => {});\n');
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", "slice");
	const Y = git(dir, "rev-parse", "HEAD");
	if (leave === "main") git(dir, "switch", "-q", "main");
	return { dir, X, Y };
};

/** A base failing every title and a commit passing every one. */
export const redRuns = (titles) => ({
	baseRun: {
		code: 1,
		report: report(Object.fromEntries(titles.map((t) => [t, false]))),
	},
	commitRun: {
		code: 0,
		report: report(Object.fromEntries(titles.map((t) => [t, true]))),
	},
});

/** `odin ...args` in-process in `cwd`: its exit code and envelope. */
export const odin = (cwd, args) => {
	const { text, exitCode } = runCli(args, { cwd });
	return { exitCode, envelope: JSON.parse(text) };
};

/** `odin reprove-red` of Y against X naming `titles`, with `extra` words first. */
export const reprove = (cwd, { X, Y }, titles, extra = []) =>
	odin(cwd, [
		"reprove-red",
		...extra,
		"--commit",
		Y,
		"--base",
		X,
		...titles.flatMap((t) => ["--test", idOf(t)]),
		"--",
		process.execPath,
		"side.mjs",
		"--junitxml={report}",
		"{tests}",
	]);

/** The proof folder of the repository at `dir`. */
export const proofDir = (dir) =>
	join(
		git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir"),
		"odin",
		"proof",
	);

/** The shard file names in the proof folder of `dir`; none when it does not exist. */
export const shards = (dir) =>
	existsSync(proofDir(dir)) ? readdirSync(proofDir(dir)).sort() : [];

/** Every line of every shard of `dir`, parsed. */
export const records = (dir) =>
	shards(dir).flatMap((name) =>
		readFileSync(join(proofDir(dir), name), "utf-8")
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line)),
	);
