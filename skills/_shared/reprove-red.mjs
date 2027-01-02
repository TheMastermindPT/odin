// reprove-red.mjs — re-proves a slice's red (D23 of the risk-lanes design, S14, FR13).
// Rebuilds the slice commit's parent in a scratch copy, writes the slice's changed test
// and fixture files over it (in a Python run, its changed test tree but its support
// code; see below),
// runs the given command there and reports the outcome. The real index, HEAD, branch and
// working tree are never touched. The scratch copy is a fresh, short folder in the
// system's temporary folder (never under the git dir: Windows' 260-character limit) and
// a git work tree checked out at the base, its objects borrowed from the repository, so a
// test that runs git there sees a repository; the runner never gets the caller's GIT_DIR
// and its kin. The log and the report stay under the git dir (odin issue drafts
// 20261123-151137-84f5c6f8, 20261123-151137-3491b4f7). A caller's folder outside the top
// folder (a junction to it, outside a Python run) is a broken call.
//
// CLI, run only as the entry point:
//   node reprove-red.mjs --commit <rev> [--base <rev>] [--test <path>::<name>]...
//                        [--link <path>]... [--support <path>]... [--env <NAME>=<value>]...
//                        [--timeout <seconds>] [--in <folder>] [--repeat <n>]
//                        [--expect red|green] [--language python|other]
//                        -- <executable> [args...]
// One run has one runner (odin#3): the named tests pick its language (named tests in
// Python and another language are a broken call), else `--language python|other` does
// (broken when the slice changed runner tests but none in it, or when it disagrees with
// the named tests; a slice that changed no runner test runs as without it), else the
// slice's runner tests do, where a mix of Python and another language is a broken call
// naming both ways out. A runner test's language is reprove-language.mjs's
// languageOfPath: Python, `other` for a test file of another language (`.ts`, `.exs`,
// `.test.sh`), or neither (a data file a test name matches, copied as a fixture). The
// other language's runner tests are left out of the copy and `{tests}`, each named in a
// `diagnostic: other runner, not run: <path>` line.
// --in runs the command from that folder (from the repository's top folder: a package in
// a subfolder) instead of the caller's folder; `--link` paths are from the run folder.
// A link is never changed by the run (odin#67, reprove-links.mjs): a call whose scratch
// copy holds other dependency manifests in a linked folder's package than the working
// tree is broken before anything is built, and so is a run that changed a linked folder.
// A `--test` path is from the run folder, or from the top folder when it starts with the
// run folder (as Test Contracts write it); outside a Python run a call that names tests
// gives `{tests}` only the named tests' files (issue draft 20261124-123428-d6faf9de).
// --env sets one variable for the command, `{report}` filled in like an argument (a
// Playwright run names its report file in PLAYWRIGHT_JSON_OUTPUT_FILE); a variable that
// points git at a repository is a broken call. The report at `{report}` is JUnit XML, or a
// JSON report told apart by its first character: Jest's (jest-report.mjs) when it has a
// `testResults` list, else Playwright's (playwright-report.mjs).
// `{junit}`, the placeholder's earlier name, is still accepted.
// --base rebuilds that revision instead of the commit's parent: a red observed at an
// amended-away candidate (S19/D39), or the base of a slice of several commits. The
// applied tests are the diff from the merge base of that revision and the commit to the
// commit: the parent → commit diff for a one-commit slice or an amended-away sibling,
// and every commit's tests for a slice of several.
// prints `reprove-red:`, `base:`, `test:`/`fixture:`, `exit:`, `log:` and last
// `result: red | red (import) | failed-to-load | green | no-tests | broken: <why>`,
// exit 0. Outside a Python run any
// non-zero exit is red. In a Python run (S1-pytest-report: its runner tests are `.py`
// only) the line follows pytest's exit code: exit 5 prints `result: no-tests` after its
// `exit:` line, and exits 2, 3, 4, any unknown code, and exit 1 with no readable report
// print `result: broken: <why>`, with what the log shows of it, never a line of it, and for
// a test that is not there what is wrong with the call (pytest-stop.mjs); a named test that
// report lacks then reads `unavailable`. A broken call (bad arguments, an unknown revision, a timeout, runner
// tests in Python and another language, a temporary folder inside the checkout) prints
// `reprove-red: broken: <detail>` on stderr and exits 2, with nothing on stdout.
//
// A Python run (S2-scratch-copy) copies wider: every changed test-tree file — tests,
// fixtures, `conftest.py` anywhere, and test-tree support outside a `src` folder — is
// written from the commit and printed as `test:` or `fixture:`, each deleted one is
// removed (`removed:`), and a submodule entry is left as the base had it
// (`diagnostic: submodule not copied:`). Re-proving red runs the NEW tests against the
// OLD code, so its support code — a `.py` file there that is neither a test nor a
// `conftest.py` (`tests/pkg/impl.py`, `tests/fixtures/store.py`, a test package's
// `__init__.py`) — is never written or removed: it keeps its base version and prints
// `diagnostic: not overlaid: <path> (not a test file: support code runs at its base
// version)` (#17). A missing module or symbol from an un-overlaid support file is not
// treated as `red (import)` (#11): pass `--support <path>` to overlay it. Test data (any file there that is not `.py`)
// is written. In a Python run `{tests}` expands to the Python runner tests only: the
// changed tests outside a test-data folder, plus any the call names. Its runner gets the
// import guard (import-guard.mjs): a fresh guard folder outside the checkout first on
// PYTHONPATH, the run folder's `src/` second, and PYTHONDONTWRITEBYTECODE=1. Every guarded Python process records the modules it loaded,
// and the run line becomes `result: broken: imported from the checkout: <path>` when one
// came from a checkout folder of the repository, `result: broken: import guard did not
// run` when no record exists, and `result: broken: import record incomplete: pid <n>`
// when the runner's own record or one of no known role is unfinished, whatever pytest's
// exit code (a missing or invalid root claim is broken too). A child process's unfinished
// record (odin#22: os._exit, a kill, a crash) keeps pytest's run line and every bucket,
// with a `diagnostic: child import record incomplete: pid <n>` line before it, and the
// result's `childRecordsIncomplete` set: `odin reprove-red` and a pin then read an
// otherwise acceptable run as uncertain. A guarded process records a
// module when it opens its file for import as well as at exit (S2b-guard-proof), and a
// temporary folder inside the checkout is refused before the guard folder is made.
// In a Python run (S2c-copy-modes) a changed symlink is left as the base had it
// (`diagnostic: symlink not copied:`), a changed test-tree path inside a `src` folder that
// the copy does not take is named (`diagnostic: production test folder not copied:`), a
// folder replaced by a file is written as the file, and `--link` targets are placed by
// real paths. Outside a Python run `{tests}` stays as it was, and the copy writes the
// slice's tests and fixtures but its JS support code (W3a S1, isJsSupportCode: a JS/TS
// code file under a fixture, e2e, testing or mock folder that is neither a test nor under
// `__mocks__/`, such as `tests/fixtures/store.ts` or `e2e/pages/cart.page.ts`), which
// keeps its base version, added, changed or deleted, and is named in the same
// `diagnostic: not overlaid:` line as Python's support code. So is any other JS/TS helper
// under a test tree outside a `src` folder (isJsTestHelper, odin#6: `tests/helpers.ts`).
// --support <path> (odin#6, repeatable, from the run folder like `--test`) writes one
// such support file from the commit instead, printed as `support: <path>` and never in a
// `not overlaid` line (reprove-support.mjs): a path that leaves the repository, that the
// commit did not change, that is a deleted, symlink or submodule entry, or that is not
// the run's support code (isPythonSupportCode in a Python run, isJsTestHelper in any
// other), or that is inside a `src` folder and not named as test support by the slice's own
// approved contract (src-support.mjs), is a broken call. The result's `supportOverlaid`
// lists them, sorted, and `supportNotes` (printed as `diagnostic:` lines) says of each one
// inside `src` that nobody checked who uses it, and which files mention its name.
// A call that names tests (S3 report, issue draft 20261123-174308-8fd52ed1) keeps its
// own log and report, named with a short hash of the named tests; in a Python run its
// `{tests}` is only the named tests' pytest node ids. When the run is red while a named
// test passed or was skipped, a `diagnostic:` line says the red came from the whole run.
// When pytest stops loading in a Python run (exit 2: a test module; exit 4: a conftest;
// issue draft 20261123-231126-941be8d9), each load failure prints a `load-error:`
// line, and the run line is `result: red (import)` when every one is an import of a
// module or a name the slice adds (import-red.mjs); a named test that failed to load then
// reads `failed-import` (every named test, when a conftest stopped the run). Otherwise the
// run line stays `result: broken: exit <n> (...)`.
// Outside a Python run (W3a S1), each file-level load record of a run that exited
// non-zero (a Vitest file that could not load, a Playwright spec in the report's errors)
// prints a `load-error:` line naming its file and why, judged alone by js-import-red.mjs:
// red only when the missing module resolves to a file the slice adds (or a missing
// export to a name the slice adds). A named test in a red file reads `failed-import`, in
// any other file that failed to load `failed-to-load`, and a named test that a file
// which loaded lacks stays `not-found`. The run line is `result: red (import)` when
// every load record is red. A call that names no test and has any load record that is
// not red reads `result: failed-to-load` (odin#1), an import red beside it never saving
// it; only a report that says the run is broken wins over it. Otherwise the run line is
// the exit code's.
//
// Outside a Python run, a test file the report holds no test of (another config holds it,
// odin#134) prints `diagnostic: the runner collected no test in <file>; ...`, which is also
// the reason of its `not-found` tests, and a call that names no test and whose report is
// empty reads `result: no-tests`, whatever the exit code. A Vitest run at the base that names
// no config first asks Vitest which other config of the run folder holds the file
// (reprove-vitest.mjs): one does, and the tests run again with it, on the commit too, with a
// `diagnostic: ran with --config <file>: ...` line; else the line above names what to add.
//
// A named test (any test, in a call that names none) whose app or browser never started is a
// set-up failure, never a red (odin#131): `result: broken: cannot be proved here: ...`. A
// Playwright run whose Electron app file git ignores and the copy lacks is a broken call with
// that reason before anything is launched (electron-launch.mjs); one that does launch says
// first, on stderr, that its windows open.
//
// A red that rests only on tests the slice left unchanged (reprove-unchanged.mjs) keeps its
// run line, with a `diagnostic: unchanged since the base, ...` line naming them, and the
// result's `unchangedRed` lists them: `odin reprove-red` then reads it as uncertain, unless
// the slice's contract names the test.
//
// A named test whose cases disagree is `mixed`, and its `split` says which cases are red and
// whether they can stand for it (reprove-cases.mjs): `odin reprove-red` counts a row the
// slice adds to a table that passed as that test's red. The lines printed here stay as they
// were.
//
// --repeat runs the re-proof n times (1 to 5), each in a fresh scratch copy with its own
// log and report, and combines each named test's buckets: a test red in some runs only
// is `flaky` (reprove-repeat.mjs). One run, or no flag, prints what it printed before.
//
// --expect green re-proves a refactor pin instead (`Expected red: none — refactor pin`):
// the same run, but the named tests must pass at the base. Its named tests run even when
// the slice never changed them (their language picks the run's, as in any call), it prints `expect:
// green` after `base:` and the pin's verdict (reprove-pin.mjs) as a `pin: <verdict>:
// <reason>` line before the run line, and never the red-elsewhere diagnostic. `--expect
// red`, the default, prints exactly what no flag does; a second `--expect`, or any other
// value, is a broken call.
//
// This CLI runs the base only. The other half of a red proof, the same tests passing on
// the slice's commit, is `odin reprove-red`'s (src/green-half.ts), through openReprove.
//
// Importable: exitCodeOf; runReproveRed (a call as data, the one source of the CLI text,
// throwing on a broken call, ReproveUsageError for one the parser rejects) and
// formatReproveRed (that data as the CLI prints it); openReprove (a call read once, for
// its run at the base and its run on the commit); GIT_LOCATION (the variables that point
// git at a repository, which the runner never gets, in any case).

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	closeSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readFileSync,
	rmSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { beforeLaunch } from "./electron-launch.mjs";
