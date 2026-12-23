// map.ts — `odin map <check|sync|publish>` (W3c S4a M2, S4c), a judging command over
// the effort maps (map-read.ts, map-file.ts).
//   check [<effort>]   `docs/maps/<effort>.md`, or every `docs/maps/*.md`:
//       acceptable  every map is valid (no maps at all included: an empty list);
//       uncertain   (exit 0) a `done` item depends on one that is not done, or a
//                   dependency has no reason in `needs` (map-needs.ts), each named, or
//                   a file not read as a map may be a damaged one;
//       broken      (exit 2) any map is broken, or `docs/maps/` cannot be listed.
//     A file there that is no map is named in the diagnostics (map-read.ts).
//     `data` is { maps: [{ effort, path, items, state }] }. It writes nothing.
//   plan [<effort>] [--text]            what can run in parallel (map-plan.ts), read only;
//   sync <effort> [--repo]              the offline GitHub snapshot (map-sync.ts);
//   publish <effort> [--apply] [--repo] issues from the map (map-publish.ts).
// Both GitHub subcommands refuse a broken map first. Any other subcommand is broken.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseCall, requirePositionals } from "./args.ts";
import { type Command, type CommandResult, UsageError } from "./contract.ts";
import { GH_TIMEOUT_MS, type Gh } from "./gh.ts";
import { EFFORT_PATTERN, type EffortMap } from "./map-file.ts";
import { gitHubOf } from "./map-github.ts";
import { planMap } from "./map-plan.ts";
import { publishMap } from "./map-publish.ts";
import { type MapRead, type Roots, readMap, readMaps } from "./map-read.ts";
import { MAP_DATA_SCHEMA } from "./map-schema.ts";
import { syncMap } from "./map-sync.ts";
import { withIssues } from "./map-writeback.ts";
import { replaceFile } from "./odin-dir.ts";
import { readRepo } from "./status-git.ts";
import { homeOf } from "./status-home.ts";

const USAGE =
	"odin map check [<effort>] | odin map plan [<effort>] [--text] | odin map sync <effort> [--repo owner/repo] | odin map publish <effort> [--apply] [--repo owner/repo]";

/** Throws a UsageError unless `effort` is a well-formed effort name. */
export const requireEffort = (effort: string): string => {
	if (!EFFORT_PATTERN.test(effort))
		throw new UsageError(
			`effort ${effort} must match ${EFFORT_PATTERN.source}`,
		);
	return effort;
};

/** The worktree's top folder and the home of its `.odin/`; throws outside a repo. */
export const rootsOf = (cwd: string): Roots => {
	const repo = readRepo(cwd);
	return { root: repo.root, home: homeOf(repo).root };
};

type Maps = ReturnType<typeof readMaps>;

/** What an `uncertain` check found, or null when nothing is to look at. */
const lookAt = (notes: number, doubtful: number): string | null => {
	const said = [
		...(notes > 0
			? [
					`${notes} note(s): a done item before unfinished work, or a dependency with no reason in needs`,
				]
			: []),
		...(doubtful > 0
			? [`${doubtful} file(s) not read that may be a damaged map`]
			: []),
	];
	return said.length > 0 ? said.join("; ") : null;
};

/** The verdict on maps that are all valid, each file skipped named. */
const judged = ({ reads, skipped }: Maps): CommandResult => {
	const notes = reads.flatMap((r) => r.notes);
	const maps = reads.map((r) => ({
		effort: r.effort,
		path: r.path,
		items: r.map?.items ?? [],
		state: r.notes.length > 0 ? "uncertain" : "acceptable",
	}));
	const doubtful = skipped.filter((s) => s.mayHide).length;
	const found = lookAt(notes.length, doubtful);
	return {
		status: "ok",
		exitCode: 0,
		verdict: found === null ? "acceptable" : "uncertain",
		summary: `map check: ${found ?? `${maps.length} map(s) valid`}`,
		data: { maps },
		diagnostics: [...notes, ...skipped.map((s) => s.note)],
	};
};

