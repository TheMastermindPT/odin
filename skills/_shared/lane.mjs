// lane.mjs — the deterministic lane classifier (D16 of the risk-lanes design, S4).
// Routes a change into `fast` or `normal` from its size (FR2) and the file kinds a
// path names for certain (FR3: migrations, CI, containers, env files, manifests, the
// lane config, schema and API-surface files, graph hubs). It never guesses risk from words in a file name: whether
// a small change is really fast is the developer's call when they confirm it. An
// older artifact's `rigorous` reads as `normal` (laneOf).
// Pure apart from loadLaneThresholds, which reads the optional repo-root
// `.odin-lanes.json` (or, where that is absent, the `.rpiv-lanes.json` a repository
// set up for rpiv still holds).
//
// CLI (D17, S5), run only as the entry point:
//   node lane.mjs (--range <revision-range> | --working | --paths <path>...)
//                 [--slices <n>] [--graph <depcruise-or-madge.json>]
// prints `lane: <lane>`, then `reason: …` and `diagnostic: …` lines, exit 0. A
// `--paths` value is a repository path: an absolute one is read from the repository
// root (W2a S5b), and one outside the repository is a broken call. Line
// counts come from `git diff --numstat -z`; generated and media paths are dropped;
// hubs come only from a graph file (no analysis tool is run). The limits are the
// stricter of the disk `.odin-lanes.json` and the base revision's (D33, S22). A broken call prints
// `lane: broken: <detail>` on stderr and exits 2, never a lane.
//
// Importable: DEFAULT_LANE_THRESHOLDS, LANES, laneOf, classifyLane, loadLaneThresholds, mergeLane,
// readHubs (the changed paths a graph file names as hubs, for odin packet),
// rangeSourceLines (slice-source size of a range without the tool's own folder, for
// the convergence trigger), renamedRangeFiles (a range's changed files with their line
// counts, for odin evidence).

import { execFileSync, spawnSync } from "node:child_process";
import { lstatSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, posix, relative, resolve } from "node:path";
import { isMain } from "./is-main.mjs";
import { realPath } from "./real-path.mjs";
import {
	isCiConfig,
	isContainerFile,
	isEnvFile,
	isFixture,
	isGenerated,
	isLaneConfig,
	isManifest,
	isMedia,
	isMigration,
	isTest,
	isToolHome,
	LANE_CONFIG_FILE,
	LANE_CONFIG_FILES,
	SCHEMA_KINDS,
} from "./source-vocab.mjs";

export const DEFAULT_LANE_THRESHOLDS = Object.freeze({
	fast: Object.freeze({ maxSlices: 1, maxLines: 150, maxFiles: 5 }),
});

/** The lanes, lowest first — the one owner of the list (validate-artifact imports it). */
export const LANES = Object.freeze(["fast", "normal"]);

/** Lanes older artifacts may still record, and the lane each now means. */
const LEGACY_LANES = Object.freeze({ rigorous: "normal" });

/** The current lane a recorded value names (`rigorous` reads as `normal`), or null
    when it names no lane. */
export const laneOf = (value) =>
	LANES.includes(value) ? value : (LEGACY_LANES[value] ?? null);

const higher = (a, b) => (LANES.indexOf(a) >= LANES.indexOf(b) ? a : b);

const CONFIG_FILE = LANE_CONFIG_FILE;
/** A path with `\` read as `/` (Windows paths). */
const slashed = (p) => p.replace(/\\/g, "/");
const isPlainObject = (v) =>
	typeof v === "object" && v !== null && !Array.isArray(v);

const isCount = (n) => Number.isInteger(n) && n >= 0;

const isCounted = (f) =>
	typeof f.added === "number" && typeof f.deleted === "number";

/** Size rules (FR2). Test and fixture files stay out of the fast limits. An unknown
    measure does not block fast; it is reported as a diagnostic instead. */