import { testFacts } from "./facts/test-facts.mjs";
import {
	checkoutFolders,
	createGuard,
	guardEnv,
	importJudgement,
	within,
} from "./import-guard.mjs";
import { judgeLoadErrors } from "./import-red.mjs";
import { isMain } from "./is-main.mjs";
import { isJestReport, parseJestReport } from "./jest-report.mjs";
import { jsLoadRecords, judgeJsLoads } from "./js-import-red.mjs";
import { loadOdinConfig } from "./odin-config.mjs";
import { TEMP_PREFIX } from "./odin-temp.mjs";
import {
	isJsonReport,
	parsePlaywrightReport,
	stoppedOutsideTargets,
} from "./playwright-report.mjs";
import { withBrowserWorkers } from "./playwright-workers.mjs";
import { pytestStop } from "./pytest-stop.mjs";
import { cwdPath, longPath, realPath } from "./real-path.mjs";
import { repoViews } from "./repo-view.mjs";
import {
	fillReport,
	GIT_LOCATION,
	parseArgs,
	ReproveUsageError,
	refuseSeveral,
} from "./reprove-args.mjs";
import {
	casesOf,
	otherTestOf,
	splitOf,
	strayFailures,
} from "./reprove-cases.mjs";
import {
	bucketOf,
	fileUnshown,
	fromRunRoot,
	isEmptyRun,
	parseJunit,
	reportPaths,
	uncollectedIn,
	unprovable,
} from "./reprove-junit.mjs";
import { otherRunners, runLanguage } from "./reprove-language.mjs";
import {
	changedLinkError,
	linkSnapshot,
	unsafeLinkError,
} from "./reprove-links.mjs";
import { pinVerdict } from "./reprove-pin.mjs";
import { codeRunLine, loadReasons } from "./reprove-pytest.mjs";
import { noRuns, repeated, repeatLines } from "./reprove-repeat.mjs";
import { supportOverlay, topPathOf } from "./reprove-support.mjs";
import {
	treePath,
	unchangedLine,
	unchangedReds,
} from "./reprove-unchanged.mjs";
import { secondCommand, withConfig } from "./reprove-vitest.mjs";
import { once } from "./slice-order.mjs";
import {
	isFixture,
	isJsSupportCode,
	isJsTestHelper,
	isManifest,
	isPythonSupportCode,
	isPythonTest,
	isPythonTestSupport,
	isTest,
	isTestData,
	isTestTree,
} from "./source-vocab.mjs";
import { spawnToolSync } from "./spawn-tool.mjs";

// The call parser lives in reprove-args.mjs; its error and git list stay importable here.
export { GIT_LOCATION, ReproveUsageError };

/** git's stdout as text, run in `cwd` with `env` (default: the caller's); a failure
    throws one line naming git. */
const gitIn = (cwd, args, { env = process.env } = {}) => {
	try {
		return execFileSync("git", args, {
			cwd,
			encoding: "utf-8",
			env,
			stdio: ["ignore", "pipe", "pipe"],
			maxBuffer: 64 * 1024 * 1024,
		});
	} catch (error) {
		const why = String(error.stderr ?? error.message)
			.trim()
			.split("\n")[0];
		throw new Error(`git ${args[0]} failed: ${why}`);
	}
};

/** The full SHA of the commit `rev` names; an unknown revision is broken. */
const resolveRevision = (cwd, rev) => {
	let sha;
	try {
		sha = gitIn(cwd, [
			"rev-parse",
			"--verify",
			"--quiet",
			"--end-of-options",
			`${rev}^{commit}`,
		]).trim();
	} catch {
		sha = "";
	}
	if (!sha) throw new Error(`unknown revision: ${rev}`);
	return sha;
};

/** The full SHA of `rev` and its only parent; any other parent count is broken. */
const resolveCommit = (cwd, rev) => {
	const commit = resolveRevision(cwd, rev);
	const parents = gitIn(cwd, ["rev-list", "--parents", "-n", "1", commit])
		.trim()
		.split(" ")
		.slice(1);
	if (parents.length === 0) throw new Error(`${commit} has no parent`);
	if (parents.length > 1)
		throw new Error(`${commit} has ${parents.length} parents`);
	return { commit, parent: parents[0] };
};

/** The changes of `parent` → commit, one `{ status, path, submodule }` each; a
    submodule entry has mode 160000 on either side. */
const changesOf = (top, parent, commit) => {
	const fields = gitIn(top, [
		"diff-tree",
		"-r",
		"-z",
		"--no-commit-id",
		"--no-renames",
		parent,
		commit,
	])
		.split("\0")
		.filter(Boolean);
	const changes = [];
	for (let i = 0; i < fields.length; i += 2) {
		// `:<old mode> <new mode> <old sha> <new sha> <status>`, then the path.
		const [oldMode, newMode, , , status] = fields[i].slice(1).split(" ");
		const either = (mode) => oldMode === mode || newMode === mode;
		changes.push({
			status,
			path: fields[i + 1],
			submodule: either("160000"),
			symlink: either("120000"),
		});
	}
	return changes;
};

