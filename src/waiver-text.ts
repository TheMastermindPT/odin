// waiver-text.ts: the words of the question that lets the developer accept a slice without
// some of its proofs (accept-gate.ts), and of the list it may name.
//
// The whole text names every missing proof, what happened to each, the reason and what else
// the developer has to judge. It is the question as long as it fits (question-size.ts). When
// it does not, the question is a shorter one (waiver-short.ts) that names the file with
// everything: `<git-common-dir>/odin/unproven/<slice>-<id>.md`.
//
// `id` is a hash of the whole text and the full commit, and it is in the question. So one
// proof, one word of the reason or another commit makes another question, also where the
// words that are shown are the same. `<slice>` is a hash of the feature, the slice and
// the commit, by which the lists of an accepted commit are found again (listsOf).
//
// An older odin always asked the whole text, with the kinds in another order. A yes to that
// one still counts (`older`): it named the very same things.
//
// Importable: waiverTexts, listsOf, WaiverPlace.

import { createHash } from "node:crypto";
import { basename, dirname } from "node:path";
import { type Missing, short } from "./next-state.ts";
import { inOrder, QUESTION_MAX } from "./question-size.ts";
import {
	type Gap,
	gapsIn,
	gapText,
	headOf,
	OLDER_ORDER,
	WORST_FIRST,
} from "./waiver-gaps.ts";
import { shortText } from "./waiver-short.ts";

/** A slice file, the full commit, what else the developer must see before they accept, and
    the folder the lists are kept in. */
export type WaiverPlace = {
	readonly file: string;
	readonly commit: string;
	readonly decisionNotes?: readonly string[] | undefined;
	readonly lists: string;
};

const sliceIn = ({ file }: Pick<WaiverPlace, "file">): string =>
	basename(file, ".md");
const featureIn = ({ file }: Pick<WaiverPlace, "file">): string =>
	basename(dirname(dirname(file)));

const wholeText = (
	place: WaiverPlace,
	gaps: readonly Gap[],
	why: string,
): string =>
	`Slice ${sliceIn(place)} of feature ${featureIn(place)} at commit ${short(place.commit)}: ${[`${gapText(gaps, why)}.`, ...(place.decisionNotes ?? [])].join(" ")} Accept the slice without it?`;

const hashOf = (parts: readonly string[], length: number): string =>
	createHash("sha256")
		.update(JSON.stringify(parts))
		.digest("hex")
		.slice(0, length);

/** How the name of every list of the slice in `file` at `commit` starts. */
export const listsOf = (place: Pick<WaiverPlace, "file" | "commit">): string =>
	`${hashOf([featureIn(place), sliceIn(place), place.commit], 8)}-`;

/** A longer path is named from the repository's git folder. */
const LIST_PATH_MAX = 200;

const listAt = (path: string): string =>
	path.length <= LIST_PATH_MAX
		? path
		: `odin/unproven/${basename(path)} in the folder that git rev-parse --git-common-dir names`;

/** Every missing proof, for the file that the question names. */
const listText = (
	place: WaiverPlace,
	gaps: readonly Gap[],
	why: string,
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
		`For the commit ${place.commit}.`,
		`\`odin accept --unproven\` wrote it for the question that names it, and the yes to that question is for exactly this list. A failure that ends in \`...\` is whole in \`odin proof show\`.`,
		"",
		`The reason given: ${why}`,
		...(notes.length === 0
			? []
			: ["", "## To judge as well", "", ...notes.map((note) => `- ${note}`)]),
		...gaps.flatMap((gap) => [
			"",
			`## ${headOf(gap)}`,
			"",
			...gap.missing.flatMap(proof),
		]),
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
		return { question: inOrder(whole), older, list: null };
	const id = hashOf([place.commit, whole], 12);
	const path = `${place.lists}/${listsOf(place)}${id}.md`;
	return {
		question: shortText(
			{
				slice: sliceIn(place),
				feature: featureIn(place),
				commit: place.commit,
				notes: place.decisionNotes ?? [],
				why,
				where: listAt(path),
			},
			gaps,
		),
		older,
		list: { path, text: inOrder(listText(place, gaps, why)) },
	};
};
