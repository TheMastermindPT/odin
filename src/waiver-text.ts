// waiver-text.ts: the words of the question that lets the developer accept a slice without
// some of its proofs (accept-gate.ts), and of the list it may name.
//
// The whole text names every missing proof, what happened to each, the reason and what else
// the developer has to judge. It is the question as long as it fits (question-size.ts). When
// it does not, the question says how many are missing, per kind and the worst first, with
// the tests that ran and failed by name and the others by file. It says that it is cut and
// names the file with everything: `<git-common-dir>/odin/unproven/<id>.md`.
//
// `id` is a hash of the whole text and the full commit, and it is in the question. So one
// proof, one word of the reason or another commit makes another question, also where the
// words that are shown are the same.
//
// An older odin always asked the whole text, with the kinds in another order. A yes to that
// one still counts (`older`): it named the very same things.
//
// Importable: waiverTexts, WaiverPlace.

import { createHash } from "node:crypto";
import { basename, dirname } from "node:path";
import { type Missing, short } from "./next-state.ts";
import {
	cutEnd,
	cutStart,
	listed,
	oneLine,
	QUESTION_MAX,
} from "./question-size.ts";

/** A slice file, the full commit, what else the developer must see before they accept, and
    the folder the lists are kept in. */
export type WaiverPlace = {
	readonly file: string;
	readonly commit: string;
	readonly decisionNotes?: readonly string[] | undefined;
	readonly lists: string;
};

const namesOf = (missing: readonly Missing[]): string =>
	missing.map((m) => m.name).join(", ");

/** What each kind of gap says: in the whole text, where `told` is what the record says
    happened, and as the head of a list. */
const GAPS = {
	unmade: {
		whole: (names: string) => `no program has seen the proof of ${names}`,
		head: "No program has seen",
	},
	untold: {
		whole: (names: string, told: string) =>
			`the proof of ${names} ran and does not tell${told}`,
		head: "Ran and does not tell",
	},
	green: {
		whole: (names: string) =>
			`the test of ${names} passes without this slice's code, so it does not show that the code works`,
		head: "Passes without this slice's code, so it does not show that the code works",
	},
	red: {
		whole: (names: string, told: string) =>
			`the test of ${names} does not pass on this slice's own commit, in a clean copy of it${told}`,
		head: "Does not pass on this slice's own commit",
	},
	mixed: {
		whole: (names: string, told: string) =>
			`some cases of the test of ${names} failed without this slice's code and none fails with it, but Odin cannot tell whether that is the slice's own red${told}`,
		head: "Red in some cases, and Odin cannot tell whether that is this slice's own red",
	},
	failed: {
		whole: (names: string) =>
			`${names.replace(/^the full suite/, "the full suite ran")} and failed`,
		head: "Ran and failed",
	},
};

type Kind = keyof typeof GAPS;

/** The worst first: what ran and failed before what is only missing. */
const WORST_FIRST: readonly Kind[] = [
	"failed",
	"red",
	"mixed",
	"untold",
	"green",
	"unmade",
];
const OLDER_ORDER: readonly Kind[] = [
	"unmade",
	"untold",
	"red",
	"mixed",
	"failed",
	"green",
];

/** The kinds whose proofs are named one by one, with what happened. */
const BY_TEST: ReadonlySet<Kind> = new Set([
	"failed",
	"red",
	"mixed",
	"untold",
]);

/** The kind of the gap `missing`: a proof that ran and does not tell is not one that no
    program has seen. */
const kindOf = ({ waivable, told }: Missing): Kind => {
	const kind = waivable ?? "unmade";
	return kind === "unmade" && told !== undefined ? "untold" : kind;
};

type Gap = { readonly kind: Kind; readonly missing: readonly Missing[] };

const gapsIn = (
	missing: readonly Missing[],
	order: readonly Kind[],
): readonly Gap[] => {
	const kinds = Map.groupBy(missing, kindOf);
	return order.flatMap((kind) => {
		const own = kinds.get(kind);
		return own === undefined ? [] : [{ kind, missing: own }];
	});
};

