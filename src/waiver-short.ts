// waiver-short.ts: the question to accept a slice without some of its proofs when the whole
// text (waiver-text.ts) is too long for the dialog. How many are missing of each kind, the
// start of the reason and where the whole list is always stand. The rest is said in forms
// (question-size.ts), each from its shortest one up, and who gets the room first is ORDER:
//   1. what every note is about and its consequence, and every failure with its file;
//   2. the notes without a long tail, then what happened in each failure;
//   3. the notes whole, then the failures with their titles;
//   4. the tests that pass without the slice's code, by file;
//   5. what never ran, by file;
//   6. the rest of the reason.
// So a cut falls on the mildest thing that is left. When one falls on a note or a failure
// the question says so in words, not only that it is shortened.
//
// Importable: shortText.

import { type Missing, short } from "./next-state.ts";
import {
	NOTES_AT_STAKE,
	NOTES_JOINED,
	NOTES_WHOLE,
	noteForms,
} from "./question-notes.ts";
import {
	cutEnd,
	cutStart,
	type Form,
	oneLine,
	partial,
	QUESTION_MAX,
} from "./question-size.ts";
import { type Gap, headOf, isFailure, partsOf } from "./waiver-gaps.ts";

const NAME_MAX = 60;
const REASON_MAX = 240;

const more = (n: number): string => `and ${n} more`;
const filesText = (n: number): string => (n === 1 ? "1 file" : `${n} files`);

const form = (text: string, isCut = true): Form => ({ text, isCut });

/** The behaviours of a proof as they are named: with their contract when two contracts are
    in the question, which may both have a B1. */
type Named = (one: Missing, max?: number) => string;

const namedBy = (all: readonly Missing[]): Named => {
	const contracts = new Set(all.flatMap(({ about }) => about?.contract ?? []));
	return ({ name, about }, max = Number.POSITIVE_INFINITY) => {
		if (about === undefined) return cutEnd(oneLine(name), max);
		const ids = about.behaviours.map((id) => cutEnd(oneLine(id), max));
		const own = contracts.size > 1 ? `${about.contract} ` : "";
		if (ids.length > 0) return `${own}${ids.join(", ")}`;
		// A proof of no behaviour has the name of its test, or else its own.
		const title = partsOf(oneLine(about.test ?? "")).title || oneLine(name);
		return `${own}${cutEnd(title, Math.max(max, NAME_MAX))}`;
	};
};

const NO_FILE = "no test file named";

/** The proofs of `missing` by their test file. */
const byFile = (missing: readonly Missing[]) =>
	[
		...Map.groupBy(missing, ({ about }) =>
			about?.test === undefined ? NO_FILE : partsOf(oneLine(about.test)).path,
		),
	].map(([path, own]) => ({ path, own }));

/** How much of the path, the title, an id and what happened a form of a failure says. */
type Limits = {
	readonly path: number;
	readonly title: number;
	readonly id: number;
	readonly told: number;
};

const ALL = Number.POSITIVE_INFINITY;
const FAILURE_LIMITS: readonly Limits[] = [
	{ path: ALL, title: ALL, id: ALL, told: ALL },
	{ path: 110, title: 90, id: 60, told: 160 },
	{ path: 110, title: 0, id: 40, told: 80 },
	{ path: 90, title: 0, id: 40, told: 0 },
];
/** The places of the forms: with title, with what happened, with the file only. */
const WITH_TITLE = 0;
const WITH_TOLD = 2;
const WITH_FILE = 3;

const failureLine = (named: Named, one: Missing, limits: Limits): string => {
	const { title } = partsOf(oneLine(one.about?.test ?? ""));
	const told = oneLine(one.told ?? "");
	const isQuoted = title !== "" && one.about?.behaviours.length !== 0;
	const quoted =
		isQuoted && limits.title > 0 ? `"${cutEnd(title, limits.title)}"` : "";
	const who = [named(one, limits.id), quoted].filter(Boolean).join(" ");
	return told === "" || limits.told === 0
		? who
		: `${who}: ${cutEnd(told, limits.told)}`;
};

const failureForms = (
	named: Named,
	missing: readonly Missing[],
): readonly Form[] => {
	const files = byFile(missing);
	const lines = (limits: Limits): readonly string[] =>
		files.map(({ path, own }) => {
			const by = limits.told === 0 ? ", " : "; ";
			const all = own.map((one) => failureLine(named, one, limits));
			const start =
				path === NO_FILE ? "" : `in ${cutStart(path, limits.path)}: `;
			return `${start}${all.join(by)}`;
		});
	const [whole = "", ...shorter] = FAILURE_LIMITS.map((limits) =>
		lines(limits).join("; "),
	);
	const counts = files.map(
		({ path, own }) => `in ${cutStart(path, 90)}: ${own.length}`,
	);
	return [
		form(whole, false),
		...shorter.map((text) => form(text, text !== whole)),
		form(counts.join("; ")),
		...partial(
			counts,
			(left) => `${more(filesOf(files, left))} in ${filesText(left)}`,
		),
		form(`in ${filesText(files.length)}`),
	];
};

type Files = ReturnType<typeof byFile>;

/** How many proofs the last `count` files hold. */
const filesOf = (files: Files, count: number): number =>
	files.slice(-count).reduce((sum, { own }) => sum + own.length, 0);

