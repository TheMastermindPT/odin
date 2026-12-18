// check-push.mjs — `pnpm check:push`: the checks CI would fail on, run locally before a
// push, without the full test suite (the machine is shared).
//
// It compares HEAD plus every uncommitted change (staged, unstaged and untracked) with
// the merge base of HEAD and `origin/main` (`--base <ref>` picks another ref). Renames
// count as the deleted old path plus the new one. Then it runs, in order, stopping at
// the first failure:
//   1. pnpm lint, pnpm typecheck, pnpm deps, pnpm knip (as CI does);
//   2. section-hashes.mjs --check docs/baselines/section-hashes.json (on a stale
//      baseline it prints the exact --write command);
//   3. smoke-copied-plugin.mjs --in <a fresh temp folder with no node_modules in any
//      folder above it>: the OS temp folder, else the root of its drive; the folder is
//      removed afterwards;
//   4. Vitest (`run --maxWorkers=2`, ODIN_TEST_TIMEOUT_SCALE as test:local sets it) on the
//      tests that reach a changed file by importing, spawning, scanning or reading it;
//      test-graph.mjs traces that and lists its narrowings. Each is printed with its
//      reasons, and each changed file with the number of tests it picked. A file no test
//      covers, or that only whole-repository scans cover, is named, and the last line
//      repeats the count: no test picked is never just a pass.
//
// The checks run on the working tree, and a push sends the commits. With uncommitted or
// untracked files it warns, and the last line does not say the push passed. The smoke
// copies tracked files only, so untracked ones get their own warning.
//
// Exit 0 all passed; 1 a check failed (named); 2 broken: a bad option, git or the base
// ref unreadable, pnpm or Vitest missing, tests that cannot be traced, no usable temp
// folder, or a check that exits 2 itself. A check that did not run is never reported as
// passed. `--list` prints the plan and the picked tests and runs no check.
//
//   node scripts/dev/check-push.mjs [--base <ref>] [--list]

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, parse } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../../skills/_shared/is-main.mjs";
import { REBASELINE } from "./section-hashes.mjs";
import { nodeModulesAbove } from "./smoke-copied-plugin.mjs";
import { localEnv } from "./test-local.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SECTION_HASHES = join(ROOT, "scripts", "dev", "section-hashes.mjs");
const SMOKE = join(ROOT, "scripts", "dev", "smoke-copied-plugin.mjs");
const VITEST = join(ROOT, "node_modules", "vitest", "vitest.mjs");
const BASELINE = "docs/baselines/section-hashes.json";
const CI_SCRIPTS = ["lint", "typecheck", "deps", "knip"];
/** The most reasons printed for one test; the rest are counted. */
const MAX_REASONS = 3;

/** `{ base, list }` from the command line, or `{ error }`. */
export function parseArgs(args) {
	const at = args.indexOf("--base");
	const ref = at >= 0 ? args[at + 1] : "origin/main";
	if (!ref || ref.startsWith("-")) return { error: "--base needs a ref" };
	const rest = at >= 0 ? args.toSpliced(at, 2) : args;
	const unknown = rest.find((arg) => arg !== "--list");
	if (unknown !== undefined)
		return {
			error: `unknown option: ${unknown} (only --base <ref> and --list)`,
		};
	return { base: ref, list: rest.includes("--list") };
}

/** Why a spawnSync-shaped result failed, in one line. */
const whyFailed = (res) =>
	res.error?.message ??
	(String(res.stderr ?? "").trim() || `exit ${res.status}`);

const failedRun = (res) => Boolean(res.error) || res.status !== 0;

const zList = (stdout) => stdout.split("\0").filter(Boolean);

/** `{ path, added, deleted }` per entry of `git diff --name-status --no-renames -z`. */
const parseNameStatus = (stdout) => {
	const tokens = zList(stdout);
	const files = [];
	for (let at = 0; at + 1 < tokens.length; at += 2)
		files.push({
			path: tokens[at + 1],
			added: tokens[at] === "A",
			deleted: tokens[at] === "D",
		});
	return files;
};

/** The change at `cwd` against the merge base of `base` and HEAD: `{ mergeBase, files,
    uncommitted, untracked }` with `files` as `{ path, added, deleted }` and the last two
    as paths (repo-relative, `/`-separated), or `{ broken }`. */
export function changedFiles(exec, cwd, base) {
	const git = (...args) => exec("git", args, { cwd, encoding: "utf-8" });
	const mergeBase = git("merge-base", "--end-of-options", base, "HEAD");
	if (failedRun(mergeBase))
		return {
			broken: `cannot read the merge base of ${base} and HEAD: ${whyFailed(mergeBase)}`,
		};
	const sha = mergeBase.stdout.trim();
	const diff = git("diff", "--name-status", "--no-renames", "-z", sha);
	const uncommitted = git("diff", "--name-only", "--no-renames", "-z", "HEAD");
	const others = git(
		"ls-files",
		"--others",
		"--exclude-standard",
		"--full-name",
		"-z",
	);
	const failed = [diff, uncommitted, others].find(failedRun);
	if (failed)
		return { broken: `git could not list the change: ${whyFailed(failed)}` };
	const untracked = zList(others.stdout);
	const files = parseNameStatus(diff.stdout);
	for (const path of untracked)
		files.push({ path, added: true, deleted: false });
	return {
		mergeBase: sha,
		files,
		uncommitted: zList(uncommitted.stdout),
		untracked,
	};
}

