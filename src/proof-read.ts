// proof-read.ts: the proof record as `odin next`, `odin accept` and the place check of
// `odin reprove-red` read it (proof-show.ts owns the shards and the states): the preflight
// lines and the newest run of each test of one contract at one commit. Newest is line order
// inside a shard, else `at`, then the file name.
//
// A line counts for a contract only while that contract reads as it did when the line was
// written (test-contract.mjs contractHash). A line from before the hash was kept still
// counts, with a note, unless two slices of the feature share the contract's id: no line
// names its slice file, so it cannot tell which of them it proves.
//
// A line that cannot be read (torn by a crashed writer, or from a newer odin) may be a newer
// record of what a good line says. The good line then counts only when it is surely the
// newer one, or the bad line names another kind, feature, slice or commit; else it reads as
// not recorded, with a note. So the repair is always to prove again: the new line is newer
// than anything in the file. Newer than a bad line of another shard is later than the good
// line after it, or than that shard's last write. The same holds for a shard that cannot
// be read at all. A folder that cannot be read, or a shard whose age cannot be told (a
// link), is `broken`: no new line settles it, so a person does.
//
// Importable: readProof, ProofRead, PreflightLine, Run.

import { statSync } from "node:fs";
import { basename } from "node:path";
import {
	greenOf,
	PROVEN,
	type ProofRecord,
	readShards,
	runState,
	type Shard,
	testState,
} from "./proof-show.ts";
import type { WholeRun } from "./whole-run.ts";

/** One preflight line: what it judged, where it is. */
export type PreflightLine = {
	readonly commit: string;
	/** The base it judged against, or null when a broken run never resolved it. */
	readonly base: string | null;
	readonly verdict: string;
	readonly summary: string;
	readonly findings: number | null;
	/** `<shard file name> line <n>`. */
	readonly where: string;
};

/** A contract (contract-name.ts). `hash` is what it promises now, `isShared` true when
    another slice of the feature has a contract of the same id. */
export type ContractName = {
	readonly feature: string | null;
	readonly slice: string;
	readonly hash: string;
	readonly isShared: boolean;
};

/** A contract at a commit; with `onBase` (a full id) only the lines of runs on it. With
    `isGreen` a proof also has to say that the test passes on the commit: a red by its
    two-sided word (one that ran without a shadow does not count), a pin by a run on the
    commit's own code. */
type At = ContractName & {
	readonly commit: string;
	readonly onBase?: string | null;
	readonly isGreen?: boolean;
};

/** One re-proof as preflight plans it: a named test, or a run of whole files, told by a
    check of what the run says it ran (whole-run.ts answers). */
type RunAsk = At & {
	readonly kind: "red" | "pin";
	readonly test: string | ((ran: WholeRun | null) => boolean);
	/** The base (a full or short id) the run must be on, or null for any. */
	readonly base: string | null;
};

/** The newest run of one test of a contract at a commit. */
export type Run = {
	readonly kind: "red" | "pin";
	readonly test: string;
	readonly behaviour: string;
	readonly state: string | null;
};

type Note = (text: string) => void;

export type ProofRead =
	| { readonly broken: readonly string[] }
	| {
			readonly rows: ReturnType<typeof readShards>["rows"];
			/** The newest preflight line of the contract at the commit, else null. */
			readonly preflightAt: (at: At) => PreflightLine | null;
			/** Every preflight line of the contract, newest first, also of what it promised
			    before. */
			readonly preflightsOf: (name: ContractName) => readonly PreflightLine[];
			/** Every commit a red or a pin of the contract ran at, the newest run first. */
			readonly provenAt: (name: ContractName) => readonly string[];
			/** The state of the newest run `ask` names, else null. */
			readonly stateOf: (ask: RunAsk) => string | null;
			/** Each test that ran for the contract at the commit. */
			readonly runsAt: (at: At) => readonly Run[];
	  };

/** A good line and where it stands among the others. */
type Placed = {
	readonly line: ProofRecord;
	readonly at: number;
	readonly file: string;
	readonly no: number;
};

/** What cannot be read: its text ("" for a whole shard), and the latest time it can be of. */
type Doubt = {
	readonly file: string;
	readonly no: number;
	readonly text: string;
	readonly why: string;
	readonly until: number;
};

const newerPlaced = (a: Placed, b: Placed): boolean => {
	if (a.file === b.file) return a.no > b.no;
	return a.at !== b.at ? a.at > b.at : a.file > b.file;
};