const sizeFindings = ({ files, slices }, { fast }, diagnostics) => {
	const isSupport = (p) => isTest(slashed(p)) || isFixture(slashed(p));
	const sized = files.filter((f) => !isSupport(f.path));
	const findings = [];
	if (slices === undefined) diagnostics.push("slices unknown");
	else if (slices > fast.maxSlices)
		findings.push(["normal", `slices: ${slices} > ${fast.maxSlices}`]);
	if (!sized.every(isCounted)) diagnostics.push("lines unknown");
	else {
		const lines = sized.reduce((sum, f) => sum + f.added + f.deleted, 0);
		if (lines > fast.maxLines)
			findings.push(["normal", `lines: ${lines} > ${fast.maxLines}`]);
	}
	// Named, since it is smaller than the review manifest's count of the same range.
	if (sized.length > fast.maxFiles)
		findings.push([
			"normal",
			`files: ${sized.length} changed outside tests and fixtures > ${fast.maxFiles}`,
		]);
	return findings;
};

// File kinds that keep a change out of fast, in reason order (FR3). Only kinds a path
// names for certain; risk a file name merely suggests is the developer's call, made
// when they confirm a fast slice.
const NOT_FAST_KINDS = [
	["migration", isMigration],
	["ci config", isCiConfig],
	["container file", isContainerFile],
	["env file", isEnvFile],
	["lane config", isLaneConfig],
	["manifest", isManifest],
	...SCHEMA_KINDS,
];

/** Signal rules (FR3), per file in input order: a hub or a not-fast kind. */
const signalFindings = ({ files, hubs }, diagnostics) => {
	if (hubs === undefined) diagnostics.push("hub signal unavailable");
	const hubSet = new Set((hubs ?? []).map(slashed));
	return files.flatMap((file) => [
		...(hubSet.has(slashed(file.path))
			? [["normal", `hub: ${file.path}`]]
			: []),
		...NOT_FAST_KINDS.filter(([, is]) => is(file.path)).map(([kind]) => [
			"normal",
			`${kind}: ${file.path}`,
		]),
	]);
};

const check = (ok, message) => {
	if (!ok) throw new TypeError(message);
};
const optional = (value, test) => value === undefined || test(value);
const isNonEmptyString = (s) => typeof s === "string" && s !== "";
const isPositive = (n) => Number.isInteger(n) && n > 0;
const isStringList = (list) =>
	Array.isArray(list) && list.every((s) => typeof s === "string");

const assertFile = (file) => {
	check(isPlainObject(file), "files must hold objects");
	check(isNonEmptyString(file.path), "path must be a non-empty string");
	for (const key of ["added", "deleted"]) {
		check(
			optional(file[key], isCount),
			`${key} must be a non-negative integer (${file.path})`,
		);
	}
};

/** Throws a TypeError naming the first malformed field: a broken call never
    reports a lane (degrade-distinguishes-broken). */
const assertInput = (input) => {
	check(isPlainObject(input), "input must be an object");
	const { files, slices, hubs } = input;
	check(Array.isArray(files), "files must be an array");
	files.forEach(assertFile);
	check(optional(slices, isPositive), "slices must be a positive integer");
	check(optional(hubs, isStringList), "hubs must be an array of strings");
};

/** Throws a TypeError naming the bad key unless every threshold is a
    non-negative integer (S4 revision 1; precedent 09be34d, a NaN threshold). */
const assertThresholds = (thresholds) => {
	check(isPlainObject(thresholds), "thresholds must be an object");
	check(
		optional(thresholds.broken, (b) => typeof b === "string"),
		"thresholds.broken must be a string",
	);
	check(
		optional(thresholds.configFile, (name) => LANE_CONFIG_FILES.includes(name)),
		"thresholds.configFile must name a lane config file",
	);
	for (const [group, keys] of Object.entries(DEFAULT_LANE_THRESHOLDS)) {
		const value = thresholds[group];
		check(isPlainObject(value), `thresholds.${group} must be an object`);
		for (const key of Object.keys(keys)) {
			check(
				isCount(value[key]),
				`thresholds.${group}.${key} must be a non-negative integer`,
			);
		}
	}
};

