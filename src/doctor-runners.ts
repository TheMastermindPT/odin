// doctor-runners.ts — the runners check of `odin doctor`: what runners.mjs's own
// detectRunners finds (each runner with its root and evidence), a runner it names whose
// executable is missing, and runners.mjs's diagnostics for the tests under a Playwright
// config or a Jest project (a test vitest could also run, a config entry claiming a test
// outside its root)
// as problems. With an invalid `.odin/config.json` the runners are unknown, never ok.
// A runner a dependency file names that is not installed (a fresh clone) is a problem when
// no runner was found, else one detail line, as information.
// A test stack Odin has no built-in runner for (doctor-stacks.ts) adds one detail line
// each, as information: the status never changes because of it.

import {
	CONFIG_PATH,
	type OdinConfig,
	OdinConfigError,
} from "../skills/_shared/odin-config.mjs";
import {
	type DetectedRunner,
	detectRunners,
	type RunnerOptions,
	runnerAt,
	runnerTail,
	uninstalledRunners,
} from "../skills/_shared/runners.mjs";
import {
	isFixtureOrMock,
	isPythonTest,
	isTest,
} from "../skills/_shared/source-vocab.mjs";
import {
	type Check,
	type ConfigRead,
	check,
	type FileList,
	plural,
} from "./doctor-checks.ts";
import { unrunnableStackLines } from "./doctor-stacks.ts";

const MAX_LINES = 20;

/** `lines`, the first MAX_LINES of them and a count of the rest. */
const capped = (lines: readonly string[]): string[] =>
	lines.length <= MAX_LINES
		? [...lines]
		: [
				...lines.slice(0, MAX_LINES),
				`... and ${lines.length - MAX_LINES} more`,
			];

const label = (folder: string): string => folder || ".";

type RunnerLine = { readonly line: string; readonly missing: boolean };

/** One detected runner as a line, and whether its executable is missing. */
const runnerLine = (root: string, runner: DetectedRunner): RunnerLine => {
	const place = runnerAt(root, runner.root, runner.runner);
	const at = `${runner.runner} at ${label(runner.root)}`;
	if ("why" in place) return { line: `${at}: ${place.why}`, missing: true };
	return { line: `${at}: ${runner.evidence.join(", ")}`, missing: false };
};

/** True for a non-Python test inside the folder of a detected Playwright or Jest runner:
    the runners that can make a test ambiguous with vitest. */
const underPlaywrightOrJest =
	(found: readonly DetectedRunner[]) =>
	(path: string): boolean =>
		isTest(path) &&
		!isPythonTest(path) &&
		found.some(
			({ runner, root }) =>
				(runner === "playwright" || runner === "jest") &&
				(!root || path.startsWith(`${root}/`)),
		);

/** runners.mjs's diagnostic for the test at `path`, if any: `ambiguous: ...` when its
    runner cannot be told, or the OdinConfigError of a config entry claiming it outside
    its root. */
const tailDiagnostic = (
	root: string,
	path: string,
	options: RunnerOptions,
): string[] => {
	try {
		const tail = runnerTail(root, [path], options);
		return "ambiguous" in tail ? [`ambiguous: ${tail.ambiguous}`] : [];
	} catch (error) {
		if (error instanceof OdinConfigError) return [error.message];
		throw error;
	}
};

const optionsOf = (config: OdinConfig | undefined): RunnerOptions =>
	config === undefined ? {} : { config };

/** runners.mjs's diagnostics for the repository's files `paths`, given the runners
    detectRunners `found`: one per non-Python test under a Playwright or Jest runner whose
    runner cannot be told (`ambiguous: ...`) or that a config entry claims outside its
    root. `odin init` reads the same list. */
export const runnerDiagnostics = (
	root: string,
	paths: readonly string[],
	found: readonly DetectedRunner[],
	options: RunnerOptions,
): string[] =>
	paths
		.filter(underPlaywrightOrJest(found))
		.flatMap((path) => tailDiagnostic(root, path, options));

/** The runners check (see the header). */
export const runnersCheck = (
	root: string,
	files: FileList,
	read: ConfigRead,
): Check => {
	if ("why" in files)
		return check("runners", "unknown", `runners not detected: ${files.why}`);
	const options = optionsOf(read.kind === "valid" ? read.config : undefined);
	const found = detectRunners(root, files.paths, options);
	const lines = found.map((runner) => runnerLine(root, runner));
	const stacks = unrunnableStackLines(root, files.paths);
	if (read.kind === "invalid")
		return check(
			"runners",
			"unknown",
			`runners not settled: ${CONFIG_PATH} is invalid (see config)`,
			[...capped(lines.map(({ line }) => line)), ...stacks],
		);
	const diagnostics = runnerDiagnostics(root, files.paths, found, options);
	const missing = uninstalledLines(root, files.paths);
	const verdict =
		found.length === 0
			? noneFound(missing.length)
			: judged(found, lines, diagnostics);
	return check(verdict.id, verdict.status, verdict.summary, [
		...(verdict.detail ?? []),
		...capped(missing),
		...stacks,
	]);
};

/** One line for each runner a dependency file names that is not installed; a fixture's
    own files are test data, not this project's. */
const uninstalledLines = (root: string, paths: readonly string[]): string[] =>
	uninstalledRunners(
		root,
		paths.filter((path) => !isFixtureOrMock(path)),
	).map(
		({ runner, manifest, why }) =>
			`${runner} is in ${manifest} but not installed: install the dependencies (${why})`,
	);

/** The check with no runner found: a problem to fix when `missing` runners only need an
    install, else unknown. */
const noneFound = (missing: number): Check =>
	missing > 0
		? check(
				"runners",
				"problem",
				`${plural(missing, "test runner")} named but not installed`,
			)
		: check(
				"runners",
				"unknown",
				"no test runner found: Odin cannot name a runner for a re-proof",
			);

/** The runners check from the runners found: problems first, then ok. */
const judged = (
	found: readonly DetectedRunner[],
	lines: readonly RunnerLine[],
	diagnostics: readonly string[],
): Check => {
	const present = lines.filter((l) => !l.missing).map(({ line }) => line);
	const problems = [
		...lines.filter((l) => l.missing).map(({ line }) => line),
		...diagnostics,
	];
	if (problems.length > 0)
		return check(
			"runners",
			"problem",
			plural(problems.length, "runner problem"),
			capped([...present, ...problems]),
		);
	const names = found.map((r) => `${r.runner} (${label(r.root)})`).join(", ");
	return check(
		"runners",
		"ok",
		`${plural(found.length, "runner")}: ${names}`,
		capped(present),
	);
};
