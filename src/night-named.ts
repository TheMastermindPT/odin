// night-named.ts: the product choices that the readers of a contract named as open and that
// the night did not record (night-choices.ts). A session records its choices itself, and a
// small one holds nothing back, so without this a choice that only a reader saw would never
// reach the developer. The words are the readers' own (skills/_shared/open-choices.mjs), of
// the contract as it stands now. Several readers may name one choice each in their own way:
// each way counts, so one told twice is possible and one left out is not.
//
// Importable: namedText.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type OpenReport, readOpen } from "../skills/_shared/open-choices.mjs";
import type { AbsPath } from "./packet-types.ts";
import { cutEnd, listed, oneLine } from "./question-size.ts";
import { reviewedText } from "./review-log.ts";

const LINE_MAX = 240;
const LIST_MAX = 720;

/** What a line says is open, for telling two lines of the same choice. */
const keyOf = (said: string): string =>
	said.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ");

/** Each line of `reports` once. */
const linesOf = (reports: readonly OpenReport[]): readonly string[] => [
	...new Map(
		reports.flatMap(({ lines }) =>
			lines.map(({ said }) => [keyOf(said), oneLine(said)] as const),
		),
	).values(),
];

const WORD_MIN = 4;

const wordsIn = (text: string): readonly string[] => keyOf(text).split(" ");

/** Whether the recorded choice about `what` is clearly the one that the line `said` names:
    it has every longer word of what is open there, and two at least. In doubt it is not, so
    the line is shown: a number of choices says nothing of what they are about. */
const isAnswer = (said: string, what: string): boolean => {
	const [open = ""] = said.split(" - ");
	const asked = wordsIn(open).filter((word) => word.length >= WORD_MIN);
	const has = new Set(wordsIn(what));
	return asked.length > 1 && asked.every((word) => has.has(word));
};

/** The most choices that one of `reports` counts and gives no line for. */
const silentIn = (reports: readonly OpenReport[]): number =>
	Math.max(
		0,
		...reports.map(({ count, lines }) => (count ?? 0) - lines.length),
	);

type About = {
	readonly commonDir: AbsPath;
	/** The home of `.odin/`, where the slice files are. */
	readonly home: AbsPath;
	readonly id: string;
	/** The slice file, from `home`. */
	readonly file: string;
	/** What each choice that the night recorded for the slice is about. */
	readonly recorded: readonly string[];
	/** Whether a report counts: by when it was made, and whether at night. */
	readonly isTold: (report: OpenReport) => boolean;
};

/** What the question about the slice tells of the choices that its readers named and that
    no recorded one clearly answers; empty for nothing. */
export const namedText = ({
	commonDir,
	home,
	id,
	file,
	recorded,
	isTold,
}: About): readonly string[] => {
	const text = reviewedText(readFileSync(join(home, file), "utf-8"));
	const { reports, problems } = readOpen(commonDir, text);
	const unread = problems.map(
		(path) =>
			`What a reader of the contract of ${id} named as open cannot be read, so look at its file: ${path}.`,
	);
	const told = reports.filter(isTold);
	const lines = linesOf(told).filter(
		(line) => !recorded.some((what) => isAnswer(line, what)),
	);
	const silent = silentIn(told);
	const all = [
		...lines.map((line) => cutEnd(line, LINE_MAX)),
		...(silent > 0 ? [`${silent} that they only counted`] : []),
	];
	if (all.length === 0) return unread;
	const said = listed(all, {
		max: LIST_MAX,
		more: (n) => `and ${n} more, in the files of odin/night/readers`,
	});
	return [
		`The readers of the contract of ${id} named what it leaves open, in their own words: ${said}. No recorded choice of the night is clearly about these, so look at them.`,
		...unread,
	];
};