/** The lane of a change (D16): `{ lane, reasons, diagnostics }`. */
export const classifyLane = (input, thresholds = DEFAULT_LANE_THRESHOLDS) => {
	assertInput(input);
	assertThresholds(thresholds);
	const diagnostics = [];
	let lane;
	let reasons;
	if (input.files.length === 0) {
		// Unclassifiable is never the lowest lane.
		lane = "normal";
		reasons = ["no changed files"];
		diagnostics.push("no changed files");
	} else {
		const findings = [
			...sizeFindings(input, thresholds, diagnostics),
			...signalFindings(input, diagnostics),
		];
		lane = findings.reduce((acc, [l]) => higher(acc, l), "fast");
		reasons = findings.length
			? findings.map(([, r]) => r)
			: ["within fast limits"];
	}
	if (thresholds.broken !== undefined) {
		// One step as FR5 defines it: fast -> normal; normal unchanged.
		diagnostics.unshift(
			`broken config: ${thresholds.configFile ?? CONFIG_FILE}: ${thresholds.broken}`,
		);
		if (lane === "fast") {
			lane = "normal";
			reasons.push("broken config: raised to normal");
		}
	}
	return { lane, reasons, diagnostics };
};

// Config groups older repositories may still hold; read and ignored, never broken.
const LEGACY_GROUPS = new Set(["rigorous"]);

/** The first problem in one known group (`fast`) of a config. */
const groupProblem = (group, value) => {
	if (!isPlainObject(value)) return `${group} is not an object`;
	for (const [key, n] of Object.entries(value)) {
		if (!Object.hasOwn(DEFAULT_LANE_THRESHOLDS[group], key))
			return `unknown key ${group}.${key}`;
		if (!isCount(n)) return `${group}.${key} is not a non-negative integer`;
	}
	return undefined;
};

/** The first problem in a parsed config, or undefined when it is valid. */
const configProblem = (config) => {
	if (!isPlainObject(config)) return "the top level is not an object";
	for (const [group, value] of Object.entries(config)) {
		if (LEGACY_GROUPS.has(group)) continue;
		if (!Object.hasOwn(DEFAULT_LANE_THRESHOLDS, group))
			return `unknown key ${group}`;
		const problem = groupProblem(group, value);
		if (problem) return problem;
	}
	return undefined;
};

/** The text of the lane config file `name` in `repoRoot`: `{ text }`,
    `{ missing: true }` when there is no such file, or `{ broken }`. */
const readConfigFile = (repoRoot, name) => {
	const configPath = join(repoRoot, name);
	try {
		return { text: readFileSync(configPath, "utf8") };
	} catch (error) {
		// A link to a missing target exists: broken, not "no file" (S5 carry-over).
		if (
			error.code === "ENOENT" &&
			lstatSync(configPath, { throwIfNoEntry: false })
		)
			return { broken: "dangling link" };
		if (error.code === "ENOENT") return { missing: true };
		return { broken: `cannot read (${error.code ?? error.message})` };
	}
};

/** Thresholds from the lane config file `name`, given what reading it gave
    (`{ text }` or `{ broken }`, as readConfigFile returns): a broken one read from
    the rpiv-named file names it in `configFile`, so its diagnostic says which
    file is broken. */
const thresholdsFromRead = (read, name) => {
	const thresholds =
		read.broken === undefined
			? thresholdsFromText(read.text)
			: { ...structuredClone(DEFAULT_LANE_THRESHOLDS), broken: read.broken };
	return thresholds.broken !== undefined && name !== CONFIG_FILE
		? { ...thresholds, configFile: name }
		: thresholds;
};

/** Lane thresholds for a repository: the defaults, overridden key by key by
    `<repoRoot>/.odin-lanes.json` (D9) — or, only when that file is absent, by
    `<repoRoot>/.rpiv-lanes.json`. A broken file yields the defaults plus a
    `broken` detail, which classifyLane reports and acts on; a broken
    `.odin-lanes.json` is never skipped for the other file. */
export const loadLaneThresholds = (repoRoot) => {
	// A wrong root is a caller bug, not a missing file (S4 revision 1).
	check(
		typeof repoRoot === "string" &&
			statSync(repoRoot, { throwIfNoEntry: false })?.isDirectory(),
		`repoRoot must name an existing directory: ${String(repoRoot)}`,
	);
	for (const name of LANE_CONFIG_FILES) {
		const read = readConfigFile(repoRoot, name);
		if (!read.missing) return thresholdsFromRead(read, name);
	}
	return structuredClone(DEFAULT_LANE_THRESHOLDS);
};

/** Thresholds from the text of a lane config file: the defaults overridden key
    by key, or the defaults plus a `broken` detail. */
