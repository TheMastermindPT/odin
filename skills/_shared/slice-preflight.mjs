// slice-preflight.mjs — the deterministic checks a committed slice candidate passes
// before any reviewer runs (candidate-workflow.md **Lanes**). It needs no test runner:
// every test the slice's Test Contract names exists in the candidate commit, by file
// and title, or for a whole-file test (no title named) as a file the slice changed
// (a pin's file need only exist); a behavior with no Test line has at least one test
// titled `<id>: …` that the slice added or changed (changed-tests.mjs; an unchanged one is
// named in a `diagnostic:` line, one that cannot be told in an `unchecked:` line; a pin's
// may be unchanged; one unchanged since another slice was accepted with it is that slice's,
// counted in a `diagnostic:` line, accepted-tests.mjs); every Expected-red revision resolves; every evidence
// log exists and names the slice's base or candidate. In a `.py` test file a title is a
// definition, never a string: `def <fn>(` (with `class` lines for `A::fn`), and a
// behavior's own tests are the functions `test_<id>` or `test_<id>_<more>` (D30, D31 of
// the Python-support design, S3-preflight-python). Contract paths resolve against
// the repository root, never the run folder. The base must be an ancestor of the
// candidate; the slice may span several commits. It also prints the re-proof plan for
// reprove-red.mjs, always with a `--base` (pins are never re-proved), each line ending
// in the runner (`--link <folder> -- <runner> ... {report} {tests}`), chosen by runners.mjs,
// the one owner of runner selection. When none is
// found, the lines stop before `--` and one `diagnostic: reprove lines need a runner`
// line says why, so a line is never mistaken for a complete call. Each line is quoted for
// a POSIX shell (shell-word.mjs): a word holding spaces or a `'` (a test title) is
// single-quoted, so the line is pasted after `odin reprove-red` unchanged. The tests of
// one JS/TS file that would make the same run share a line (reprove-groups.mjs); a pytest
// test always has its own. A behavior's whole-file tests make one line per language, each with `--language python|other` and
// its own runner, so a slice with tests in Python and another language re-proves both
// (odin#3). A path of neither language (a data file) joins no line beside them; a
// behavior of such paths only makes one line without `--language`.
//
// For a feature slice it also checks the tests earlier approved slices proved themselves
// with (earlier-proofs.mjs): a lost one, or a touched one without a `- Touches` line, is
// a finding; an acknowledged touch, a rename to a live test and a retirement the approved
// contract names make the outcome partial. A test of its own that a later accepted slice
// renamed or retired is settled the same way (proof-lineage.mjs). Each touched test's plain
// green re-run command is printed as a `rerun-earlier:` line, never as a `reprove:` line
// (reprove-red expects a test to fail at the base).
//
// A refactor pin (`Expected red: none — refactor pin`, refactor-pins.mjs) is never a
// `reprove:` line: its tests are re-proved green at the base by `reprove-pin:` lines
// (`--expect green`, always on the slice's base) and run green at the candidate by
// `rerun-pin:` lines. Its test may be new, changed or untouched; one lost at the
// candidate (file missing, title missing or only commented, skipped or gated) is a
// `refactor-pin-lost:` finding. A contract of refactor pins only, in a slice that
// changes no non-test source, gets a `diagnostic: a pin-first slice with no refactor`.
//
// A test in a JS/TS file ast-grep cannot read is only `unchecked:`, so its proof must be a
// recorded run: a plain pin's test there, and an earlier slice's, with a `- Touches` line
// or not (no finding for that alone), get a `reprove-pin:` line too, on the candidate
// itself (`--base` is the candidate), where all it imports is. So does a plain pin whose
// title stands only in a call Odin does not know (`itSlow("B1: ...")`).
//
// A throwaway spike's marker on a line the slice adds outside `.odin/` is a
// `spike-marker: <file>:<line>` finding unless `secrets.allow` accepts it
// (spike-markers.mjs).
//
// CLI, run only as the entry point, inside the repository:
//   node slice-preflight.mjs --artifact <brief.md> --slice <slice-id>
//                            --base <rev> --candidate <rev> [--evidence <path>]...
// Prints `preflight: clean` (exit 0), `preflight: partial` (exit 0: some Test lines
// could not be read and are listed as `unchecked:`, never reported clean; so is a behavior
// ID that stands twice in the contract, or an item meant as a behavior that is not read as
// one, `contract line <n>: ...` (contract-faults.mjs); and so is each
// Python file the ast facts could not decide for, `<path>: python unavailable: <why>;
// text scanner used`, `<path>: unsure: <why>; text scanner used` or `<path>: broken:
// <why>`, facts/python-tests.mjs; each JS/TS file ast-grep cannot read,
// facts/js-decide.mjs) or
// `preflight: findings` (exit 1), then `finding:`, `unchecked:`, `diagnostic:`,
// `reprove:`, `reprove-pin:`, `rerun-earlier:` and `rerun-pin:` lines. A broken call prints `slice-preflight: broken: <detail>` on stderr
// and exits 2, never a result; a `.odin/config.json` that cannot be used (odin-config.mjs)
// is one, and so is a slice with JS/TS tests and no usable ast-grep. A contract of TDD-exempt items only (a docs slice) is
// checked like any other, with a `diagnostic:` line saying so and no `reprove:` lines;
// a contract with neither behaviors nor exemptions is a broken call.
//
// Importable: parseTestContract, pythonNodeIds (pure); runPreflight (the checks as data,
// the same result the CLI prints; throws on a broken call).

import { readFileSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { acceptedTests } from "./accepted-tests.mjs";
import { appStartNotes } from "./app-start.mjs";
import { sinceBase } from "./changed-tests.mjs";
import { earlierProofs, testFilesNamed } from "./earlier-proofs.mjs";
import { locatedTests, runFactsShadow } from "./facts/shadow.mjs";
import { testFacts } from "./facts/test-facts.mjs";
import { isMain } from "./is-main.mjs";
import { loadOdinConfig } from "./odin-config.mjs";
import { proofLineage } from "./proof-lineage.mjs";
import {
	missingPinFile,
	noRefactorDiagnostic,
	refactorPinOutcome,
	rerunPinLines,
} from "./refactor-pins.mjs";
import { lastName, renameHistory } from "./rename-history.mjs";
import {
	computedHint,
	describeTitlesIn,
	git,
	holdsIn,
	idsIn,
	onlyRunTells,
	queueTests,
	repoViews,
	resolveTestPath,
	titlesIn,
} from "./repo-view.mjs";
import { groupedLines } from "./reprove-groups.mjs";
import { languageOfPath } from "./reprove-language.mjs";
import { isJs, runnerTail } from "./runners.mjs";
import { shellLine } from "./shell-word.mjs";
import { earlierSlices, once, sliceNames } from "./slice-order.mjs";
import { isTest } from "./source-vocab.mjs";
import { spikeMarkerFindings } from "./spike-markers.mjs";
import { parseTestContract } from "./test-contract.mjs";
import { isPython, isTitledBy, pythonNodeIds } from "./test-titles.mjs";

// The parser lives in test-contract.mjs, which owns the Test line grammar.
export { parseTestContract, pythonNodeIds };

/** The full SHA of `rev` as a commit, or null when it does not name one. */
const commitOf = (root, rev) => {
	const res = git(root, [
		"rev-parse",
		"--verify",
		"--quiet",
		"--end-of-options",
		`${rev}^{commit}`,
	]);
	return res.status === 0 ? res.stdout.trim() : null;
};

const OPTIONS = {
	"--artifact": "artifact",
	"--slice": "slice",
	"--base": "base",
	"--candidate": "candidate",
};

/** The value after `flag`; throws when the flag is unknown or has no value. */
const flagValue = (flag, value) => {
	if (flag !== "--evidence" && !(flag in OPTIONS))
		throw new Error(`unknown option: ${flag}`);
	if (value === undefined || value.startsWith("--"))
		throw new Error(`${flag} needs a value`);
	return value;
};

const parseArgs = (argv) => {
	const options = { evidence: [] };
	for (let i = 0; i < argv.length; i += 2) {
		const value = flagValue(argv[i], argv[i + 1]);
		if (argv[i] === "--evidence") options.evidence.push(value);
		else options[OPTIONS[argv[i]]] = value;
	}
	const missing = Object.keys(OPTIONS).find(
		(flag) => options[OPTIONS[flag]] === undefined,
	);
	if (missing) throw new Error(`${missing} is required`);
	return options;
};

/** The finding for one test at its resolved file, or null when it holds. A titled test
    needs its title in the file (one the facts cannot tell is listed as unchecked
    instead); a whole-file test of a non-pin behavior needs the slice
    to have changed the file, since no title says what the slice wrote. */
const resolvedFinding = (repo, b, { title, path: written }, path) => {
	if (title === undefined)
		return b.pin || repo.changed.has(path)
			? null
			: `untouched-test-file: ${b.id} ${written}`;
	return holdsIn(repo, path, title) === false
		? `missing-test-title: ${b.id} ${written} :: ${title}${computedHint(repo, [path])}`
		: null;
};

/** The finding and diagnostic of a test found at `path`: a refactor pin's own checks
    (refactor-pins.mjs), else resolvedFinding. */
const foundOutcome = (repo, b, test, path) =>
	b.refactorPin
		? refactorPinOutcome(repo, b, test, path)
		: { finding: resolvedFinding(repo, b, test, path) };

/** The finding and diagnostics for one contract test at the candidate. */
const testOutcome = (repo, b, test) => {
	const where = resolveTestPath(repo, test.path);
	if (where.missing)
		return {
			finding: b.refactorPin
				? missingPinFile(b, test)
				: `missing-test-file: ${b.id} ${test.path}`,
		};
	if (where.ambiguous)
		return {
			finding: `ambiguous-test-path: ${b.id} ${test.path} (${where.ambiguous.join(", ")})`,
		};
	const found = foundOutcome(repo, b, test, where.path);
	return {
		finding: found.finding,
		diagnostic: [
			where.also.length
				? `test path ${test.path} resolved to ${where.path} (also matched ${where.also.join(", ")})`
				: null,
			found.diagnostic,
		],
	};
};

/** The test files the slice changed that `repo` holds. */
const changedTests = (repo) =>
	[...repo.changed].filter((path) => isTest(path) && repo.tree.has(path));

/** A behavior's tests when its contract names none: the titles starting with its ID in
    the test files changed since the base. Another feature's tests may hold the same ID
    (standingTests). */
const testsById = (repo, b) =>
	changedTests(repo).flatMap((path) =>
		titlesIn(repo, path, b.id).map((title) => ({ title, path })),
	);

/** A diagnostic per describe titled by a behavior's ID in the test files the slice
    changed, when the behavior has no Test line: such a title is no test (odin#68). */
const describeNotes = (repo, b) =>
	b.hasTest
		? []
		: changedTests(repo).flatMap((path) =>
				describeTitlesIn(repo, path, b.id).map(
					(title) =>
						`${b.id}: describe title "${title}" in ${path} is not a test; title the tests inside it "${b.id}: ..." to re-prove them`,
				),
			);

/** The pytest node ids a Python title names in the file a contract path resolves to at
    the candidate, the title itself when it resolves to none. */
const resolvedIds = (repo, written, title) => {
	const { path } = resolveTestPath(repo, written);
	return path === undefined ? [title] : idsIn(repo, path, title);
};

/** The pytest node ids a Python test of `b` names. A name on a Test line that is one of
    them as it stands is that function outside a class, whatever methods share it. */
const idsOf = (repo, b, { path, title }) => {
	const ids = resolvedIds(repo, path, title);
	return b.hasTest && ids.includes(title) ? [title] : ids;
};

/** A test with its Python title made a full pytest node id: one test per id, read from
    the file its path resolves to (a bare file name finds `tests/test_x.py`). */
const qualified = (repo, b, test) =>
	test.title !== undefined && isPython(test.path)
		? idsOf(repo, b, test).map((title) => ({ ...test, title }))
		: [test];

/** The tests found by a behavior's ID that may stand for it: the ones the slice added or
    changed (changed-tests.mjs), the ones left out told in `unchanged`, and the ones that
    `isOthers` says are another slice's (accepted-tests.mjs) left out too. One
    that cannot be told is kept, and listed as unchecked (`unsure`). */
const standingTests = (repo, b, found, isOthers) => {
	const told = found
		.map((test) => ({
			test,
			shown: `${test.path} :: ${test.title}`,
			...sinceBase(repo, test.path, test.title),
		}))
		.filter(({ test, state }) => state === "unchanged" || !isOthers(test));
	const inState = (state) => told.filter((t) => t.state === state);
	return {
		tests: told.filter((t) => t.state !== "unchanged").map((t) => t.test),
		unchanged: inState("unchanged").map(
			({ shown }) =>
				`${b.id}: unchanged since the base, so it does not stand for ${b.id}: ${shown} (if it should, name its title on a Test line)`,
		),
		unsure: inState("unsure").map(
			({ shown, why }) =>
				`${b.id}: cannot tell whether ${shown} changed since the base (${why})`,
		),
	};
};

/** What to write on the Test line of `b` when it names the Python test `title` without
    its class and several classes of the file at `path` have one (`ids`). */
const classToName = (b, { title, path }, ids) =>
	`name ${ids.map((id) => `\`${id}\``).join(" or ")} on the Test line of ${b.id}: ${path} has ${ids.length} tests called ${title}`;

/** `{ tests, fix }` per Python title of `written` that names several tests: their ids, and
    classToName. Tests named after the behavior's own ID are left out: each one of them
    stands for it. */
const unnamedTests = (repo, b, written) =>
	written
		.filter(({ title, path }) => title !== undefined && isPython(path))
		.filter(({ title, path }) => !isTitledBy(title, b.id, path))
		.flatMap((test) => {
			const ids = idsOf(repo, b, test);
			if (ids.length < 2) return [];
			const tests = ids.map((id) => `${test.path}::${id}`);
			return [{ tests, fix: classToName(b, test, ids) }];
		});

/** The behavior with its tests: the contract's, or else the ones found by ID, which for a
    behavior that is no pin of either kind must be the slice's own (standingTests);
    `unnamed` says which of its Test lines do not tell one test. */
const withTests = (repo, b, isOthers) => {
	const written = b.hasTest ? b.tests : testsById(repo, b);
	const tests = written.flatMap((test) => qualified(repo, b, test));
	const mayBeOld = b.hasTest || b.pin || b.refactorPin;
	return {
		...b,
		unnamed: b.pin ? [] : unnamedTests(repo, b, written),
		...(mayBeOld ? { tests } : standingTests(repo, b, tests, isOthers)),
	};
};

/** True when a behavior has no test, and not because later slices retired it. */
const hasNoTest = (b) => b.tests.length === 0 && !b.isSettled;
/** The finding and diagnostic outcomes for one behavior at the candidate. A behavior
    with neither a Test line nor a changed test titled by its ID has no test. The tests
    found by ID of a refactor pin get its own checks, so a skipped one is lost. */
const behaviorOutcomes = (repo, b) => {
	const checked = () => b.tests.map((test) => testOutcome(repo, b, test));
	if (b.hasTest) return checked();
	if (hasNoTest(b)) {
		const hint = computedHint(repo, changedTests(repo));
		return [{ finding: `no-test-line: ${b.id}${hint}` }];
	}
	if (b.refactorPin) return checked();
	return (b.lost ?? []).map(({ path, title }) => ({
		finding: `missing-test-title: ${b.id} ${path} :: ${title}`,
	}));
};

const shownTest = ({ file, test }) =>
	[file, test].filter((part) => part !== undefined).join(" :: ");

/** What each line of a later slice (`hops`) did to an own test, told. */
const settledNotes = (hops) =>
	hops
		.filter(({ kind }) => kind !== "touch")
		.map(({ kind, from, to, by }) =>
			kind === "retire"
				? `own test retired by the later slice ${by.shown}: ${shownTest(from)}`
				: `own test renamed by the later slice ${by.shown}: ${shownTest(from)} -> ${to.test}`,
		);

/** One own test of `b` that `own.start` holds (proof-lineage.mjs ownTests), at the
    candidate: `{ tests, notes, isLost }`, the test when it passes or no line settles it,
    its renamed one, or none when it is retired. */
const settledTest = (repo, own, b, test) => {
	const { path } = resolveTestPath(own.start, test.path);
	const kept = { tests: [test], notes: [], isLost: false };
	if (!testOutcome(repo, b, test).finding) return kept;
	const end =
		path === undefined
			? null
			: own.settle({
					file: path,
					...(test.title === undefined ? {} : { test: test.title }),
				});
	if (end === null) return { ...kept, isLost: true };
	return {
		tests: end.retired ? [] : [{ title: end.test.test, path: end.test.file }],
		notes: settledNotes(end.hops),
		isLost: false,
	};
};

/** The behavior with its tests at the candidate after the slices built since (`own`). The
    tests are read from the view that still holds them all, each settled on its own. Those
    of a behavior with no Test line may be gone while one of them still passes, as without
    later slices; `lost` holds them when none does. `isOthersIn(view, tip)` gives withTests'
    `isOthers` for a view and its commit. */
const withSettled = ({ repo, candidate, own, isOthersIn }, b) => {
	const now = () => withTests(repo, b, isOthersIn(repo, candidate));
	if (own === null) return now();
	const before = withTests(own.start, b, isOthersIn(own.start, own.at));
	if (before.tests.length === 0) return now();
	const settled = before.tests.map((test) => settledTest(repo, own, b, test));
	const isHeld = settled.some((s) => !s.isLost && s.notes.length === 0);
	const isByTitle = b.hasTest || b.refactorPin;
	const lost = settled.filter((s) => s.isLost).flatMap((s) => s.tests);
	return {
		...before,
		tests: settled
			.filter((s) => isByTitle || !s.isLost)
			.flatMap((s) => s.tests),
		lost: isByTitle || isHeld ? [] : lost,
		isSettled: settled.some((s) => s.notes.length > 0),
		notes: settled.flatMap((s) => s.notes),
	};
};

/** Findings and diagnostics for the contract's tests at the candidate, plus the
    behaviors with the tests found by ID filled in (the re-proof plan needs them). `place`
    is withSettled's. */
const testChecks = (place, behaviors) => {
	const { repo } = place;
	const resolved = behaviors.map((b) => withSettled(place, b));
	const outcomes = resolved.flatMap((b) => [
		...behaviorOutcomes(repo, b),
		{
			diagnostic: [
				...(b.notes ?? []),
				...(b.unchanged ?? []),
				...b.unnamed.map(({ fix }) => fix),
				...describeNotes(repo, b),
			],
		},
	]);
	const unique = (key) => [
		...new Set(outcomes.flatMap((o) => [o[key]].flat()).filter(Boolean)),
	];
	return {
		findings: unique("finding"),
		diagnostics: unique("diagnostic"),
		behaviors: resolved,
		settled: resolved.filter((b) => b.isSettled).length,
	};
};

/** Findings for Expected-red revisions that do not resolve. */
const redFindings = (root, behaviors) =>
	behaviors.flatMap((b) =>
		b.redAt
			.filter((sha) => commitOf(root, sha) === null)
			.map((sha) => `unresolved-red-revision: ${b.id} ${sha}`),
	);

/** Findings for evidence logs: missing, or naming neither the base nor the candidate. */
/** True when `text` names a revision that is a prefix of one of `shas`. */
const namesRevision = (text, shas) =>
	(text.toLowerCase().match(/\b[0-9a-f]{7,40}\b/g) ?? []).some((t) =>
		shas.some((sha) => sha.startsWith(t)),
	);

/** The finding for one evidence log (read from `cwd`, named as given), or null when it
    exists and names the slice. */
const evidenceFinding = (path, shas, cwd) => {
	const stat = statSync(resolve(cwd, path), { throwIfNoEntry: false });
	if (!stat) return `missing-evidence: ${path}`;
	if (!stat.isFile()) throw new Error(`evidence is not a file: ${path}`);
	return namesRevision(readFileSync(resolve(cwd, path), "utf-8"), shas)
		? null
		: `evidence-unbound: ${path}`;
};

const evidenceFindings = (paths, shas, cwd) =>
	paths.map((path) => evidenceFinding(path, shas, cwd)).filter(Boolean);

/** The whole-file calls of `paths`: one per language (languageOfPath, the rule the run
    reads), each with `--language`, so a re-proof never mixes Python and another runner
    (odin#3), the tests no JavaScript runner can run (Go) in one of their own. A path of
    neither language (a data file, a `src/test/` resource) joins no call beside a test of
    either language: no runner is known for it (runners.mjs), and the call would lose its
    own. A contract of such paths only keeps one call without `--language`. */
const wholeFileCalls = (call, paths) => {
	const calls = ["python", "other"].flatMap((language) => {
		const own = paths.filter((path) => languageOfPath(path) === language);
		// A test no JavaScript runner can run (Go) never takes the runner from one it can.
		const groups =
			language === "python"
				? [own]
				: [own.filter(isJs), own.filter((path) => !isJs(path))];
		return groups
			.filter((group) => group.length > 0)
			.map((group) => ({
				words: [...call, "--language", language],
				paths: group,
			}));
	});
	if (calls.length > 0 || paths.length === 0) return calls;
	return [{ words: call, paths }];
};

/** One behavior's reprove-red.mjs calls on one revision: a `--test` per titled test,
    and per language one call without `--test` (every test of that language the slice
    changed) for whole-file tests, each `{ words, paths }` (the test files it runs). */
const reproveAt = (candidate, b, sha) => {
	const call = ["--commit", candidate, "--base", sha];
	const titled = b.tests.filter((t) => t.title !== undefined);
	const whole = b.tests.filter((t) => t.title === undefined);
	return [
		...titled.map(({ title, path }) => ({
			words: [...call, "--test", `${path}::${title}`],
			paths: [path],
		})),
		...wholeFileCalls(
			call,
			whole.map((t) => t.path),
		),
	];
};

// How an ambiguous runner is settled: the line never guesses one (runners.mjs).
const AMBIGUOUS_FIX =
	'give the config a literal testDir, or name its runner in .odin/config.json "runners"';

/** reprove-red.mjs calls for `behaviors`' tests, each `lead` words first, on each named
    red revision or else on the slice's base, so a slice of several commits re-proves all
    of them; each ends in its runner (runners.mjs), else one `runner` diagnostic per
    reason says why, one names a test whose Vitest config cannot be told, and one a test
    whose app the line does not build (app-start.mjs): `{ reprove, runner }`, without the `reprove: ` / `diagnostic: `
    prefixes, `reprove` a map of each line to the ids of the behaviors it proves (none for
    a test with no `id`). Each line is quoted for a POSIX shell (shell-word.mjs), so a
    title with spaces stays one word. `repo` is the repository root and its checked
    .odin/config.json, `revs` the slice's `{ candidate, base }`. */
const reprovePlan = (
	{ root, config },
	{ candidate, base },
	behaviors,
	lead,
) => {
	const calls = behaviors.flatMap((b) =>
		(b.redAt.length ? b.redAt : [base]).flatMap((sha) =>
			reproveAt(candidate, b, sha).map((call) => ({ ...call, id: b.id })),
		),
	);
	const reprove = new Map();
	const whys = new Set();
	for (const { words, paths, id } of calls) {
		const {
			tail = [],
			why,
			ambiguous,
			fix = AMBIGUOUS_FIX,
			note: configNote,
		} = runnerTail(root, paths, { config });
		const line = shellLine([...lead, ...words, ...tail]);
		const ids = reprove.get(line) ?? new Set();
		reprove.set(line, id === undefined ? ids : ids.add(id));
		if (why)
			whys.add(
				`reprove lines need a runner: append -- <runner> with {report} and {tests} (${why})`,
			);
		if (ambiguous) whys.add(`runner ambiguous: ${ambiguous}; ${fix}`);
		if (configNote) whys.add(configNote);
		if (tail.length > 0)
			for (const note of appStartNotes({ root, config }, paths, tail))
				whys.add(note);
	}
	return { reprove, runner: [...whys] };
};

/** The calls of one kind of plan (`red` or `pin`), each `{ kind, line, behaviors }`. */
const callsOf = (kind, reprove) =>
	[...reprove].map(([line, ids]) => ({ kind, line, behaviors: [...ids] }));

/** The plain pins (`none - pin`), each with its titled tests that ast-grep did not find:
    their file cannot be read, or a call Odin does not know has the title. A pin whose test
    is found owes no run; here only a run can tell. */
const unreadPins = (repo, behaviors) => {
	const isOwed = ({ title, path: written }) => {
		const { path } = resolveTestPath(repo, written);
		return (
			title !== undefined &&
			path !== undefined &&
			onlyRunTells(repo, path, title)
		);
	};
	return behaviors
		.filter((b) => b.pin && !b.refactorPin)
		.map(({ id, tests }) => ({ id, tests: tests.filter(isOwed) }));
};

/** The re-proof plans of a contract: red calls for its behaviors that are no pin of
    either kind, `--expect green` calls on the slice's base for its refactor pins and on
    the candidate for `unread` (unreadPins, and earlier-proofs.mjs `owed` with no `id`: no
    behavior of this contract), and the runner's diagnostics of both: `{ reprove,
    reprovePin, calls, runner }`: the first two are the lines to run, the tests of one
    JS/TS file joined (reprove-groups.mjs), `calls` one line per test of both with the
    behaviors each proves (callsOf). */
const reprovePlans = (repo, revs, behaviors, unread) => {
	const red = reprovePlan(
		repo,
		revs,
		behaviors.filter((b) => !b.pin && !b.refactorPin),
		[],
	);
	const pins = reprovePlan(
		repo,
		revs,
		[
			...behaviors
				.filter((b) => b.refactorPin)
				.map((b) => ({ ...b, redAt: [] })),
			// On the candidate itself: a base may lack a module the test's file imports.
			...unread.map((b) => ({ ...b, redAt: [revs.candidate] })),
		],
		["--expect", "green"],
	);
	return {
		reprove: groupedLines([...red.reprove.keys()]),
		reprovePin: groupedLines([...pins.reprove.keys()]),
		calls: [...callsOf("red", red.reprove), ...callsOf("pin", pins.reprove)],
		runner: [...new Set([...red.runner, ...pins.runner])],
	};
};

/** Throws unless the base is an ancestor of the candidate: a slice of several commits
    is fine, a base from another line of history is a broken call. */
const requireAncestor = (root, base, candidate, options) => {
	const ancestry = git(root, ["merge-base", "--is-ancestor", base, candidate]);
	if (ancestry.status === 1)
		throw new Error(
			`--base ${options.base} is not an ancestor of --candidate ${options.candidate}`,
		);
	if (ancestry.status !== 0)
		throw new Error(`git merge-base failed: ${ancestry.stderr.trim()}`);
};

/** The repository root and the full base and candidate SHAs; throws when any is missing. */
const resolveRepo = (cwd, options) => {
	const top = git(cwd, ["rev-parse", "--show-toplevel"]);
	if (top.status !== 0) throw new Error("not inside a git repository");
	const root = top.stdout.trim();
	const commit = (flag, rev) => {
		const sha = commitOf(root, rev);
		if (sha === null) throw new Error(`${flag} ${rev} does not name a commit`);
		return sha;
	};
	const candidate = commit("--candidate", options.candidate);
	const base = commit("--base", options.base);
	if (candidate === base)
		throw new Error(
			"--candidate equals --base: the slice has no commit of its own",
		);
	requireAncestor(root, base, candidate, options);
	return { root, candidate, base };
};

const contractLine = ({ line, problem }) => `contract line ${line}: ${problem}`;

/** The slice's behaviors, and as `unread` what in its contract no test would answer for
    (contract-faults.mjs): never clean, and no finding either, since the contract may be
    approved already. Throws when the contract has neither a behavior nor a TDD exemption;
    one of TDD-exempt items only (a docs slice) has no behaviors and is checkable. */
const loadBehaviors = (options, cwd) => {
	const { behaviors, exempt, faults, doubts } = parseTestContract(
		readFileSync(resolve(cwd, options.artifact), "utf-8"),
		options.slice,
	);
	const unread = faults.map(contractLine);
	if (behaviors.length === 0 && exempt.length === 0)
		throw new Error(
			[
				`\`### Test Contract: ${options.slice}\` has no Behavior entries and no TDD-exempt item`,
				...unread,
			].join("; "),
		);
	return {
		behaviors,
		unread,
		diagnostics: [
			...(behaviors.length
				? []
				: [
						"every item of the contract is TDD-exempt: no test to check or re-prove",
					]),
			...doubts.map(contractLine),
		],
	};
};