/** What did not fail, by file: with its behaviours, as a number, or the files counted. */
const mildForms = (
	named: Named,
	missing: readonly Missing[],
): readonly Form[] => {
	const files = byFile(missing);
	const lines = (max: number, hasIds: boolean): readonly string[] =>
		files.map(({ path, own }) => {
			const ids = [...new Set(own.map((one) => named(one)))].filter(Boolean);
			const said = hasIds && ids.length > 0 ? `: ${ids.join(", ")}` : "";
			return `${cutStart(path, max)} (${own.length}${said})`;
		});
	const counts = lines(110, false);
	return [
		form(lines(ALL, true).join("; "), false),
		form(lines(110, true).join("; ")),
		form(counts.join("; ")),
		...partial(counts, (left) => `and ${left} more files`),
		form(`in ${filesText(files.length)}`),
	];
};

/** A part of the question: its forms, and what stands before it. */
type Part = {
	readonly role: "failure" | "notes" | "mild";
	readonly forms: readonly Form[];
	readonly head: string;
};

const partOf = (named: Named, gap: Gap): Part => ({
	role: isFailure(gap) ? "failure" : "mild",
	forms: (isFailure(gap) ? failureForms : mildForms)(named, gap.missing),
	head: `${headOf(gap)}: `,
});

const formAt = ({ forms }: Part, at: number): Form =>
	forms[at] ?? { text: "", isCut: true };

/** The places of the forms in `parts` that together make the best question, when each of
    `order` is raised in turn to the best form, from `best` on, that `fits`. */
const chosen = (
	parts: readonly Part[],
	order: readonly { readonly part: number; readonly best: number }[],
	fits: (at: readonly number[]) => boolean,
): readonly number[] => {
	let at = parts.map(({ forms }) => forms.length - 1);
	for (const { part, best } of order) {
		const now = at[part] ?? 0;
		for (let to = best; to < now; to += 1) {
			const next = at.with(part, to);
			if (!fits(next)) continue;
			at = next;
			break;
		}
	}
	return at;
};

/** Who gets the room first (see the header), up to which form. */
const ORDER = [
	{ role: "notes", best: NOTES_JOINED },
	{ role: "failure", best: WITH_FILE },
	{ role: "notes", best: NOTES_AT_STAKE },
	{ role: "failure", best: WITH_TOLD },
	{ role: "notes", best: NOTES_WHOLE },
	{ role: "failure", best: WITH_TITLE },
	{ role: "mild", best: 0 },
] as const;

/** The same for each of `parts`, which stand the worst first. */
const orderOf = (parts: readonly Part[]) =>
	ORDER.flatMap(({ role, best }) =>
		[...parts.keys()]
			.filter((part) => parts[part]?.role === role)
			.map((part) => ({ part, best })),
	);

/** The parts in words, each in its form of `at`. */
const saidIn = (
	parts: readonly Part[],
	at: readonly number[],
): readonly string[] =>
	parts.flatMap((part, i) => {
		const { text } = formAt(part, at[i] ?? 0);
		const end = part.role === "notes" ? "" : ".";
		return text === "" ? [] : [`${part.head}${text}${end}`];
	});

/** What is said when a failure or a note is cut. */
const cutText = (
	parts: readonly Part[],
	at: readonly number[],
): readonly string[] =>
	parts.some(
		(part, i) => part.role !== "mild" && formAt(part, at[i] ?? 0).isCut,
	)
		? [
				"Some failures or notes above are cut: read them there before you answer.",
			]
		: [];

type Short = {
	readonly slice: string;
	readonly feature: string;
	readonly commit: string;
	readonly notes: readonly string[];
	readonly why: string;
	/** Where the whole list is. */
	readonly where: string;
};

export const shortText = (
	{ slice, feature, commit, notes, why, where }: Short,
	gaps: readonly Gap[],
): string => {
	const all = gaps.flatMap(({ missing }) => missing);
	const named = namedBy(all);
	const one = all.length === 1;
	const count = one ? "1 proof is missing" : `${all.length} proofs are missing`;
	const start = `Slice ${cutEnd(slice, NAME_MAX)} of feature ${cutEnd(feature, NAME_MAX)} at commit ${short(commit)}: ${count}.`;
	const reason = oneLine(why);
	const gapParts = gaps.map((gap) => partOf(named, gap));
	const parts: readonly Part[] = [
		...gapParts.filter(({ role }) => role === "failure"),
		{
			role: "notes",
			forms: noteForms(notes, {
				more: (n) => `${n} more to judge are only in the list.`,
			}),
			head: "",
		},
		...gapParts.filter(({ role }) => role === "mild"),
		{
			role: "mild",
			forms: [form(reason, false), form(cutEnd(reason, REASON_MAX))],
			head: "The reason given: ",
		},
	];
	const textOf = (at: readonly number[]): string =>
		[
			start,
			...saidIn(parts, at),
			`This is shortened: all of it is in ${where}.`,
			...cutText(parts, at),
			`Accept the slice without ${one ? "it" : "them"}?`,
		].join(" ");
	const at = chosen(
		parts,
		orderOf(parts),
		(to) => textOf(to).length <= QUESTION_MAX,
	);
	return textOf(at);
};
