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

/** The most choices that one of `reports` counts. */
const mostIn = (reports: readonly OpenReport[]): number =>
	Math.max(0, ...reports.map(({ count, lines }) => count ?? lines.length));

type About = {
	readonly commonDir: AbsPath;
	/** The home of `.odin/`, where the slice files are. */
	readonly home: AbsPath;
	readonly id: string;
	/** The slice file, from `home`. */
	readonly file: string;
	/** How many choices the night recorded for the slice. */
	readonly recorded: number;
	/** Whether a report counts: by when it was made, and whether at night. */
	readonly isTold: (report: OpenReport) => boolean;
};

/** What the question about the slice tells of the choices that its readers named, when the
    night recorded fewer; empty for nothing. */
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
	const lines = linesOf(told);
	const named = Math.max(lines.length, mostIn(told));
	if (named <= recorded) return unread;
	const words = lines.map((line) => cutEnd(line, LINE_MAX));
	const silent = named - lines.length;
	const all = [
		...words,
		...(silent > 0 ? [`${silent} that they only counted`] : []),
	];
	const said = listed(all, {
		max: LIST_MAX,
		more: (n) => `and ${n} more, in the files of odin/night/readers`,
	});
	const kept = recorded === 0 ? "none" : `only ${recorded}`;
	return [
		`The readers of the contract of ${id} named what it leaves open, in their own words: ${said}. The night recorded ${kept} of these choices, so look at them.`,
		...unread,
	];
};
