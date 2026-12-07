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
//                        [--link <path>]... [--env <NAME>=<value>]... [--timeout <seconds>]
//                        [--in <folder>] [--repeat <n>] [--expect red|green]
//                        [--language python|other] -- <executable> [args...]
// One run has one runner (odin#3): the named tests pick its language (named tests in
// Python and another language are a broken call), else `--language python|other` does
// (broken when the slice changed no runner test in it, or when it disagrees with the
// named tests), else the slice's runner tests do, where a mix of Python and another
// language is a broken call naming both ways out. The other language's runner tests are
// left out of the copy and `{tests}`, each named in a `diagnostic: other runner, not
// run: <path>` line.
// --in runs the command from that folder (from the repository's top folder: a package in
// a subfolder) instead of the caller's folder; `--link` paths are from the run folder.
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
// `result: red | green | no-tests | broken: <why>`, exit 0. Outside a Python run any
// non-zero exit is red. In a Python run (S1-pytest-report: its runner tests are `.py`
// only) the line follows pytest's exit code: exit 5 prints `result: no-tests` after its
// `exit:` line, and exits 2, 3, 4, any unknown code, and exit 1 with no readable report
// print `result: broken: <why>`; a named test that report lacks then reads
// `unavailable`. A broken call (bad arguments, an unknown revision, a timeout, runner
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
// version)` (#17). A support module the slice adds is then missing at the base, and a
// test importing it reads `red (import)`. Test data (any file there that is not `.py`)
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
// `diagnostic: not overlaid:` line as Python's support code.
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
// every load record is red, else the exit code's.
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
// Importable: exitCodeOf; runReproveRed (a call as data, the one source of the CLI text,
// throwing on a broken call, ReproveUsageError for one the parser rejects) and
// formatReproveRed (that data as the CLI prints it); GIT_LOCATION (the variables that
// point git at a repository, which the runner never gets, in any case).

import { execFileSync, spawnSync } from "node:child_process";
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
	firstLine,
	isJsonReport,
	parsePlaywrightReport,
	stoppedOutsideTargets,
} from "./playwright-report.mjs";
import { cwdPath, longPath, realPath } from "./real-path.mjs";
import { otherRunners, runLanguage } from "./reprove-language.mjs";
import { pinVerdict } from "./reprove-pin.mjs";
import {
	noRuns,
	repeatCount,
	repeated,
	repeatLines,
} from "./reprove-repeat.mjs";
import {
	extOf,
	isFixture,
	isJsSupportCode,
	isManifest,
	isPythonSupportCode,
	isPythonTest,
	isPythonTestSupport,
	isTest,
	isTestData,
	isTestTree,
} from "./source-vocab.mjs";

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

const DEFAULT_TIMEOUT_SECONDS = 600;

/** Where the command writes its report: `{report}`, or `{junit}`, its earlier name,
    still filled in so a call written before the rename keeps working. */
const REPORT_PLACEHOLDERS = ["{report}", "{junit}"];

/** True when `arg` names the report file. */
const namesReport = (arg) =>
	REPORT_PLACEHOLDERS.some((placeholder) => arg.includes(placeholder));

/** `arg` with every report placeholder replaced by the report's path. */
const fillReport = (arg, path) =>
	REPORT_PLACEHOLDERS.reduce(
		(filled, placeholder) => filled.split(placeholder).join(path),
		arg,
	);

/** A call the argument parser rejects (an unknown option, a missing or bad value, a
    missing commit or command): broken like any other broken call, named so a caller can
    print its usage. */
export class ReproveUsageError extends Error {
	name = "ReproveUsageError";
}

/** One `--test <path>::<name>` value as `{ path, name, id }`. */
const parseTest = (value) => {
	const at = value.indexOf("::");
	if (at <= 0 || at + 2 >= value.length) {
		throw new ReproveUsageError(`--test needs <path>::<name>, got: ${value}`);
	}
	return {
		path: value.slice(0, at).replace(/\\/g, "/"),
		name: value.slice(at + 2),
		id: value,
	};
};

/** One `--env <NAME>=<value>` value, kept as given; a name that is not a variable name,
    or one that points git at a repository (the runner never gets those), is broken. */