/** Where a contract path missing in a view was renamed to by the base's `history`
    (rename-history.mjs lastName), or null. */
const renamedIn = (history) => (view, written) =>
	history().error ? null : lastName(history(), view.tree, written);

/** findings, else partial when anything stays to be checked by hand (an unreadable Test
    line, an acknowledged touch of an earlier proof, an own test a later slice settled), else
    clean. */
const headline = (findings, pending) => {
	if (findings.length) return "findings";
	return pending ? "partial" : "clean";
};

const REQUIRED_OPTIONS = ["artifact", "slice", "base", "candidate", "cwd"];

/** The result with what the facts session `facts` noted (a text scanner answer used for
    Python, a file its parser cannot read) listed as unchecked: such a run is never clean. */
const withFactsNotes = (result, facts) => {
	const notes = facts.notes().map(({ path, why }) => `${path}: ${why}`);
	if (notes.length === 0) return result;
	return {
		...result,
		outcome: result.outcome === "clean" ? "partial" : result.outcome,
		unchecked: [...result.unchecked, ...notes],
	};
};

/** The checks of one call, with the diagnostics in their print order: the contract's and
    the tests' (`checks`) before the re-proof plan, the runner's (`runner`) after it.
    Python and JS/TS tests are read through one facts session (facts/test-facts.mjs), its
    venvs looked up where the runners are. Throws on a broken call, and when a JS/TS test
    is asked about and there is no ast-grep to read it (facts/js-session.mjs). */
