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
//      tests picked for the change, each printed with one line per reason:
//      - a changed test file (a deleted one cannot run);
//      - a test Vitest relates to a changed module (it imports it, directly or not);
//      - for a changed file outside tests/, deleted ones included: a test whose text
//        names its repo-relative path (nested files), or its basename when that is
//        distinctive. A root file (README.md, CLAUDE.md, CHANGELOG.md, package.json)
//        has no folder to tell it apart, and many tests write a fixture file of the same
//        name, so it counts only where a test reads it: `../<name>`, or the quoted name
//        on a line that calls read...(). Generic basenames (GENERIC_BASENAMES) never
//        match on their own: a changed skills/x/SKILL.md picks tests that name that path.
//      No test picked is said plainly and is not a failure.
//
// Exit 0 all passed; 1 a check failed (named); 2 broken: a bad option, git or the base
// ref unreadable, pnpm or Vitest missing, vitest related failing, no usable temp folder,
// or a check that exits 2 itself. A check that did not run is never reported as passed.
// `--list` prints the plan and the picked tests and runs no check.
//
//   node scripts/dev/check-push.mjs [--base <ref>] [--list]

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, parse, posix, relative, resolve } from "node:path";
import { Writable } from "node:stream";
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
const TEST_FILE = /^tests\/(?:.*\/)?[^/]+\.(?:test|spec)\.(?:mjs|ts)$/;
const MODULE = /\.(?:mjs|cjs|js|ts|mts|cts|json)$/;

/** Basenames too common to pick a test by themselves; only their full path counts. */
export const GENERIC_BASENAMES = new Set([
	"SKILL.md",
	"README.md",
	"AGENTS.md",
	"CLAUDE.md",
	"CHANGELOG.md",
	"index.mjs",
	"index.js",
	"index.ts",
	"package.json",
]);

const isTestFile = (path) => TEST_FILE.test(path);
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const toPosix = (path) => path.replaceAll("\\", "/");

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

/** `{ path, deleted }` per entry of `git diff --name-status --no-renames -z`. */
const parseNameStatus = (stdout) => {
	const tokens = stdout.split("\0").filter(Boolean);
	const files = [];
	for (let at = 0; at + 1 < tokens.length; at += 2)
		files.push({ path: tokens[at + 1], deleted: tokens[at] === "D" });
	return files;
};

/** The change at `cwd` against the merge base of `base` and HEAD: `{ mergeBase, files }`
    with `files` as `{ path, deleted }` (repo-relative, `/`-separated), or `{ broken }`. */
export function changedFiles(exec, cwd, base) {
	const git = (...args) => exec("git", args, { cwd, encoding: "utf-8" });
	const mergeBase = git("merge-base", "--end-of-options", base, "HEAD");
	if (failedRun(mergeBase))
		return {
			broken: `cannot read the merge base of ${base} and HEAD: ${whyFailed(mergeBase)}`,
		};
	const sha = mergeBase.stdout.trim();
	const diff = git("diff", "--name-status", "--no-renames", "-z", sha);
	const untracked = git(
		"ls-files",
		"--others",
		"--exclude-standard",
		"--full-name",
		"-z",
	);
	const failed = [diff, untracked].find(failedRun);
	if (failed)
		return { broken: `git could not list the change: ${whyFailed(failed)}` };
	const files = parseNameStatus(diff.stdout);
	for (const path of untracked.stdout.split("\0").filter(Boolean))
		files.push({ path, deleted: false });
	return { mergeBase: sha, files };
}

/** True when `text` names `needle` as a whole name (not inside a longer one). */
const mentions = (text, needle) =>
	new RegExp(`(?<![\\w.-])${literal(needle)}(?!\\.?[\\w-])`).test(text);

/** True when `text` reads the root file `name`: `../<name>`, or the quoted name on a
    line that calls read...(). */
