// ratchet-selftest.ts: `odin ratchet --selftest` (Graduate-to-Rule, D5, R3-J). Each rule
// ratchet's planted-violation test, `.odin/rules/tests/<id>-test.yml` (plain YAML Odin
// never parses), runs with `ast-grep test` over the WORKING TREE's rule and test files:
// the rule read and checked by rule-file.ts, the test copied byte for byte, both into a
// temp folder (TEMP_PREFIX.rules) removed after the run. A link on the way to either file
// is refused (link-check.mjs). ast-grep must print `PASS <id>` or `FAIL <id>` for every
// rule with a test (a FAIL line wins over a PASS line for the same id). A temp folder
// that cannot be removed is a `cleanup:` diagnostic (temp-folder.ts), never the result:
//   changes-required, exit 1   a selftest failed
//   broken                     a rule file that cannot be used, a test ast-grep could not
//                              read (exit other than 0 and 4), or one it ran no test for
//   uncertain                  no rule ratchet configured, none of them had a test that
//                              ran (zero tests run is never a pass), or one passed
//                              beside a rule that was not run
//   acceptable                 at least one passed, none failed and none was not run
//                              (a rule with no selftest file does not downgrade it)
// A rule with no test file is a `no selftest: <id>` diagnostic; a language Odin cannot
// run, or ast-grep missing, is a `ratchet <id>: <why>` one.
//
// Importable: selftestRules, SELFTEST_RESULTS.