const preflight = (options, cwd) => {
	const repo = resolveRepo(cwd, options);
	const config = loadOdinConfig(repo.root);
	const facts =
		options.facts ??
		testFacts({
			root: repo.root,
			venvRoot: options.runnerRoot ?? repo.root,
			facts: config.facts,
		});
	const views = repoViews(repo.root, repo.base, repo.candidate, facts);
	const result = checks(options, cwd, { ...repo, config, views });
	if (config.facts.shadow)
		runFactsShadow({ root: repo.root, facts }, locatedTests(views));
	return withFactsNotes(result, facts);
};

/** The checks of one call in the resolved repository, under its `config`, reading
    its `views` (preflight). */
const checks = (options, cwd, { root, candidate, base, config, views }) => {
	const { behaviors, unread, diagnostics } = loadBehaviors(options, cwd);
	const artifact = resolve(cwd, options.artifact);
	const order = earlierSlices({ artifact, slice: options.slice, root, base });
	const renames = once(() => renameHistory(root, base));
	// Every test file this run asks about goes in the facts' first call: the
	// changed ones (repoViews) and the ones its own and the earlier slices' files name,
	// followed to where a later commit renamed them (earlier-proofs.mjs follows them too).
	queueTests(
		views,
		testFilesNamed([artifact, ...order.owners]),
		renamedIn(renames),
	);
	const call = {
		...options,
		artifact,
		root,
		base,
		candidate,
		cwd,
		views,
		order,
	};
	const lineage = proofLineage(call);
	const accepted = acceptedTests(call);
	const tests = testChecks(
		{
			repo: views.candidate,
			candidate,
			own: lineage.ownTests(sliceNames(options.slice, artifact)),
			isOthersIn: (view, tip) => (test) => accepted.isOthers(view, tip, test),
		},
		behaviors,
	);
	const ofOthers = accepted.told();
	const earlier = earlierProofs({ ...call, config, lineage, renames });
	const findings = [
		...tests.findings,
		...redFindings(root, behaviors),
		...evidenceFindings(options.evidence, [base, candidate], cwd),
		...earlier.findings,
		...spikeMarkerFindings(
			{ root, base, candidate },
			views.candidate.changed,
			config.secrets.allow,
		),
	];
	const unchecked = [
		...unread,
		...tests.behaviors.flatMap((b) => [
			...b.unchecked.map((u) => `${b.id} line ${u.line}: ${u.text}`),
			...(b.unsure ?? []),
		]),
	];
	// Runners only: a snapshot worktree lacks the caller's gitignored installs
	// (node_modules, .venv), while everything else stays read from `root`.
	const runners = { root: options.runnerRoot ?? root, config };
	const plan = reprovePlans(runners, { candidate, base }, tests.behaviors, [
		...unreadPins(views.candidate, tests.behaviors),
		{ tests: earlier.owed },
	]);
	const rerunPin = rerunPinLines(runners, tests.behaviors, (written) =>
		resolveTestPath(views.candidate, written),
	);
	return {
		outcome: headline(
			findings,
			unchecked.length + earlier.acknowledged + tests.settled,
		),
		ownSettled: tests.settled,
		base,
		candidate,
		findings,
		unchecked,
		checks: [
			...diagnostics,
			...tests.diagnostics,
			...ofOthers.notes,
			...noRefactorDiagnostic(behaviors, views.candidate.changed),
			...earlier.diagnostics,
		],
		runner: [...plan.runner, ...rerunPin.diagnostics],
		reprove: plan.reprove,
		reprovePin: plan.reprovePin,
		calls: plan.calls,
		unnamed: tests.behaviors.flatMap(({ id, unnamed }) =>
			unnamed.map((one) => ({ behavior: id, ...one })),
		),
		rerunPin: rerunPin.lines,
		earlierProofs: earlier.entries,
		otherSlices: ofOthers.others,
	};
};

