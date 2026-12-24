// verdict-log.ts — the verdicts `odin preflight` and `odin reprove-red` reached, one
// JSON line per judged run in `<git-dir>/odin/verdicts.jsonl` (the worktree's own git
// dir, never committed): `{ at, command, verdict, slice, base, candidate, expect }`, the
// candidate a full sha. Only those two CLI wrappers write it (`odin evidence` stays
// read-only); `odin status --brief` reads it.
//
// recordRun wraps a wrapper's run: a result is recorded with its verdict (`broken` for a
// broken one); a run that throws after git and the candidate commit resolve is recorded
// `broken`, then returned as the same broken result the dispatcher would print. A
// UsageError, or a run outside git, records nothing. A failed append adds a diagnostic
// and never changes the verdict. A call whose place carries `proof` also gets its line in
// the proof record (proof-log.ts appendProof), after the verdict log's. readVerdicts gives the newest entry per command; a
// corrupt line, an unreadable file or a link to a missing file is broken, never none
// (degrade-distinguishes-broken).

import {
	appendFileSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	statSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { brokenResult, type CommandResult, UsageError } from "./contract.ts";
import { runGit } from "./git.ts";
import { appendProof, type ProofPlace } from "./proof-log.ts";

const SHOWN = "<git-dir>/odin/verdicts.jsonl";
const FILE = ["odin", "verdicts.jsonl"] as const;
const COMMANDS = ["preflight", "reprove-red"] as const;
type Judged = (typeof COMMANDS)[number];
const EXPECTS = ["red", "green"] as const;
type Expect = (typeof EXPECTS)[number];

export type VerdictEntry = {
	readonly at: string;
	readonly command: Judged;
	readonly verdict: string;
	readonly slice: string | null;
	/** The base as resolved, or as given when a broken run never resolved it. */
	readonly base: string | null;
	/** The full sha of the commit judged. */
	readonly candidate: string;
	readonly expect: Expect | null;
};

type Latest = { [C in Judged]?: VerdictEntry };

export type Verdicts =
	| { readonly status: "ok"; readonly latest: Readonly<Latest> }
	| { readonly status: "none" }
	| { readonly status: "broken"; readonly reason: string };

/** What a run is about, before it runs: enough to record a broken one. */
type RunPlace = {
	readonly command: Judged;
	readonly slice: string | null;
	readonly base: string | null;
	/** The candidate as given; resolved to a sha only for a broken run. */
	readonly candidate: string;
	readonly expect: Expect | null;
	/** What the proof record needs (proof-log.ts); none writes no proof line. */
	readonly proof?: ProofPlace;
};

/** What an ok or broken result says about the run. */
export type RunFacts = Partial<
	Pick<VerdictEntry, "slice" | "base" | "candidate">
> & {
	/** The language a re-proof ran, for the proof record. */
	readonly language?: string;
};

/** One wrapper call: where it runs, what it is about, and its usage line. */
export type RunCall = {
	readonly cwd: string;
	readonly place: RunPlace;
	readonly usage: string;
};

type Outcome = { readonly verdict: string; readonly facts: RunFacts };

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

const gitLine = (call: RunCall, args: readonly string[]): string | null => {
	const run = runGit(call.cwd, ["--no-optional-locks", "rev-parse", ...args]);
	return run.ok ? run.stdout.trim() : null;
};

/** The worktree's absolute git dir and the full sha the outcome judged, or null when
    the call is in no repository or its candidate names no commit. */
const resolvePlace = (
	call: RunCall,
	{ facts }: Outcome,
): { gitDir: string; sha: string } | null => {
	const gitDir = gitLine(call, ["--path-format=absolute", "--git-dir"]);
	const rev = facts.candidate ?? call.place.candidate;
	const sha =
		gitDir === null
			? null
			: gitLine(call, ["--verify", "--quiet", `${rev}^{commit}`]);
	return gitDir === null || sha === null ? null : { gitDir, sha };
};

/** Appends `entry` to the log of the worktree at `gitDir`; null, or why it could not. */
const append = (gitDir: string, entry: VerdictEntry): string | null => {
	const file = join(gitDir, ...FILE);
	try {
		mkdirSync(dirname(file), { recursive: true });
		appendFileSync(file, `${JSON.stringify(entry)}\n`);
		return null;
	} catch (error) {
		return `verdict not recorded: cannot write ${SHOWN} (${messageOf(error)})`;
	}
};

const verdictOf = (result: CommandResult): string =>
	result.status === "ok" ? (result.verdict ?? "broken") : "broken";

const withDiagnostics = (
	result: CommandResult,
	diagnostics: readonly (string | null)[],
): CommandResult => {
	const added = diagnostics.filter((d): d is string => d !== null);
	return added.length === 0
		? result
		: { ...result, diagnostics: [...(result.diagnostics ?? []), ...added] };
};

/** Records `outcome` of `call` (and its proof line) for `result`; `result` with the
    diagnostics of any failed append. */
const record = (
	call: RunCall,
	outcome: Outcome,
	result: CommandResult,
): CommandResult => {
	const at = resolvePlace(call, outcome);
	if (at === null) return result;
	const { place } = call;
	const { facts } = outcome;
	const base = facts.base ?? place.base;
	const logged = append(at.gitDir, {
		at: new Date().toISOString(),
		command: place.command,
		verdict: outcome.verdict,
		slice: facts.slice ?? place.slice,
		base,
		candidate: at.sha,
		expect: place.expect,
	});
	const proved =
		place.proof === undefined
			? null
			: appendProof({
					cwd: call.cwd,
					proof: place.proof,
					verdict: outcome.verdict,
					commit: at.sha,
					base,
					language: facts.language,
					result,
				});
	return withDiagnostics(result, [logged, proved]);
};

/** `run()`'s result, recorded in the verdict log (see the header); `run` also returns
    what the result itself says (the resolved base and candidate). */
export const recordRun = (
	call: RunCall,
	run: () => { result: CommandResult; facts: RunFacts },
): CommandResult => {
	let done: { result: CommandResult; facts: RunFacts };
	try {
		done = run();
	} catch (error) {
		if (error instanceof UsageError) throw error;
		const broken = brokenResult(error, call.usage);
		return record(call, { verdict: "broken", facts: {} }, broken);
	}
	const { result, facts } = done;
	return record(call, { verdict: verdictOf(result), facts }, result);
};

const isText = (value: unknown): value is string => typeof value === "string";
const isTextOrNull = (value: unknown): boolean =>
	value === null || isText(value);

/** The checks an entry's fields must pass. */
const FIELD_CHECKS: readonly ((v: Record<string, unknown>) => boolean)[] = [
	(v) => isText(v.at) && !Number.isNaN(Date.parse(v.at)),
	(v) => COMMANDS.includes(v.command as Judged),
	(v) => isText(v.verdict),
	(v) => isTextOrNull(v.slice),
	(v) => isTextOrNull(v.base),
	(v) => isText(v.candidate),
	(v) => v.expect === null || EXPECTS.includes(v.expect as Expect),
];

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isEntry = (value: unknown): value is VerdictEntry =>
	isObject(value) && FIELD_CHECKS.every((check) => check(value));

const parseLine = (line: string): VerdictEntry | null => {
	try {
		const value: unknown = JSON.parse(line);
		return isEntry(value) ? value : null;
	} catch {
		return null;
	}
};

const textOf = (file: string): { text: string } | { reason: string } | null => {
	if (lstatSync(file, { throwIfNoEntry: false }) === undefined) return null;
	if (statSync(file, { throwIfNoEntry: false }) === undefined)
		return { reason: `${SHOWN} is a link to a missing file` };
	try {
		return { text: readFileSync(file, "utf-8") };
	} catch (error) {
		return { reason: `cannot read ${SHOWN} (${messageOf(error)})` };
	}
};

/** Keeps `entry` in `latest` when it is its command's newest so far. */
const keepNewest = (latest: Latest, entry: VerdictEntry): void => {
	const seen = latest[entry.command];
	if (seen === undefined || Date.parse(entry.at) >= Date.parse(seen.at))
		latest[entry.command] = entry;
};

/** The newest entry per command in the log `lines`, or the first bad line. */
const latestOf = (lines: readonly string[]): Verdicts => {
	const latest: Latest = {};
	for (const [i, line] of lines.entries()) {
		if (line.trim() === "") continue;
		const entry = parseLine(line);
		if (entry === null)
			return {
				status: "broken",
				reason: `line ${i + 1} of ${SHOWN} is not a verdict record`,
			};
		keepNewest(latest, entry);
	}
	return Object.keys(latest).length > 0
		? { status: "ok", latest }
		: { status: "none" };
};

/** The newest entry per command in the worktree at `gitDir` (see the header). */
export const readVerdicts = (gitDir: string): Verdicts => {
	const read = textOf(join(gitDir, ...FILE));
	if (read === null) return { status: "none" };
	if ("reason" in read) return { status: "broken", reason: read.reason };
	return latestOf(read.text.split(/\r?\n/));
};