/** Changed paths that a re-run applies: tests and fixtures. */
const slicePaths = (changes) => {
	const tests = [];
	const fixtures = [];
	const manifests = [];
	for (const { status, path } of changes) {
		if (isManifest(path)) manifests.push(path);
		if (status === "D") continue;
		if (isTest(path)) tests.push(path);
		else if (isFixture(path)) fixtures.push(path);
	}
	return {
		tests: tests.sort(),
		fixtures: fixtures.sort(),
		manifests: manifests.sort(),
	};
};

/** A Python run's copy (FR8, D16, D17, D28): every changed test-tree path but its support
    code, written from the commit or removed when deleted; a submodule entry or a symlink
    is neither, only named. Support code (isPythonSupportCode: a `.py` file that is
    neither a test nor a `conftest.py`), changed or deleted, keeps its base version and
    is named (`support`), since a re-proof runs the new tests against the base's code
    (#17). A test-tree path inside a `src` folder that the copy does not take is named
    too (B27). */
const pythonCopy = (changes) => {
	const inSet = ({ path }) => isFixture(path) || isPythonTestSupport(path);
	const set = changes.filter((c) => inSet(c) && !isPythonSupportCode(c.path));
	const sorted = (list) => list.map(({ path }) => path).sort();
	const plain = set.filter((c) => !c.submodule && !c.symlink);
	return {
		written: sorted(plain.filter((c) => c.status !== "D")),
		removed: sorted(plain.filter((c) => c.status === "D")),
		submodules: sorted(set.filter((c) => c.submodule)),
		symlinks: sorted(set.filter((c) => c.symlink && !c.submodule)),
		support: sorted(changes.filter((c) => isPythonSupportCode(c.path))),
		production: sorted(changes.filter((c) => !inSet(c) && isTestTree(c.path))),
	};
};

/** The slice's runner tests: its changed tests that are not test data (D7), plus a
    changed test in a test-data folder that the call names (`namedPaths`, from the top
    folder), since the caller says it runs: a project's `tests/fixtures/` package can
    hold real tests (#17). */
const runnerTestsOf = (tests, namedPaths) =>
	tests.filter((path) => !isTestData(path) || namedPaths.has(path));

/** The named tests' paths from the top folder, by fromRunFolder's rule: a path that
    starts with the run folder is from the top folder already, any other is from the run
    folder. Real paths, so a caller in a junction to the top folder places them too. */
const namedTopPaths = (named, top, cwd) => {
	const prefix = relative(realPath(top), realPath(cwd)).replace(/\\/g, "/");
	return new Set(named.map(({ path }) => topPathOf(prefix, path)));
};

const NOT_OVERLAID = "(not a test file: support code runs at its base version)";

/** The `diagnostic:` line of support code left at its base version. */
const notOverlaid = (path) =>
	`diagnostic: not overlaid: ${path} ${NOT_OVERLAID}`;

/** The header lines of a run's support code: a `support:` line per file the call
    overlays (`overlay`, its `--support` paths), then a `not overlaid` line per other
    changed one (`changed`) left at its base version (odin#6). */
const supportLines = (changed, overlay) => [
	...overlay.map((path) => `support: ${path}`),
	...changed.filter((path) => !overlay.includes(path)).map(notOverlaid),
];

/** A run's copy outside a Python run: its tests and fixtures, but its JS test helpers
    (isJsTestHelper: JS support code, W3a S1, or a helper such as `tests/helpers.ts`,
    odin#6), which keep their base version whether the slice adds, changes or deletes
    them, each named, but the ones the call overlays (`overlay`, written from the commit). */
const jsCopyPlan = (
	changes,
	{ tests, fixtures },
	{ dependencies, overlay },
) => {
	const overlaid = fixtures.filter((path) => !isJsSupportCode(path));
	const support = changes
		.filter(({ path }) => isJsTestHelper(path))
		.map(({ path }) => path)
		.sort();
	return {
		tests,
		paths: [...tests, ...overlaid, ...overlay],
		removed: [],
		support: overlay,
		notOverlaid: support.filter((path) => !overlay.includes(path)),
		lines: [
			...tests.map((path) => `test: ${path}`),
			...overlaid.map((path) => `fixture: ${path}`),
			...supportLines(support, overlay),
			...dependencies,
		],
	};
};

/** What the scratch copy takes, what `{tests}` expands to and what the header lists:
    the tests and fixtures but JS support code outside a Python run (D13, jsCopyPlan); in
    one, the wider Python copy
    and only the Python runner tests (`runners`, runnerTestsOf) in `{tests}` (D14). Each
    path is listed once. `overlay` (the call's checked `--support` paths) is written from
    the commit in either (odin#6). */
const copyPlan = (
	changes,
	{ tests, fixtures, manifests, runners },
	{ python, overlay },
) => {
	const dependencies = manifests.map(
		(path) => `diagnostic: dependencies changed: ${path}`,
	);
	if (!python)
		return jsCopyPlan(changes, { tests, fixtures }, { dependencies, overlay });
	const pythonRunners = runners.filter(isPythonTest);
	const { written, removed, submodules, symlinks, support, production } =
		pythonCopy(changes);
	const named = (what, list) =>
		list.map((path) => `diagnostic: ${what} not copied: ${path}`);
	return {
		tests: pythonRunners,
		paths: [...written, ...overlay],
		removed,
		support: overlay,
		notOverlaid: support.filter((path) => !overlay.includes(path)),
		lines: [
			...pythonRunners.map((path) => `test: ${path}`),
			...written
				.filter((path) => !pythonRunners.includes(path))
				.map((path) => `fixture: ${path}`),
			...removed.map((path) => `removed: ${path}`),
			...supportLines(support, overlay),
			...named("submodule", submodules),
			...named("symlink", symlinks),
			...named("production test folder", production),
			...dependencies,
		],
	};
};

/** The copy plan of a run in `language`: the slice's runner tests of the other language
    are left out of the copy and `{tests}`, each named in a `diagnostic: other runner, not
    run:` line (odin#3). `overlay` is the call's checked `--support` paths. */
const languagePlan = (changes, sliced, { runners, language, overlay }) => {
	const dropped = new Set(otherRunners(runners, language));
	const kept = (path) => !dropped.has(path);
	const plan = copyPlan(
		changes.filter(({ path }) => kept(path)),
		{
			...sliced,
			tests: sliced.tests.filter(kept),
			runners: runners.filter(kept),
		},
		{ python: language === "python", overlay },
	);
	const notRun = [...dropped].map(
		(path) => `diagnostic: other runner, not run: ${path}`,
	);
	return { ...plan, lines: [...plan.lines, ...notRun] };
};

/** How many processes git writes a copy's files with. The copy is the largest cost of a
    short proof after the test itself; git uses one process below 100 files, and a git
    older than 2.32 always. */
const CHECKOUT_WORKERS = 4;

/** Makes the empty folder `scratch` a git repository checked out at `parent`: its own
    `.git` (no hooks; the repository's objects borrowed, nothing copied), HEAD detached at
    `parent` and an index matching the files, so a test that runs git there (`git
    check-ignore`) sees a work tree like the real one. The files are written with the
    repository's own settings, long paths allowed. The scratch repository allows long
    paths too: it reads the borrowed objects at the repository's own (perhaps deep)
    path, so under a deep top folder an object passes Windows' 260 characters. */
const checkoutBase = (top, scratch, parent) => {
	const objects = resolve(
		top,
		gitIn(top, ["rev-parse", "--git-path", "objects"]).trim(),
	);
	// Never the caller's GIT_DIR: init and update-ref would act on the real repository.
	const own = { env: runnerEnv(process.env) };
	gitIn(scratch, ["init", "--quiet", "--template="], own);
	gitIn(scratch, ["config", "core.longpaths", "true"], own);
	writeFileSync(
		join(scratch, ".git", "objects", "info", "alternates"),
		`${objects.replace(/\\/g, "/")}\n`,
	);
	gitIn(scratch, ["update-ref", "--no-deref", "HEAD", parent], own);
	const env = {
		...process.env,
		GIT_INDEX_FILE: join(scratch, ".git", "index"),
	};
	gitIn(top, ["read-tree", parent], { env });
	gitIn(
		top,
		[
			"-c",
			"core.longpaths=true",
			"-c",
			`checkout.workers=${CHECKOUT_WORKERS}`,
			`--work-tree=${scratch}`,
			"checkout-index",
			"-a",
			"-f",
		],
		{ env },
	);
};

