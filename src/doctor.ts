// doctor.ts — `odin doctor`: a read-only check of the environment Odin runs in, as a
// judging command. Each check (doctor-checks.ts, doctor-python.ts) is ok, problem or
// unknown, and the verdict reads them:
//   - every check ok -> acceptable, exit 0;
//   - an unknown and no problem -> uncertain, exit 0 (unknown never reads as ok);
//   - any problem -> changes-required, exit 1;
//   - a broken call (an argument, a folder that cannot be read, a repository whose files
//     git cannot list) -> verdict broken, data null, exit 2.
// A malformed `.odin/config.json` or `.odin-lanes.json` is a problem check with its
// parser's message, never a broken call: reporting it is doctor's job.
//
// The guidance check reports how stale the guidance files are (guidance-staleness.ts)
// as information: it is ok when they are stale, never a problem. The config check's
// `architecture db stats:` part is information too: not configured, unavailable (the
// variable `architecture.postgres_stats_env` names is not set) or configured, naming
// only the variable, never its value. The line also names the config's `maturity`, and a
// `mutation.command` to set when the project has a mutation tool and no such key.
//
// No network, no writes: git is asked only read-only questions (`--version`,
// `rev-parse`, `config --get`, `ls-files`, and the guidance check's `--no-optional-locks`
// reads), files are only read, and nothing from the
// repository is run. The one other program is ast-grep's own `--version`, asked when the
// repository holds JS/TS tests (doctor-ast-grep.ts). Outside a git repository the git check is a problem
// and the checks that need the file list are unknown.
//
// `data.checks` holds `{ id, status, summary, detail? }` in a fixed order; `data.tools`
// holds `{ name, present, path?, folder? }` for the optional tools, only looked up
// (doctor-tools.ts; `folder` the subfolder a project linter was found in, tool-folders.ts),
// and never part of the verdict. `data.notes` holds advice that is no check either: a
// pytest suite that can only use one core (doctor-pytest.ts). With `--tools` each present tool also gets `version`
// (its own `--version` run with a timeout, a project linter's package.json, agy never
// run) and each absent one `install`, a hint for this OS that Odin never runs.
// `data.lines` holds one readable line per check, then one `info` line per note and one for the tools,
// then with `--tools` one `info` line per tool, then the `NEXT:` line derived from the
// envelope's `next` (next-step.ts) (`odin doctor --get data.lines`).

import { readdirSync } from "node:fs";
import { realPath } from "../skills/_shared/real-path.mjs";
import { parseCall, requirePositionals } from "./args.ts";
import { type Command, type CommandResult, schema } from "./contract.ts";
import { astGrepCheck } from "./doctor-ast-grep.ts";
import {
	autocrlfCheck,
	CHECK_IDS,
	CHECK_STATUSES,
	type Check,
	type CheckStatus,
	type ConfigRead,
	configCheck,
	type FileList,
	gitCheck,
	guidanceCheck,
	lanesCheck,
	longpathsCheck,
	nodeCheck,
	odinIgnoreCheck,
	readConfig,
	worst,
} from "./doctor-checks.ts";
import { pytestNote } from "./doctor-pytest.ts";
import { pythonCheck } from "./doctor-python.ts";
import { runnersCheck } from "./doctor-runners.ts";
import {
	type ToolsProbe,
	toolLines,
	toolsLine,
	toolsOf,
} from "./doctor-tools.ts";
import {
	type GitRun,
	gitProblem,
	listFiles,
	nulFields,
	runGit,
	topRun,
} from "./git.ts";
import { guidanceStaleness } from "./guidance-staleness.ts";
import { doctorNext } from "./next-step.ts";
import { toolFolders } from "./tool-folders.ts";

const USAGE = "odin doctor [--tools]";

const VERDICT = {
	ok: { verdict: "acceptable", exitCode: 0 },
	unknown: { verdict: "uncertain", exitCode: 0 },
	problem: { verdict: "changes-required", exitCode: 1 },
} as const satisfies Record<CheckStatus, object>;

const CHECK = schema.object(
	{
		id: schema.oneOfValues(CHECK_IDS),
		status: schema.oneOfValues(CHECK_STATUSES),
		summary: schema.string(),
		detail: schema.array(schema.string()),
	},
	["id", "status", "summary"],
);

const TOOL = schema.object(
	{
		name: schema.string(),
		present: schema.boolean(),
		path: schema.string(),
		version: schema.string(),
		install: schema.string(),
		folder: schema.string(),
	},
	["name", "present"],
);

const DATA_SCHEMA = schema.object({
	root: schema.string(),
	checks: schema.array(CHECK),
	tools: schema.array(TOOL),
	notes: schema.array(schema.string()),
	lines: schema.array(schema.string()),
});

/** Throws unless `cwd` is a folder that can be read: a broken call, not a check. */
const requireFolder = (cwd: string): void => {
	try {
		readdirSync(cwd);
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		throw new Error(`cannot read the folder ${cwd}: ${why}`);
	}
};

type Repo = { readonly root: string; readonly files: FileList };

/** The repository `cwd` is in (its real top folder and files), or `cwd` itself with
    why there is no file list. */
