// run-fit.ts: puts the parts of a question of `odin run` together so that it fits in the
// dialog (question-size.ts). Its parts, in the order they stand:
//   lead    what the slice does, only after a night (night-notes.ts nightLead);
//   text    the question itself. After a night it may go on with a list, a line for each
//           thing that the contract promises (run-morning.ts);
//   covers  the files that a yes is about (run-asked.ts). They are never cut: a Stopped
//           with the command that comes next when they do not fit, so that one feature
//           waits and any other goes on (run.ts);
//   notes   what the developer has to judge (question-notes.ts).
// The lead is cut first. Then, by day, the end of the question, before the notes. After a
// night the notes first lose what is not at stake, since what a yes approves is in the
// list; and then the list. Whatever is cut, the question says so, and where the whole is.
//
// Importable: fitted, cutBetween, Words.

import { shellLine } from "../skills/_shared/shell-word.mjs";
import { NOTES_JOINED, noteForms } from "./question-notes.ts";
import {
	cutEnd,
	type Form,
	inOrder,
	oneLine,
	QUESTION_MAX,
} from "./question-size.ts";
import { coversText, type Scope } from "./run-asked.ts";
import { Stopped } from "./run-step.ts";

export type Words = {
	readonly lead: string | null;
	readonly text: string;
	readonly scope: Scope;
	readonly notes: readonly string[];
};

/** The fewest characters of the question itself, and of one with a list. */
const TEXT_MIN = 160;
const LISTED_MIN = 200;
/** A lead with less room than this says nothing. */
const LEAD_MIN = 60;
const LEAD_CUT = " (the rest is in its slice file)";
const LEAD_GONE = "What it does is in its slice file.";

const CUT_SAID = " (cut: odin next in that worktree says the rest)";

const headerOf = (line: string): boolean => line.endsWith(":");

const leftText = (lines: readonly string[]): string => {
	const left = lines.filter((line) => !headerOf(line)).length;
	return `- and ${left} more that ${left === 1 ? "is" : "are"} not shown here: read the files below before you answer`;
};

/** The question `ask` with its `list` in at most `room` characters. */
const textIn = (ask: string, list: readonly string[], room: number): string => {
	const whole = [ask, ...list].join("\n");
	if (whole.length <= room) return whole;
	if (list.length === 0)
		return `${cutEnd(ask, room - CUT_SAID.length)}${CUT_SAID}`;
	for (let shown = list.length - 1; shown > 0; shown -= 1) {
		const lines = [ask, ...list.slice(0, shown), leftText(list.slice(shown))];
		const said = lines.join("\n");
		if (said.length <= room) return said;
	}
	const none = leftText(list);
	return `${cutEnd(ask, room - none.length - 1)}\n${none}`;
};

/** `text`, then the files a yes covers, on a line of their own below a list, and the notes. */
const withRest = (text: string, files: string, notes: string): string => {
	const isListed = text.includes("\n") && files !== "";
	const asked = isListed
		? `${text}\n${files.replace(/^\. /, "")}`
		: `${text}${files}`;
	if (notes === "") return asked;
	// What follows the question is a sentence of its own.
	return `${asked}${/[.?!)]$/.test(asked) ? "" : "."} ${notes}`;
};

/** The lead in what is left of the room, on a line of its own, and where the rest of it is;
    only that when there is too little for more, and "" when not even that fits. */
const leadIn = (lead: string | null, room: number): string => {
	if (lead === null) return "";
	if (lead.length < room) return `${lead}\n`;
	const kept = room - LEAD_CUT.length - 1;
	if (kept >= LEAD_MIN) return `${cutEnd(lead, kept)}${LEAD_CUT}\n`;
	return LEAD_GONE.length < room ? `${LEAD_GONE}\n` : "";
};

type Try = { readonly notes: string; readonly least: number };

/** The ways to say it shorter, the best one first: the notes, and the fewest characters
    that the question itself then keeps. */
const triesOf = (
	{ lead }: Words,
	forms: readonly Form[],
	{ whole, hasList }: { readonly whole: number; readonly hasList: boolean },
): readonly Try[] => {
	const least = Math.min(whole, hasList ? LISTED_MIN : TEXT_MIN);
	const kept = lead === null ? [] : forms.slice(0, NOTES_JOINED + 1);
	return [
		...kept.map(({ text }) => ({ notes: text, least: whole })),
		...forms.map(({ text }) => ({ notes: text, least })),
	];
};

/** The question of `words`; a Stopped when the files that a yes covers do not fit. The id
    of a question is made of all the notes (run-decision.ts), so one that is not shown still
    makes another question. */
export const fitted = (words: Words): string => {
	const { lead, text, scope, notes } = words;
	const covers = coversText(scope);
	const all = withRest(text, covers[0] ?? "", notes.join(" "));
	const whole = lead === null ? all : `${lead}\n${all}`;
	if (whole.length <= QUESTION_MAX) return inOrder(whole);
	const [first = "", ...list] = text.split("\n").map(oneLine);
	const forms = noteForms(notes, {
		more: (n) => `${n} more notes are not shown here.`,
		where:
			"The notes are shortened: odin next --get data.decision_notes in that worktree lists them whole.",
	});
	const files = covers.at(-1) ?? "";
	const size = {
		whole: [first, ...list].join("\n").length,
		hasList: list.length > 0,
	};
	for (const { notes: said, least } of triesOf(words, forms, size)) {
		// The full stop that may come before the notes has a place too.
		const room = QUESTION_MAX - withRest("", files, said).length - 1;
		if (room < least) continue;
		const asked = withRest(textIn(first, list, room), files, said);
		const above = leadIn(
			lead === null ? null : oneLine(lead),
			QUESTION_MAX - asked.length,
		);
		return inOrder(`${above}${asked}`);
	}
	throw new Stopped(
		`${cutEnd(first, TEXT_MIN)}: the names of the files that one yes would cover do not fit in one question${files}. Ask for the approval of a few of them at a time: odin approve check <file>, the question, then odin approve record <file>`,
		[],
		firstChecks(scope),
	);
};

/** How many files the next step names of an approval that covers too many. */
const FEW = 3;

/** The checks that come before the developer is asked to approve the first few files. */
const firstChecks = ({ contracts = {} }: Scope): string =>
	Object.keys(contracts)
		.slice(0, FEW)
		.map((path) => shellLine(["odin", "approve", "check", path]))
		.join("; ");

/** `middle` between `before` and `after` in one question: when it is too long it is cut,
    and `where` says what shows the rest. */
export const cutBetween = ({
	before,
	middle,
	after,
	where,
}: {
	readonly [part in "before" | "middle" | "after" | "where"]: string;
}): string => {
	const whole = `${before}${middle}${after}`;
	if (whole.length <= QUESTION_MAX) return inOrder(whole);
	const said = ` (cut: ${where})`;
	const room = QUESTION_MAX - before.length - said.length - after.length;
	return inOrder(`${before}${cutEnd(oneLine(middle), room)}${said}${after}`);
};