/** What the developer has to know of the gap: a test that passed without the code, one that
    does not pass with it, or a suite that failed, is not one that never ran. Proofs with
    the same record are one sentence. */
const gapText = (all: readonly Gap[], why: string): string => {
	const gaps = all.flatMap(({ kind, missing }) =>
		[...Map.groupBy(missing, ({ told }) => told)].map(([told, some]) =>
			GAPS[kind].whole(namesOf(some), told === undefined ? "" : `: ${told}`),
		),
	);
	const isUnmade = all.length === 1 && all[0]?.kind === "unmade";
	const reason = isUnmade ? "It cannot be made here" : "The reason given";
	return `${gaps.join(", and ")}. ${reason}: ${why}`;
};

const sliceIn = ({ file }: WaiverPlace): string => basename(file, ".md");
const featureIn = ({ file }: WaiverPlace): string =>
	basename(dirname(dirname(file)));

const wholeText = (
	place: WaiverPlace,
	gaps: readonly Gap[],
	why: string,
): string =>
	`Slice ${sliceIn(place)} of feature ${featureIn(place)} at commit ${short(place.commit)}: ${[`${gapText(gaps, why)}.`, ...(place.decisionNotes ?? [])].join(" ")} Accept the slice without it?`;

const NAME_MAX = 60;
const PATH_MAX = 110;
const TITLE_MAX = 90;
const IDS_MAX = 50;
const TOLD_MAX = 160;
const REASON_MAX = 240;
const NOTES_MAX = 160;
/** A longer path is named from the repository's git folder. */
const LIST_PATH_MAX = 200;

const more = (n: number): string => `and ${n} more`;

/** The test file and the title in the name of a test, `<path>::<title>`. */
const partsOf = (test: string) => {
	const at = test.indexOf("::");
	return at === -1
		? { path: test, title: "" }
		: { path: test.slice(0, at), title: test.slice(at + 2) };
};

/** A proof by its behaviours, test and file, and what happened to it. */
const testLine = ({ name, about, told }: Missing): string => {
	const said = told === undefined ? "" : `: ${cutEnd(oneLine(told), TOLD_MAX)}`;
	if (about?.test === undefined)
		return `${cutEnd(name, PATH_MAX + TITLE_MAX)}${said}`;
	const { path, title } = partsOf(about.test);
	const ids = listed(about.behaviours, { max: IDS_MAX, more, by: ", " });
	const quoted = title === "" ? "" : ` "${cutEnd(title, TITLE_MAX)}"`;
	return `${`${ids}${quoted} in ${cutStart(path, PATH_MAX)}`.trim()}${said}`;
};

/** The proofs of one test file: how many, and of which behaviours. */
const fileLine = (path: string, missing: readonly Missing[]): string => {
	const all = missing.flatMap(({ about }) => about?.behaviours ?? []);
	const ids = listed([...new Set(all)], { max: IDS_MAX, more, by: ", " });
	return `${cutStart(path, PATH_MAX)} (${missing.length}${ids === "" ? "" : `: ${ids}`})`;
};

const NO_FILE = "no test file named";

const linesOf = ({ kind, missing }: Gap): readonly string[] =>
	BY_TEST.has(kind)
		? missing.map(testLine)
		: [
				...Map.groupBy(missing, ({ about }) =>
					about?.test === undefined ? NO_FILE : partsOf(about.test).path,
				),
			].map(([path, some]) => fileLine(path, some));

const headOf = ({ kind, missing }: Gap): string =>
	`${GAPS[kind].head} (${missing.length})`;

/** Each gap with as much of its proofs as fits in its part of `max` characters. What one
    leaves free goes to those after it. */
const gapLines = (gaps: readonly Gap[], max: number): string => {
	let left = max - gaps.reduce((sum, gap) => sum + headOf(gap).length + 4, 0);
	return gaps
		.map((gap, i) => {
			const part = Math.floor(left / (gaps.length - i));
			const lines = listed(linesOf(gap), { max: part, more });
			left -= lines.length;
			return `${headOf(gap)}${lines === "" ? "" : `: ${lines}`}.`;
		})
		.join(" ");
};

