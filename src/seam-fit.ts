// seam-fit.ts — `odin seam-fit`: how widely a predicted touch set spreads, read at the
// start of `/odin:design`. Read-only and offline (git and files only). It measures the
// set's modules, areas and, with `--layers`, layers (seam-fit-metrics.ts) and only
// asks: when a `.odin/config.json` seam_fit threshold trips, the verdict is `uncertain`
// with `data.ask` "Slice 0: prep refactor?"; otherwise `acceptable`. It never says
// changes-required, and both are exit 0. Co-change ripple misses are listed as files
// likely also touched, advisory only: they never trip. A test path (isTestTree) counts
// as a module but not as an area; the path itself is listed in `data.test_paths`.
//
//   odin seam-fit (--paths <p>... | --from <doc>) [--rev <rev>] [--layers <layers.json>]
//
// History and tracked files are read at `--rev` (default HEAD). An unborn HEAD or a
// folder outside git leaves the ripple unknown, every path new, and the verdict to the
// other metrics; an explicit `--rev` that names no commit is broken, as is git that
// cannot run, a `.git` git cannot read (a corrupted HEAD) and a stored branch ref that
// names no commit. Broken (exit 2)
// too: both or neither input flag, a `--from` file that cannot be read, has no
// "Predicted Touch Set" heading or lists no path, a path outside the repository, a bad
// layer map and a bad config (degrade-distinguishes-broken).

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { foundPath } from "../skills/_shared/main-checkout.mjs";
import { loadOdinConfig } from "../skills/_shared/odin-config.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { isTestTree } from "../skills/_shared/source-vocab.mjs";
import { parseCall } from "./args.ts";
import { type Command, type CommandResult, UsageError } from "./contract.ts";
import { type GitRun, gitProblem, runGit } from "./git.ts";
import { trackedFiles } from "./packet-impact.ts";
import type { AbsPath, GivenPath } from "./packet-types.ts";
import { type Entry, pathsFromDoc, predictedPaths } from "./seam-fit-input.ts";
import {
	areasOf,
	type History,
	layersOf,
	modulesOf,
	readLayers,
	rippleOf,
	summaryLine,
	trippedOf,
} from "./seam-fit-metrics.ts";
import { SEAM_FIT_ASK, SEAM_FIT_DATA_SCHEMA } from "./seam-fit-schema.ts";

const USAGE =
	"odin seam-fit (--paths <p>... | --from <doc>) [--rev <rev>] [--layers <layers.json>]";

const OPTIONS = {
	paths: { type: "string", multiple: true },
	from: { type: "string" },
	rev: { type: "string" },
	layers: { type: "string" },
} as const;

type Options = {
	readonly paths?: readonly string[];
	readonly from?: string;
	readonly rev?: string;
	readonly layers?: string;
};

/** The predicted paths as given: `--paths` values (and the words after them), or the
    list in the `--from` document; throws on both, neither, or none found. */
const givenPaths = (
	options: Options,
	positionals: readonly string[],
	cwd: AbsPath,
): GivenPath[] => {
	const { paths, from } = options;
	if (from === undefined) return [...listedPaths(paths), ...positionals];
	if (paths !== undefined || positionals.length > 0) throw notOneInput();
	return docPaths(from, cwd);
};

const notOneInput = () =>
	new UsageError("give exactly one of --paths or --from");

/** The `--paths` values; throws when `--paths` was not given. */
const listedPaths = (
	paths: readonly string[] | undefined,
): readonly string[] => {
	if (paths === undefined) throw notOneInput();
	return paths;
};

/** The paths the `--from` document `from` lists; throws when it cannot be read or
    lists none. */
const docPaths = (from: string, cwd: AbsPath): GivenPath[] => {
	let text: string;
	try {
		text = readFileSync(resolve(cwd, foundPath(from, cwd)), "utf-8");
	} catch (error) {
		const code = (error as { code?: string }).code ?? String(error);
		throw new Error(`cannot read --from ${from} (${code})`);
	}
	const paths = pathsFromDoc(text, from);
	if (paths.length === 0)
		throw new Error(
			`no predicted paths under "Predicted Touch Set" in ${from}`,
		);
	return paths;
};

/** `run`, or a throw when git itself could not be started (missing, not on PATH). */
const ran = (run: GitRun): GitRun => {
	if (run.status === null)
		throw new Error(`git cannot run: ${gitProblem(run)}`);
	return run;
};

/** The nearest `.git` at or above `cwd`, or null. */
const dotGitAbove = (cwd: string): string | null => {
	for (let dir = resolve(cwd); ; dir = dirname(dir)) {
		if (existsSync(join(dir, ".git"))) return join(dir, ".git");
		if (dirname(dir) === dir) return null;
	}
};

/** The repository's top folder, or the cwd itself outside git. A folder git calls no
    repository although a `.git` sits at or above it (a corrupted HEAD) is broken. */
const rootOf = (cwd: AbsPath): { root: AbsPath; git: boolean } => {
	const top = ran(runGit(cwd, ["rev-parse", "--show-toplevel"]));
	if (top.ok) return { root: realPosix(top.stdout.trim()), git: true };
	const dotGit = dotGitAbove(cwd);
	if (dotGit !== null)
		throw new Error(`git cannot read ${dotGit}: ${gitProblem(top)}`);
	return { root: realPosix(cwd), git: false };
};