/** True when `rel` is a symlink entry (mode 120000) in `parent`'s tree. Checked only
    when `scratch` holds a regular file at a parent component, catching Windows
    `core.symlinks=false` checkouts with zero overhead on normal directories. */
const isBaseSymlink = (top, parent, rel) =>
	gitIn(top, ["ls-tree", "-z", parent, "--", rel]).startsWith("120000 ");

/** Refuses to overlay `path` through any existing parent folder component in `scratch`
    that is a symlink in `parent` (a symlink on disk or a mode-120000 file checkout under
    Windows `core.symlinks=false`). */
const refuseSymlinkParents = (top, parent, scratch, path) => {
	const parts = path.split("/");
	for (let i = 0; i < parts.length - 1; i++) {
		const prefix = parts.slice(0, i + 1);
		const stat = lstatSafe(join(scratch, ...prefix));
		if (stat === undefined) break;
		const rel = prefix.join("/");
		if (
			stat.isSymbolicLink() ||
			(stat.isFile() && isBaseSymlink(top, parent, rel))
		) {
			throw new Error(
				`cannot overlay ${path}: parent folder ${rel} is a symlink in base`,
			);
		}
	}
};

/** Checks the parent's tree out into the empty folder `scratch` (checkoutBase), removes
    the slice's deleted paths, then writes the slice's files over it from the commit. */
const buildScratch = (top, scratch, { parent, commit, paths, removed }) => {
	checkoutBase(top, scratch, parent);
	for (const path of removed) {
		rmSync(join(scratch, path), { recursive: true, force: true });
	}
	for (const path of paths) {
		refuseSymlinkParents(top, parent, scratch, path);
		const bytes = execFileSync(
			"git",
			["cat-file", "blob", `${commit}:${path}`],
			{
				cwd: top,
				stdio: ["ignore", "pipe", "pipe"],
				maxBuffer: 64 * 1024 * 1024,
			},
		);
		const at = join(scratch, path);
		mkdirSync(dirname(at), { recursive: true });
		// A folder replaced by a file in a Python run (B29); only removals empty it.
		if (removed.length > 0 && lstatSafe(at)?.isDirectory()) {
			rmSync(at, { recursive: true, force: true });
		}
		if (isLink(at)) unlinkSync(at);
		writeFileSync(at, bytes);
	}
};

/** The folders a link must stay out of: `.git` at the top, the git dir, the common git dir. */
const gitFolders = (top) => [
	join(top, ".git"),
	...["--absolute-git-dir", "--git-common-dir"].map((flag) =>
		resolve(top, gitIn(top, ["rev-parse", flag]).trim()),
	),
];

/** One link, checked alone: its target exists, lies inside the repository (not the
    repository folder itself), stays out of the git folders, and holds no tracked file. */
const checkLink = (link, { cwd, top, gitDirs }) => {
	const target = resolve(cwd, link);
	if (!existsSync(target)) throw new Error(`link target missing: ${link}`);
	const inside = relative(top, target);
	if (!inside || !within(top, target)) {
		throw new Error(`link target outside the repository: ${link}`);
	}
	if (gitDirs.some((dir) => within(dir, target))) {
		throw new Error(`link target inside the git folder: ${link}`);
	}
	const tracked = gitIn(top, [
		"ls-files",
		"-z",
		"--",
		inside.replace(/\\/g, "/"),
	]);
	if (tracked) throw new Error(`link target holds tracked files: ${link}`);
	return { link, target, inside };
};

/** Two links where one target is or holds the other would let one link's placement
    reach through the other into the checkout, so they are broken. */
const refuseOverlaps = (links) => {
	links.forEach((a, i) => {
		for (const b of links.slice(i + 1)) {
			if (within(a.target, b.target) || within(b.target, a.target)) {
				throw new Error(`link targets overlap: ${a.link}, ${b.link}`);
			}
		}
	});
};

/** A link whose folder covers an overlaid test, fixture or `--support` path would
    replace what buildScratch wrote when placeLinks runs, so it is broken. Case is folded
    on Windows and macOS so mixed-case link arguments cannot bypass the check on
    case-insensitive filesystems. */
const refuseLinkShadowing = (links, paths) => {
	const fold =
		process.platform === "win32" || process.platform === "darwin"
			? (s) => s.toLowerCase()
			: (s) => s;
	for (const { link, inside } of links) {
		const dir = fold(inside.replace(/\\/g, "/").replace(/\/+$/, ""));
		for (const at of paths) {
			const folded = fold(at);
			if (folded === dir || folded.startsWith(`${dir}/`)) {
				throw new Error(`link target overlaps overlaid path ${at}: ${link}`);
			}
		}
	}
};

/** The links to place, checked before anything is removed or created, so a link never
    maps outside the scratch copy, reaches the checkout, or hides predecessor code. */
const checkLinks = (linkArgs, { cwd, top }) => {
	const gitDirs = gitFolders(top);
	const links = linkArgs.map((link) => checkLink(link, { cwd, top, gitDirs }));
	refuseOverlaps(links);
	return links;
};

/** Directory links from `scratch` to the checkout's folders (Windows: junctions). */
const placeLinks = (links, scratch) => {
	for (const { target, inside } of links) {
		const at = join(scratch, inside);
		rmSync(at, { recursive: true, force: true });
		mkdirSync(dirname(at), { recursive: true });
		symlinkSync(target, at, "junction");
	}
};

/** Removes the scratch copy: links first, so a removal never reaches a link target. */
const removeScratch = (scratch, links) => {
	for (const { inside } of links) {
		const at = join(scratch, inside);
		if (isLink(at)) unlinkSync(at);
	}
	rmSync(scratch, { recursive: true, force: true });
};

/** The lstat of `path`, or undefined when it does not exist. */
const lstatSafe = (path) => {
	try {
		return lstatSync(path);
	} catch {
		return undefined;
	}
};

const isLink = (path) => lstatSafe(path)?.isSymbolicLink() ?? false;

/** The note on a timed-out runner whose process tree could not be stopped (its
    children may still write), else "". */
const strayTree = (killTree) =>
	killTree && !killTree.ok
		? `; its child processes may still be running: ${killTree.detail}`
		: "";

/** The exit code of a `spawnSync` result. A command that cannot start or outlives
    `timeout` seconds is broken. */
export const exitCodeOf = (result, command, timeout) => {
	if (result.error?.code === "ETIMEDOUT")
		throw new Error(
			`timed out after ${timeout}s (the machine may be busy: re-run, or raise --timeout)${strayTree(result.killTree)}`,
		);
	if (result.error)
		throw new Error(
			`cannot start: ${command[0]} (${result.error.code ?? result.error.message})`,
		);
	// A runner killed by a signal has no exit code (POSIX; Windows reports a code).
	if (result.status === null) {
		throw new Error(`runner ended without an exit code (${result.signal})`);
	}
	return result.status;
};

/** `env` without the GIT_LOCATION variables (any case). */
const runnerEnv = (env) =>
	Object.fromEntries(
		Object.entries(env).filter(([key]) => !GIT_LOCATION.has(key.toUpperCase())),
	);

/** Runs the command (`args`) without a shell in `runDir` with `env`, its output in
    `log`; returns the exit code (see exitCodeOf). */
const runCommand = ({ args, log, timeout }, runDir, env) => {
	const fd = openSync(log, "w");
	try {
		const result = spawnToolSync(args[0], args.slice(1), {
			cwd: runDir,
			env,
			stdio: ["ignore", fd, fd],
			timeout: timeout * 1000,
			windowsHide: true,
		});
		return exitCodeOf(result, args, timeout);
	} finally {
		closeSync(fd);
	}
};

// The JUnit report and its per-test buckets live in reprove-junit.mjs.

/** The named test files of `run` (paths from its run folder), each read at the commit
    whose tests ran (the scratch copy is gone by now): `{ targets, sourceOf }`. */
const namedSources = ({ named, cwd, commit, scratch, runDir }) => {
	const prefix = relative(scratch, runDir).replace(/\\/g, "/");
	return {
		targets: [...new Set(named.map(({ path }) => path))],
		sourceOf: (target) => {
			try {
				return gitIn(cwd, ["show", `${commit}:${posixJoin(prefix, target)}`]);
			} catch {
				return "";
			}
		},
	};
};

const posixJoin = (prefix, path) => (prefix ? `${prefix}/${path}` : path);

