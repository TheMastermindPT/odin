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
// No network, no writes: git is asked only read-only questions (`--version`,
// `rev-parse`, `config --get`, `ls-files`), files are only read, and nothing from the
// repository or its config is run. Outside a git repository the git check is a problem
// and the checks that need the file list are unknown.
//
// `data.checks` holds `{ id, status, summary, detail? }` in a fixed order; `data.lines`
// holds one readable line per check (`odin doctor | jq -r '.data.lines[]'`).

import { readdirSync } from "node:fs";
import { realPath } from "../skills/_shared/real-path.mjs";
import { parseCall, requirePositionals } from "./args.ts";
import { type Command, type CommandResult, schema } from "./contract.ts";
import {
	autocrlfCheck,
	CHECK_IDS,
	CHECK_STATUSES,
	type Check,
	type CheckStatus,
	configCheck,
	type FileList,
	gitCheck,
	lanesCheck,
	longpathsCheck,
	nodeCheck,
	readConfig,
	worst,
} from "./doctor-checks.ts";
import { pythonCheck } from "./doctor-python.ts";
import { runnersCheck } from "./doctor-runners.ts";
import { type GitRun, gitProblem, nulFields, runGit } from "./git.ts";

const USAGE = "odin doctor";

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

const DATA_SCHEMA = schema.object({
	root: schema.string(),
	checks: schema.array(CHECK),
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

/** The repository's files from its root: tracked and untracked-not-ignored, without
    the tracked ones deleted from disk. A git that cannot list them is a broken call. */
const listFiles = (root: string): string[] => {
	const list = (args: readonly string[]) => {
		const run = runGit(root, ["ls-files", "-z", ...args]);
		if (!run.ok)
			throw new Error(`cannot list the repository's files: ${gitProblem(run)}`);
		return nulFields(run.stdout);
	};
	const deleted = new Set(list(["--deleted"]));
	return list(["--cached", "--others", "--exclude-standard"]).filter(
		(path) => !deleted.has(path),
	);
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

/** Every check, in CHECK_IDS order. */
const runChecks = (cwd: string): { root: string; checks: Check[] } => {
	const version = runGit(cwd, ["--version"]);
	const top = runGit(cwd, ["rev-parse", "--show-toplevel"]);
	const { root, files } = repoOf(cwd, version, top);
	const config = readConfig(root);
	const gitConfig = (...args: string[]) => runGit(root, ["config", ...args]);
	return {
		root,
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
			configCheck(config),
			pythonCheck(root, files),
			lanesCheck(root),
		],
	};
};

const lineOf = ({ status, id, summary }: Check): string =>
	`${status.padEnd(7)} ${id}: ${summary}`;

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

export const doctorCommand: Command = {
	name: "doctor",
	summary:
		"Check the environment Odin runs in (Node, git, runners, config, Python venv, lanes); read-only.",
	usage: USAGE,
	judges: true,
	dataSchema: DATA_SCHEMA,
	run: (args, { cwd }): CommandResult => {
		const { positionals } = parseCall(args, {});
		requirePositionals(positionals, 0, "nothing");
		requireFolder(cwd);
		const { root, checks } = runChecks(cwd);
		const { verdict, exitCode } = VERDICT[worst(checks.map((c) => c.status))];
		return {
			status: "ok",
			exitCode,
			verdict,
			summary: summaryOf(checks),
			data: { root, checks, lines: checks.map(lineOf) },
		};
	},
};