const thresholdsFromText = (text) => {
	const defaults = structuredClone(DEFAULT_LANE_THRESHOLDS);
	let config;
	try {
		config = JSON.parse(text);
	} catch (error) {
		return { ...defaults, broken: `invalid JSON (${error.message})` };
	}
	const problem = configProblem(config);
	if (problem) return { ...defaults, broken: problem };
	return { fast: { ...defaults.fast, ...config.fast } };
};

/** The stricter of two threshold sets, limit by limit (D33): every limit is an
    upper bound on what still counts as small, so the smaller one is stricter. */
const stricterThresholds = (a, b) => ({
	fast: Object.fromEntries(
		Object.entries(a.fast).map(([key, value]) => [
			key,
			Math.min(value, b.fast[key]),
		]),
	),
});

/** The current lane `value` names; throws when it names none. */
const assertLane = (value, name) => {
	const lane = laneOf(value);
	if (lane === null)
		throw new TypeError(`${name} is not a lane: ${String(value)}`);
	return lane;
};

/** Raise-only merge (D8): the higher of an earlier lane (or undefined) and a new one.
    A legacy `rigorous` reads as `normal`. */
export const mergeLane = (previous, next) => {
	const nextLane = assertLane(next, "next");
	return previous === undefined
		? nextLane
		: higher(assertLane(previous, "previous"), nextLane);
};

// ---- CLI (D17, S5) ----

/** A path as git and the vocabulary read it: `/` separators, no leading `./`. */
const cleanPath = (p) => p.replace(/^\.\//, "");

/** A `--quiet` git "no": exit status 1 with nothing on stderr. */
const isQuietNo = (error) =>
	error.status === 1 && !String(error.stderr ?? "").trim();

/** git's stdout, run in `cwd`; a failure throws one line naming git. With
    `allowFailure`, a `--quiet` "no" returns "". */
const gitIn = (cwd, args, { allowFailure = false } = {}) => {
	try {
		return execFileSync("git", args, {
			cwd,
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "pipe"],
			maxBuffer: 64 * 1024 * 1024,
		});
	} catch (error) {
		if (allowFailure && isQuietNo(error)) return "";
		const why = String(error.stderr ?? error.message)
			.trim()
			.split("\n")[0];
		throw new Error(`git ${args[0]} failed: ${why}`);
	}
};

/** Files of `git diff --numstat -z` output: NUL-ended `added<TAB>deleted<TAB>path`
    records; a binary record (`-`/`-`) has no counts. */
const parseNumstat = (text) =>
	text
		.split("\0")
		.filter(Boolean)
		.map((record) => {
			const [added, deleted, path] = record.split("\t");
			return added === "-"
				? { path }
				: { path, added: Number(added), deleted: Number(deleted) };
		});

/** Changed files of a revision range (renames read as deletion plus addition). */
const rangeFiles = (root, range) =>
	parseNumstat(
		gitIn(root, [
			"diff",
			"--numstat",
			"-z",
			"--no-renames",
			"--end-of-options",
			range,
			"--",
		]),
	);

// git's empty tree: what an unborn HEAD is compared against.
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const BINARY_PROBE_BYTES = 8000; // git's binary rule: a NUL in the first 8000 bytes

/** True for bytes git would call binary: a NUL in the first 8000 (odin scan uses it too). */
export const looksBinary = (bytes) =>
	bytes.subarray(0, BINARY_PROBE_BYTES).includes(0);

/** An untracked file as numstat would count it: all lines added. An entry that is
    not a regular file (a nested repository `<dir>/`, a symbolic link) has no counts
    (S5 revision 1). */
const untrackedFile = (root, path) => {
	if (!lstatSync(join(root, path)).isFile()) return { path };
	const bytes = readFileSync(join(root, path));
	if (looksBinary(bytes)) return { path };
	let added = bytes.filter((byte) => byte === 0x0a).length;
	if (bytes.length > 0 && bytes.at(-1) !== 0x0a) added++;
	return { path, added, deleted: 0 };
};

/** True when `ref` does not exist at all: git lists nothing and warns about nothing
    (a broken ref is listed, or warned about, so it never reads as absent). */
const isAbsentRef = (root, ref) => {
	const result = spawnSync(
		"git",
		["for-each-ref", "--format=%(refname)", ref],
		{
			cwd: root,
			encoding: "utf-8",
		},
	);
	return result.status === 0 && !result.stdout.trim() && !result.stderr.trim();
};