/** The report at `reportFile`, read once: `{ records }` (a Jest JSON report may also give
    `broken`, see jest-report.mjs; a Playwright JSON report also gives
    `stopped` and `broken`, see playwright-report.mjs, its paths read from `runDir` inside
    the scratch copy `scratch`, a native-ESM missing export placed by the named test files
    `sources` reads), or `{ line }` naming why it cannot be read (`report: missing`,
    `report: broken: <why>`). */
const readReport = (reportFile, runDir, scratch, sources) => {
	if (!existsSync(reportFile)) return { line: "report: missing" };
	try {
		const text = readFileSync(reportFile, "utf-8");
		if (!isJsonReport(text)) return { records: parseJunit(text) };
		return isJestReport(text)
			? parseJestReport(text, runDir)
			: parsePlaywrightReport(text, runDir, scratch, sources);
	} catch (error) {
		return {
			line: `report: broken: ${String(error?.message ?? error).split("\n")[0]}`,
		};
	}
};

/** The bucket shown for a found one: under a `broken` run line, a Python import red
    (`importRed`: pytest stopped collecting) or in a run that stopped before any test
    (`stopped`), a named test the report lacks is `unavailable`, not `not-found`; a test
    that failed to load is `failed-import` under a Python import red (every load failure
    is the slice's) or when its own file's load is red (`redLoad`, W3a S1). A JS import
    red never makes a test `unavailable`: the runner kept running the other files, so a
    test missing from a file that loaded is `not-found`. */
const shownBucket = (found, { broken, importRed, stopped, redLoad }) => {
	const red = Boolean(importRed) || redLoad;
	if (found === "failed-to-load") return red ? "failed-import" : found;
	const unknown = broken || importRed || stopped;
	return unknown && found === "not-found" ? "unavailable" : found;
};

/** True when the named test's file is one whose load the JS rule judged red. */
const inRedFile = (redFiles, { path, topPath }) =>
	redFiles !== undefined && (redFiles.has(path) || redFiles.has(topPath));

/** The report's state (`report`: its path, `missing` or `broken: <why>`) and one
    `{ id, bucket, reason? }` per named test. A missing or unparsable report makes every
    named test `unavailable`, never a pass, except under an import red from a conftest,
    which every named test fails to load (`failed-import`, the import error its reason). */
const namedResults = (
	reportFile,
	report,
	named,
	{ broken, importRed, redFiles, uncollected },
) => {
	if (!report.records) {
		const conftest = importRed?.conftest;
		return {
			report: report.line.slice("report: ".length),
			tests: named.map(({ id }) =>
				conftest
					? { id, bucket: "failed-import", reason: conftest }
					: { id, bucket: "unavailable" },
			),
		};
	}
	const { records, stopped } = report;
	return {
		report: reportFile,
		tests: named.map((test) => {
			const { bucket: found, reason: own } = bucketOf(records, test);
			const bucket = shownBucket(found, {
				broken,
				importRed,
				stopped,
				redLoad: inRedFile(redFiles, test),
			});
			const reason = bucket === "not-found" ? uncollected.get(test.path) : own;
			return reason === undefined
				? { id: test.id, bucket }
				: { id: test.id, bucket, reason };
		}),
	};
};

/** One `test-result:` line (plus `reason:`) per named test. */
const testLines = (tests) =>
	tests.flatMap(({ id, bucket, reason }) => [
		`test-result: ${bucket} ${id}`,
		...(reason === undefined ? [] : [`reason: ${id}: ${reason}`]),
	]);

const lines = (list) => list.map((line) => `${line}\n`).join("");

/** The paths at the base and at the slice commit (from the top folder, also from a
    `--in` run folder), the paths the slice changes (from the top folder whatever
    `diff.relative` says), and a reader of a file's text that reads each file once. */
const treesOf = (cwd, base, commit) => {
	const texts = new Map();
	const filesAt = (rev) =>
		gitIn(cwd, ["ls-tree", "-r", "-z", "--full-tree", "--name-only", rev])
			.split("\0")
			.filter(Boolean);
	return {
		base,
		commit,
		baseFiles: filesAt(base),
		commitFiles: filesAt(commit),
		changedFiles: gitIn(cwd, [
			"diff",
			"-z",
			"--no-relative",
			"--name-only",
			base,
			commit,
		])
			.split("\0")
			.filter(Boolean),
		textAt: (rev, path) => {
			const key = `${rev}:${path}`;
			if (!texts.has(key)) texts.set(key, gitIn(cwd, ["show", key]));
			return texts.get(key);
		},
	};
};

/** The judged load failures of a Python run that pytest stopped while loading, when the
    guard found nothing (import-red.mjs, issue draft 20261123-231126-941be8d9):
    `{ red, lines, conftest? }`, or undefined. */
const importRedOf = ({
	python,
	verdict,
	code,
	report,
	log,
	cwd,
	base,
	commit,
	notOverlaid,
}) => {
	if (!python || verdict !== undefined) return undefined;
	const load = loadReasons(code, report, log);
	if (!load) return undefined;
	const judged = judgeLoadErrors(load.reasons, {
		...treesOf(cwd, base, commit),
		notOverlaid,
	});
	return { ...judged, conftest: load.conftest };
};

/** The judged load records of a run that is not Python's and exited non-zero
    (js-import-red.mjs, W3a S1), or undefined when it has none. */
const jsLoadsOf = (
	{ code, cwd, base, commit, scratch, runDir, selected, notOverlaid },
	report,
) => {
	const loads =
		code === 0 ? [] : jsLoadRecords(report.records ?? [], new Set(selected));
	if (loads.length === 0) return undefined;
	return judgeJsLoads(loads, {
		trees: treesOf(cwd, base, commit),
		scratch,
		runPrefix: relative(scratch, runDir).replace(/\\/g, "/"),
		notOverlaid,
	});
};

/** A run's judged load failures: `{ red, lines }`, plus `importRed` (a Python import
    red, importRedOf) in a Python run, or in any other `redFiles` (the files whose load is
    red) and `notRed` (some load is not the slice's import red, odin#1). */
const judgedLoads = (run, report) => {
	if (!run.python) {
		const js = jsLoadsOf(run, report);
		return {
			red: js?.red ?? false,
			notRed: js !== undefined && !js.red,
			lines: js?.lines ?? [],
			redFiles: js?.redFiles,
		};
	}
	const loaded = importRedOf({ ...run, report });
	const importRed = loaded?.red ? loaded : undefined;
	return {
		red: importRed !== undefined,
		lines: loaded?.lines ?? [],
		importRed,
	};
};

const BROKEN_RUN = "result: broken: ";

/** Why the report says the run is broken: its own reason (a Playwright run that ran no
    test), or a Playwright run that named tests but stopped on another file's load error;
    undefined when it does not. */
const reportBroken = (report, named) => {
	if (report.broken) return report.broken;
	if (named.length === 0) return undefined;
	const targets = new Set(
		named.flatMap(({ path, topPath }) => [path, topPath ?? path]),
	);
	return stoppedOutsideTargets(report, targets);
};

/** The run line when the guard gave none: a report that says the run is broken
    (reportBroken), a test whose app never started (unprovable), a whole run (no named
    test) with a load that is not the slice's import red (`failed-to-load`, odin#1: only
    outside a Python run, an import red beside it never saving it), an import red
    (`loads.red`, Python's or JS's), one whose report holds no test (isEmptyRun), else the
    exit code's. */
const reportRunLine = (run, report, loads) => {
	const broken =
		reportBroken(report, run.named) ?? unprovable(report, run.named);
	if (broken) return `${BROKEN_RUN}${broken}`;
	if (loads.notRed && run.named.length === 0) return "result: failed-to-load";
	if (loads.red) return "result: red (import)";
	if (isEmptyRun(run, report)) return "result: no-tests";
	const trees = () => treesOf(run.cwd, run.base, run.commit);
	const stop = () => pytestStop(run, loads.lines, trees);
	return codeRunLine(run.code, { ...run, report, stop });
};

/** A run line as `{ outcome }` (`red`, `red (import)`, `failed-to-load`, `green`,
    `no-tests`), or `{ outcome: "broken", broken: <why> }`. */
const outcomeOfLine = (runLine) =>
	runLine.startsWith(BROKEN_RUN)
		? { outcome: "broken", broken: runLine.slice(BROKEN_RUN.length) }
		: { outcome: runLine.slice("result: ".length) };

/** A result's run line, the inverse of outcomeOfLine. */
const runLineOf = ({ outcome, broken }) =>
	outcome === "broken" ? `${BROKEN_RUN}${broken}` : `result: ${outcome}`;

