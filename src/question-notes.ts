// question-notes.ts: what the proofs cannot settle and the developer has to judge
// (`decision_notes`), said in less and less room (question-size.ts Form):
//   1. every note, whole;
//   2. every note up to the sentence that says what is at stake ("this proof does not
//      count"), without what follows, such as the files that mention a name;
//   3. notes that say the same of another name as one, with every name;
//   4. the same with fewer names, and then with fewer notes, and how many are left out.
// A note with no such sentence is one that Odin does not know: its start stands for it.
//
// Importable: noteForms, NOTES_WHOLE, NOTES_AT_STAKE, NOTES_JOINED.

import { cutEnd, type Form, oneLine } from "./question-size.ts";

/** The places of the first three forms. */
export const NOTES_WHOLE = 0;
export const NOTES_AT_STAKE = 1;
export const NOTES_JOINED = 2;

/** Of a proof, and then of what a night left (night-notes.ts, run-said.ts). */
const STAKE =
	/does not count|proves? nothing|stand for both|built on an old|yours[.:]|look at (?:them|its file)|the change you asked for\?/i;
const UNKNOWN_MAX = 240;
const UNKNOWN_LEAST = 120;

const ended = (text: string): string =>
	/[.!?]$|\.\.\.$/.test(text) ? text : `${text}.`;

/** `note` up to the sentence that says what is at stake, or `max` characters of it. */
const atStake = (note: string, max: number): string => {
	const all = note.split(/(?<=[.!?])\s+(?=[A-Z`])/);
	const last = all.findLastIndex((sentence) => STAKE.test(sentence));
	return last === -1 ? cutEnd(note, max) : all.slice(0, last + 1).join(" ");
};

/** One note, the names of the others that say the same of theirs, and how many it stands
    for. */
type Joined = {
	readonly text: string;
	readonly others: readonly string[];
	readonly count: number;
};

const SPAN = /`[^`]+`/;

/** `notes` with those that say the same as one, what is known to be at stake first: the last
    ones are left out first. */
const joinedIn = (notes: readonly string[]): readonly Joined[] =>
	[
		...Map.groupBy(notes, (note) =>
			SPAN.test(note) ? note.replace(SPAN, "") : note,
		).values(),
	]
		.map((same) => {
			const [text = "", ...rest] = [...new Set(same)];
			const others = rest.flatMap((note) => SPAN.exec(note) ?? []);
			return { text, others, count: same.length };
		})
		.sort((a, b) => Number(STAKE.test(b.text)) - Number(STAKE.test(a.text)));

/** `one` with at most `most` of the other names. */
const saidOf = ({ text, others }: Joined, most: number): string => {
	if (others.length === 0) return text;
	const shown = others.slice(0, most);
	const left = others.length - shown.length;
	const rest = left === 0 ? "" : `${left} more`;
	const names = [shown.join(", "), rest].filter(Boolean).join(" and ");
	return `${text} The same for ${names}.`;
};

/** The ways to say `notes`, the best one first; `more` says that so many are left out, and
    `where`, when given, is said of every form but the whole one. */
export const noteForms = (
	notes: readonly string[],
	{
		more,
		where = "",
	}: { readonly more: (n: number) => string; readonly where?: string },
): readonly Form[] => {
	if (notes.length === 0) return [{ text: "", isCut: false }];
	const all = notes.map((note) => ended(oneLine(note)));
	const whole = all.join(" ");
	const cut = (parts: readonly string[]): Form => {
		const text = parts.join(" ");
		return text === whole
			? { text, isCut: false }
			: { text: [text, where].filter(Boolean).join(" "), isCut: true };
	};
	const joined = joinedIn(all.map((note) => atStake(note, UNKNOWN_MAX)));
	const names = Math.max(...joined.map(({ others }) => others.length));
	const fewerNames = Array.from({ length: names }, (_, i) =>
		cut(joined.map((one) => saidOf(one, names - 1 - i))),
	);
	const least = joinedIn(all.map((note) => atStake(note, UNKNOWN_LEAST)));
	const fewerNotes = Array.from({ length: least.length + 1 }, (_, dropped) => {
		const kept = least.slice(0, least.length - dropped);
		const left = all.length - kept.reduce((sum, { count }) => sum + count, 0);
		return cut([
			...kept.map((one) => saidOf(one, 0)),
			...(left === 0 ? [] : [more(left)]),
		]);
	});
	return [
		{ text: whole, isCut: false },
		cut(all.map((note) => ended(atStake(note, UNKNOWN_MAX)))),
		cut(joined.map((one) => saidOf(one, names))),
		...fewerNames,
		...fewerNotes,
	];
};
