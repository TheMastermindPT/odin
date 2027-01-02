// night-ends.ts: when the work of a night is likely to run out. The run logs of the
// repository (run-log.ts) say how long the sessions of each earlier slice worked; the middle
// one of those times stands for each slice that is left. Only the turns of a session count:
// the wait for an answer and the pause for a usage limit lie between two turns. It is an
// estimate, and every text calls it one. A question that comes up in the night is not
// foreseen here. A log that cannot be read teaches nothing: `odin run` itself stops at it.
//
// Importable: historyOf, withOpen, endOf, stopLines, History.

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { clockOf } from "../skills/_shared/night-times.mjs";
import type { AbsPath } from "./packet-types.ts";
import { LOG_NAME, type Newest, readLog } from "./run-log.ts";

const MIN_SLICES = 3;

export type History = {
	/** The working time of each finished slice (ms), the shortest first. */
	readonly finished: readonly number[];
	/** How long the sessions of each slice worked so far, by `<feature> <slice>`. */
	readonly spent: ReadonlyMap<string, number>;
	/** The newest turn of each log, by its file. */
	readonly newest: ReadonlyMap<AbsPath, Newest>;
};

/** When `turn` ended (ms); null when nothing says it. */
const endIn = ({ endedAt, askedAt }: Newest): number | null => {
	const end = Date.parse(String(endedAt ?? askedAt));
	return Number.isNaN(end) ? null : end;
};

type Spent = History["spent"];

/** `spent` with the time of `turn`, up to `now` for one that has no end yet. */
const withTurn = (spent: Spent, turn: Newest, now: number): Spent => {
	const { label, since } = turn.step;
	const worked = Math.max(0, (endIn(turn) ?? now) - since);
	return new Map(spent).set(label, (spent.get(label) ?? 0) + worked);
};

/** `history` with the time of the session of `turn`, which is at work at `now`. */
export const withOpen = (
	history: History,
	turn: Newest,
	now: number,
): History =>
	endIn(turn) === null
		? { ...history, spent: withTurn(history.spent, turn, now) }
		: history;

/** The slices that the run of `turns` built and then left for other work. One that it is
    still at may have fixes to come, so its time says too little. */
const leftBehind = (turns: readonly Newest[]): readonly string[] =>
	turns.flatMap(({ step: { stage, label }, ended }, i) => {
		const isBuilt = stage === "implement" && ended === "finished";
		const goesOn = turns.slice(i + 1).some(({ step }) => step.label !== label);
		return isBuilt && goesOn && label.includes(" ") ? [label] : [];
	});

const turnsIn = (file: AbsPath): readonly Newest[] => {
	try {
		return readLog(file).turns;
	} catch {
		return [];
	}
};

/** What the run logs under `commonDir` say; each is read once. */
export const historyOf = (commonDir: AbsPath): History => {
	const folder = join(commonDir, "odin", "run");
	const names = existsSync(folder) ? readdirSync(folder) : [];
	const files = names.map((name) => join(folder, name, LOG_NAME));
	const logs = files.map((file) => ({ file, turns: turnsIn(file) }));
	const all = logs.flatMap(({ turns }) => turns);
	const timed = all.filter((turn) => endIn(turn) !== null);
	const untimed = new Set(
		all.filter((turn) => !timed.includes(turn)).map(({ step }) => step.label),
	);
	const spent = timed.reduce<Spent>(
		(sum, turn) => withTurn(sum, turn, 0),
		new Map(),
	);
	return {
		finished: [...new Set(logs.flatMap(({ turns }) => leftBehind(turns)))]
			.filter((label) => !untimed.has(label))
			.map((label) => spent.get(label) ?? 0)
			.sort((a, b) => a - b),
		spent,
		newest: new Map(
			logs.flatMap(({ file, turns }) =>
				turns.slice(-1).map((turn) => [file, turn] as const),
			),
		),
	};
};

/** When the slices `labels` are likely done, one after the other from `from` (ms) on, less
    what their sessions worked already. Null when no slice is left, or too few were finished
    to learn from. */
export const endOf = (
	{ finished, spent }: History,
	labels: readonly string[],
	from: number,
): Date | null => {
	if (labels.length === 0 || finished.length < MIN_SLICES) return null;
	const half = (finished.length - 1) / 2;
	const [low = 0, high = 0] = [Math.floor(half), Math.ceil(half)].map(
		(at) => finished[at] ?? 0,
	);
	const middle = (low + high) / 2;
	const left = labels.map((one) => Math.max(0, middle - (spent.get(one) ?? 0)));
	return new Date(left.reduce((sum, time) => sum + time, from));
};

/** From when on nothing will be moving, when that is before the night ends at `until`; or
    that there is too little to tell. `ends` are those of the features that go on, and
    `open` names the features of which nothing is claimed. */
export const stopLines = (
	{ finished }: History,
	ends: readonly Date[],
	{ open, until }: { readonly open: readonly string[]; readonly until: Date },
): readonly string[] => {
	const count = finished.length;
	if (count < MIN_SLICES)
		return [
			`When the work runs out cannot be told: odin run finished ${count === 0 ? "no" : count} slice${count === 1 ? "" : "s"} here so far, and an estimate needs ${MIN_SLICES}.`,
		];
	const last = new Date(Math.max(...ends.map(Number)));
	// With no end at all it is no date, and nothing is claimed.
	if (!(last < until)) return [];
	const beside = open.length === 0 ? "" : `, except perhaps ${open.join(", ")}`;
	return [
		`From around ${clockOf(last)} on nothing will be moving${beside} (an estimate); the night ends at ${clockOf(until)}.`,
	];
};