/** The report of `run` (readReport), its records, when it is not Python's, each with its
    file named from the run folder (fromRunRoot). A file of the run folder is one git holds
    there at the base or on the commit. */
const placedReport = (run) => {
	const { reportFile, runDir, scratch, selected, cwd, base, commit } = run;
	const read = readReport(reportFile, runDir, scratch, namedSources(run));
	if (run.python || read.records === undefined) return read;
	const records = fromRunRoot(read.records, selected, (path) =>
		[base, commit].some(
			(rev) => gitIn(cwd, ["ls-tree", "--name-only", rev, "--", path]) !== "",
		),
	);
	return { ...read, records };
};

/** What follows `log:`: the report and the named tests' results (none when no test is
    named), the load failures, a whole-run diagnostic, the guard's child diagnostics and
    the run's outcome. The guard's line wins over pytest's in a Python run
    (S2-scratch-copy); an import red wins over pytest's exit 2 or 4. An unfinished child
    record never changes the run line or a bucket (odin#22): it sets
    `childRecordsIncomplete`, which the verdicts read (reprove-pin.mjs, src/reprove-red.ts).
    Returns `{ outcome, report }`: the report read too, for the commit side (greenRun). */
const runOutcome = (run) => {
	const report = placedReport(run);
	return {
		outcome: judgedOutcome(run, report, judgedLoads(run, report)),
		report,
	};
};

/** The run's outcome from its report and judged loads (see runOutcome). */
const judgedOutcome = (run, report, loads) => {
	const runLine = run.verdict ?? reportRunLine(run, report, loads);
	const broken = runLine.startsWith(BROKEN_RUN);
	const uncollected = uncollectedIn(run, report);
	const read =
		run.named.length > 0
			? namedResults(run.reportFile, report, run.named, {
					broken,
					uncollected,
					...loads,
				})
			: { report: undefined, tests: [] };
	const results = { ...read, tests: withSplits(run, report, read.tests) };
	const children = run.diagnostics ?? [];
	const outcome = outcomeOfLine(runLine);
	const old = oldReds(run, report, { ...outcome, results: results.tests });
	return {
		...results,
		loadErrors: loads.lines,
		// A pin is never re-proved red: its own `pin:` line says where a red came from.
		diagnostics: [
			...(run.expect === "green" ? [] : redElsewhere(results.tests, runLine)),
			...[...uncollected.values()].map((why) => `diagnostic: ${why}`),
			...unchangedLine(old),
			...children,
		],
		childRecordsIncomplete: children.length > 0,
		unchangedRed: old,
		...outcome,
	};
};

/** The run folder from the scratch copy's top, `/` between its folders. */
const runPrefix = ({ scratch, runDir }) =>
	relative(scratch, runDir).replace(/\\/g, "/");

/** The named tests' results, each `mixed` one with its `split` (reprove-cases.mjs splitOf);
    none for a pin or the run on the commit, where every case has to pass. */
const withSplits = (run, { records }, results) => {
	if (run.expect === "green") return results;
	return results.map((result, at) => {
		if (result.bucket !== "mixed") return result;
		const test = run.named[at];
		const view = run.sliceView();
		const { path, topPath = path, name } = test;
		const where = treePath(view, runPrefix(run), path) ?? topPath;
		const other = otherTestOf(view, where, name);
		return { ...result, split: splitOf(casesOf(records, test), other) };
	});
};

/** The tests this run's red rests on that the slice left unchanged (reprove-unchanged.mjs);
    none for a pin, which may be one, or a broken run. */
const oldReds = (run, { records }, { outcome, results }) =>
	run.expect === "green" || outcome === "broken"
		? []
		: unchangedReds({
				outcome,
				view: run.sliceView,
				prefix: runPrefix(run),
				named: run.named,
				results,
				records,
				python: run.python,
			});

/** The top folder and the caller's folder that the run folder and `{tests}` are placed
    by: real paths in a Python run, so a caller in a junction to the top folder runs inside
    the copy with matching `{tests}`; as given otherwise, as before S2. */
const placesOf = (top, cwd, python) =>
	python ? { top: realPath(top), cwd: realPath(cwd) } : { top, cwd };

/** Builds the scratch copy in a fresh folder of the system's temporary folder (short,
    outside the git dir), places the links and runs the command in the caller's folder of
    it (`place`, see placesOf); returns `{ code, args, verdict, diagnostics }`, `args` the
    command as it ran. A Python run gets a fresh guard folder and the guarded environment (D11, D18), and a
    temporary folder inside a checkout folder is broken before anything is made (D23); its
    records are judged before cleanup (`verdict`: the guard's run line, or undefined;
    `diagnostics`: its unfinished child records, see importJudgement). The
    scratch copy and the guard folder are removed whatever happens, the guard folder even
    when the scratch removal throws. */
const rerun = ({ top, place, build, links, python, selected, run }) => {
	const checkouts = python ? checkoutFolders(top) : [];
	const keep = links.map(({ target }) => target);
	const guard = python ? createGuard(checkouts, keep) : undefined;
	let scratch;
	try {
		scratch = realPath(mkdtempSync(join(tmpdir(), TEMP_PREFIX.reproveRed)));
		buildScratch(top, scratch, build);
		placeLinks(links, scratch);
		const runDir = join(scratch, relative(place.top, place.cwd));
		const callerEnv = { ...process.env, ...run.env };
		const env = runnerEnv(
			guard
				? guardEnv(
						guard,
						{ runDir, hasSrc: existsSync(join(runDir, "src")) },
						callerEnv,
					)
				: callerEnv,
		);
		let args = run.argsIn(runDir);
		if (!python)
			beforeLaunch({ top, scratch, runDir, tests: selected, words: args });
		const code = guardedRun(links, () => {
			const first = runCommand({ ...run, args }, runDir, env);
			const again = run.again({ runDir, scratch, env });
			if (again === undefined) return first;
			args = again;
			return runCommand({ ...run, args }, runDir, env);
		});
		const judged = guard
			? importJudgement({
					recordsDir: join(guard, "records"),
					checkouts,
					exempt: [scratch, guard, ...links.map(({ target }) => target)],
					top,
				})
			: { verdict: undefined, diagnostics: [] };
		return { code, args, ...judged, runDir, scratch };
	} finally {
		try {
			if (scratch) removeScratch(scratch, links);
		} finally {
			if (guard) rmSync(guard, { recursive: true, force: true });
		}
	}
};

/** Runs `command`, then checks that it left every linked folder as it was (odin#67):
    a change is broken, even when the command itself threw. */
const guardedRun = (links, command) => {
	const before = links.map(({ target }) => linkSnapshot(target));
	const refuseChanged = () => {
		const changed = changedLinkError(links, before);
		if (changed) throw new Error(changed);
	};
	let code;
	try {
		code = command();
	} catch (error) {
		refuseChanged();
		throw error;
	}
	refuseChanged();
	return code;
};

/** A link is unsafe when the scratch copy holds other dependency manifests in its
    package than the working tree it was installed from (odin#67); `at` names the revision
    the copy is of. Broken before anything is built. */
const refuseUnsafeLinks = ({ top, links, base, commit, plan }, at) => {
	if (links.length === 0) return;
	const build = {
		parent: base,
		commit,
		paths: plan.paths,
		removed: plan.removed,
	};
	const unsafe = unsafeLinkError(top, links, build, at);
	if (unsafe) throw new Error(unsafe);
};

/** The log and report path stem, under the git dir: one per commit, plus the base when
    `--base` names one, plus a short hash of the named tests when there are any, so two
    calls naming different tests on one pair never share a log (odin issue draft
    20261123-174308-8fd52ed1). */
const outputOf = (cwd, { commit, base, baseRev, named }) => {
	const pair = baseRev === undefined ? commit : `${commit}-${base}`;
	const ids = named.map(({ id }) => id).sort();
	const suffix = ids.length
		? `-${createHash("sha256").update(ids.join("\n")).digest("hex").slice(0, 8)}`
		: "";
	const stem = `odin/reprove-red/${pair}${suffix}`;
	return resolve(cwd, gitIn(cwd, ["rev-parse", "--git-path", stem]).trim());
};

/** What `{tests}` expands to, relative to the run folder: the plan's tests; in a call
    that names tests, only those: pytest node ids (`<path>::<name>`) in a Python run, the
    named tests' files in any other, so the run, its report and its run line cover what
    was named (issue drafts 20261123-174308-8fd52ed1, 20261124-123428-d6faf9de).
    `named` paths are already from the run folder (fromRunFolder). */