const newestFirst = (a: Placed, b: Placed): number => {
	if (newerPlaced(a, b)) return -1;
	return newerPlaced(b, a) ? 1 : 0;
};

const placedOf = ({ file, lines, numbers }: Shard): Placed[] =>
	lines.map((line, i) => ({
		line,
		file,
		at: Date.parse(line.at),
		no: numbers[i] ?? 0,
	}));

/** When `file` was last written, or Infinity when that cannot be told. */
const lastWrite = (file: string): number =>
	statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Infinity;

const doubtsOf = (shard: Shard): Doubt[] => {
	const good = placedOf(shard);
	return shard.badLines.map((bad) => ({
		...bad,
		file: shard.file,
		until: good.find((g) => g.no > bad.no)?.at ?? lastWrite(shard.file),
	}));
};

/** True when the text of a bad line names another `field` than `value`, as JSON text. */
const namesOther = (text: string, [field, value]: [string, unknown]) => {
	const found = new RegExp(
		`(?<!\\\\)"${field}":("(?:[^"\\\\]|\\\\.)*"|null)`,
	).exec(text);
	return found !== null && found[1] !== JSON.stringify(value);
};

/** True when `doubt` may be a newer record of what the good line `placed` is of. */
const mayReplace = (doubt: Doubt, { line, ...own }: Placed): boolean => {
	const isLater =
		doubt.file === own.file ? doubt.no > own.no : doubt.until >= own.at;
	if (!isLater) return false;
	const { kind, feature, slice, commit } = line;
	return !Object.entries({ kind, feature, slice, commit }).some((named) =>
		namesOther(doubt.text, named),
	);
};

const holdsTest = ({ tests, whole }: ProofRecord, { test }: RunAsk): boolean =>
	typeof test === "string"
		? tests.some((t) => t.id === test)
		: tests.length === 0 && test(whole ?? null);

const isRunOf = (line: ProofRecord, ask: RunAsk): boolean =>
	line.kind === ask.kind &&
	(ask.base === null || (line.base ?? "").startsWith(ask.base)) &&
	holdsTest(line, ask);

/** True for a run with no named test that says nothing of what it ran, and so does not
    count for the call `ask`. */
const isSilent = (line: ProofRecord, ask: RunAsk): boolean =>
	line.kind === ask.kind &&
	typeof ask.test !== "string" &&
	line.tests.length === 0 &&
	(line.whole?.language ?? null) === null &&
	!holdsTest(line, ask);

/** The state of the run `line` for `test`: its test's, or the whole run's verdict. */
const oneSidedOf = (line: ProofRecord, asked: RunAsk["test"]): string => {
	const test = line.tests.find((t) => t.id === asked);
	if (test !== undefined) return testState(line, test).text;
	const whole = runState(line);
	if (whole !== null) return whole.text;
	if (line.verdict === "acceptable") return PROVEN.text;
	return `not-${line.kind === "pin" ? "green" : "red"} (${line.summary})`;
};

/** The same for `ask`: with `isGreen` a red is proven only when it is green on the commit. */
const runStateOf = (line: ProofRecord, { test, isGreen }: RunAsk): string => {
	const state = oneSidedOf(line, test);
	const isBoth = isGreen === true && line.kind === "red";
	if (!isBoth || state !== PROVEN.text) return state;
	const sides = line.tests.find((t) => t.id === test) ?? line;
	const { text } = greenOf(sides);
	if (text === "green") return PROVEN.text;
	return sides.two_sided === "broken"
		? `not-green (${sides.two_sided_why ?? "fails on the commit too"})`
		: text;
};

/** False for a red that ran to its end without a shadow: it says nothing of the commit. */
const saysGreen = (line: ProofRecord): boolean =>
	line.kind === "pin" ||
	line.verdict === "broken" ||
	[line, ...line.tests].some((t) => (t.two_sided ?? null) !== null);

const preflightOf = ({ line, file, no }: Placed): PreflightLine => ({
	commit: line.commit,
	base: line.base ?? null,
	verdict: line.verdict,
	summary: line.summary,
	findings: line.preflight?.findings ?? null,
	where: `${basename(file)} line ${no}`,
});

/** The good lines of a record, and what could not be read beside them. */
class Record {
	readonly placed: readonly Placed[];
	readonly doubts: readonly Doubt[];
	readonly note: Note;

	constructor(placed: readonly Placed[], doubts: readonly Doubt[], note: Note) {
		this.placed = [...placed].sort(newestFirst);
		this.doubts = doubts;
		this.note = note;
	}

