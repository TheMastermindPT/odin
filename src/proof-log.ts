// proof-log.ts: the proof record (proof-log-v1), written beside the verdict log: one
// JSON line per judged run of `odin reprove-red` or `odin preflight`, appended to its
// worktree's shard `<git-common-dir>/odin/proof/<wt-id>.jsonl` (`<wt-id>` is
// cycleShardId of the worktree's top level), where `git worktree remove` cannot reach it
// and `odin clean` never sweeps. (Not the `proof-*.mjs` helpers: those read Touches and
// Retires lines.)
//
// A line is schema 1: `{ schema, odin, at, kind, verdict, summary, worktree, branch,
// feature, slice, base, commit, outcome, tests, preflight }`. `odin` is
// .claude-plugin/plugin.json's version, or "unknown". The slice is known before the run
// (`ProofPlace`): a slice file given or worked out, or for a reprove-red call with
// `--commit`, the one slice whose `build_branch` head or acceptance commit is that commit
// (sliceOfCommit; none or several is null, never a guess). `feature` is the folder above
// `slices/`. Each named test's behaviour is the one contract ID that titles it
// (isTitledBy, whole ID token), else `unmapped`; its bucket comes from the result's data
// (null for a broken run) and `two_sided` from `data.shadow` (null without one), the
// worst across repeats.
//
// The append is one `writeSync` on an append-mode handle, never read-modify-write, so
// concurrent writers each add whole lines; a leading `\n` is added when the last byte
// (read through its own handle) is not one, so a torn line never swallows the next.
// appendProof returns null, or the diagnostic of a failed append; it never throws.
//
// Importable: appendProof, sliceOfCommit, sliceIdOf, ProofPlace.