const selectionOf = (planTests, named, { place, python }) => {
	if (named.length === 0) {
		return planTests.map((path) =>
			relative(place.cwd, join(place.top, path)).replace(/\\/g, "/"),
		);
	}
	const ids = python
		? named.map(({ path, name }) => `${path}::${name}`)
		: named.map(({ path }) => path);
	return [...new Set(ids)];
};

/** The named tests with their paths from the run folder, as the runner's report writes
    them: a path written from the repository's top folder (as Test Contracts write it)
    that starts with the run folder loses that prefix (kept as `topPath`, see bucketOf);
    any other path is taken as written from the run folder already (odin issue draft
    20261124-123428-d6faf9de). */
const fromRunFolder = (named, place) => {
	const prefix = relative(place.top, place.cwd).replace(/\\/g, "/");
	if (!prefix) return named;
	return named.map((test) =>
		test.path.startsWith(`${prefix}/`)
			? {
					...test,
					path: test.path.slice(prefix.length + 1),
					topPath: test.path,
				}
			: test,
	);
};

/** The run folder: `--in <folder>` (from the repository's top folder), else the caller's
    folder; an `--in` folder that is not a folder is a broken call. */
const runFolderOf = (top, cwd, folder) => {
	if (folder === undefined) return cwd;
	// An absolute --in gets long names (real-path.mjs), like the caller's folder.
	const at = isAbsolute(folder) ? longPath(folder) : resolve(top, folder);
	if (!lstatSafe(at)?.isDirectory()) {
		throw new Error(`--in folder missing: ${folder}`);
	}
	return at;
};

const RED_LINES = ["result: red", "result: red (import)"];

/** A `diagnostic:` line when the run is red (`red`, or `red (import)` from W3a S1) but a
    named test passed or was skipped: the run line is the whole run's, so that red came
    from other tests and the named test is not re-proved red (issue draft
    20261123-174308-8fd52ed1). */
const redElsewhere = (tests, runLine) => {
	if (!RED_LINES.includes(runLine)) return [];
	const notRed = tests
		.filter(({ bucket }) => bucket === "passed" || bucket === "skipped")
		.map(({ id }) => id);
	return notRed.length
		? [
				`diagnostic: ${runLine} is the whole run's; these named tests passed or were skipped, so they are not re-proved red: ${notRed.join(", ")}`,
			]
		: [];
};

/** The places (placesOf) and the checked links of a run. A Python run checks and places
    links by real paths, like its run folder (D29). The run folder is the caller's folder
    inside the scratch copy, so a caller outside the top folder (a junction to it, outside
    a Python run) is broken: it would run somewhere else. */
const checkedPlaces = ({ top, cwd, python, linkArgs }) => {
	const place = placesOf(top, cwd, python);
	const links = checkLinks(linkArgs, place);
	if (!within(place.top, place.cwd)) {
		throw new Error(`caller's folder outside the top folder: ${place.cwd}`);
	}
	return { place, links };
};

/** Reads the slice's commit as the slice preflight does (repo-view.mjs), with what it
    changed `from` its base on; made once, when a red run first asks. */
const sliceViewOf = (top, { from, commit }, config) =>
	once(() => {
		const facts = testFacts({ root: top, facts: config.facts });
		return repoViews(top, from, commit, facts).candidate;
	});

/** Where and what a call re-proves: its revisions, the copy plan and the run's places,
    every check of a broken call done before anything is built (`contractSupport`:
    openReprove). */
const prepare = (call, callerCwd, contractSupport) => {
	const top = resolve(
		callerCwd,
		gitIn(callerCwd, ["rev-parse", "--show-toplevel"]).trim(),
	);
	// A bad .odin/config.json breaks this gate too, never ignored.
	const config = loadOdinConfig(top);
	const cwd = runFolderOf(top, callerCwd, call.in);
	const { commit, parent } = resolveCommit(cwd, call.commit);
	const base =
		call.base === undefined ? parent : resolveRevision(cwd, call.base);
	const from =
		call.base === undefined
			? parent
			: gitIn(cwd, ["merge-base", base, commit]).trim();
	const changes = changesOf(top, from, commit);
	const sliced = slicePaths(changes);
	const namedPaths = namedTopPaths(call.tests, top, cwd);
	const runners = runnerTestsOf(sliced.tests, namedPaths);
	// Named tests pick the language, so a refactor pin's test counts even when the slice
	// never touched it.
	const language = runLanguage({
		runners,
		namedPaths,
		chosen: call.language,
	});
	const python = language === "python";
	const { paths: overlay, notes } = supportOverlay(call.supports, {
		top,
		cwd,
		commit,
		changes,
		python,
		contractSupport: () => contractSupport(commit),
	});
	const plan = languagePlan(changes, sliced, { runners, language, overlay });
	const named = { commit, base, baseRev: call.base, named: call.tests };
	const output = outputOf(cwd, named);
	const { place, links } = checkedPlaces({
		top,
		cwd,
		python,
		linkArgs: call.links,
	});
	refuseLinkShadowing(links, plan.paths);
	return {
		top,
		cwd,
		commit,
		base,
		from,
		plan,
		supportNotes: notes,
		output,
		python,
		place,
		links,
		sliceView: sliceViewOf(top, { from, commit }, config),
		// What Vitest said of its configs, once asked (secondCommand).
		vitest: {},
	};
};

/** Runs a prepared call's command in the scratch copy: the expanded command (`runner`),
    its exit code and log, then the run's outcome (runOutcome). `tag` (`.r<i>` for run i
    of a `--repeat`) names the run's own log and report. Returns `{ run, report, result }`:
    the run (launch), the report read and the result. */
const execute = (call, prepared, tag) => {
	const { base, commit, plan } = prepared;
	const build = {
		parent: base,
		commit,
		paths: plan.paths,
		removed: plan.removed,
	};
	const run = launch(call, prepared, { tag, build });
	const { outcome, report } = runOutcome(run);
	const result = {
		runner: run.runner,
		exit: run.code,
		log: run.log,
		...outcome,
	};
	return { run, report, result };
};

/** The tests of a run with a failed case, as `[id, reason]` (the first failure's line, ""
    for none): the named ones, else every failed record. */
const failingIn = ({ named }, { records = [] }) =>
	named.length > 0
		? named.flatMap((test) => {
				const { failure } = bucketOf(records, test);
				return failure === undefined ? [] : [[test.id, failure]];
			})
		: records
				.filter(({ failed }) => failed)
				.map(({ classname, name, failure = "" }) => [
					["", name].includes(classname) ? name : `${classname}::${name}`,
					failure,
				]);

/** The cases of each named test that ended as `outcome` in a run, as `[test id, case
    ids]`. */
const casesIn = ({ named }, { records = [] }, wanted) =>
	named.map((test) => {
		const some = casesOf(records, test).filter(
			({ outcome }) => outcome === wanted,
		);
		return [test.id, new Set(some.map(({ id }) => id))];
	});

/** The slice's test files in a run that names no test, as `[path, why]`: why its report
    does not show the file passing (fileUnshown), or null. None when the report cannot be
    read, which `unread` says. */
const filesIn = (run, { records }) =>
	run.named.length > 0 || records === undefined
		? []
		: run.selected.map((path) => {
				const paths = reportPaths(run, path);
				return [paths[1], fileUnshown(records, paths) ?? null];
			});

/** The commit side of a red re-proof: the same command, as often, in a scratch copy of the
    commit itself, its log and report named `.commit`. It is run as a refactor pin is, the
    base being the commit. The result as repeated gives it, with what any of its runs
    leaves open: `failing` (failingIn), `passed` and `skipped` (casesIn: the cases that
    passed in every run, and that were skipped in one), `strays` (strayFailures, one for
    each test that has any), `files` (filesIn) and `unread`, why a report could not be read (null when each
    could). */