	/** The lines of the contract: by its id, and by its hash when two slices share the id. */
	of(name: ContractName): Placed[] {
		const { feature, slice, hash, isShared } = name;
		const named = this.placed.filter(
			({ line }) => line.feature === feature && line.slice === slice,
		);
		if (!isShared) return named;
		if (named.some(({ line }) => typeof line.contract !== "string"))
			this.note(
				`two slices share the contract id ${slice}, and an older proof of it does not tell which one it was for: it does not count`,
			);
		return named.filter(({ line }) => line.contract === hash);
	}

	/** True when the line was written for the contract as it reads now (see the header). */
	isCurrent({ contract }: ProofRecord, { slice, hash }: At): boolean {
		if (contract === hash) return true;
		if (typeof contract === "string") {
			this.note(
				`${slice} changed after a proof of it was recorded: that proof does not count`,
			);
			return false;
		}
		this.note(
			`a proof of ${slice} is from before odin kept which contract it was for: it counts, but a contract changed since is not noticed`,
		);
		return true;
	}

	at(at: At): Placed[] {
		const { commit, onBase = null, isGreen = false } = at;
		const baseOf = ({ kind }: ProofRecord): string | null =>
			isGreen && kind === "pin" ? commit : onBase;
		return this.of(at)
			.filter(({ line }) => line.commit === commit)
			.filter(({ line }) => [null, line.base].includes(baseOf(line)))
			.filter(({ line }) => !isGreen || saysGreen(line))
			.filter(({ line }) => this.isCurrent(line, at));
	}

	/** The newest of `lines` (newest first), or undefined, also when something that cannot
	    be read may be newer. */
	newest([first]: readonly Placed[]): Placed | undefined {
		if (first === undefined) return undefined;
		const doubt = this.doubts.find((d) => mayReplace(d, first));
		if (doubt === undefined) return first;
		this.note(
			`${doubt.why}: it may hold a newer proof than ${basename(first.file)} line ${first.no}, so that one is asked for again`,
		);
		return undefined;
	}

	stateOf(ask: RunAsk): string | null {
		const lines = this.at(ask);
		if (lines.some(({ line }) => isSilent(line, ask)))
			this.note(
				`a run of the whole test files of ${ask.slice} does not say which tests it ran, and several such runs are asked for: it does not count`,
			);
		const found = this.newest(lines.filter(({ line }) => isRunOf(line, ask)));
		return found === undefined ? null : runStateOf(found.line, ask);
	}

	runsAt(at: At): Run[] {
		const runs = new Map<string, Run>();
		for (const { line } of this.at(at)) {
			const { kind } = line;
			if (kind === "preflight") continue;
			for (const { id, behaviour } of line.tests) {
				const key = `${kind} ${id}`;
				if (runs.has(key)) continue;
				const state = this.stateOf({ ...at, kind, test: id, base: null });
				runs.set(key, { kind, test: id, behaviour, state });
			}
		}
		return [...runs.values()];
	}
}

/** The proof record of `cwd` (see the header). What was left out, or counted with less
    than full knowledge, is told to `note`. No folder yet reads as nothing. */
export const readProof = (cwd: string, note: Note = () => {}): ProofRead => {
	const { problems, lost, shards, rows } = readShards(cwd);
	const gone = lost.map(({ file, why }) => ({
		file,
		why,
		no: Infinity,
		text: "",
		// A link's own age says nothing of the file it names.
		until: why.endsWith("is a link") ? Infinity : lastWrite(file),
	}));
	const untold = gone.filter((g) => g.until === Infinity).map((g) => g.why);
	const broken = [...problems, ...untold];
	if (broken.length > 0) return { broken };
	const record = new Record(
		shards.flatMap(placedOf),
		[...shards.flatMap(doubtsOf), ...gone],
		note,
	);
	const isPreflight = ({ line }: Placed) => line.kind === "preflight";
	return {
		rows,
		preflightAt: (at) => {
			const found = record.newest(record.at(at).filter(isPreflight));
			return found === undefined ? null : preflightOf(found);
		},
		preflightsOf: (name) =>
			record.of(name).filter(isPreflight).map(preflightOf),
		provenAt: (name) => [
			...new Set(
				record
					.of(name)
					.filter((placed) => !isPreflight(placed))
					.map(({ line }) => line.commit),
			),
		],
		stateOf: (ask) => record.stateOf(ask),
		runsAt: (at) => record.runsAt(at),
	};
};