/** True when the ref `ref` is stored, loose or packed, in the repository at `root`. */
const refStored = (root: string, ref: string): boolean => {
	const at = (name: string) =>
		resolve(
			root,
			ran(runGit(root, ["rev-parse", "--git-path", name])).stdout.trim(),
		);
	if (existsSync(at(ref))) return true;
	const packed = at("packed-refs");
	return (
		existsSync(packed) &&
		readFileSync(packed, "utf-8")
			.split(/\r?\n/)
			.some((l) => l.endsWith(` ${ref}`))
	);
};

/** Why HEAD names no commit: an unborn branch (no ref stored yet); throws when HEAD or
    its branch is stored but unreadable (a corrupted ref). */
const unbornWhy = (root: string): string => {
	const head = ran(runGit(root, ["symbolic-ref", "-q", "HEAD"]));
	if (!head.ok)
		throw new Error("git cannot read HEAD: it names no branch and no commit");
	const ref = head.stdout.trim();
	if (refStored(root, ref))
		throw new Error(`git cannot read ${ref}: it names no commit`);
	return "HEAD names no commit yet";
};

/** Where history is read: the commit `--rev` (default HEAD) names, or null with why. */
const historyOf = (cwd: AbsPath, rev: string | undefined): History => {
	const { root, git } = rootOf(cwd);
	const caseless = process.platform === "win32";
	const run = ran(
		runGit(root, ["rev-parse", "--verify", "-q", `${rev ?? "HEAD"}^{commit}`]),
	);
	if (run.ok) return { root, rev: run.stdout.trim(), noRev: "", caseless };
	if (rev !== undefined) throw new Error(`--rev ${rev} does not name a commit`);
	const noRev = git ? unbornWhy(root) : "not a git repository";
	return { root, rev: null, noRev, caseless };
};

/** True for a test file, folder or glob (isTestTree, which takes every isTest path): it
    counts as a module but never as an area. */
const isTestEntry = ({ path }: Entry): boolean => isTestTree(path);

/** The areas of `entries`' non-test paths, and apart their test paths, sorted. */
const areasSplit = (entries: readonly Entry[]) => ({
	areas: areasOf(modulesOf(entries.filter((e) => !isTestEntry(e)))),
	test_paths: [
		...new Set(entries.filter(isTestEntry).map((e) => e.path)),
	].sort(),
});

const fileDiagnostics = (entries: readonly Entry[]): string[] =>
	entries
		.filter((entry) => entry.pattern)
		.map(
			(entry) =>
				`${entry.path}: a folder or glob: counted for modules, and for areas unless it is a test path, with no co-change history`,
		);

/** The note naming the test paths left out of the areas; none when there are none. */
const testPathNotes = (testPaths: readonly string[]): string[] =>
	testPaths.length > 0
		? [`test paths not counted as areas: ${testPaths.join(", ")}`]
		: [];

export const seamFitCommand: Command = {
	name: "seam-fit",
	summary:
		"Measure how widely a predicted touch set spreads (areas, modules, co-change misses, layers) and ask whether a prep refactor slice should come first; read-only.",
	usage: USAGE,
	judges: true,
	dataSchema: SEAM_FIT_DATA_SCHEMA,
	run: (args, { cwd }): CommandResult => {
		const { values, positionals } = parseCall(args, OPTIONS);
		const options: Options = values;
		const given = givenPaths(options, positionals, cwd);
		const history = historyOf(cwd, options.rev);
		const thresholds = loadOdinConfig(history.root).seam_fit;
		const layerMap =
			options.layers === undefined ? null : readLayers(options.layers, cwd);
		const tracked =
			history.rev === null ? [] : trackedFiles(history.root, history.rev);
		const { entries, fresh } = predictedPaths(
			given,
			history.root,
			tracked,
			history.caseless,
		);
		const files = entries
			.filter((e) => !e.pattern && !fresh.includes(e.path))
			.map((e) => e.path);
		const { ripple, notes } = rippleOf(history, entries, files);
		const { areas, test_paths } = areasSplit(entries);
		const measured = {
			modules: modulesOf(entries),
			areas,
			ripple,
			layers: layersOf(layerMap, entries),
		};
		const tripped = trippedOf(measured, thresholds);
		const summary_line = summaryLine(measured);
		const ask = tripped.length > 0 ? { ask: SEAM_FIT_ASK } : {};
		return {
			status: "ok",
			exitCode: 0,
			verdict: tripped.length > 0 ? "uncertain" : "acceptable",
			summary:
				tripped.length > 0 ? `${summary_line}; ${SEAM_FIT_ASK}` : summary_line,
			data: {
				paths: entries.map((e) => e.path),
				new_paths: fresh,
				...measured,
				test_paths,
				rev: history.rev,
				thresholds,
				tripped,
				...ask,
				summary_line,
			},
			diagnostics: [
				...fileDiagnostics(entries),
				...testPathNotes(test_paths),
				...notes,
			],
		};
	},
};