const greenRun = (call, prepared) => {
	const { commit, plan, output } = prepared;
	const side = {
		...prepared,
		base: commit,
		plan: { ...plan, paths: [], removed: [], notOverlaid: [] },
		output: `${output}.commit`,
		// The config the base took, or none: never one of its own.
		vitest: { ways: new Map(), ...prepared.vitest },
	};
	refuseUnsafeLinks(side, "the commit");
	const failing = new Map();
	const passed = new Map();
	const skipped = new Map();
	const strays = new Map();
	const files = new Map();
	let unread = null;
	const runOnce = (tag) => {
		const asked = { ...call, expect: "green" };
		const { run, report, result } = execute(asked, side, tag);
		for (const [id, why] of failingIn(run, report)) failing.set(id, why);
		for (const [id, cases] of casesIn(run, report, "passed"))
			passed.set(id, cases.intersection(passed.get(id) ?? cases));
		for (const [id, cases] of casesIn(run, report, "skipped"))
			skipped.set(id, cases.union(skipped.get(id) ?? cases));
		for (const test of run.named)
			for (const stray of strayFailures(report.records ?? [], test))
				strays.set(test.id, stray);
		for (const [path, why] of filesIn(run, report))
			files.set(path, files.get(path) ?? why);
		if (report.records === undefined)
			unread ??= call.promisesReport
				? report.line.replace("report: ", "")
				: "the command has no {report}";
		return result;
	};
	const ran = repeated(call.repeat ?? 1, runOnce);
	return { ...ran, failing, passed, skipped, strays, files, unread };
};

/** Builds the scratch copy (`build`) and runs a prepared call's command there: the run
    (see rerun) with its expanded command, named tests, selection, log and report. */
const launch = (call, prepared, { tag, build }) => {
	const { top, cwd, commit, base, plan, output, python, place, links } =
		prepared;
	const { vitest, browser } = prepared;
	const named = fromRunFolder(call.tests, place);
	mkdirSync(dirname(output), { recursive: true });
	const log = `${output}${tag}.log`;
	// One neutral name for every runner: the report may be JUnit XML, Jest JSON or
	// Playwright JSON, and readReport tells them apart by content, not by the file's name.
	const reportFile = `${output}${tag}.report`;
	const selected = selectionOf(plan.tests, named, { place, python });
	const fill = (arg) => fillReport(arg, reportFile);
	const command = call.command.flatMap((arg) =>
		arg === "{tests}" ? selected : [fill(arg)],
	);
	const about = { reportFile, named, selected, python, cwd, base, commit };
	const argsIn = (dir) => {
		const own = withConfig(command, vitest.config);
		const { args, said } = withBrowserWorkers(own, dir, browser.limit);
		// What the base ran without, the commit runs without too.
		if (said === undefined) browser.limit = null;
		else browser.said = said;
		return args;
	};
	const again = (at) =>
		secondCommand(vitest, command, { ...about, ...at }, placedReport);
	const env = Object.fromEntries(
		call.env.map((pair) => {
			const at = pair.indexOf("=");
			return [pair.slice(0, at), fill(pair.slice(at + 1))];
		}),
	);
	// A report or log from an earlier run is never read.
	rmSync(reportFile, { force: true });
	rmSync(log, { force: true });
	const { args, ...ran } = rerun({
		top,
		place,
		build,
		links,
		python,
		selected,
		run: {
			argsIn,
			env,
			log,
			timeout: call.timeout,
			again,
		},
	});
	return {
		...about,
		...ran,
		runner: args,
		ways: vitest.ways,
		log,
		promisesReport: call.promisesReport,
		expect: call.expect,
		plan,
		from: prepared.from,
		notOverlaid: plan.notOverlaid,
		sliceView: prepared.sliceView,
	};
};

/** The re-proof of one call as data, the one source of its CLI text (formatReproveRed):
    `{ args, call, commit, base, language, header, runner?, exit?, log?, report?, tests,
    loadErrors, diagnostics, outcome, broken? }`. `args` is the call as given, `call` as
    parsed; `language` is the one the run is for (reprove-language.mjs); `header` holds the copy plan's lines; `tests` one `{ id, bucket, reason? }` per named
    test; `outcome` is the run line's (`red`, `red (import)`, `failed-to-load`, `green`,
    `no-tests` or `broken`, then with `broken` its why). `runner`, `exit` and `log` are absent when the
    slice changed no test, so nothing ran. With `--repeat` above 1 (reprove-repeat.mjs)
    the result adds `repeats` and `durationMs`, each test its `runs`, and the outcome
    may be `flaky`. A broken call throws (ReproveUsageError for
    one the parser rejects), never returns a result. `cwd` is read as a process started
    in it reads its cwd (cwdPath), so a folder named through a symlink (macOS's /var) or
    an 8.3 alias is the repository's folder, as it is for the CLI. */
export const runReproveRed = (options) => openReprove(options).red();

/** What a call that knows no slice reads as its contract's `Test support:` lines. */
export const NO_SLICE = {
	lines: [],
	problem: "no slice file tells which contract: name it with --slice-file",
};

/** A call read and checked once: `red()` runs it at the base (runReproveRed), `green()`
    runs the same tests on the commit itself (greenRun). One after the other.
    `contractSupport` (a commit's sha in, approvedSupport's answer out) is the caller's
    reader of the `Test support:` lines the slice's approved contract holds; `typed` are
    the words the caller was given, when `args` are not those; `browserLimit` the workers of
    a Playwright run for which nobody chose them (playwright-workers.mjs), null for its own. */
export const openReprove = ({
	args,
	cwd,
	typed = args,
	contractSupport = () => NO_SLICE,
	browserLimit = null,
}) => {
	const call = parseArgs(args);
	const prepared = {
		...prepare(call, cwdPath(cwd), contractSupport),
		browser: { limit: browserLimit },
	};
	if (prepared.python) refuseSeveral(call, typed);
	return {
		red: () => redRun(args, call, prepared),
		green: () => greenRun(call, prepared),
	};
};

const redRun = (args, call, prepared) => {
	const { commit, base, plan, supportNotes } = prepared;
	const result = {
		args: [...args],
		call,
		commit,
		base,
		language: prepared.python ? "python" : "other",
		header: [
			...plan.lines,
			...supportNotes.map((note) => `diagnostic: ${note}`),
		],
		supportOverlaid: plan.support,
		supportNotes,
	};
	// A refactor pin runs its named tests whether or not the slice changed them.
	const pinRuns = call.expect === "green" && call.tests.length > 0;
	if (plan.tests.length === 0 && !pinRuns) {
		return {
			...result,
			report: undefined,
			tests: [],
			loadErrors: [],
			diagnostics: [],
			childRecordsIncomplete: false,
			unchangedRed: [],
			outcome: "no-tests",
			...noRuns(call.repeat ?? 1),
		};
	}
	refuseUnsafeLinks(prepared, "this base");
	const runOnce = (tag) => execute(call, prepared, tag).result;
	const ran = repeated(call.repeat ?? 1, runOnce);
	const { vitest, browser } = prepared;
	const said = [vitest.said, browser.said].filter((line) => line !== undefined);
	return {
		...result,
		...ran,
		diagnostics: [
			...said.map((line) => `diagnostic: ${line}`),
			...ran.diagnostics,
		],
		...(vitest.config === undefined ? {} : { vitestConfig: vitest.config }),
	};
};

/** A refactor pin's lines (`--expect green`): `expect: green`, then its `pin:` verdict
    (reprove-pin.mjs), none for a broken run; none at all for a red re-proof. */
const pinLines = (result) => {
	if (result.call.expect !== "green") return { expect: [], pin: [] };
	const pin = pinVerdict(result);
	return {
		expect: ["expect: green"],
		pin: "broken" in pin ? [] : [`pin: ${pin.verdict}: ${pin.reason}`],
	};
};

/** The CLI's stdout for a runReproveRed result. */
export const formatReproveRed = (result) => {
	const pin = pinLines(result);
	return lines([
		`reprove-red: ${result.commit}`,
		`base: ${result.base}`,
		...pin.expect,
		...result.header,
		...(result.exit === undefined
			? []
			: [`exit: ${result.exit}`, `log: ${result.log}`]),
		...(result.report === undefined ? [] : [`report: ${result.report}`]),
		...testLines(result.tests),
		...result.loadErrors,
		...result.diagnostics,
		...repeatLines(result),
		...pin.pin,
		runLineOf(result),
	]);
};

if (isMain(import.meta.url)) {
	try {
		// runReproveRed reads the caller's folder as given here (cwdPath): Windows 8.3 names
		// expanded, the form git prints for the top folder; links stay as given, so a
		// junction caller outside a Python run is still broken (checkedPlaces) and a
		// Python run still places by realPath.
		const result = runReproveRed({
			args: process.argv.slice(2),
			cwd: process.cwd(),
		});
		process.stdout.write(formatReproveRed(result));
	} catch (error) {
		// A broken call never prints a result (degrade-distinguishes-broken).
		const detail = String(error?.message ?? error).split("\n")[0];
		process.stderr.write(
			lines([`reprove-red: broken: ${detail}`, ...(error?.detail ?? [])]),
		);
		process.exitCode = 2;
	}
}