import {
	copyFileSync,
	mkdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { linkProblem } from "../skills/_shared/link-check.mjs";
import type {
	RatchetEntry,
	RuleRatchetEntry,
} from "../skills/_shared/odin-config.mjs";
import { TEMP_PREFIX } from "../skills/_shared/odin-temp.mjs";
import { firstLine, runAstGrep } from "./ast-grep-run.ts";
import {
	compiledRule,
	parseRuleFile,
	type RuleFile,
	UNSUPPORTED_NOTE,
} from "./rule-file.ts";
import { inTempFolder } from "./temp-folder.ts";

export const SELFTEST_RESULTS = [
	"passed",
	"failed",
	"no selftest",
	"not run",
] as const;
type SelftestResult = (typeof SELFTEST_RESULTS)[number];

/** A working-tree folder: the repository root, or a temp folder. */
type Root = string;
/** A `/`-separated path from the repository root. */
type RepoPath = string;
type RuleId = string;

type SelftestRow = { readonly id: RuleId; readonly result: SelftestResult };

/** The outcome of --selftest, before it becomes a command result. */
type Selftested = {
	readonly verdict: "acceptable" | "uncertain" | "changes-required";
	readonly summary: string;
	readonly rows: readonly SelftestRow[];
	readonly notes: readonly string[];
};

/** One rule entry with its working-tree rule file and test path, if it has one. */
type Planned = {
	readonly entry: RuleRatchetEntry;
	readonly file: RuleFile;
	/** The repo-relative test path, or null when there is no test file. */
	readonly test: RepoPath | null;
};

const testPath = (id: RuleId): RepoPath => `.odin/rules/tests/${id}-test.yml`;

/** Throws when a folder on the way to the repo-relative `path`, or the path itself,
    is a link. */
const refuseLinks = (root: Root, path: RepoPath): void => {
	const parts = path.split("/");
	parts.forEach((_, i) => {
		const problem = linkProblem(join(root, ...parts.slice(0, i + 1)));
		if (problem !== null) throw new Error(problem);
	});
};

/** True when the repo-relative `path` is a file in the working tree. */
const isFile = (root: Root, path: RepoPath): boolean =>
	statSync(join(root, ...path.split("/")), {
		throwIfNoEntry: false,
	})?.isFile() ?? false;

const readRule = (root: Root, entry: RuleRatchetEntry): RuleFile => {
	refuseLinks(root, entry.rule);
	let text: string;
	try {
		text = readFileSync(join(root, ...entry.rule.split("/")), "utf-8");
	} catch (error) {
		throw new Error(
			`${entry.rule}: cannot be read (${(error as NodeJS.ErrnoException).code ?? error})`,
		);
	}
	return parseRuleFile(text, { id: entry.id, path: entry.rule });
};

const plan = (root: Root, entry: RuleRatchetEntry): Planned => {
	const file = readRule(root, entry);
	const test = testPath(entry.id);
	refuseLinks(root, test);
	return { entry, file, test: isFile(root, test) ? test : null };
};

/** Writes the rules, their tests and the sgconfig into `dir`; returns its path. */
const writeSuite = (root: Root, dir: Root, runs: readonly Planned[]) => {
	mkdirSync(join(dir, "rules"));
	mkdirSync(join(dir, "tests"));
	for (const { entry, file, test } of runs) {
		writeFileSync(join(dir, "rules", `${entry.id}.yml`), compiledRule(file));
		copyFileSync(
			join(root, ...(test as string).split("/")),
			join(dir, "tests", `${entry.id}-test.yml`),
		);
	}
	const config = join(dir, "sgconfig.yml");
	writeFileSync(
		config,
		"ruleDirs:\n  - rules\ntestConfigs:\n  - testDir: tests\n",
	);
	return config;
};

const RESULT_LINE = /^(PASS|FAIL) (\S+)/;

/** Each id ast-grep printed a PASS or FAIL line for; any FAIL line wins over a PASS. */
const resultsOf = (stdout: string): Map<RuleId, SelftestResult> => {
	const results = new Map<RuleId, SelftestResult>();
	for (const line of stdout.split("\n")) {
		const found = RESULT_LINE.exec(line.trim());
		if (found === null) continue;
		const id = found[2] as string;
		if (found[1] === "FAIL") results.set(id, "failed");
		else if (!results.has(id)) results.set(id, "passed");
	}
	return results;
};

/** Each planned test's result from the suite run in the temp folder `dir`, or null
    when ast-grep is missing; throws when ast-grep could not read a test or ran none
    for a rule. */
const suiteIn = (
	root: Root,
	dir: Root,
	runs: readonly Planned[],
): SelftestRow[] | null => {
	const config = writeSuite(root, dir, runs);
	const run = runAstGrep(["test", "-c", config, "--skip-snapshot-tests"], dir);
	if (run.kind === "missing") return null;
	if (run.status !== 0 && run.status !== 4)
		throw new Error(
			`ast-grep test failed: exit ${run.status}: ${firstLine(run.stderr) || "(no stderr)"}`,
		);
	const results = resultsOf(run.stdout);
	return runs.map(({ entry, test }) => {
		const result = results.get(entry.id);
		if (result === undefined)
			throw new Error(
				`selftest ${test}: ast-grep ran no test for ${entry.id} (does its id name the rule?)`,
			);
		return { id: entry.id, result };
	});
};

/** The suite's rows (null: ast-grep missing) and the temp folder's cleanup
    diagnostics. */
const runSuite = (
	root: Root,
	runs: readonly Planned[],
): { readonly rows: SelftestRow[] | null; readonly cleanup: string[] } => {
	const { value, cleanup } = inTempFolder(TEMP_PREFIX.rules, (dir) =>
		suiteIn(root, dir, runs),
	);
	return { rows: value, cleanup };
};

const verdictOf = (
	rows: readonly SelftestRow[],
	notes: readonly string[],
): Selftested => {
	const ids = (result: SelftestResult) =>
		rows.filter((row) => row.result === result).map((row) => row.id);
	const failed = ids("failed");
	if (failed.length > 0)
		return {
			verdict: "changes-required",
			summary: `ratchet selftest: failed: ${failed.join(", ")}.`,
			rows,
			notes,
		};
	const passed = ids("passed");
	if (passed.length === 0)
		return {
			verdict: "uncertain",
			summary: "ratchet selftest: no selftest ran; nothing was tested.",
			rows,
			notes,
		};
	const notRunIds = ids("not run");
	if (notRunIds.length > 0)
		return {
			verdict: "uncertain",
			summary: `ratchet selftest: ${passed.length} passed; not run: ${notRunIds.join(", ")}.`,
			rows,
			notes,
		};
	return {
		verdict: "acceptable",
		summary: `ratchet selftest: ${passed.length} passed.`,
		rows,
		notes,
	};
};

const notRun = (id: RuleId): SelftestRow => ({ id, result: "not run" });

/** Why a planned rule's test does not run, as a diagnostic, or none. */
const skipNote = ({ entry, file, test }: Planned): string[] => {
	if (file.language === null)
		return [`ratchet ${entry.id}: ${UNSUPPORTED_NOTE(file.languageName)}`];
	return test === null ? [`no selftest: ${entry.id}`] : [];
};

/** True when a planned rule's test runs: a language Odin runs, and a test file. */
const runs = (p: Planned): boolean =>
	p.file.language !== null && p.test !== null;

/** A planned rule's row, from the suite's rows (null: ast-grep missing). */
const rowOf = (p: Planned, ran: readonly SelftestRow[] | null): SelftestRow => {
	if (p.file.language !== null && p.test === null)
		return { id: p.entry.id, result: "no selftest" };
	return ran?.find((row) => row.id === p.entry.id) ?? notRun(p.entry.id);
};

const NOTHING_CONFIGURED: Selftested = {
	verdict: "uncertain",
	summary: "ratchet selftest: no rule ratchets configured; nothing was tested.",
	rows: [],
	notes: [],
};

/** The selftest of every rule ratchet in `ratchets`, read from the working tree at
    `root`. Throws (broken) on a rule or test that cannot be used. */
export const selftestRules = (
	root: Root,
	ratchets: readonly RatchetEntry[],
): Selftested => {
	const entries = ratchets.flatMap((r) => ("rule" in r ? [r] : []));
	if (entries.length === 0) return NOTHING_CONFIGURED;
	const planned = entries.map((entry) => plan(root, entry));
	const suite = planned.filter(runs);
	const { rows: ran, cleanup } =
		suite.length > 0 ? runSuite(root, suite) : { rows: [], cleanup: [] };
	const unavailable =
		ran === null
			? suite.map(({ entry }) => `ratchet ${entry.id}: unavailable: ast-grep`)
			: [];
	return verdictOf(
		planned.map((p) => rowOf(p, ran)),
		[...planned.flatMap(skipNote), ...unavailable, ...cleanup],
	);
};