const readsRootFile = (text, name) => {
	const upward = new RegExp(`\\.\\./${literal(name)}(?!\\.?[\\w-])`);
	const quoted = new RegExp(`["'\`]${literal(name)}["'\`]`);
	return text
		.split("\n")
		.some(
			(line) =>
				upward.test(line) || (/\bread\w*\(/i.test(line) && quoted.test(line)),
		);
};

/** The reason a test's `text` names the changed file outside tests/, or null. */
const nameReason = ({ path, deleted }, text) => {
	const gone = deleted ? " (deleted)" : "";
	if (!path.includes("/"))
		return readsRootFile(text, path) ? `reads ${path}${gone}` : null;
	if (mentions(text, path)) return `names ${path}${gone}`;
	const name = posix.basename(path);
	if (!GENERIC_BASENAMES.has(name) && mentions(text, name))
		return `names ${name} (basename of ${path})${gone}`;
	return null;
};

/** `[test, reason]` for each changed test file that still exists. */
const changedTestReasons = (changed) =>
	changed
		.filter((change) => !change.deleted && isTestFile(change.path))
		.map((change) => [change.path, "changed test file"]);

/** `[test, reason]` for each test Vitest relates to a changed module. */
const relatedReasons = (changed, related) =>
	changed.flatMap((change) =>
		(related.get(change.path) ?? []).map((test) => [
			test,
			`imports ${change.path} (vitest related)`,
		]),
	);

/** `[test, reason]` for each test whose text names a changed file outside tests/. */
const namedReasons = (changed, tests) =>
	changed
		.filter((change) => !change.path.startsWith("tests/"))
		.flatMap((change) =>
			[...tests]
				.map(([file, text]) => [file, nameReason(change, text)])
				.filter(([, reason]) => reason),
		);

/** The tests to run for `changed` (`{ path, deleted }`): `{ file, reasons }` sorted by
    file. `tests` maps each test file to its text; `related` maps a changed module to the
    tests Vitest relates to it. */
export function selectTests({ changed, tests, related }) {
	const picks = new Map();
	const candidates = [
		...changedTestReasons(changed),
		...relatedReasons(changed, related),
		...namedReasons(changed, tests),
	];
	for (const [file, reason] of candidates) {
		if (!tests.has(file)) continue;
		const reasons = picks.get(file) ?? [];
		if (!reasons.includes(reason)) reasons.push(reason);
		picks.set(file, reasons);
	}
	return [...picks]
		.map(([file, reasons]) => ({ file, reasons }))
		.sort((a, b) => a.file.localeCompare(b.file));
}

/** The changed files Vitest's module graph can relate tests to. */
const relatedSources = (files) =>
	files
		.filter((f) => !f.deleted && !isTestFile(f.path) && MODULE.test(f.path))
		.map((f) => f.path);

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

/** Every test file under `cwd`/tests, mapped to its text. */
function readTests(cwd) {
	const dir = join(cwd, "tests");
	const tests = new Map();
	if (!existsSync(dir)) return tests;
	for (const entry of readdirSync(dir, { recursive: true })) {
		const path = `tests/${toPosix(String(entry))}`;
		if (isTestFile(path) && !path.includes("/node_modules/"))
			tests.set(path, readFileSync(join(cwd, path), "utf-8"));
	}
	return tests;
}

/** Maps each of `sources` (repo-relative) to the tests Vitest relates to it, through
    Vitest's own module graph. Throws when Vitest cannot start. */
export async function vitestRelated(cwd, sources) {
	const { createVitest } = await import("vitest/node");
	const sink = new Writable({ write: (_chunk, _encoding, done) => done() });
	const vitest = await createVitest(
		"test",
		{ root: cwd, watch: false, run: true, forceRerunTriggers: [] },
		{},
		{ stdout: sink, stderr: sink },
	);
	const related = new Map();
	try {
		for (const source of sources) {
			vitest.config.related = [toPosix(resolve(cwd, source))];
			const specs = await vitest.getRelevantTestSpecifications();
			related.set(
				source,
				specs.map((spec) => toPosix(relative(cwd, spec.moduleId))),
			);
		}
	} finally {
		await vitest.close();
	}
	return related;
}

/** The plan for `options`: the change, the picked tests and the steps, or `{ broken }`. */
async function buildPlan(options, { cwd, exec, related }) {
	const changes = changedFiles(exec, cwd, options.base);
	if (changes.broken) return changes;
	const sources = relatedSources(changes.files);
	let relatedMap = new Map();
	try {
		if (sources.length > 0) relatedMap = await related(cwd, sources);
	} catch (error) {
		return {
			broken: `vitest related could not run: ${error?.message ?? error}`,
		};
	}
	const selection = selectTests({
		changed: changes.files,
		tests: readTests(cwd),
		related: relatedMap,
	});
	return {
		...changes,
		base: options.base,
		selection,
		steps: planPush(selection),
	};
}

function printPlan(plan, out) {
	out(
		`check:push: ${plan.files.length} changed file(s) against ${plan.base} (merge base ${plan.mergeBase.slice(0, 7)})\n`,
	);
	plan.steps.forEach((step, at) => {
		out(`  ${at + 1}. ${step.name}: ${step.show}\n`);
	});
	if (plan.selection.length === 0) {
		out("check:push: no tests selected for this change\n");
		return;
	}
	out(`check:push: ${plan.selection.length} test file(s) selected:\n`);
	for (const { file, reasons } of plan.selection)
		for (const reason of reasons) out(`  ${file}: ${reason}\n`);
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

/** Runs `steps` in order; the exit code of the first that does not pass, else 0. */
function runSteps(steps, ctx) {
	const started = ctx.now();
	let ranTests = true;
	for (const step of steps) {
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
			ranTests = false;
			ctx.out(`check:push: ${step.name}: no tests selected, none ran\n`);
		} else {
			ctx.out(`check:push: ${step.name}: passed (${took})\n`);
		}
	}
	const note = ranTests ? "" : "; no tests were selected";
	ctx.out(`check:push: passed in ${seconds(ctx.now() - started)}${note}\n`);
	return 0;
}

/** The `check:push` run: returns the exit code, writing through `out`/`err`. `exec` is
    spawnSync-shaped and `related` stands in for vitestRelated; tests pass fakes. */
export async function checkPush({
	args,
	cwd = ROOT,
	exec = spawnSync,
	related = vitestRelated,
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
	const plan = await buildPlan(options, { cwd, exec, related });
	if (plan.broken) {
		err(`check:push: broken: ${plan.broken}\n`);
		return 2;
	}
	printPlan(plan, out);
	if (options.list) return 0;
	const problem = toolProblem(exec, cwd);
	if (problem) {
		err(`check:push: broken: ${problem}\n`);
		return 2;
	}
	return runSteps(plan.steps, {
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
