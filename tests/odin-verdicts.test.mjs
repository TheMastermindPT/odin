// tests/odin-verdicts.test.mjs — the verdict recorder (W3c S3 T2). `odin preflight` and
// `odin reprove-red` (their CLI wrappers only; `odin evidence` stays read-only) append
// one line per judged run to `<git-dir>/odin/verdicts.jsonl`: `{ at, command, verdict,
// slice, base, candidate (full sha), expect }`. A real run that fails after git and the
// commit resolve is recorded `broken`; a UsageError, or a run outside git, is not. A
// failed append is a diagnostic and never changes the verdict. readVerdicts gives the
// newest entry per command; a corrupt or dangling file is broken, never none.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.ts";
import { readVerdicts } from "../src/verdict-log.ts";
import { cleanup } from "./fixtures/reprove-red-harness.mjs";
import { noTests, unknownOption } from "./fixtures/reprove-red-scenarios.mjs";
import { danglingLink } from "./helpers/dangling-link.mjs";
import { git, gitDirOf, initRepo, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-verdicts-");
afterEach(() => {
	clean();
	cleanup();
});

const SLICE_FILE = ".odin/artifacts/features/alpha/slices/01-s1.md";
const CONTRACT = `### Test Contract: s1

- **Behavior B1**: Any git push asks.
  - Test: \`asks before any git push\` -> \`tests/hook.test.mjs\`
`;

/** A repository with a base commit and a candidate adding the contract's test. */
const preflightRepo = () => {
	const dir = initRepo(`${temp()}/repo`);
	const base = git(dir, "rev-parse", "HEAD");
	put(
		dir,
		"tests/hook.test.mjs",
		'it("asks before any git push", () => {});\n',
	);
	put(dir, SLICE_FILE, CONTRACT);
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", "candidate");
	return { dir, base, candidate: git(dir, "rev-parse", "HEAD") };
};

const odin = (cwd, args) => {
	const { text, exitCode } = runCli(args, { cwd });
	return { exitCode, envelope: JSON.parse(text) };
};

const logOf = (dir) => join(gitDirOf(dir), "odin", "verdicts.jsonl");

const entries = (dir) =>
	readFileSync(logOf(dir), "utf-8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));

const preflight = (r, extra = []) =>
	odin(r.dir, [
		"preflight",
		"--slice-file",
		SLICE_FILE,
		"--base",
		r.base,
		"--candidate",
		r.candidate,
		...extra,
	]);

describe("verdict recorder: odin preflight", () => {
	it(
		"appends one line per judged run: the verdict, slice, base and full candidate sha",
		() => {
			const r = preflightRepo();
			const run = preflight(r);
			expect(run.envelope.verdict).toBe("acceptable");
			const [entry] = entries(r.dir);
			expect(entry).toEqual({
				at: expect.any(String),
				command: "preflight",
				verdict: "acceptable",
				slice: "s1",
				base: r.base,
				candidate: r.candidate,
				expect: null,
			});
			expect(Date.parse(entry.at)).not.toBeNaN();
		},
		TIMEOUT,
	);

	it(
		"records broken when a real run fails after the commit resolves; a usage error or a run outside git records nothing",
		() => {
			const r = preflightRepo();
			const broken = odin(r.dir, [
				"preflight",
				"--slice-file",
				"no/such.md",
				"--base",
				r.base,
				"--candidate",
				"HEAD",
			]);
			expect(broken.exitCode).toBe(2);
			expect(entries(r.dir)).toEqual([
				expect.objectContaining({
					command: "preflight",
					verdict: "broken",
					candidate: r.candidate,
				}),
			]);

			const usage = preflightRepo();
			expect(
				odin(usage.dir, ["preflight", "--slice-file", SLICE_FILE]).exitCode,
			).toBe(2);
			expect(existsSync(logOf(usage.dir))).toBe(false);

			const outside = temp();
			expect(
				preflight({ dir: outside, base: "a", candidate: "b" }).exitCode,
			).toBe(2);
			expect(existsSync(join(outside, ".git"))).toBe(false);
		},
		TIMEOUT,
	);

	it(
		"a failed append is a diagnostic and leaves the verdict as it was",
		() => {
			const r = preflightRepo();
			writeFileSync(join(gitDirOf(r.dir), "odin"), "a file, not a folder");
			const run = preflight(r);
			expect(run.exitCode).toBe(0);
			expect(run.envelope.verdict).toBe("acceptable");
			expect(run.envelope.diagnostics).toEqual(
				expect.arrayContaining([
					expect.stringMatching(/^verdict not recorded: /),
				]),
			);
		},
		TIMEOUT,
	);
});

describe("verdict recorder: odin reprove-red", () => {
	it(
		"records the run's verdict and commit, `expect` as given; a usage error records nothing",
		() => {
			const red = noTests();
			const run = odin(red.repo, ["reprove-red", ...red.args]);
			expect(run.envelope.verdict).toBe("changes-required");
			const pin = noTests();
			odin(pin.repo, ["reprove-red", "--expect", "green", ...pin.args]);
			const commit = red.args[red.args.indexOf("--commit") + 1];
			expect(entries(red.repo)).toEqual([
				{
					at: expect.any(String),
					command: "reprove-red",
					verdict: "changes-required",
					slice: null,
					base: expect.stringMatching(/^[0-9a-f]{40}$/),
					candidate: git(red.repo, "rev-parse", commit),
					expect: null,
				},
			]);
			expect(entries(pin.repo)[0]).toMatchObject({ expect: "green" });

			const usage = unknownOption();
			expect(odin(usage.repo, ["reprove-red", ...usage.args]).exitCode).toBe(2);
			expect(existsSync(logOf(usage.repo))).toBe(false);
		},
		TIMEOUT,
	);
});

describe("verdict recorder: readVerdicts", () => {
	const line = (fields) =>
		JSON.stringify({
			at: "2026-11-27T10:00:00.000Z",
			command: "preflight",
			verdict: "acceptable",
			slice: "s1",
			base: "a".repeat(40),
			candidate: "b".repeat(40),
			expect: null,
			...fields,
		});

	it(
		"gives the newest entry per command; no file is none",
		() => {
			const dir = initRepo(`${temp()}/repo`);
			const gitDir = gitDirOf(dir);
			expect(readVerdicts(gitDir)).toEqual({ status: "none" });
			put(
				gitDir,
				"odin/verdicts.jsonl",
				`${[
					line({ verdict: "changes-required" }),
					line({ at: "2026-11-27T11:00:00.000Z" }),
					line({ command: "reprove-red", slice: null, expect: "green" }),
				].join("\n")}\n`,
			);
			const read = readVerdicts(gitDir);
			expect(read.status).toBe("ok");
			expect(read.latest.preflight).toMatchObject({
				verdict: "acceptable",
				at: "2026-11-27T11:00:00.000Z",
			});
			expect(read.latest["reprove-red"]).toMatchObject({ expect: "green" });
		},
		TIMEOUT,
	);

	it(
		"a corrupt line or a dangling file is broken, never none",
		(ctx) => {
			const dir = initRepo(`${temp()}/repo`);
			const gitDir = gitDirOf(dir);
			put(gitDir, "odin/verdicts.jsonl", `${line({})}\n{not json\n`);
			expect(readVerdicts(gitDir)).toEqual({
				status: "broken",
				reason:
					"line 2 of <git-dir>/odin/verdicts.jsonl is not a verdict record",
			});
			const other = initRepo(`${temp()}/repo`);
			const skip = danglingLink(
				join(gitDirOf(other), "odin", "verdicts.jsonl"),
			);
			if (skip) return ctx.skip(skip);
			expect(readVerdicts(gitDirOf(other))).toEqual({
				status: "broken",
				reason: "<git-dir>/odin/verdicts.jsonl is a link to a missing file",
			});
		},
		TIMEOUT,
	);
});