const check = (args: readonly string[], cwd: string): CommandResult => {
	const { positionals } = parseCall(args, {});
	const [effort, ...extra] = positionals;
	if (extra.length > 0)
		throw new UsageError(`unexpected argument: ${extra.join(" ")}`);
	const maps = readMaps(
		rootsOf(cwd),
		effort === undefined ? undefined : requireEffort(effort),
	);
	const { reads, skipped } = maps;
	const problems = reads.flatMap((r) => r.problems);
	if (problems.length > 0)
		return {
			status: "broken",
			summary: `map check: ${reads.filter((r) => r.problems.length > 0).length} broken map(s)`,
			diagnostics: [...problems, ...skipped.map((s) => s.note)],
		};
	return judged(maps);
};

const plan = (args: readonly string[], cwd: string): CommandResult => {
	const { values, positionals } = parseCall(args, {
		text: { type: "boolean" },
	});
	const [effort, ...extra] = positionals;
	if (extra.length > 0)
		throw new UsageError(`unexpected argument: ${extra.join(" ")}`);
	return planMap(
		rootsOf(cwd),
		effort === undefined ? undefined : requireEffort(effort),
		values.text === true,
	);
};

/** The one map a GitHub subcommand works on, or the broken result of a broken map. */
const validMap = (
	roots: Roots,
	effort: string,
	who: string,
): { read: MapRead; map: EffortMap } | CommandResult => {
	const read = readMap(roots, requireEffort(effort));
	if (read.map === null)
		return {
			status: "broken",
			summary: `${who}: map ${effort} is broken`,
			diagnostics: read.problems,
		};
	return { read, map: read.map };
};

const via = (): Gh => ({ env: process.env, timeoutMs: GH_TIMEOUT_MS });

/** The options of `map sync` and `map publish` (`--apply` is publish's only). */
export const MAP_OPTIONS = {
	repo: { type: "string" },
	apply: { type: "boolean" },
} as const;

/** The map file rewritten with `issues` (atomically), then its check's problems. */
const writeBackOf =
	(roots: Roots, read: MapRead) =>
	(issues: ReadonlyMap<string, number>): readonly string[] => {
		const abs = join(roots.root, ...read.path.split("/"));
		replaceFile(abs, withIssues(readFileSync(abs, "utf-8"), issues));
		return readMap(roots, read.effort).problems;
	};

const github = (
	sub: "sync" | "publish",
	args: readonly string[],
	cwd: string,
): CommandResult => {
	const { values, positionals } = parseCall(args, MAP_OPTIONS);
	requirePositionals(positionals, 1, "effort");
	if (sub === "sync" && values.apply)
		throw new UsageError("--apply belongs to map publish");
	const roots = rootsOf(cwd);
	const found = validMap(roots, positionals[0] ?? "", `map ${sub}`);
	if ("status" in found) return found;
	const at = gitHubOf({ given: values.repo, root: roots.root, via: via() });
	if (sub === "sync") return syncMap(found.map, at, roots.home);
	return publishMap(
		{
			map: found.map,
			path: found.read.path,
			at,
			writeBack: writeBackOf(roots, found.read),
		},
		values.apply === true,
	);
};

export const mapCommand: Command = {
	name: "map",
	summary:
		"Check the Wayfinder effort maps under docs/maps/ (one odin-map JSON block each); plan what can run in parallel on one; sync their GitHub issues into an offline snapshot; publish their items as GitHub issues (dry run unless --apply).",
	usage: USAGE,
	judges: true,
	dataSchema: MAP_DATA_SCHEMA,
	run: (args, { cwd }): CommandResult => {
		const [sub, ...rest] = args;
		if (sub === undefined) throw new UsageError("missing subcommand: check");
		if (sub === "check") return check(rest, cwd);
		if (sub === "plan") return plan(rest, cwd);
		if (sub === "sync" || sub === "publish") return github(sub, rest, cwd);
		throw new UsageError(`unknown subcommand: ${sub}`);
	},
};