/** The first of `candidates` with no node_modules in it or any folder above it:
    `{ parent }`, or `{ broken }` when there is none. */
export function pickTempParent(candidates, above = nodeModulesAbove) {
	for (const dir of candidates)
		if (existsSync(dir) && !above(dir)) return { parent: dir };
	return {
		broken: `no temp folder without a node_modules above it (tried ${candidates.join(", ")}), so the copied-plugin smoke could not prove anything`,
	};
}

const defaultTempCandidates = () => [tmpdir(), parse(tmpdir()).root];

/** The checks to run, in order, for the picked tests. */
export function planPush(selection) {
	return [
		...CI_SCRIPTS.map((name) => ({ name, kind: "pnpm", show: `pnpm ${name}` })),
		{
			name: "section-hashes",
			kind: "node",
			script: SECTION_HASHES,
			args: ["--check", BASELINE],
			fix: REBASELINE,
			show: `node scripts/dev/section-hashes.mjs --check ${BASELINE}`,
		},
		{
			name: "smoke:copied",
			kind: "smoke",
			show: "node scripts/dev/smoke-copied-plugin.mjs --in <fresh temp folder>",
		},
		{
			name: "tests",
			kind: "tests",
			files: selection.map((pick) => pick.file),
			show: `vitest run --maxWorkers=2 <${selection.length} selected test file(s)>`,
		},
	];
}

/** selectTests, loaded only here: a parser that is not installed is then a broken run
    (exit 2) that says so, not a crash. */
const traceTests = async (changed, cwd) => {
	const { selectTests } = await import("./test-graph.mjs");
	return selectTests(changed, cwd);
};

/** The plan for `options`: the change, the picked tests, what each changed file has
    (`coverage`) and the steps, or `{ broken }`. */
async function buildPlan(options, { cwd, exec, select }) {
	const changes = changedFiles(exec, cwd, options.base);
	if (changes.broken) return changes;
	try {
		const { picks, coverage } = await select(changes.files, cwd);
		return {
			...changes,
			base: options.base,
			selection: picks,
			coverage,
			steps: planPush(picks),
		};
	} catch (error) {
		return {
			broken: `the tests could not be traced: ${error?.message ?? error}`,
		};
	}
}

const uncovered = (plan) =>
	plan.coverage.filter(({ tests, scans }) => tests + scans === 0);

/** How many tests each changed file picked, then the files with none of their own. */
function printCoverage(plan, out) {
	for (const { path, tests, scans } of plan.coverage)
		out(
			`  ${path}: ${tests} test file(s)${scans ? `, ${scans} whole-repository scan(s)` : ""}\n`,
		);
	for (const { path } of uncovered(plan))
		out(`check:push: no test covers ${path}\n`);
	for (const { path, tests, scans } of plan.coverage)
		if (tests === 0 && scans > 0)
			out(`check:push: only whole-repository scans cover ${path}\n`);
}

/** Warns about what a push would not send, or a check would not see. */
function printWarnings({ uncommitted, untracked }, err) {
	if (uncommitted.length + untracked.length > 0)
		err(
			`check:push: warning: ${uncommitted.length} uncommitted and ${untracked.length} untracked file(s): the checks run on the working tree, but a push sends only the commits\n`,
		);
	if (untracked.length > 0)
		err(
			`check:push: warning: smoke:copied copies tracked files only, so it does not see ${untracked.join(", ")}\n`,
		);
}

function printPlan(plan, out) {
	out(
		`check:push: ${plan.files.length} changed file(s) against ${plan.base} (merge base ${plan.mergeBase.slice(0, 7)})\n`,
	);
	plan.steps.forEach((step, at) => {
		out(`  ${at + 1}. ${step.name}: ${step.show}\n`);
	});
	if (plan.selection.length === 0)
		out("check:push: no tests selected for this change\n");
	else out(`check:push: ${plan.selection.length} test file(s) selected:\n`);
	for (const { file, reasons } of plan.selection) {
		for (const reason of reasons.slice(0, MAX_REASONS))
			out(`  ${file}: ${reason}\n`);
		const more = reasons.length - MAX_REASONS;
		if (more > 0) out(`  ${file}: and ${more} more changed file(s)\n`);
	}
	out("check:push: tests per changed file:\n");
	printCoverage(plan, out);
}

/** What stops the checks from starting at all (pnpm or Vitest missing), or null. */
function toolProblem(exec, cwd) {
	const pnpm = exec("pnpm --version", [], {
		cwd,
		encoding: "utf-8",
		shell: true,
	});
	if (failedRun(pnpm))
		return `pnpm cannot run (pnpm --version: ${whyFailed(pnpm)})`;
	if (!existsSync(VITEST))
		return `vitest is missing at ${VITEST} (run pnpm install)`;
	return null;
}