const repoOf = (cwd: string, version: GitRun, top: GitRun): Repo => {
	if (!version.ok) return { root: cwd, files: { why: "git not found" } };
	if (!top.ok) return { root: cwd, files: { why: "not a git repository" } };
	const root = realPath(top.stdout.trim());
	return { root, files: { paths: listFiles(root) } };
};

/** Tracked repository files (`git ls-files -z`), or why they cannot be listed. */
const trackedFilesOf = (root: string, files: FileList): FileList => {
	if ("why" in files) return files;
	const run = runGit(root, ["ls-files", "-z"]);
	if (!run.ok) return { why: gitProblem(run) };
	return { paths: nulFields(run.stdout) };
};

/** Every check, in CHECK_IDS order; the config check reads `env` for its DB stats part. */
const runChecks = (
	cwd: string,
	env: NodeJS.ProcessEnv,
): Repo & { readonly checks: Check[]; readonly config: ConfigRead } => {
	const version = runGit(cwd, ["--version"]);
	const top = topRun(cwd);
	const { root, files } = repoOf(cwd, version, top);
	const trackedFiles = trackedFilesOf(root, files);
	const config = readConfig(root);
	const gitConfig = (...args: string[]) => runGit(root, ["config", ...args]);
	return {
		root,
		files,
		config,
		checks: [
			nodeCheck({
				version: process.versions.node,
				typescript: process.features.typescript,
			}),
			gitCheck(version, top),
			longpathsCheck(
				process.platform,
				gitConfig("--type=bool", "--get", "core.longpaths"),
			),
			autocrlfCheck(gitConfig("--get", "core.autocrlf")),
			runnersCheck(root, files, config),
			configCheck(config, { env, root }),
			pythonCheck(root, files),
			astGrepCheck({ root, env }, files, config),
			lanesCheck(root),
			guidanceCheck(guidanceStaleness(root)),
			odinIgnoreCheck(root, trackedFiles),
		],
	};
};

/** Where the repository's project tools may be installed: only its root when its files
    cannot be listed. */
const foldersOf = (
	root: string,
	files: FileList,
	config: ConfigRead,
): readonly string[] =>
	"why" in files
		? [""]
		: toolFolders(
				root,
				files.paths,
				config.kind === "valid" ? config.config : undefined,
			);

const lineOf = ({ status, id, summary }: Check): string =>
	`${status.padEnd(7)} ${id}: ${summary}`;

const noteLine = (note: string): string => `${"info".padEnd(7)} ${note}`;

/** `doctor: 6 ok, 1 problem (config), 1 unknown (runners)`. */
const summaryOf = (checks: readonly Check[]): string => {
	const part = (status: CheckStatus) => {
		const ids = checks.filter((c) => c.status === status).map((c) => c.id);
		const named =
			status === "ok" || ids.length === 0 ? "" : ` (${ids.join(", ")})`;
		return `${ids.length} ${status}${named}`;
	};
	return `doctor: ${CHECK_STATUSES.map(part).join(", ")}`;
};

type DoctorPlace = {
	/** The folder doctor runs in. */
	readonly cwd: string;
	/** The environment the optional tools are looked up in (PATH, PATHEXT, ...), and
	    the config check's DB stats variable (only whether it is set). */
	readonly env: NodeJS.ProcessEnv;
	/** With --tools: probe each present tool's version, give each absent one an
	    install hint for this platform (doctor-tools.ts). */
	readonly tools?: ToolsProbe;
};

/** Doctor in the folder `cwd`, its optional tools looked up in `env` (and probed with
    `tools`). The verdict reads the checks only: the tools tier is information. */
export const runDoctor = ({
	cwd,
	env,
	tools: probe,
}: DoctorPlace): CommandResult => {
	requireFolder(cwd);
	const { root, checks, files, config } = runChecks(cwd, env);
	const { verdict, exitCode } = VERDICT[worst(checks.map((c) => c.status))];
	const tools = toolsOf(root, env, probe, foldersOf(root, files, config));
	const note = pytestNote(root, config, env);
	const notes = note === null ? [] : [note];
	const next = doctorNext(checks);
	return {
		status: "ok",
		exitCode,
		verdict,
		summary: summaryOf(checks),
		data: {
			root,
			checks,
			tools,
			notes,
			lines: [
				...checks.map(lineOf),
				...notes.map(noteLine),
				toolsLine(tools),
				...toolLines(tools),
				`NEXT: ${next}`,
			],
		},
		next,
	};
};

export const doctorCommand: Command = {
	name: "doctor",
	summary:
		"Check the environment Odin runs in (Node, git, runners, config, Python venv, lanes, guidance); read-only.",
	usage: USAGE,
	judges: true,
	dataSchema: DATA_SCHEMA,
	run: (args, { cwd }): CommandResult => {
		const { positionals, values } = parseCall(args, {
			tools: { type: "boolean" },
		});
		requirePositionals(positionals, 0, "nothing");
		return runDoctor({
			cwd,
			env: process.env,
			...(values.tools ? { tools: { platform: process.platform } } : {}),
		});
	},
};