import {
	closeSync,
	fstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	readSync,
	writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import {
	contractSections,
	parseTestContract,
} from "../skills/_shared/test-contract.mjs";
import { isTitledBy } from "../skills/_shared/test-titles.mjs";
import type { CommandResult } from "./contract.ts";
import { runGit } from "./git.ts";
import type { SliceView } from "./status-artifacts.ts";
import { readStatus } from "./status-read.ts";

const SCHEMA = 1;
const PLUGIN_JSON = fileURLToPath(
	new URL("../.claude-plugin/plugin.json", import.meta.url),
);

/** A slice file and its Test Contract id (null when it cannot be told). */
type SliceRef = { readonly file: string; readonly id: string | null };

/** What a judged run is about for the proof record, known before it runs. */
export type ProofPlace = {
	readonly kind: "red" | "pin" | "preflight";
	/** The slice file, `by-commit` (sliceOfCommit at append time), or null. */
	readonly slice: SliceRef | "by-commit" | null;
	/** The `--test` ids of the call, as given. */
	readonly tests: readonly string[];
};

type AppendInput = {
	readonly cwd: string;
	readonly proof: ProofPlace;
	readonly verdict: string;
	/** The full sha judged. */
	readonly commit: string;
	/** The base as resolved or given, or null. */
	readonly base: string | null;
	readonly result: CommandResult;
	/** A seam for tests: the plugin.json to read the version from. */
	readonly pluginJson?: string;
};

type ShadowWord = "red" | "broken" | "passes-on-base" | "unknown";
const RANK: readonly ShadowWord[] = [
	"broken",
	"unknown",
	"passes-on-base",
	"red",
];

type TestLine = {
	readonly id: string;
	readonly behaviour: string;
	readonly bucket: string | null;
	readonly reason: string | null;
	readonly two_sided: ShadowWord | null;
	readonly two_sided_why: string | null;
};

type Data = {
	readonly outcome?: unknown;
	readonly tests?: readonly {
		readonly id: string;
		readonly bucket: string;
		readonly reason: string | null;
	}[];
	readonly shadow?: readonly ShadowData[];
	readonly findings?: readonly unknown[];
	readonly unchecked?: readonly unknown[];
};

type ShadowData = {
	readonly verdict: ShadowWord;
	readonly broken: string | null;
	readonly reason: string | null;
	readonly units: readonly {
		readonly unit: string;
		readonly two_sided: ShadowWord;
	}[];
};

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

const gitOut = (cwd: string, args: readonly string[]): string | null => {
	const run = runGit(cwd, ["--no-optional-locks", ...args]);
	return run.ok ? run.stdout.trim() : null;
};

/** plugin.json's version, or "unknown". */
const odinVersion = (path: string): string => {
	try {
		const { version } = JSON.parse(readFileSync(path, "utf-8"));
		return typeof version === "string" && version !== "" ? version : "unknown";
	} catch {
		return "unknown";
	}
};

/** The commit `ref` names, or null. */
const commitOf = (cwd: string, ref: string): string | null =>
	gitOut(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);

const sliceMatches = (cwd: string, slice: SliceView, sha: string): boolean =>
	slice.acceptance?.commit === sha ||
	(slice.build_branch !== undefined &&
		commitOf(cwd, `refs/heads/${slice.build_branch}`) === sha);

/** The one slice whose `build_branch` head or acceptance commit is `sha`, as status
    reads it in `cwd`; null for none, several, or a status that cannot be read. */
export const sliceOfCommit = (cwd: string, sha: string): SliceRef | null => {
	try {
		const read = readStatus(cwd);
		const { features } = read.parts;
		if (!Array.isArray(features)) return null;
		const found = features.flatMap((feature) =>
			feature.slices.filter((s: SliceView) => sliceMatches(cwd, s, sha)),
		);
		const [only] = found;
		return found.length === 1 && only !== undefined
			? { file: join(read.home, only.file), id: only.id }
			: null;
	} catch {
		return null;
	}
};

/** The one Test Contract id of the slice file at `file`; null for none, several, or a
    file that cannot be read. */
export const sliceIdOf = (file: string): string | null => {
	try {
		const ids = contractSections(readFileSync(file, "utf-8")).map((s) => s.id);
		return ids.length === 1 ? (ids[0] ?? null) : null;
	} catch {
		return null;
	}
};

/** The feature folder above `slices/`, or null. */
const featureOf = (file: string): string | null => {
	const folder = dirname(file);
	return basename(folder) === "slices" ? basename(dirname(folder)) : null;
};

/** The contract IDs of `slice`, none when its file or section cannot be read. */
const contractIds = (slice: SliceRef | null): readonly string[] => {
	if (slice === null || slice.id === null) return [];
	try {
		const text = readFileSync(slice.file, "utf-8");
		return parseTestContract(text, slice.id).behaviors.map((b) => b.id);
	} catch {
		return [];
	}
};

/** The one contract ID titling the test `id`, else `unmapped`. */
const behaviourOf = (id: string, ids: readonly string[]): string => {
	const at = id.indexOf("::");
	if (at === -1) return "unmapped";
	const [path, title] = [id.slice(0, at), id.slice(at + 2)];
	const named = ids.filter((b) => isTitledBy(title, b, path));
	return named.length === 1 ? (named[0] ?? "unmapped") : "unmapped";
};

/** One shadow's word and why for the test `id`: its unit's, else the run's. */
const shadowFor = (
	shadow: ShadowData,
	id: string,
): { word: ShadowWord; why: string | null } => {
	const unit = shadow.units.find((u) => u.unit === id);
	const word = unit?.two_sided ?? shadow.verdict;
	const why = word === "broken" ? shadow.broken : shadow.reason;
	return { word, why: unit !== undefined && word !== "broken" ? null : why };
};

/** The worst two-sided word for `id` across the run's shadows (null with none). */
const twoSidedOf = (
	shadows: readonly ShadowData[] | undefined,
	id: string,
): Pick<TestLine, "two_sided" | "two_sided_why"> => {
	const all = (shadows ?? []).map((s) => shadowFor(s, id));
	const worst = RANK.map((word) => all.find((s) => s.word === word)).find(
		(s) => s !== undefined,
	);
	return worst === undefined
		? { two_sided: null, two_sided_why: null }
		: { two_sided: worst.word, two_sided_why: worst.why };
};

const dataOf = (result: CommandResult): Data | null =>
	result.status === "ok" && typeof result.data === "object"
		? (result.data as Data | null)
		: null;

const testLines = (
	tests: readonly string[],
	ids: readonly string[],
	data: Data | null,
): TestLine[] =>
	tests.map((id) => {
		const ran = data?.tests?.find((t) => t.id === id);
		return {
			id,
			behaviour: behaviourOf(id, ids),
			bucket: ran?.bucket ?? null,
			reason: ran?.reason ?? null,
			...twoSidedOf(data?.shadow, id),
		};
	});

const preflightOf = (kind: ProofPlace["kind"], data: Data | null) =>
	kind === "preflight" && data !== null
		? {
				findings: data.findings?.length ?? 0,
				unchecked: data.unchecked?.length ?? 0,
			}
		: null;

/** The worktree's top level and git common dir, or why not. */
const whereOf = (
	cwd: string,
): { top: string; common: string } | { why: string } => {
	const out = gitOut(cwd, [
		"rev-parse",
		"--path-format=absolute",
		"--show-toplevel",
		"--git-common-dir",
	]);
	const [top, common] = (out ?? "").split(/\r?\n/);
	return top && common
		? { top, common }
		: { why: "no worktree or git common dir" };
};

/** The slice of the run, its place's or (by commit) the one the commit is. */
const sliceAt = (input: AppendInput): SliceRef | null => {
	const { slice } = input.proof;
	return slice === "by-commit" ? sliceOfCommit(input.cwd, input.commit) : slice;
};

const recordOf = (input: AppendInput, top: string) => {
	const slice = sliceAt(input);
	const data = dataOf(input.result);
	const { proof, cwd } = input;
	return {
		schema: SCHEMA,
		odin: odinVersion(input.pluginJson ?? PLUGIN_JSON),
		at: new Date().toISOString(),
		kind: proof.kind,
		verdict: input.verdict,
		summary: input.result.summary,
		worktree: top,
		branch: gitOut(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]),
		feature: slice === null ? null : featureOf(slice.file),
		slice: slice?.id ?? null,
		base: input.base === null ? null : commitOf(cwd, input.base),
		commit: input.commit,
		outcome: typeof data?.outcome === "string" ? data.outcome : null,
		tests: testLines(proof.tests, contractIds(slice), data),
		preflight: preflightOf(proof.kind, data),
	};
};

