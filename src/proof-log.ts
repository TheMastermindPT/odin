// proof-log.ts: the proof record (proof-log-v1), written beside the verdict log: one
// JSON line per judged run of `odin reprove-red` or `odin preflight`, appended to its
// worktree's shard `<git-common-dir>/odin/proof/<wt-id>.jsonl` (`<wt-id>` is
// cycleShardId of the worktree's top level), where `git worktree remove` cannot reach it
// and `odin clean` never sweeps. (Not the `proof-*.mjs` helpers: those read Touches and
// Retires lines.)
//
// A line is schema 1: `{ schema, odin, at, kind, verdict, summary, worktree, branch,
// feature, slice, contract, base, commit, outcome, tests, preflight }`. `odin` is
// .claude-plugin/plugin.json's version, or "unknown". `contract` is what the slice's
// contract promised at the time (test-contract.mjs contractHash), so a proof never counts
// for a contract changed since; null when it cannot be read, absent on older lines. The slice is known before the run
// (`ProofPlace`): a slice file given or worked out, or for a reprove-red call with
// `--commit`, the one slice whose acceptance record names that commit, or, unless it is
// accepted, whose `build_branch` head it is, else the one flat design whose `branch:`
// head it is (sliceOfCommit; none or several is null, never a guess). `slice` is always
// the file's one Test Contract id (sliceIdOf), never its file id. `feature` is the folder above
// `slices/`. Each named test's behaviour is the one contract ID that titles it
// (isTitledBy, whole ID token), else `unmapped`; its bucket comes from the result's data
// (null for a broken run) and `two_sided` from `data.shadow` (null without one), the
// worst across repeats. A run that names no test has `whole` instead: the language it took
// and its runner (whole-run.ts), so it never counts for tests it left out, and the run's
// own `two_sided` when it has a shadow.
//
// The append is one `writeSync` of `\n<json>\n` on an append-mode handle, never
// read-modify-write and never a read at all. Under O_APPEND each write's range is
// reserved at the end at once, so concurrent writers never split each other's bytes;
// the leading `\n` closes off a line torn by a crashed writer, so it never swallows the
// record. Looking at the last byte first would race (a read can see another write
// still copying in, and a torn line can land between the look and the write), so no
// writer looks. The cost is an empty line between records, which the reader skips. A
// short write is an error, never followed by a second write that could interleave.
// appendProof returns null, or the diagnostic of a failed append; it never throws.
//
// Importable: appendProof, appendShardLine, pluginVersion, sliceIdOf, unwrittenTests,
// ProofPlace.

import {
	closeSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { splitFrontmatter } from "../skills/_shared/frontmatter.mjs";
import {
	type ContractBehavior,
	contractHash,
	contractSections,
	parseTestContract,
} from "../skills/_shared/test-contract.mjs";
import { isTitledBy } from "../skills/_shared/test-titles.mjs";
import type { CommandResult } from "./contract.ts";
import { runGit } from "./git.ts";
import type { SliceView } from "./status-artifacts.ts";
import { readStatus } from "./status-read.ts";
import type { WholeRun } from "./whole-run.ts";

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
	/** What a re-proof that names no test runs, as its call says (whole-run.ts). */
	readonly whole?: WholeRun | null;
};

type AppendInput = {
	readonly cwd: string;
	readonly proof: ProofPlace;
	readonly verdict: string;
	/** The full sha judged. */
	readonly commit: string;
	/** The base as resolved or given, or null. */
	readonly base: string | null;
	/** The language the run took; undefined when it broke before it had one. */
	readonly language?: string | undefined;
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

/** Git in one folder: a command's trimmed output, or null when it failed. */
type Git = {
	readonly cwd: string;
	readonly out: (args: readonly string[]) => string | null;
	/** The commit `ref` names, or null. */
	readonly commit: (ref: string) => string | null;
};

const gitAt = (cwd: string): Git => {
	const out = (args: readonly string[]) => {
		const run = runGit(cwd, ["--no-optional-locks", ...args]);
		return run.ok ? run.stdout.trim() : null;
	};
	return {
		cwd,
		out,
		commit: (ref) =>
			out(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]),
	};
};

/** A commit judged in a repository. */
type CommitAt = { readonly git: Git; readonly sha: string };

/** plugin.json's version, or "unknown". */
const odinVersion = (path: string): string => {
	try {
		const { version } = JSON.parse(readFileSync(path, "utf-8"));
		return typeof version === "string" && version !== "" ? version : "unknown";
	} catch {
		return "unknown";
	}
};

/** The running Odin's plugin.json version, or "unknown" (also for `odin preserve`'s
    snapshots). */
export const pluginVersion = (): string => odinVersion(PLUGIN_JSON);

/** True when the slice is the commit's: an accepted slice only by its accepted commit
    (never the head of a build branch a later slice stacks on); any other slice (no
    record, awaiting, or a void or broken acceptance after rework) by its acceptance
    commit or its build branch head. */
const sliceMatches = ({ git, sha }: CommitAt, slice: SliceView): boolean => {
	const { acceptance, build_branch: branch } = slice;
	if (acceptance?.commit === sha) return true;
	if (acceptance?.state === "accepted") return false;
	return branch !== undefined && git.commit(`refs/heads/${branch}`) === sha;
};