const parseEnv = (value) => {
	const name = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(value)?.[1];
	if (name === undefined)
		throw new ReproveUsageError(`--env needs <NAME>=<value>, got: ${value}`);
	if (GIT_LOCATION.has(name.toUpperCase()))
		throw new ReproveUsageError(
			`--env cannot set ${name}: the runner never sees the caller's repository`,
		);
	return value;
};

/** A `--timeout` value as whole seconds; anything but a positive whole number is broken. */
const parseTimeout = (value) => {
	if (!/^[1-9]\d*$/.test(value)) {
		throw new ReproveUsageError(
			`--timeout needs a positive whole number of seconds, got: ${value}`,
		);
	}
	return Number(value);
};

/** A `--repeat` value as a whole number from 1 to 5; anything else, or a second
    `--repeat`, is broken. */
const parseRepeat = (parsed, value) => {
	if (parsed.repeat !== undefined)
		throw new ReproveUsageError("--repeat given more than once");
	const count = repeatCount(value);
	if (count === undefined)
		throw new ReproveUsageError(
			`--repeat needs a whole number from 1 to 5, got: ${value}`,
		);
	return count;
};

/** An `--expect` value, `red` or `green`; anything else, or a second `--expect`, is
    broken. */
const parseExpect = (parsed, value) => {
	if (parsed.expect !== undefined)
		throw new ReproveUsageError("--expect given more than once");
	if (value !== "red" && value !== "green")
		throw new ReproveUsageError(`--expect needs red or green, got: ${value}`);
	return value;
};

/** A `--language` value, `python` or `other`; anything else, or a second `--language`,
    is broken. */
const parseLanguage = (parsed, value) => {
	if (parsed.language !== undefined)
		throw new ReproveUsageError("--language given more than once");
	if (value !== "python" && value !== "other")
		throw new ReproveUsageError("--language must be python or other");
	return value;
};

/** How each option stores its value. */
const OPTIONS = {
	"--expect": (parsed, value) => {
		parsed.expect = parseExpect(parsed, value);
	},
	"--language": (parsed, value) => {
		parsed.language = parseLanguage(parsed, value);
	},
	"--commit": (parsed, value) => {
		parsed.commit = value;
	},
	"--base": (parsed, value) => {
		parsed.base = value;
	},
	"--test": (parsed, value) => {
		parsed.tests.push(parseTest(value));
	},
	"--link": (parsed, value) => {
		parsed.links.push(value);
	},
	"--timeout": (parsed, value) => {
		parsed.timeout = parseTimeout(value);
	},
	"--in": (parsed, value) => {
		parsed.in = value;
	},
	"--env": (parsed, value) => {
		parsed.env.push(parseEnv(value));
	},
	"--repeat": (parsed, value) => {
		parsed.repeat = parseRepeat(parsed, value);
	},
};

/** A parsed call missing its commit or command, or naming tests with no report, is broken. */
const requireComplete = ({ commit, tests, command, promisesReport }) => {
	if (commit === undefined)
		throw new ReproveUsageError("missing --commit <rev>");
	if (command.length === 0)
		throw new ReproveUsageError("missing command after --");
	if (tests.length > 0 && !promisesReport) {
		throw new ReproveUsageError("--test needs {report} in the command");
	}
};

/** The arguments before `--` as options, the rest as the command. Every option takes
    a value; an unknown option, a missing value or a bad value is broken. */
const parseArgs = (argv) => {
	const split = argv.indexOf("--");
	const options = split === -1 ? argv : argv.slice(0, split);
	const parsed = {
		commit: undefined,
		base: undefined,
		tests: [],
		links: [],
		env: [],
		timeout: DEFAULT_TIMEOUT_SECONDS,
		command: split === -1 ? [] : argv.slice(split + 1),
	};
	for (let i = 0; i < options.length; i += 2) {
		const [name, value] = [options[i], options[i + 1]];
		const store = Object.hasOwn(OPTIONS, name) ? OPTIONS[name] : undefined;
		if (!store) throw new ReproveUsageError(`unknown option: ${name}`);
		if (value === undefined)
			throw new ReproveUsageError(`${name} needs a value`);
		store(parsed, value);
	}
	// One answer to "does the command promise a report": `--test` needs it, and a Python
	// run's exit 1 is red only when it is kept (D8).
	parsed.promisesReport = [...parsed.command, ...parsed.env].some(namesReport);
	requireComplete(parsed);
	return parsed;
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
	return new Set(
		named.map(({ path }) =>
			!prefix || path.startsWith(`${prefix}/`) ? path : `${prefix}/${path}`,
		),
	);
};