const countText = (n: number): string =>
	n === 1 ? "1 proof is missing" : `${n} proofs are missing`;

type List = { readonly id: string; readonly path: string };

const listAt = ({ lists }: WaiverPlace, id: string): string => {
	const path = `${lists}/${id}.md`;
	return path.length <= LIST_PATH_MAX
		? path
		: `odin/unproven/${id}.md in the folder that git rev-parse --git-common-dir names`;
};

/** The question when the whole text is too long for one. */
const shortText = (
	place: WaiverPlace,
	gaps: readonly Gap[],
	why: string,
	{ id }: List,
): string => {
	const count = gaps.reduce((sum, { missing }) => sum + missing.length, 0);
	const start = `Slice ${cutEnd(sliceIn(place), NAME_MAX)} of feature ${cutEnd(featureIn(place), NAME_MAX)} at commit ${short(place.commit)}: ${countText(count)}.`;
	const notes = listed((place.decisionNotes ?? []).map(oneLine), {
		max: NOTES_MAX,
		more: (n) => `(${n} more to judge in the list)`,
		by: " ",
	});
	const end = [
		`The reason given: ${cutEnd(oneLine(why), REASON_MAX)}.`,
		...(notes === "" ? [] : [notes]),
		`This is shortened: everything, whole, is in ${listAt(place, id)}. Accept the slice without ${count === 1 ? "it" : "them"}?`,
	].join(" ");
	const room = QUESTION_MAX - start.length - end.length - 2;
	return `${start} ${gapLines(gaps, room)} ${end}`;
};

/** Every missing proof, for the file that the question names. */
const listText = (
	place: WaiverPlace,
	gaps: readonly Gap[],
	why: string,
	{ id }: List,
): string => {
	const proof = ({ name, about, told }: Missing): string[] => [
		`- ${name}`,
		...(about?.test === undefined || name.includes(about.test)
			? []
			: [`  Test: ${about.test}`]),
		...(told === undefined ? [] : [`  What happened: ${told}`]),
	];
	const notes = place.decisionNotes ?? [];
	return `${[
		`# What slice ${sliceIn(place)} of feature ${featureIn(place)} has no proof of`,
		"",
		`List ${id}, for the commit ${place.commit}.`,
		`\`odin accept --unproven\` wrote it for the question that names it, and the yes to that question is for exactly this list. A failure that ends in \`...\` is whole in \`odin proof show\`.`,
		"",
		`The reason given: ${why}`,
		...gaps.flatMap((gap) => [
			"",
			`## ${headOf(gap)}`,
			"",
			...gap.missing.flatMap(proof),
		]),
		...(notes.length === 0
			? []
			: ["", "## To judge as well", "", ...notes.map((note) => `- ${note}`)]),
	].join("\n")}\n`;
};

/** The question to accept without `missing` for the reason `why`; the same one as an older
    odin asked it; and the list to keep when the question names it, else null. */
export const waiverTexts = (
	place: WaiverPlace,
	missing: readonly Missing[],
	why: string,
): {
	readonly question: string;
	readonly older: string;
	readonly list: { readonly path: string; readonly text: string } | null;
} => {
	const gaps = gapsIn(missing, WORST_FIRST);
	const whole = wholeText(place, gaps, why);
	const older = wholeText(place, gapsIn(missing, OLDER_ORDER), why);
	if (whole.length <= QUESTION_MAX)
		return { question: whole, older, list: null };
	const id = createHash("sha256")
		.update(JSON.stringify([place.commit, whole]))
		.digest("hex")
		.slice(0, 12);
	const list = { id, path: `${place.lists}/${id}.md` };
	return {
		question: shortText(place, gaps, why, list),
		older,
		list: { path: list.path, text: listText(place, gaps, why, list) },
	};
};