/** The preflight of one slice as data: `{ outcome: "clean" | "partial" | "findings",
    base, candidate (full SHAs), findings, unchecked, diagnostics, reprove, reprovePin,
    rerunPin, calls, unnamed, earlierProofs, otherSlices, ownSettled }`, each list without its CLI prefix
    (`finding: `, `unchecked: `, `diagnostic: `, `reprove: `, `reprove-pin: `, `rerun-pin: `);
    `reprove` and `reprovePin` name every test of one JS/TS file in one line
    (reprove-groups.mjs); `calls` is both plans with one line per test, each `{ kind, line,
    behaviors }` with the ids it proves, since the record is asked test by test; `unnamed` is `{ behavior, tests, fix }` per Test line that names several Python
    tests, `tests` their `--test` ids and `fix` what to write on the line;
    `earlierProofs` is earlier-proofs.mjs's entries, `otherSlices` the tests found by ID that
    are left to other accepted slices (accepted-tests.mjs `told().others`), and
    `ownSettled` counts the behaviors whose own tests a later slice renamed or retired.
    `artifact` and `evidence` paths resolve from `cwd` and are named as given. The
    optional absolute `runnerRoot` is where the re-proof lines' runners are looked
    up (default: the repository root of `cwd`). The optional `facts` is the facts session
    to read the tests with (facts/session.mjs; default: a new one over the repository, its
    venvs looked up where the runners are). Throws on a broken call (a missing
    option, no repository, an unknown revision, a contract that cannot be read); it
    never returns a result for one. */