const NOT_OVERLAID = "(not a test file: support code runs at its base version)";

/** The `diagnostic:` line of support code left at its base version. */
const notOverlaid = (path) =>
	`diagnostic: not overlaid: ${path} ${NOT_OVERLAID}`;

/** A run's copy outside a Python run: its tests and fixtures, but its JS support code
    (isJsSupportCode), which keeps its base version whether the slice adds, changes or
    deletes it, each named (W3a S1). */
const jsCopyPlan = (changes, { tests, fixtures }, dependencies) => {
	const overlaid = fixtures.filter((path) => !isJsSupportCode(path));
	const support = changes
		.filter(({ path }) => isJsSupportCode(path))
		.map(({ path }) => path)
		.sort();
	return {
		tests,
		paths: [...tests, ...overlaid],
		removed: [],
		lines: [
			...tests.map((path) => `test: ${path}`),
			...overlaid.map((path) => `fixture: ${path}`),
			...support.map(notOverlaid),
			...dependencies,
		],
	};
};

/** What the scratch copy takes, what `{tests}` expands to and what the header lists:
    the tests and fixtures but JS support code outside a Python run (D13, jsCopyPlan); in
    one, the wider Python copy
    and only the Python runner tests (`runners`, runnerTestsOf) in `{tests}` (D14). Each
    path is listed once. */
const copyPlan = (changes, { tests, fixtures, manifests, runners }, python) => {
	const dependencies = manifests.map(
		(path) => `diagnostic: dependencies changed: ${path}`,
	);
	if (!python) return jsCopyPlan(changes, { tests, fixtures }, dependencies);
	const pythonRunners = runners.filter(isPythonTest);
	const { written, removed, submodules, symlinks, support, production } =
		pythonCopy(changes);
	const named = (what, list) =>
		list.map((path) => `diagnostic: ${what} not copied: ${path}`);
	return {
		tests: pythonRunners,
		paths: written,
		removed,
		lines: [
			...pythonRunners.map((path) => `test: ${path}`),
			...written
				.filter((path) => !pythonRunners.includes(path))
				.map((path) => `fixture: ${path}`),
			...removed.map((path) => `removed: ${path}`),
			...support.map(notOverlaid),
			...named("submodule", submodules),
			...named("symlink", symlinks),
			...named("production test folder", production),
			...dependencies,
		],
	};
};

/** The copy plan of a run in `language`: the slice's runner tests of the other language
    are left out of the copy and `{tests}`, each named in a `diagnostic: other runner, not
    run:` line (odin#3). */
const languagePlan = (changes, sliced, { runners, language }) => {
	const dropped = new Set(otherRunners(runners, language));
	const kept = (path) => !dropped.has(path);
	const plan = copyPlan(
		changes.filter(({ path }) => kept(path)),
		{
			...sliced,
			tests: sliced.tests.filter(kept),
			runners: runners.filter(kept),
		},
		language === "python",
	);
	const notRun = [...dropped].map(
		(path) => `diagnostic: other runner, not run: ${path}`,
	);
	return { ...plan, lines: [...plan.lines, ...notRun] };
};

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
			`--work-tree=${scratch}`,
			"checkout-index",
			"-a",
			"-f",
		],
		{ env },
	);
};

/** Checks the parent's tree out into the empty folder `scratch` (checkoutBase), removes
    the slice's deleted paths, then writes the slice's files over it from the commit. */