/** What the working tree is compared against: HEAD, or the empty tree when HEAD
    names a branch with no commit yet. A HEAD that exists but does not resolve is a
    broken call, never "unborn" (S5 revision 1, degrade-distinguishes-broken). */
const headBase = (root) => {
	const quiet = { allowFailure: true };
	if (gitIn(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], quiet))
		return "HEAD";
	const branch = gitIn(root, ["symbolic-ref", "--quiet", "HEAD"], quiet).trim();
	if (branch && isAbsentRef(root, branch)) return EMPTY_TREE;
	throw new Error("git rev-parse failed: HEAD does not name a commit");
};

/** Tracked changes against HEAD (staged and unstaged) plus untracked files. */
const workingFiles = (root) => {
	const base = headBase(root);
	const untracked = gitIn(root, [
		"ls-files",
		"--others",
		"--exclude-standard",
		"-z",
	])
		.split("\0")
		.filter(Boolean);
	return [
		...rangeFiles(root, base),
		...untracked.map((path) => untrackedFile(root, path)),
	];
};

// A hub is imported by at least this many other modules (deep-review's [hub] rule,
// references/discovery-map.md; D17).
const HUB_MIN_FAN_IN = 3;
/** A graph or changed path as compared: `/` separators, no leading `./`. */
const graphKey = (p) => cleanPath(slashed(p));

/** The counted [importer, imported] edges of a dependency-cruiser `modules` list,
    or the first problem. Core modules and unresolved imports do not count. */
const depcruiseEdges = (modules) => {
	if (!Array.isArray(modules)) return "modules is not an array";
	const edges = [];
	for (const [i, module] of modules.entries()) {
		const found = moduleEdges(module);
		if (typeof found === "string") return `modules[${i}] ${found}`;
		edges.push(...found);
	}
	return edges;
};

const isModuleShape = (module) =>
	isPlainObject(module) &&
	typeof module.source === "string" &&
	Array.isArray(module.dependencies);
const isDependencyShape = (dependency) =>
	isPlainObject(dependency) && typeof dependency.resolved === "string";
const isCountedDependency = (dependency) =>
	!dependency.coreModule && !dependency.couldNotResolve;

/** One dependency-cruiser module's counted edges, or its problem. */
const moduleEdges = (module) => {
	if (!isModuleShape(module))
		return "has no string source and dependencies array";
	if (!module.dependencies.every(isDependencyShape))
		return "has a dependency without a string resolved";
	return module.dependencies
		.filter(isCountedDependency)
		.map((dependency) => [module.source, dependency.resolved]);
};

/** The [importer, imported] edges of a madge object map, or the first problem. */
const madgeEdges = (graph) => {
	const edges = [];
	for (const [from, imports] of Object.entries(graph)) {
		if (!isStringList(imports))
			return `${from} does not map to an array of strings`;
		for (const to of imports) edges.push([from, to]);
	}
	return edges;
};