/** A step's outcome from its process result: exits in `brokenCodes` mean the check
    could not do its job, so they are broken, never a plain failure. */
const outcomeOf = (res, brokenCodes = []) => {
	if (res.error) return { status: "broken", detail: res.error.message };
	if (res.signal)
		return { status: "broken", detail: `killed by ${res.signal}` };
	if (res.status === 0) return { status: "passed" };
	if (brokenCodes.includes(res.status))
		return { status: "broken", detail: `exited ${res.status}` };
	return { status: "failed" };
};

function runSmoke(ctx) {
	const pick = pickTempParent(ctx.tempCandidates, ctx.above);
	if (pick.broken) return { status: "broken", detail: pick.broken };
	let into;
	try {
		into = mkdtempSync(join(pick.parent, "odin-check-push-"));
	} catch (error) {
		return {
			status: "broken",
			detail: `cannot make a temp folder: ${error.message}`,
		};
	}
	try {
		const res = ctx.exec(process.execPath, [SMOKE, "--in", into], {
			cwd: ctx.cwd,
			stdio: "inherit",
		});
		return outcomeOf(res, [2]);
	} finally {
		rmSync(into, { recursive: true, force: true });
	}
}

function runTests(step, ctx) {
	if (step.files.length === 0) return { status: "empty" };
	const res = ctx.exec(
		process.execPath,
		[VITEST, "run", "--maxWorkers=2", ...step.files],
		{ cwd: ctx.cwd, stdio: "inherit", env: localEnv(process.env) },
	);
	return outcomeOf(res);
}

const RUNNERS = {
	pnpm: (step, ctx) =>
		outcomeOf(
			ctx.exec(`pnpm ${step.name}`, [], {
				cwd: ctx.cwd,
				stdio: "inherit",
				shell: true,
			}),
		),
	node: (step, ctx) =>
		outcomeOf(
			ctx.exec(process.execPath, [step.script, ...step.args], {
				cwd: ctx.cwd,
				stdio: "inherit",
			}),
			[2],
		),
	smoke: (_step, ctx) => runSmoke(ctx),
	tests: runTests,
};

const seconds = (ms) => `${(ms / 1000).toFixed(1)}s`;

/** The last line of a run whose checks all passed. It vouches for the push only when
    the working tree is what the push sends. */
function verdict(plan, took) {
	const gaps = uncovered(plan).length;
	const note = gaps > 0 ? `; no test covers ${gaps} changed file(s)` : "";
	return plan.uncommitted.length + plan.untracked.length > 0
		? `check:push: the working tree passed in ${took}${note}; the commits were not checked on their own: commit, then run it again\n`
		: `check:push: passed in ${took}${note}\n`;
}

/** Runs the plan's steps in order; the exit code of the first that does not pass, else 0. */
function runSteps(plan, ctx) {
	const started = ctx.now();
	for (const step of plan.steps) {
		const at = ctx.now();
		const result = RUNNERS[step.kind](step, ctx);
		const took = seconds(ctx.now() - at);
		if (result.status === "failed") {
			ctx.err(`check:push: ${step.name} failed (${took})\n`);
			if (step.fix)
				ctx.err(`check:push: to re-baseline on purpose: ${step.fix}\n`);
			return 1;
		}
		if (result.status === "broken") {
			ctx.err(`check:push: broken: ${step.name}: ${result.detail}\n`);
			return 2;
		}
		if (result.status === "empty") {
			ctx.out(`check:push: ${step.name}: no tests selected, none ran\n`);
		} else {
			ctx.out(`check:push: ${step.name}: passed (${took})\n`);
		}
	}
	ctx.out(verdict(plan, seconds(ctx.now() - started)));
	return 0;
}

/** The `check:push` run: returns the exit code, writing through `out`/`err`. `exec` is
    spawnSync-shaped and `select` is selectTests-shaped; tests pass fakes. */
export async function checkPush({
	args,
	cwd = ROOT,
	exec = spawnSync,
	select = traceTests,
	tempCandidates = defaultTempCandidates(),
	above = nodeModulesAbove,
	now = Date.now,
	out = (text) => process.stdout.write(text),
	err = (text) => process.stderr.write(text),
}) {
	const options = parseArgs(args);
	if (options.error) {
		err(`check:push: broken: ${options.error}\n`);
		return 2;
	}
	const plan = await buildPlan(options, { cwd, exec, select });
	if (plan.broken) {
		err(`check:push: broken: ${plan.broken}\n`);
		return 2;
	}
	printPlan(plan, out);
	printWarnings(plan, err);
	if (options.list) return 0;
	const problem = toolProblem(exec, cwd);
	if (problem) {
		err(`check:push: broken: ${problem}\n`);
		return 2;
	}
	return runSteps(plan, {
		cwd,
		exec,
		tempCandidates,
		above,
		now,
		out,
		err,
	});
}

if (isMain(import.meta.url)) {
	process.exitCode = await checkPush({ args: process.argv.slice(2) });
}
