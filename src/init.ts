// init.ts: `odin init [--profile solo|team] [--suite "<command>"] [--write]`, the setup
// a developer runs first.
// A judging command: an ok run is verdict acceptable, exit 0; a call that cannot run (not
// a git repository, a bad flag, a config the parser rejects, a config that cannot be
// read or a dangling link on the way to it, read as the loader reads it,
// odin-config.mjs findOdinConfig) is broken, exit 2, nothing written. In a linked
// worktree with no config of its own it proposes the main checkout's, which counts there,
// and a diagnostic says that the copy it would write replaces it. Git
// decides whether the ignore rule holds (ignore-probe.ts): a file git already reads
// right is left as written; when no planned edit makes git apply the rule, the run says
// why in its diagnostics and is verdict uncertain, exit 0, never a success.
//
// It is a dry run by default. `data.changes` lists each file it would write, in order,
// as `{ path, action, diff }`: `action` create, update or none, and `diff` the unified
// diff of the exact text before and after (text-diff.ts; `""` for none). `--write`
// applies exactly those changes, each file written whole (odin-dir.ts replaceFile), then
// reads `.odin/config.json` back through the parser (odin-config.mjs parseOdinConfig),
// which must accept it. So a second `--write` reports every change as none.
//
//   data.profile   solo (the default) or team
//   data.profile_note  what the profile's git-ignore rule does (init-ignore.ts)
//   data.changes   the planned changes, the same whether written or not
//   data.config    the proposed `.odin/config.json` object (init-config.ts)
//   data.next      one read-only first step to try: /odin:deep-review when the tree has
//                  changes (untracked files too) or the branch is ahead of its
//                  upstream, else /odin:research; read before anything is written
//   data.note      the zero-lock-in line
//   data.first_time  true when no .odin/config.json counts here before this run, so a
//                  write creates the first one (a dry run says what a write would be)
//   data.start     where a new user starts: map, review, existing or empty, with
//                  data.start_item the first ready item of an effort map, else null
//                  (init-start.ts); read before anything is written
//   data.suite     `{ detected, from, configured, script }`: a full-suite command
//                  found in the project files and where, only proposed (init-suite.ts),
//                  the `suite.command` the config holds now, and the package script's
//                  text when the detected command runs one
//   data.mutation  `{ detected, from, configured, note }`: the same for
//                  `mutation.command` (init-mutation.ts), which init never writes
//   data.tools     the optional tools that would help this repository and are missing,
//                  at most five (init-tools.ts); init only lists them, it installs none
//
// `--suite "<command>"` sets `suite.command` to the command's words, split as odin
// splits command lines (shell-word.mjs); written only with --write. A blank command, one
// that needs a shell and one whose backslash would be lost (shell-need.mjs) are usage
// errors. Without the flag init never writes `suite.command`. A saved command that needs a
// shell is named in the diagnostics and makes the run uncertain; `--suite` replaces a
// saved `suite.command`.
//
// Switching from solo to team also plans the clone's exclude file, without the line that
// keeps `.odin/` ignored: in the diff like every other change, and named in the
// diagnostics, since the line may be the user's own. Team also reads the user's own
// ignore file for all repositories (core.excludesFile): the `.gitignore` is planned to win
// over it, and a line there that still hides a shared file is named.
//
// Paths are from the repository root, `/`-separated; a git file outside the worktree (a
// linked worktree's exclude file) is named by its absolute path.

import { mkdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import {
	CONFIG_PATH,
	findOdinConfig,
	type OdinConfig,
	parseOdinConfig,
} from "../skills/_shared/odin-config.mjs";
import { commandProblems } from "../skills/_shared/shell-need.mjs";
import { parseCall, requirePositionals } from "./args.ts";
import { configSchemaText } from "./config-schema.ts";
import {
	type Command,
	type CommandResult,
	schema,
	UsageError,
} from "./contract.ts";
import { gitProblem, listFiles } from "./git.ts";
import {
	type IgnoreRule,
	type IgnoreTexts,
	KEPT_PROBES,
	ODIN_PROBE,
	probeIgnored,
	type UserIgnore,
	userIgnoreFile,
} from "./ignore-probe.ts";
import {
	astGrepNotes,
	planConfig,
	pointsAtSchema,
	runnerNotes,
	SCHEMA_FILE,
} from "./init-config.ts";
import {
	SOLO_NOTE,
	soloExclude,
	TEAM_NOTE,
	teamBlock,
	teamExclude,
	teamGitignore,
	wholeFolderLines,
} from "./init-ignore.ts";
import { detectMutation } from "./init-mutation.ts";
import { aheadOfUpstream, START_VALUES, startOf } from "./init-start.ts";
import { detectSuite, suiteWords } from "./init-suite.ts";
import { helpfulTools } from "./init-tools.ts";
import { odinDirOf, replaceFile } from "./odin-dir.ts";
import { type Repo, readGit, readRepo } from "./status-git.ts";
import { unifiedDiff } from "./text-diff.ts";

const USAGE = 'odin init [--profile solo|team] [--suite "<command>"] [--write]';
const PROFILES = ["solo", "team"] as const;
type Profile = (typeof PROFILES)[number];
const ACTIONS = ["create", "update", "none"] as const;
type Action = (typeof ACTIONS)[number];

const REVIEW_NEXT = "Try /odin:deep-review on your current changes.";
const RESEARCH_NEXT =
	"Try /odin:research <a question about this code> to see how Odin reads your repo.";
const NOTE =
	"Odin adds no build step and no runtime dependency. To remove it, uninstall the plugin and delete .odin/.";

const WORDS_OR_NULL = schema.oneOf(
	schema.null(),
	schema.array(schema.string()),
);

const DATA_SCHEMA = schema.object({
	profile: schema.oneOfValues(PROFILES),
	profile_note: schema.string(),
	changes: schema.array(
		schema.object({
			path: schema.string(),
			action: schema.oneOfValues(ACTIONS),
			diff: schema.string(),
		}),
	),
	config: { type: "object" },
	next: schema.string(),
	note: schema.string(),
	first_time: schema.boolean(),
	start: schema.oneOfValues(START_VALUES),
	start_item: schema.oneOf(
		schema.null(),
		schema.object({
			effort: schema.string(),
			id: schema.string(),
			title: schema.string(),
		}),
	),
	suite: schema.object({
		detected: WORDS_OR_NULL,
		from: schema.oneOf(schema.null(), schema.string()),
		configured: WORDS_OR_NULL,
		script: schema.oneOf(schema.null(), schema.string()),
	}),
	mutation: schema.object({
		detected: WORDS_OR_NULL,
		from: schema.oneOf(schema.null(), schema.string()),
		configured: WORDS_OR_NULL,
		note: schema.oneOf(schema.null(), schema.string()),
	}),
	tools: schema.array(
		schema.object({
			name: schema.string(),
			adds: schema.string(),
			install: schema.oneOf(schema.null(), schema.string()),
			page: schema.string(),
			folder: schema.oneOf(schema.null(), schema.string()),
		}),
	),
});

/** One file init would write: where, as shown and on disk, and its text before (undefined:
    no file) and after. */
type Planned = {
	readonly path: string;
	readonly file: string;
	readonly before: string | undefined;
	readonly after: string;
};

type Change = {
	readonly path: string;
	readonly action: Action;
	readonly diff: string;
};

/** The text of `file`, or undefined when there is none; any other read failure throws. */
const readText = (file: string): string | undefined => {
	try {
		return readFileSync(file, "utf-8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
};

/** What one run sets up: the repository's top folder, the profile and the
    `--suite` words (null: no --suite). */
type Setup = {
	readonly root: string;
	readonly profile: Profile;
	readonly suite: readonly string[] | null;
};

/** A file as shown: from the root with `/` when inside it, else absolute with `/`. */
const shown = ({ root }: Setup, file: string): string => {
	const rel = relative(root, file);
	const inside = rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
	return (inside ? rel : file).replaceAll("\\", "/");
};

/** The file at `file` (absolute, or from the root), its text now and after `edit`. */
const planned = (
	at: Setup,
	file: string,
	edit: (before: string | undefined) => string,
): Planned => {
	const absolute = resolve(at.root, file);
	const before = readText(absolute);
	return {
		path: shown(at, absolute),
		file: absolute,
		before,
		after: edit(before),
	};
};

/** The exclude file git reads for this clone (every worktree shares it). */
const excludeFile = ({ root }: Setup): string => {
	const run = readGit(root, ["rev-parse", "--git-path", "info/exclude"]);
	if (!run.ok)
		throw new Error(`cannot find the git exclude file: ${gitProblem(run)}`);
	return resolve(root, run.stdout.trim());
};

/** Why git does not apply the profile's rule to an ignore text, or null when it does. */
type Check = (text: string) => string | null;

const NOT_IGNORED = "git still does not ignore .odin/";

const soloCheck =
	(gitignore: string | undefined): Check =>
	(text) => {
		const probe = probeIgnored({ gitignore, exclude: text });
		if (!probe.ok) return probe.problem;
		return probe.ignored.has(ODIN_PROBE) ? null : NOT_IGNORED;
	};

/** Why git ignores a shared file under `texts`, with the lines that do it and what the
    developer can do, or null; only the lines that `counts` takes. */
const hiddenShared = (
	texts: IgnoreTexts,
	counts: (rule: IgnoreRule) => boolean = () => true,
): string | null => {
	const probe = probeIgnored(texts);
	if (!probe.ok) return probe.problem;
	const hidden = KEPT_PROBES.flatMap((path) => {
		const rule = probe.ignored.get(path);
		return rule !== undefined && counts(rule) ? [{ path, ...rule }] : [];
	});
	if (hidden.length === 0) return null;
	const paths = hidden.map(({ path }) => path).join(" and ");
	const lines = hidden.map(
		({ file, line }) => `the line \`${line}\` in ${file}`,
	);
	return `git still ignores ${paths} because of ${[...new Set(lines)].join(" and ")}. Odin leaves such a line alone: remove that line or make it narrower, then run odin init --profile team again`;
};

/** Checks a `.gitignore` alone, as a teammate has it, then with the user's own ignore
    file, which can hide a shared file in this user's clone. */
const teamCheck =
	(user: UserIgnore): Check =>
	(gitignore) => {
		const alone = probeIgnored({ gitignore });
		if (!alone.ok) return alone.problem;
		if (!alone.ignored.has(ODIN_PROBE)) return NOT_IGNORED;
		return hiddenShared({ gitignore }) ?? hiddenShared({ gitignore, user });
	};

/** Where a probe's exclude file is, as git names it. */
const PROBE_EXCLUDE = ".git/info/exclude";

/** Whether a line of an exclude text hides a shared file that `gitignore` shares. */
const teamExcludeCheck =
	(gitignore: string): Check =>
	(exclude) =>
		hiddenShared({ gitignore, exclude }, ({ file }) => file === PROBE_EXCLUDE);

type Edit = (before: string | undefined) => string;

/** The ignore file and why git does not apply its rule (null: it does). */
type Settled = { readonly file: Planned; readonly problem: string | null };

/** `file` as the first text git accepts (`check`): its text now, else each of `edits`
    in turn; when git accepts none, the last edit with why. */
const settled = (
	at: Setup,
	file: string,
	edits: readonly [Edit, ...Edit[]],
	check: Check,
): Settled => {
	const base = planned(at, file, (before) => before ?? "");
	const candidates = [
		...(base.before === undefined ? [] : [base.before]),
		...edits.map((edit) => edit(base.before)),
	];
	let problem: string | null = null;
	for (const after of candidates) {
		problem = check(after);
		if (problem === null) return { file: { ...base, after }, problem };
	}
	const after = candidates[candidates.length - 1] ?? base.after;
	return { file: { ...base, after }, problem: `${base.path}: ${problem}` };
};

/** The ignore rule of `profile` (init-ignore.ts), with what may undo it. */
type IgnorePlan = {
	readonly files: readonly Planned[];
	readonly diagnostics: readonly string[];
	readonly uncertain: boolean;
};

const problemsOf = (...all: readonly Settled[]): string[] =>
	all.flatMap(({ problem }) => (problem === null ? [] : [problem]));

const soloPlan = (at: Setup): IgnorePlan => {
	const gitignore = readText(join(at.root, ".gitignore"));
	const exclude = settled(
		at,
		excludeFile(at),
		[soloExclude],
		soloCheck(gitignore),
	);
	const diagnostics = problemsOf(exclude);
	return {
		files: [exclude.file],
		diagnostics,
		uncertain: diagnostics.length > 0,
	};
};

/** Says which lines leave the exclude file: they may be the user's own, and the file
    serves every worktree of the clone. */
const removalNote = ({ path, before }: Planned): string => {
	const lines = wholeFolderLines(before).map((line) => `\`${line}\``);
	return `${path}: removes the line ${lines.join(" and ")}, which keeps ${CONFIG_PATH} ignored in this clone and all its worktrees. On a branch without this .gitignore, also in other worktrees, .odin/ then shows as untracked, and \`git add -A\` there would take your private Odin files: bring the new .gitignore to those branches first`;
};

/** The team rule in `.gitignore`, then the exclude file, only when a line in it must go
    before git applies that rule in this clone. */
const teamPlan = (at: Setup): IgnorePlan => {
	const gitignore = settled(
		at,
		".gitignore",
		[teamGitignore, teamBlock],
		teamCheck(userIgnoreFile(at.root)),
	);
	const exclude = settled(
		at,
		excludeFile(at),
		[teamExclude],
		teamExcludeCheck(gitignore.file.after),
	);
	const { file } = exclude;
	const removed = file.after === (file.before ?? "") ? [] : [file];
	const problems = problemsOf(gitignore, exclude);
	return {
		files: [gitignore.file, ...removed],
		diagnostics: [...problems, ...removed.map(removalNote)],
		uncertain: problems.length > 0,
	};
};

type Plan = {
	readonly files: readonly Planned[];
	readonly config: object;
	/** The proposed config as Odin reads it. */
	readonly parsed: OdinConfig;
	/** True when no config file counts here before this run. */
	readonly firstTime: boolean;
	/** The `suite.command` the config holds before this run. */
	readonly configuredSuite: readonly string[] | null;
	/** The `mutation.command` the config holds. */
	readonly configuredMutation: readonly string[] | null;
	/** Why a command of the proposed config cannot run (shell-need.mjs), one text each. */
	readonly refused: readonly string[];
	readonly diagnostics: readonly string[];
	/** True when git does not apply the ignore rule. */
	readonly uncertain: boolean;
};

/** What the plan leaves wrong, for the summary: empty when nothing. */
const warningOf = ({ uncertain, refused }: Plan): string => {
	const parts = [
		...(uncertain ? ["the ignore rule does not take effect"] : []),
		...(refused.length > 0 ? ["a saved command cannot run as it is"] : []),
	];
	return parts.length === 0
		? ""
		: ` ${parts.join(", and ")}; see the diagnostics.`;
};

/** In a linked worktree that uses the config of the main checkout `main` (null: none): the
    file init writes there is a copy that replaces it. It turns `review.cross` on, which
    the main checkout's does not do here, and starts its ratchets without their baseline. */
const copyNote = (
	main: string | null,
	{ review, ratchets }: OdinConfig,
): string[] => {
	if (main === null) return [];
	const more = [
		...(review.cross === null
			? []
			: ["the copy turns review.cross on here too"]),
		...(ratchets.length === 0
			? []
			: [
					`the ratchet baseline stays behind, so copy ${main}/.odin/ratchets.json too: an odin ratchet --update without it accepts today's counts`,
				]),
	];
	return [
		[
			`${main}/${CONFIG_PATH} counts in this worktree until it has its own ${CONFIG_PATH}, which replaces it whole: to change it for every worktree, run odin init in ${main}`,
			...more,
		].join("; "),
	];
};

/** Every file init would write, in order, the proposed config and the diagnostics.
    Throws (broken) when the existing config does not parse. */
const plan = (at: Setup): Plan => {
	const { text, main } = findOdinConfig(at.root);
	const team = at.profile === "team";
	const proposed = planConfig(text, team, at.suite);
	const current = at.suite === null ? proposed : planConfig(text, team);
	const refused = commandProblems(proposed.parsed);
	const config = planned(at, CONFIG_PATH, () => proposed.text);
	const ignore = team ? teamPlan(at) : soloPlan(at);
	const schemaFiles = pointsAtSchema(proposed.config)
		? [planned(at, SCHEMA_FILE, () => configSchemaText())]
		: [];
	return {
		config: proposed.config,
		parsed: proposed.parsed,
		firstTime: text === undefined,
		configuredSuite: current.parsed.suite.command,
		configuredMutation: current.parsed.mutation.command,
		refused,
		diagnostics: [
			...ignore.diagnostics,
			...refused,
			...copyNote(main, proposed.parsed),
			...astGrepNotes(at.root, proposed.parsed),
			...runnerNotes(at.root, proposed.parsed),
		],
		files: [...ignore.files, config, ...schemaFiles],
		uncertain: ignore.uncertain,
	};
};

const changeOf = ({ path, before, after }: Planned): Change => ({
	path,
	action:
		before === after ? "none" : before === undefined ? "create" : "update",
	diff: unifiedDiff(path, before, after),
});

/** Writes every planned file that changes, whole, then checks the written config. */
const write = ({ root }: Setup, files: readonly Planned[]): void => {
	for (const { file, before, after } of files) {
		if (before === after) continue;
		mkdirSync(dirname(file), { recursive: true });
		if (file.startsWith(join(root, ".odin")))
			odinDirOf(root, "odin init", relative(root, file));
		replaceFile(file, after);
	}
	parseOdinConfig(readFileSync(join(root, CONFIG_PATH), "utf-8"));
};

/** The first step to try: review changes when there are some, else research. */
const nextOf = (repo: Repo): string =>
	repo.facts.changed + repo.facts.untracked > 0 || aheadOfUpstream(repo)
		? REVIEW_NEXT
		: RESEARCH_NEXT;

const profileOf = ({ profile: value }: { profile?: string }): Profile => {
	if (value === undefined) return "solo";
	if ((PROFILES as readonly string[]).includes(value)) return value as Profile;
	throw new UsageError(`unknown profile: ${value} (solo or team)`);
};

/** What init tells the skill for a first-time tour, read before anything is written. */
const tourOf = (repo: Repo, setup: Plan) => {
	const { start, start_item, diagnostics } = startOf(repo);
	const project = { root: repo.root, paths: listFiles(repo.root) };
	const suite = detectSuite(project, setup.configuredSuite);
	const mutation = detectMutation(repo.root, setup.configuredMutation);
	const tools = helpfulTools({
		...project,
		config: setup.parsed,
		env: process.env,
		platform: process.platform,
	});
	return {
		data: {
			first_time: setup.firstTime,
			start,
			start_item,
			suite,
			mutation,
			tools,
		},
		diagnostics,
	};
};

const run = (args: readonly string[], cwd: string): CommandResult => {
	const { positionals, values } = parseCall(args, {
		profile: { type: "string" },
		suite: { type: "string" },
		write: { type: "boolean" },
	});
	requirePositionals(positionals, 0, "nothing");
	const profile = profileOf(values);
	const suite = values.suite === undefined ? null : suiteWords(values.suite);
	const repo = readRepo(cwd);
	const at: Setup = { root: repo.root, profile, suite };
	const next = nextOf(repo);
	const planOfRun = plan(at);
	const tour = tourOf(repo, planOfRun);
	const { files, config, diagnostics } = planOfRun;
	const changes = files.map(changeOf);
	if (values.write) write(at, files);
	const count = changes.filter((change) => change.action !== "none").length;
	const done = values.write ? "written" : "planned; pass --write to apply";
	const choose =
		values.profile === undefined
			? " No --profile given: solo is the default; pass --profile team to share .odin/config.json."
			: "";
	const warn = warningOf(planOfRun);
	return {
		status: "ok",
		exitCode: 0,
		verdict: warn === "" ? "acceptable" : "uncertain",
		summary: `init (${profile}):${warn} ${count} of ${changes.length} files to change, ${done}.${choose}`,
		data: {
			profile,
			profile_note: profile === "solo" ? SOLO_NOTE : TEAM_NOTE,
			changes,
			config,
			next,
			note: NOTE,
			...tour.data,
		},
		diagnostics: [...diagnostics, ...tour.diagnostics],
	};
};

export const initCommand: Command = {
	name: "init",
	summary:
		"Set Odin up in this repository: a dry run of the git-ignore rule and .odin/config.json it would write, or --write to apply it.",
	usage: USAGE,
	judges: true,
	dataSchema: DATA_SCHEMA,
	run: (args, { cwd }) => run(args, cwd),
};