const buildScratch = (top, scratch, { parent, commit, paths, removed }) => {
	checkoutBase(top, scratch, parent);
	for (const path of removed) {
		rmSync(join(scratch, path), { recursive: true, force: true });
	}
	for (const path of paths) {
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

/** The exit code of a `spawnSync` result. A command that cannot start or outlives
    `timeout` seconds is broken. */
export const exitCodeOf = (result, command, timeout) => {
	if (result.error?.code === "ETIMEDOUT")
		throw new Error(
			`timed out after ${timeout}s (the machine may be busy: re-run, or raise --timeout)`,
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

// The variables that point git at a repository. The runner runs in the scratch copy, so a
// test that runs git there must find the scratch repository, never the caller's (a git
// hook sets GIT_INDEX_FILE and GIT_DIR). The one list: the fixture zoo's git scrubs it too.
export const GIT_LOCATION = new Set([
	"GIT_DIR",
	"GIT_WORK_TREE",
	"GIT_INDEX_FILE",
	"GIT_COMMON_DIR",
	"GIT_OBJECT_DIRECTORY",
	"GIT_ALTERNATE_OBJECT_DIRECTORIES",
	"GIT_PREFIX",
	"GIT_NAMESPACE",
]);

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
		const result = spawnSync(args[0], args.slice(1), {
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

// ---- JUnit report (mechanical per-test buckets; no judgment of failure reasons) ----

const ENTITIES = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };

/** Text with XML character and entity references decoded. */
const decode = (text) =>
	text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, ref) => {
		if (ref[0] !== "#") return ENTITIES[ref] ?? whole;
		const hex = ref[1].toLowerCase() === "x";
		return String.fromCodePoint(
			Number.parseInt(ref.slice(hex ? 2 : 1), hex ? 16 : 10),
		);
	});

/** The attributes of one start tag's text, decoded. */
const attributes = (text) =>
	Object.fromEntries(
		[...text.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((m) => [
			m[1],
			decode(m[2] ?? m[3]),
		]),
	);

const CASE_RE = /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g;
const FAULT_RE = /<(failure|error)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/;

/** The reason of a `<failure>`/`<error>`, its colours removed: its message's first line,
    else (a blank message) its decoded text's; undefined when both are blank (S1-8). */
const faultMessage = ([, , attrText, inner = ""]) =>
	firstLine(attributes(attrText).message) ||
	firstLine(decode(inner)) ||
	undefined;

/** The `<testcase>` records of a JUnit report; a text with no suite element is broken.
    `failed` is whether a `<failure>`/`<error>` is there, never whether it has text (an
    empty `<failure message=""/>` is a failed test); `failure` is its reason, absent when
    blank. `fault` keeps the element's message attribute and decoded body. */
const parseJunit = (text) => {
	if (!/<testsuites?\b/.test(text))
		throw new Error("no <testsuites> or <testsuite> element");
	if (!/<\/testsuites?>\s*$/.test(text)) throw new Error("unterminated report");
	return [...text.matchAll(CASE_RE)].map(([, attrText, body = ""]) => {
		const { classname = "", name = "" } = attributes(attrText);
		const fault = body.match(FAULT_RE);
		return {
			classname: classname.replace(/\\/g, "/"),
			name,
			failed: fault !== null,
			failure: fault ? faultMessage(fault) : undefined,
			fault: fault && {
				message: attributes(fault[2]).message ?? "",
				body: decode(fault[3] ?? ""),
			},
			skipped: /<skipped\b/.test(body),
		};
	});
};

// A pytest traceback marker line: `E` then whitespace or nothing, never `E:\…` (D9).
const PYTEST_MARKER = /^E(\s|$)/;

/** A pytest load failure's reason (D9): the last marker line with text after the
    marker, else the body's first non-blank line, else the fault's message's first
    line, so a reason is always one stdout line. */
const pytestFaultReason = ({ message, body }) => {
	const bodyLines = body.split("\n").map((line) => line.replace(/\r$/, ""));
	const marked = bodyLines
		.filter((line) => PYTEST_MARKER.test(line))
		.map((line) => line.slice(1).replace(/^\s+/, ""))
		.filter((text) => text.trim() !== "");
	if (marked.length > 0) return marked.at(-1);
	const first = bodyLines.find((line) => line.trim() !== "");
	return (first ?? message).trim().split(/\r?\n/)[0].trim();
};

const outcomeOf = (record) =>
	record.failed ? "failed" : record.skipped ? "skipped" : "passed";

// A test runner's title placeholders (vitest/jest `it.each`): printf-style and
// `$name` / `$a.b` interpolation; `%%` is a literal percent (S19, D39).
const PLACEHOLDER = /%%|%[sdifjoOp#]|\$[A-Za-z_][\w.]*/g;
const REGEXP_SPECIAL = /[.*+?^${}()|[\]\\]/g;
const escapeRegExp = (text) => text.replace(REGEXP_SPECIAL, (ch) => `\\${ch}`);

// One placeholder's value: one or more characters, never across a ` > ` nesting
// (S19 revision 1).
const PLACEHOLDER_VALUE = "(?:(?! > ).)+";

/** Whether a report case's name, in the file `path`, is the test `wanted` names: the
    whole name or the part after a ` > `; each placeholder in `wanted` stands for one
    or more characters, and never matches the file-level load record (name = path),
    so a load failure stays `failed-to-load` (S19 revision 1). */
const nameMatcher = (wanted, path) => {
	const found = [...wanted.matchAll(PLACEHOLDER)];
	if (found.length === 0) {
		return (name) => name === wanted || name.endsWith(` > ${wanted}`);
	}
	let pattern = "";
	let last = 0;
	for (const match of found) {
		pattern += escapeRegExp(wanted.slice(last, match.index));
		pattern += match[0] === "%%" ? "%" : PLACEHOLDER_VALUE;
		last = match.index + match[0].length;
	}
	pattern += escapeRegExp(wanted.slice(last));
	const title = new RegExp(`^(?:.* > )?${pattern}$`, "s");
	return (name) => name !== path && title.test(name);
};

/** A vitest/jest record of the test: its classname is the file path. */
const pathRecordMatcher = ({ path, name }) => {
	const isNamed = nameMatcher(name, path);
	return (r) => r.classname === path && isNamed(r.name);
};

/** A `.py` test path's dotted form: `src/pkg/test_mod.py` → `src.pkg.test_mod`. */
const dottedOf = (path) => path.slice(0, -".py".length).replaceAll("/", ".");

/** A pytest record of the test, matched forward from the `--test` path (D1): the
    classname is the path's dotted form, plus the classes when the name gives them; the
    function's name may carry a `[…]` case id unless the wanted name has its own. */
const pytestRecordMatcher = ({ path, name }) => {
	const dotted = dottedOf(path);
	// Split on `::` only before the first `[`: a case id may hold `::` itself.
	const bracket = name.indexOf("[");
	const head = bracket < 0 ? name : name.slice(0, bracket);
	const parts = head.split("::");
	const fn = parts.at(-1) + name.slice(head.length);
	const classes = parts.slice(0, -1);
	const inClass =
		classes.length === 0
			? (c) => c === dotted || c.startsWith(`${dotted}.`)
			: (c) => c === [dotted, ...classes].join(".");
	const isNamed = fn.includes("[")
		? (n) => n === fn
		: (n) => n === fn || (n.startsWith(`${fn}[`) && n.endsWith("]"));
	return (r) => inClass(r.classname) && isNamed(r.name);
};

/** A vitest file's load failure, `{ reason? }`: a failed record named after the file,
    whose classname is the file too; undefined when the file loaded. */
const pathLoad = (records, { path }) => {
	const load = records.find(
		(r) => r.failed && r.classname === path && r.name === path,
	);
	return load && { reason: load.failure };
};

/** A pytest file's load failure, `{ reason? }`: a record with an empty classname, named
    after the file's dotted form, holding a fault (D9); undefined when the file loaded. */
const pytestLoad = (records, { path }) => {
	const dotted = dottedOf(path);
	const load = records.find(
		(r) => r.fault && r.classname === "" && r.name === dotted,
	);
	return load && { reason: pytestFaultReason(load.fault) || undefined };
};

// How a named test is found in the report, chosen by its path's extension (D2).
const PYTEST_DIALECT = { matcher: pytestRecordMatcher, loadOf: pytestLoad };
const PATH_DIALECT = { matcher: pathRecordMatcher, loadOf: pathLoad };
const dialectOf = (test) =>
	extOf(test.path) === "py" ? PYTEST_DIALECT : PATH_DIALECT;

/** The bucket of one named test, found by its path from the run folder, else by its path
    from the top folder (`topPath`, when they differ): a runner may write report paths
    from either (vitest from its root, pytest from its rootdir). */
const bucketOf = (records, test) => {
	const found = bucketAt(records, test);
	if (found.bucket !== "not-found" || test.topPath === undefined) return found;
	return bucketAt(records, { ...test, path: test.topPath });
};

/** The bucket of one named test at its `path`: its matching records agree, disagree
    (`mixed`), or none exists — then the file's load failure, if any, is
    `failed-to-load`. */
const bucketAt = (records, test) => {
	const dialect = dialectOf(test);
	const matches = records.filter(dialect.matcher(test));
	if (matches.length === 0) {
		const load = dialect.loadOf(records, test);
		return load === undefined
			? { bucket: "not-found" }
			: withReason("failed-to-load", load.reason);
	}
	const outcomes = new Set(matches.map(outcomeOf));
	if (outcomes.size > 1) return { bucket: "mixed" };
	const [bucket] = outcomes;
	return bucket === "failed"
		? withReason(bucket, matches[0].failure)
		: { bucket };
};

/** A bucket with its reason, the reason left out when there is none (never blank). */
const withReason = (bucket, reason) =>
	reason === undefined ? { bucket } : { bucket, reason };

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
	{ broken, importRed, redFiles },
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
			const { bucket: found, reason } = bucketOf(records, test);
			const bucket = shownBucket(found, {
				broken,
				importRed,
				stopped,
				redLoad: inRedFile(redFiles, test),
			});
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

// ---- pytest dialect (S1-pytest-report) ----

// pytest's exit codes 2–4 (pytest.ExitCode); 0, 1 and 5 have run lines of their own.
const PYTEST_EXIT = {
	2: "collection error or interrupted",
	3: "internal error",
	4: "usage error",
};

/** A Python run's run line, from pytest's exit code. An exit 1 is red only when the
    report it promised can be read (`readable`). */
const pytestRunLine = (code, readable) => {
	if (code === 0) return "result: green";
	if (code === 5) return "result: no-tests";
	if (code === 1) {
		return readable
			? "result: red"
			: "result: broken: exit 1 (pytest: no readable report)";
	}
	const why = Object.hasOwn(PYTEST_EXIT, code)
		? PYTEST_EXIT[code]
		: "unknown exit code";
	return `result: broken: exit ${code} (pytest: ${why})`;
};

/** The run line: pytest's meanings for a Python run, else non-zero is red. */
const codeRunLine = (code, { python, promisesReport, report }) =>
	python
		? pytestRunLine(code, !promisesReport || report.records !== undefined)
		: `result: ${code === 0 ? "green" : "red"}`;

const CONFTEST_LOAD = "ImportError while loading conftest ";

/** The reasons of the report's collection error records (no class name), or undefined
    when it has none, so an exit 4 without them still reads the conftest log. */
const collectionReasons = (report) => {
	const reasons = (report.records ?? [])
		.filter((r) => r.fault && r.classname === "")
		.map((r) => pytestFaultReason(r.fault));
	return reasons.length > 0 ? reasons : undefined;
};

/** The one-line reasons of the load failures that stopped a Python run before any test
    ran: the collection error records in the report (D9) on exit 2, or on exit 4 when a
    test named by node id could not be collected ("found no collectors"; issue #4), else
    exit 4's conftest failure in the log (`conftest`, as
    no report is written); undefined for any other run. */
const loadReasons = (code, report, log) => {
	const collected = (code === 2 || code === 4) && collectionReasons(report);
	if (collected) return { reasons: collected };
	if (code !== 4 || !existsSync(log)) return undefined;
	const text = readFileSync(log, "utf-8");
	const at = text.indexOf(CONFTEST_LOAD);
	if (at < 0) return undefined;
	const conftest = pytestFaultReason({ message: "", body: text.slice(at) });
	return { reasons: [conftest], conftest };
};

/** The paths at the base and at the slice commit (from the top folder, also from a
    `--in` run folder), and a reader of a file's text. */
const treesOf = (cwd, base, commit) => {
	const filesAt = (rev) =>
		gitIn(cwd, ["ls-tree", "-r", "-z", "--full-tree", "--name-only", rev])
			.split("\0")
			.filter(Boolean);
	return {
		base,
		commit,
		baseFiles: filesAt(base),
		commitFiles: filesAt(commit),
		textAt: (rev, path) => gitIn(cwd, ["show", `${rev}:${path}`]),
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
}) => {
	if (!python || verdict !== undefined) return undefined;
	const load = loadReasons(code, report, log);
	if (!load) return undefined;
	const judged = judgeLoadErrors(load.reasons, treesOf(cwd, base, commit));
	return { ...judged, conftest: load.conftest };
};

/** The judged load records of a run that is not Python's and exited non-zero
    (js-import-red.mjs, W3a S1), or undefined when it has none. */
const jsLoadsOf = ({ code, cwd, base, commit, scratch, runDir }, report) => {
	const loads = code === 0 ? [] : jsLoadRecords(report.records ?? []);
	if (loads.length === 0) return undefined;
	return judgeJsLoads(loads, {
		trees: treesOf(cwd, base, commit),
		scratch,
		runPrefix: relative(scratch, runDir).replace(/\\/g, "/"),
	});
};

/** A run's judged load failures: `{ red, lines }`, plus `importRed` (a Python import
    red, importRedOf) in a Python run, or `redFiles` (the files whose load is red) in any
    other. */
const judgedLoads = (run, report) => {
	if (!run.python) {
		const js = jsLoadsOf(run, report);
		return {
			red: js?.red ?? false,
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
    (reportBroken), an import red (`importRed`, Python's or JS's), else the exit
    code's. */
const reportRunLine = (run, report, importRed) => {
	const broken = reportBroken(report, run.named);
	if (broken) return `${BROKEN_RUN}${broken}`;
	if (importRed) return "result: red (import)";
	return codeRunLine(run.code, { ...run, report });
};

/** A run line as `{ outcome }` (`red`, `red (import)`, `green`, `no-tests`), or
    `{ outcome: "broken", broken: <why> }`. */
const outcomeOfLine = (runLine) =>
	runLine.startsWith(BROKEN_RUN)
		? { outcome: "broken", broken: runLine.slice(BROKEN_RUN.length) }
		: { outcome: runLine.slice("result: ".length) };

/** A result's run line, the inverse of outcomeOfLine. */
const runLineOf = ({ outcome, broken }) =>
	outcome === "broken" ? `${BROKEN_RUN}${broken}` : `result: ${outcome}`;

/** What follows `log:`: the report and the named tests' results (none when no test is
    named), the load failures, a whole-run diagnostic, the guard's child diagnostics and
    the run's outcome. The guard's line wins over pytest's in a Python run
    (S2-scratch-copy); an import red wins over pytest's exit 2 or 4. An unfinished child
    record never changes the run line or a bucket (odin#22): it sets
    `childRecordsIncomplete`, which the verdicts read (reprove-pin.mjs, src/reprove-red.ts). */
const runOutcome = (run) => {
	const report = readReport(
		run.reportFile,
		run.runDir,
		run.scratch,
		namedSources(run),
	);
	const loads = judgedLoads(run, report);
	const runLine = run.verdict ?? reportRunLine(run, report, loads.red);
	const broken = runLine.startsWith(BROKEN_RUN);
	const results =
		run.named.length > 0
			? namedResults(run.reportFile, report, run.named, { broken, ...loads })
			: { report: undefined, tests: [] };
	const children = run.diagnostics ?? [];
	return {
		...results,
		loadErrors: loads.lines,
		// A pin is never re-proved red: its own `pin:` line says where a red came from.
		diagnostics: [
			...(run.expect === "green" ? [] : redElsewhere(results.tests, runLine)),
			...children,
		],
		childRecordsIncomplete: children.length > 0,
		...outcomeOfLine(runLine),
	};
};

/** The top folder and the caller's folder that the run folder and `{tests}` are placed
    by: real paths in a Python run, so a caller in a junction to the top folder runs inside
    the copy with matching `{tests}`; as given otherwise, as before S2. */
const placesOf = (top, cwd, python) =>
	python ? { top: realPath(top), cwd: realPath(cwd) } : { top, cwd };

/** Builds the scratch copy in a fresh folder of the system's temporary folder (short,
    outside the git dir), places the links and runs the command in the caller's folder of
    it (`place`, see placesOf); returns `{ code, verdict, diagnostics }`. A Python run gets a fresh guard folder and the guarded environment (D11, D18), and a
    temporary folder inside a checkout folder is broken before anything is made (D23); its
    records are judged before cleanup (`verdict`: the guard's run line, or undefined;
    `diagnostics`: its unfinished child records, see importJudgement). The
    scratch copy and the guard folder are removed whatever happens, the guard folder even
    when the scratch removal throws. */
const rerun = ({ top, place, build, links, python, run }) => {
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
		const code = runCommand(run, runDir, env);
		const judged = guard
			? importJudgement({
					recordsDir: join(guard, "records"),
					checkouts,
					exempt: [scratch, guard, ...links.map(({ target }) => target)],
					top,
				})
			: { verdict: undefined, diagnostics: [] };
		return { code, ...judged, runDir, scratch };
	} finally {
		try {
			if (scratch) removeScratch(scratch, links);
		} finally {
			if (guard) rmSync(guard, { recursive: true, force: true });
		}
	}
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

/** Where and what a call re-proves: its revisions, the copy plan and the run's places,
    every check of a broken call done before anything is built. */
const prepare = (call, callerCwd) => {
	const top = resolve(
		callerCwd,
		gitIn(callerCwd, ["rev-parse", "--show-toplevel"]).trim(),
	);
	loadOdinConfig(top); // a bad .odin/config.json breaks this gate too, never ignored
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
	const plan = languagePlan(changes, sliced, { runners, language });
	const named = { commit, base, baseRev: call.base, named: call.tests };
	const output = outputOf(cwd, named);
	const { place, links } = checkedPlaces({
		top,
		cwd,
		python,
		linkArgs: call.links,
	});
	return { top, cwd, commit, base, plan, output, python, place, links };
};

/** Runs a prepared call's command in the scratch copy: the expanded command (`runner`),
    its exit code and log, then the run's outcome (runOutcome). `tag` (`.r<i>` for run i
    of a `--repeat`) names the run's own log and report. */
const execute = (call, prepared, tag) => {
	const { top, cwd, commit, base, plan, output, python, place, links } =
		prepared;
	const named = fromRunFolder(call.tests, place);
	mkdirSync(dirname(output), { recursive: true });
	const log = `${output}${tag}.log`;
	// One neutral name for every runner: the report may be JUnit XML, Jest JSON or
	// Playwright JSON, and readReport tells them apart by content, not by the file's name.
	const reportFile = `${output}${tag}.report`;
	const selected = selectionOf(plan.tests, named, { place, python });
	const fill = (arg) => fillReport(arg, reportFile);
	const runner = call.command.flatMap((arg) =>
		arg === "{tests}" ? selected : [fill(arg)],
	);
	const env = Object.fromEntries(
		call.env.map((pair) => {
			const at = pair.indexOf("=");
			return [pair.slice(0, at), fill(pair.slice(at + 1))];
		}),
	);
	// A report or log from an earlier run is never read.
	rmSync(reportFile, { force: true });
	rmSync(log, { force: true });
	const { code, verdict, diagnostics, runDir, scratch } = rerun({
		top,
		place,
		build: { parent: base, commit, paths: plan.paths, removed: plan.removed },
		links,
		python,
		run: { args: runner, env, log, timeout: call.timeout },
	});
	const outcome = runOutcome({
		code,
		verdict,
		diagnostics,
		runDir,
		scratch,
		reportFile,
		log,
		named,
		python,
		promisesReport: call.promisesReport,
		expect: call.expect,
		cwd,
		base,
		commit,
	});
	return { runner, exit: code, log, ...outcome };
};

/** The re-proof of one call as data, the one source of its CLI text (formatReproveRed):
    `{ args, call, commit, base, header, runner?, exit?, log?, report?, tests, loadErrors,
    diagnostics, outcome, broken? }`. `args` is the call as given, `call` as parsed;
    `header` holds the copy plan's lines; `tests` one `{ id, bucket, reason? }` per named
    test; `outcome` is the run line's (`red`, `red (import)`, `green`, `no-tests` or
    `broken`, then with `broken` its why). `runner`, `exit` and `log` are absent when the
    slice changed no test, so nothing ran. With `--repeat` above 1 (reprove-repeat.mjs)
    the result adds `repeats` and `durationMs`, each test its `runs`, and the outcome
    may be `flaky`. A broken call throws (ReproveUsageError for
    one the parser rejects), never returns a result. `cwd` is read as a process started
    in it reads its cwd (cwdPath), so a folder named through a symlink (macOS's /var) or
    an 8.3 alias is the repository's folder, as it is for the CLI. */
export const runReproveRed = ({ args, cwd }) => {
	const call = parseArgs(args);
	const prepared = prepare(call, cwdPath(cwd));
	const { commit, base, plan } = prepared;
	const result = { args: [...args], call, commit, base, header: plan.lines };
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
			outcome: "no-tests",
			...noRuns(call.repeat ?? 1),
		};
	}
	const runOnce = (tag) => execute(call, prepared, tag);
	return { ...result, ...repeated(call.repeat ?? 1, runOnce) };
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
		process.stderr.write(`reprove-red: broken: ${detail}\n`);
		process.exitCode = 2;
	}
}