/** True when the file at `path` exists, is not empty and its last byte is not `\n`. */
const endsTorn = (path: string): boolean => {
	let fd: number;
	try {
		fd = openSync(path, "r");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
		throw error;
	}
	try {
		const { size } = fstatSync(fd);
		if (size === 0) return false;
		const last = Buffer.alloc(1);
		readSync(fd, last, 0, 1, size - 1);
		return last[0] !== 0x0a;
	} finally {
		closeSync(fd);
	}
};

/** Appends `line` (and its `\n`) to `path` in one write. */
const appendLine = (path: string, line: string): void => {
	const lead = endsTorn(path) ? "\n" : "";
	const bytes = Buffer.from(`${lead}${line}\n`, "utf-8");
	const fd = openSync(path, "a");
	try {
		const written = writeSync(fd, bytes);
		if (written !== bytes.length)
			throw new Error(`wrote ${written} of ${bytes.length} bytes`);
	} finally {
		closeSync(fd);
	}
};

/** Appends the proof line of a judged run (see the header): null, or why it could not. */
export const appendProof = (input: AppendInput): string | null => {
	const where = whereOf(input.cwd);
	if ("why" in where)
		return `proof not recorded: cannot write <git-common-dir>/odin/proof (${where.why})`;
	const folder = join(where.common, "odin", "proof");
	const shard = join(folder, `${cycleShardId(where.top)}.jsonl`);
	try {
		const line = JSON.stringify(recordOf(input, where.top));
		mkdirSync(folder, { recursive: true });
		appendLine(shard, line);
		return null;
	} catch (error) {
		return `proof not recorded: cannot write ${shard} (${messageOf(error)})`;
	}
};