const DESIGNS = ".odin/artifacts/designs";

/** The flat designs (no feature) whose `branch:` head is the commit. */
const designsAt = ({ git, sha }: CommitAt, home: string): string[] => {
	let names: string[];
	try {
		names = readdirSync(join(home, DESIGNS)).filter((n) => n.endsWith(".md"));
	} catch {
		return [];
	}
	return names
		.map((name) => join(home, DESIGNS, name))
		.filter((file) => {
			const branch = frontmatterOf(file).branch;
			return branch !== undefined && git.commit(`refs/heads/${branch}`) === sha;
		});
};

const frontmatterOf = (file: string): { readonly [k: string]: string } => {
	try {
		return splitFrontmatter(readFileSync(file, "utf-8")).fm;
	} catch {
		return {};
	}
};

/** The one slice file whose `build_branch` head or acceptance commit is the commit, as
    status reads it, else the one flat design whose `branch:` head it is; its id is
    its one Test Contract id (null for none or several), as every other line records.
    Null for none, several, or a status that cannot be read. */
const sliceOfCommit = (at: CommitAt): SliceRef | null => {
	try {
		const read = readStatus(at.git.cwd);
		const { features } = read.parts;
		if (!Array.isArray(features)) return null;
		const slices = features
			.flatMap((feature) =>
				feature.slices.filter((s: SliceView) => sliceMatches(at, s)),
			)
			.map((s: SliceView) => join(read.home, s.file));
		const found = slices.length > 0 ? slices : designsAt(at, read.home);
		const [only] = found;
		return found.length === 1 && only !== undefined
			? { file: only, id: sliceIdOf(only) }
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
const featureOf = (slice: SliceRef | null): string | null => {
	if (slice === null) return null;
	const folder = dirname(slice.file);
	return basename(folder) === "slices" ? basename(dirname(folder)) : null;
};

/** The contract's behaviors of `slice`, none when its file or section cannot be read. */
const behaviorsOf = (slice: SliceRef | null): readonly ContractBehavior[] => {
	if (slice === null || slice.id === null) return [];
	try {
		const text = readFileSync(slice.file, "utf-8");
		return parseTestContract(text, slice.id).behaviors;
	} catch {
		return [];
	}
};

/** The contract IDs of `slice`. */
const contractIds = (slice: SliceRef | null): readonly string[] =>
	behaviorsOf(slice).map((b) => b.id);

/** What the run's contract promises now (contractHash), null when it cannot be read. */
const hashOf = (slice: SliceRef | null): string | null => {
	if (slice === null || slice.id === null) return null;
	try {
		return contractHash(readFileSync(slice.file, "utf-8"), slice.id);
	} catch {
		return null;
	}
};

/** A named test: its id, and the file and title in it (none for a whole file). */
type TestId = {
	readonly id: string;
	readonly path: string;
	readonly title: string | null;
};

const testIdOf = (id: string): TestId => {
	const at = id.indexOf("::");
	return at === -1
		? { id, path: id, title: null }
		: { id, path: id.slice(0, at), title: id.slice(at + 2) };
};

/** The one contract ID titling `test`, else `unmapped`. */
const behaviourOf = (
	{ path, title }: TestId,
	ids: readonly string[],
): string => {
	if (title === null) return "unmapped";
	const named = ids.filter((b) => isTitledBy(title, b, path));
	return named.length === 1 ? (named[0] ?? "unmapped") : "unmapped";
};

/** One shadow's word and why for `test`: its unit's, else the run's. */
const shadowFor = (
	shadow: ShadowData,
	{ id }: TestId,
): { word: ShadowWord; why: string | null } => {
	const unit = shadow.units.find((u) => u.unit === id);
	const word = unit?.two_sided ?? shadow.verdict;
	const why = word === "broken" ? shadow.broken : shadow.reason;
	return { word, why: unit !== undefined && word !== "broken" ? null : why };
};

/** The worst two-sided word for `test` across the run's shadows (null with none). */
const twoSidedOf = (
	shadows: readonly ShadowData[] | undefined,
	test: TestId,
): Pick<TestLine, "two_sided" | "two_sided_why"> => {
	const all = (shadows ?? []).map((s) => shadowFor(s, test));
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
	tests: readonly TestId[],
	ids: readonly string[],
	data: Data | null,
): TestLine[] =>
	tests.map((test) => {
		const ran = data?.tests?.find((t) => t.id === test.id);
		return {
			id: test.id,
			behaviour: behaviourOf(test, ids),
			bucket: ran?.bucket ?? null,
			reason: ran?.reason ?? null,
			...twoSidedOf(data?.shadow, test),
		};
	});

const preflightOf = (kind: ProofPlace["kind"], data: Data | null) =>
	kind === "preflight" && data !== null
		? {
				findings: data.findings?.length ?? 0,
				unchecked: data.unchecked?.length ?? 0,
			}
		: null;

/** Where a worktree's proof lands: its top level and its shard. */
type Where = { readonly top: string; readonly shard: string };

/** The worktree's top level and shard, or why they cannot be told. */
const whereOf = (git: Git): Where | { why: string } => {
	const out = git.out([
		"rev-parse",
		"--path-format=absolute",
		"--show-toplevel",
		"--git-common-dir",
	]);
	const [top, common] = (out ?? "").split(/\r?\n/);
	if (!top || !common) return { why: "no worktree or git common dir" };
	const shard = join(common, "odin", "proof", `${cycleShardId(top)}.jsonl`);
	return { top, shard };
};

/** True when a Test line's test is the `--test` id's: its file, whole or by the end of its
    path, and its title, a bare Python function name standing for its method. */
const isWritten =
	({ path, title }: TestId) =>
	(test: { readonly path: string; readonly title?: string }): boolean =>
		`/${path}`.endsWith(`/${test.path.replace(/^\.\//, "")}`) &&
		title !== null &&
		(test.title === title || test.title === title.split("::").at(-1));

/** The ids among `ids` no Test line of the run's contract names; all of them when its
    slice or contract cannot be told. */
export const unwrittenTests = (
	input: Pick<AppendInput, "cwd" | "proof" | "commit">,
	ids: readonly string[],
): readonly string[] => {
	if (ids.length === 0) return ids;
	const tests = behaviorsOf(sliceAt(input, gitAt(input.cwd))).flatMap(
		(b) => b.tests,
	);
	return ids.filter((id) => !tests.some(isWritten(testIdOf(id))));
};

type WholeLine = Partial<Pick<TestLine, "two_sided" | "two_sided_why">> & {
	readonly whole?: WholeRun;
};

/** `whole` of a run that names no test, with the language it took, and its two-sided word
    when it has a shadow; no field for any other run. */
const wholeOf = (
	{ proof: { whole }, language }: AppendInput,
	data: Data | null,
): WholeLine => {
	if (!whole) return {};
	const sides = twoSidedOf(data?.shadow, { id: "", path: "", title: null });
	return {
		whole: { ...whole, language: language ?? whole.language },
		...(sides.two_sided === null ? {} : sides),
	};
};

/** The slice of the run, its place's or (by commit) the one the commit is. */
const sliceAt = (
	input: Pick<AppendInput, "proof" | "commit">,
	git: Git,
): SliceRef | null => {
	const { slice } = input.proof;
	return slice === "by-commit"
		? sliceOfCommit({ git, sha: input.commit })
		: slice;
};

const recordOf = (input: AppendInput, git: Git, where: Where) => {
	const slice = sliceAt(input, git);
	const data = dataOf(input.result);
	const { proof } = input;
	return {
		schema: SCHEMA,
		odin: odinVersion(input.pluginJson ?? PLUGIN_JSON),
		at: new Date().toISOString(),
		kind: proof.kind,
		verdict: input.verdict,
		summary: input.result.summary,
		worktree: where.top,
		branch: git.out(["symbolic-ref", "--quiet", "--short", "HEAD"]),
		feature: featureOf(slice),
		slice: slice?.id ?? null,
		contract: hashOf(slice),
		base: input.base === null ? null : git.commit(input.base),
		commit: input.commit,
		outcome: typeof data?.outcome === "string" ? data.outcome : null,
		tests: testLines(proof.tests.map(testIdOf), contractIds(slice), data),
		...wholeOf(input, data),
		preflight: preflightOf(proof.kind, data),
	};
};

/** The file calls a shard append makes: a seam, so tests can replay a race. */
export type AppendFs = {
	readonly mkdir: (dir: string) => void;
	readonly openAppend: (shard: string) => number;
	readonly write: (fd: number, bytes: Buffer) => number;
	readonly close: (fd: number) => void;
};

const DISK: AppendFs = {
	mkdir: (dir) => mkdirSync(dir, { recursive: true }),
	openAppend: (shard) => openSync(shard, "a"),
	write: (fd, bytes) => writeSync(fd, bytes),
	close: closeSync,
};

/** Appends `record` to `shard` as `\n<json>\n` in one append-mode write that never
    reads the file first (see the header); a short write throws, never writes again. */
export const appendShardLine = (
	shard: string,
	record: object,
	fs: AppendFs = DISK,
): void => {
	fs.mkdir(dirname(shard));
	const bytes = Buffer.from(`\n${JSON.stringify(record)}\n`, "utf-8");
	const fd = fs.openAppend(shard);
	try {
		const written = fs.write(fd, bytes);
		if (written !== bytes.length)
			throw new Error(`wrote ${written} of ${bytes.length} bytes`);
	} finally {
		fs.close(fd);
	}
};

/** Appends the proof line of a judged run (see the header): null, or why it could not. */
export const appendProof = (input: AppendInput): string | null => {
	const git = gitAt(input.cwd);
	const where = whereOf(git);
	if ("why" in where)
		return `proof not recorded: cannot write <git-common-dir>/odin/proof (${where.why})`;
	try {
		appendShardLine(where.shard, recordOf(input, git, where));
		return null;
	} catch (error) {
		return `proof not recorded: cannot write ${where.shard} (${messageOf(error)})`;
	}
};