export const runPreflight = ({ evidence = [], ...options }) => {
	const missing = REQUIRED_OPTIONS.find(
		(key) => typeof options[key] !== "string",
	);
	if (missing) throw new Error(`runPreflight: ${missing} is required`);
	const { runnerRoot } = options;
	if (runnerRoot !== undefined && !isAbsolute(runnerRoot))
		throw new Error("runPreflight: runnerRoot must be an absolute path");
	const { checks, runner, ...result } = preflight(
		{ ...options, evidence },
		options.cwd,
	);
	return { ...result, diagnostics: [...checks, ...runner] };
};

const prefixed = (prefix, lines) => lines.map((line) => `${prefix}: ${line}`);

/** The CLI's stdout and exit code for `argv`, run in `cwd`; throws on a broken call. */
const runCli = (argv, cwd) => {
	const r = preflight(parseArgs(argv), cwd);
	const lines = [
		`preflight: ${r.outcome}`,
		...prefixed("finding", r.findings),
		...prefixed("unchecked", r.unchecked),
		...prefixed("diagnostic", r.checks),
		...prefixed("reprove", r.reprove),
		...prefixed("reprove-pin", r.reprovePin),
		...prefixed(
			"rerun-earlier",
			r.earlierProofs.filter((p) => p.rerun).map((p) => p.rerun),
		),
		...prefixed("rerun-pin", r.rerunPin),
		...prefixed("diagnostic", r.runner),
	];
	return {
		text: lines
			.map(
				(l) => `${l}
`,
			)
			.join(""),
		exitCode: r.findings.length ? 1 : 0,
	};
};

if (isMain(import.meta.url)) {
	try {
		const { text, exitCode } = runCli(process.argv.slice(2), process.cwd());
		process.stdout.write(text);
		process.exitCode = exitCode;
	} catch (error) {
		// A broken call never prints a result (degrade-distinguishes-broken).
		const detail = String(error?.message ?? error).split("\n")[0];
		process.stderr.write(`slice-preflight: broken: ${detail}\n`);
		process.exitCode = 2;
	}
}