/** Graph paths imported by at least HUB_MIN_FAN_IN distinct other modules. */
const hubKeys = (edges) => {
	const importers = new Map();
	for (const [from, to] of edges.map(([f, t]) => [graphKey(f), graphKey(t)])) {
		if (from === to || /(^|\/)node_modules\//.test(to)) continue;
		if (!importers.has(to)) importers.set(to, new Set());
		importers.get(to).add(from);
	}
	return [...importers]
		.filter(([, from]) => from.size >= HUB_MIN_FAN_IN)
		.map(([to]) => to);
};

/** `{ hubs }` — the changed paths a graph file names as hubs — or `{ broken }`. A
    changed path matches a hub path equal to it or ending it after a `/` (a graph
    made in a sub-directory). */
export const readHubs = (graphPath, paths) => {
	let graph;
	try {
		graph = JSON.parse(readFileSync(graphPath, "utf8"));
	} catch (error) {
		return {
			broken:
				error instanceof SyntaxError
					? `invalid JSON (${error.message})`
					: `cannot read (${error.code ?? error.message})`,
		};
	}
	if (!isPlainObject(graph))
		return { broken: "the top level is not an object" };
	const edges = Object.hasOwn(graph, "modules")
		? depcruiseEdges(graph.modules)
		: madgeEdges(graph);
	if (typeof edges === "string") return { broken: edges };
	const hubs = hubKeys(edges);
	const isHub = (path) =>
		hubs.some(
			(hub) => graphKey(path) === hub || graphKey(path).endsWith(`/${hub}`),
		);
	return { hubs: paths.filter(isHub) };
};

/** A broken graph (D17): its diagnostic replaces `hub signal unavailable`, and fast
    rises one step (FR5 step); normal is unchanged. */
const reportBrokenGraph = (result, graph, broken) => {
	const diagnostics = result.diagnostics.filter(
		(d) => d !== "hub signal unavailable",
	);
	diagnostics.push(`hub signal broken: ${graph}: ${broken}`);
	if (result.lane !== "fast") return { ...result, diagnostics };
	return {
		lane: "normal",
		reasons: [...result.reasons, "hub signal broken: raised to normal"],
		diagnostics,
	};
};

const USAGE =
	"usage: lane.mjs (--range <revision-range> | --working | --paths <path>...) [--slices <n>] [--graph <file>]";
const MODES = ["--range", "--working", "--paths"];

/** The value after option `argv[i]`; a missing one (or another option) is a broken call. */
const optionValue = (argv, i) => {
	const value = argv[i + 1];
	check(
		value !== undefined && !value.startsWith("--"),
		`${argv[i]} needs a value`,
	);
	return value;
};

/** The words after `argv[i]` up to the next option. */
const wordsAfter = (argv, i) => {
	const end = argv.findIndex((word, j) => j > i && word.startsWith("--"));
	return argv.slice(i + 1, end === -1 ? argv.length : end);
};

// Each option reads its value(s) into `options` and returns how many words it took.
const OPTIONS = {
	"--working": () => 0,
	"--paths": (argv, i, options) => {
		const paths = wordsAfter(argv, i);
		check(paths.length > 0, "--paths needs at least one path");
		options.paths.push(...paths);
		return paths.length;
	},
	"--range": (argv, i, options) => {
		options.range = optionValue(argv, i);
		return 1;
	},
	"--graph": (argv, i, options) => {
		options.graph = optionValue(argv, i);
		return 1;
	},
	"--slices": (argv, i, options) => {
		options.slices = Number(optionValue(argv, i));
		check(isPositive(options.slices), "--slices must be a positive integer");
		return 1;
	},
};

/** The CLI options: the one mode and its argument, `--slices` and `--graph`.
    Throws a usage error naming the option, or `mode`. */
const parseArgs = (argv) => {
	const options = { paths: [] };
	for (let i = 0; i < argv.length; i++) {
		const read = OPTIONS[argv[i]];
		check(
			Object.hasOwn(OPTIONS, argv[i]),
			`unknown option ${argv[i]}; ${USAGE}`,
		);
		i += read(argv, i, options);
	}
	const modes = argv.filter((arg) => MODES.includes(arg));
	check(
		modes.length === 1,
		`exactly one mode is needed (got ${modes.length}); ${USAGE}`,
	);
	options.mode = modes[0].slice(2);
	return options;
};

/** True for a changed file the lane never judges: generated or vendored output, a
    media file, or a file in the tool's own folder (committed evidence and artifacts are
    not slice source). The one rule for every caller (the CLI, odin packet). */
export const isLaneExcluded = (path) =>
	isGenerated(slashed(path)) || isMedia(slashed(path)) || isToolHome(path);

/** True for a repository-relative path that leaves the repository (`..` first once
    normalized, or another drive's absolute path). */
const leavesRoot = (rel) => {
	const normal = posix.normalize(slashed(rel));
	return normal === ".." || normal.startsWith("../") || isAbsolute(rel);
};

/** A `--paths` value as the repository path the vocabulary reads: an absolute one made
    relative to `realRoot` (both sides canonical, so 8.3 names and links match, and the
    folders above the repository never count), a relative one kept as typed. A path
    outside the repository, or the root itself, is a broken call: it is never graded
    as typed (degrade-distinguishes-broken). */
const repoPath = (realRoot, path) => {
	const rel = isAbsolute(path)
		? slashed(relative(realRoot, realPath(path)))
		: cleanPath(path);
	// `.`, `./` and `src/..` name the root as surely as its absolute path does.
	const normal = posix.normalize(slashed(rel || "."));
	check(
		normal !== "." && normal !== "./",
		`--paths names the repository root, not a file: ${path}`,
	);
	check(
		!leavesRoot(rel),
		`--paths names a path outside the repository: ${path}`,
	);
	return rel;
};

/** The changed files the chosen mode names. */
const modeFiles = (options, root) => {
	if (options.mode === "range") return rangeFiles(root, options.range);
	if (options.mode === "working") return workingFiles(root);
	const realRoot = realPath(root);
	return options.paths.map((path) => ({ path: repoPath(realRoot, path) }));
};

/** The revision whose lane config file also judges the change (D33), as
    `{ commit, label }`, or undefined when there is none. For a range it is the
    commit git excludes (the merge base of `a...b`), or a single revision itself;
    otherwise HEAD — none when HEAD is unborn, a broken call when it exists but
    names no commit (headBase). */
const baseRevision = (options, root) => {
	if (options.mode !== "range")
		return headBase(root) === "HEAD"
			? { commit: "HEAD", label: "HEAD" }
			: undefined;
	// rev-parse echoes `--end-of-options` itself: keep only the object ids it prints.
	const revisions = gitIn(root, [
		"rev-parse",
		"--end-of-options",
		options.range,
	])
		.split("\n")
		.filter((line) => /^\^?[0-9a-f]{40,64}$/.test(line.trim()))
		.map((line) => line.trim());
	const excluded = revisions.filter((rev) => rev.startsWith("^")).at(-1);
	const label = options.range.split(/\.\.\.?/)[0] || "HEAD";
	return { commit: excluded ? excluded.slice(1) : revisions[0], label };
};

/** Thresholds from `.odin-lanes.json` at `commit` — or, only when it has none,
    from its `.rpiv-lanes.json`; the defaults when it has neither, so a new local
    file can tighten but never loosen (S22 revision 1). */
const thresholdsAt = (root, commit) => {
	const listed = gitIn(root, [
		"ls-tree",
		"-z",
		"--name-only",
		commit,
		"--",
		...LANE_CONFIG_FILES,
	])
		.split("\0")
		.filter(Boolean);
	const name = LANE_CONFIG_FILES.find((file) => listed.includes(file));
	if (name === undefined) return structuredClone(DEFAULT_LANE_THRESHOLDS);
	const text = gitIn(root, ["cat-file", "blob", `${commit}:${name}`]);
	return thresholdsFromRead({ text }, name);
};

/** The thresholds a change is judged by — the stricter of the disk file and the
    base revision's file (D33) — and, when the base file is broken, its
    `{ label, detail }`; a broken base file contributes the defaults, like a
    missing one (S22 revision 2). */
const judgingThresholds = (options, root) => {
	const disk = loadLaneThresholds(root);
	const base = baseRevision(options, root);
	const atBase = base && thresholdsAt(root, base.commit);
	if (!atBase) return { thresholds: disk };
	const merged = stricterThresholds(disk, atBase);
	return {
		// The disk file's broken detail (and the file it names) stays with the limits.
		thresholds: { ...disk, fast: merged.fast },
		...(atBase.broken !== undefined && {
			baseBroken: {
				label: base.label,
				detail: atBase.broken,
				file: atBase.configFile ?? CONFIG_FILE,
			},
		}),
	};
};

/** A broken base-revision config: its diagnostic after any disk one, and the
    same one-step raise as a broken disk file (fast -> normal, once). */
const reportBrokenBase = (result, { label, detail, file }) => {
	const diagnostics = [...result.diagnostics];
	const at = diagnostics[0]?.startsWith("broken config: ") ? 1 : 0;
	diagnostics.splice(at, 0, `broken config: ${file} at ${label}: ${detail}`);
	if (result.lane !== "fast") return { ...result, diagnostics };
	return {
		lane: "normal",
		reasons: [...result.reasons, "broken config: raised to normal"],
		diagnostics,
	};
};

/** What a CLI call classifies: its parsed options, repository root, every listed
    file and the files kept after generated/media paths are dropped. Throws on a
    broken call. */
const cliInput = (argv, cwd) => {
	const options = parseArgs(argv);
	const root = gitIn(cwd, ["rev-parse", "--show-toplevel"]).trim();
	const listed = modeFiles(options, root);
	return {
		options,
		root,
		listed,
		files: listed.filter((file) => !isLaneExcluded(file.path)),
	};
};

/** Files of `git diff --numstat -z -M`: like parseNumstat, except that a rename is
    `added<TAB>deleted<TAB>` followed by its old and new paths as two NUL-ended fields;
    it is counted once, under the new path, with only the lines that changed. */
const parseNumstatRenames = (text) => {
	const fields = text.split("\0");
	const files = [];
	for (let i = 0; i < fields.length; i++) {
		if (!fields[i]) continue;
		// Split on the first two tabs only: a path may hold a tab.
		const [, added, deleted, inline] =
			/^([^\t]*)\t([^\t]*)\t(.*)$/s.exec(fields[i]) ?? [];
		const path = inline || fields[(i += 2)];
		files.push(
			added === "-"
				? { path }
				: { path, added: Number(added), deleted: Number(deleted) },
		);
	}
	return files;
};

/** Changed files of a revision range with rename detection, so a moved file is not
    measured as a deletion plus an addition: `[{ path, added?, deleted? }]` (no counts
    for a binary file). Throws on a broken git call. */
export const renamedRangeFiles = (root, range) =>
	parseNumstatRenames(
		gitIn(root, [
			"diff",
			"--numstat",
			"-z",
			"-M",
			"--end-of-options",
			range,
			"--",
		]),
	);

const sumLines = (files) =>
	files.reduce((sum, f) => sum + f.added + f.deleted, 0);

/** The slice-source size of a revision range: added plus deleted lines over the
    changed files lane counts toward its size limits (generated, media, test and
    fixture files left out), and also without the tool's own folder, whose committed
    evidence is not slice source (#16). `lines` is null when a counted file has no
    line counts (a binary file), never 0. `toolHomeLines` is the text lines left out
    as tool-folder files, so a caller can say what was not counted. Throws on a
    broken git call. */
export const rangeSourceLines = (root, range) => {
	const isSupport = (p) => isTest(slashed(p)) || isFixture(slashed(p));
	const changed = renamedRangeFiles(root, range);
	const toolHomeLines = sumLines(
		changed.filter((f) => isToolHome(f.path) && isCounted(f)),
	);
	const sized = changed.filter(
		(f) => !isToolHome(f.path) && !isLaneExcluded(f.path) && !isSupport(f.path),
	);
	if (!sized.every(isCounted))
		return { lines: null, files: sized.length, toolHomeLines };
	return { lines: sumLines(sized), files: sized.length, toolHomeLines };
};

/** The CLI's stdout for `argv`, run in `cwd`; throws on a broken call. */
const runCli = (argv, cwd) => {
	const { options, root, listed, files } = cliInput(argv, cwd);
	const signal =
		options.graph === undefined
			? {}
			: readHubs(
					resolve(cwd, options.graph),
					files.map((file) => file.path),
				);
	const judged = judgingThresholds(options, root);
	let result = classifyLane(
		{ files, slices: options.slices, hubs: signal.hubs },
		judged.thresholds,
	);
	if (judged.baseBroken !== undefined)
		result = reportBrokenBase(result, judged.baseBroken);
	if (signal.broken !== undefined)
		result = reportBrokenGraph(result, options.graph, signal.broken);
	const { lane, reasons, diagnostics } = result;
	const toolHome = listed.filter((file) => isToolHome(file.path)).length;
	const dropped = listed.length - files.length - toolHome;
	if (dropped) diagnostics.push(`excluded generated/media files: ${dropped}`);
	if (toolHome) diagnostics.push(`excluded tool-folder files: ${toolHome}`);
	return [
		`lane: ${lane}`,
		...reasons.map((reason) => `reason: ${reason}`),
		...diagnostics.map((diagnostic) => `diagnostic: ${diagnostic}`),
	]
		.map((line) => `${line}\n`)
		.join("");
};

if (isMain(import.meta.url)) {
	try {
		process.stdout.write(runCli(process.argv.slice(2), process.cwd()));
	} catch (error) {
		// A broken call never prints a lane (degrade-distinguishes-broken).
		const detail = String(error?.message ?? error).split("\n")[0];
		process.stderr.write(`lane: broken: ${detail}\n`);
		process.exitCode = 2;
	}
}
