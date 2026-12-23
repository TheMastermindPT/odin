// status-decisions-card.ts: the lines of the developer's decisions (status-decisions.ts) on
// the card of `odin status`: a head line with the count and the folders that hold them,
// then one line of about MAX_LINE characters per decision. A note and an answer are cut to
// fit; what a decision is about and whether it still holds never are. `last answer` is the
// latest answer when it was recorded, never said to be its reason. `data` has it all.

import type { RepoPath } from "./packet-types.ts";
import type { Answer, Decision, DecisionsReport } from "./status-decisions.ts";
import type { About, Kind, Standing } from "./status-decisions-given.ts";

const MAX_LINE = 120;
/** The files a line names per state before it counts the rest. */
const MAX_NAMED = 3;
/** The room an answer or a list of proofs may take beside other text, and the least that
    any text gets. */
const MAX_BESIDE = 32;
const MIN_TEXT = 20;

const VERBS = {
	decision: "decided on",
	approval: "approved",
	acceptance: "accepted",
} as const satisfies Record<Kind, string>;

const STANDING_TEXT = {
	holds: "",
	changed: "changed since",
	void: "void",
	gone: "approved copy gone",
	replaced: "replaced later",
	unknown: "state unclear",
} as const satisfies Record<Standing, string>;

const cut = (text: string, max: number): string =>
	text.length <= max ? text : `${text.slice(0, max - 1)}…`;

/** `first` and how many more there are. */
const withMore = (first: string, more: number): string =>
	more > 0 ? `${first} and ${more} more` : first;

/** `intent`, `01-s1`: a file of the feature by its name. */
const nameOf = (file: RepoPath): string =>
	(file.split("/").at(-1) ?? file).replace(/\.md$/, "");

/** The files of one state, with that state unless they hold. */
const namedText = (files: readonly About[], state: Standing): string => {
	const names = files.slice(0, MAX_NAMED).map(({ file }) => nameOf(file));
	const named = withMore(names.join(", "), files.length - names.length);
	const said = STANDING_TEXT[state];
	if (said === "") return named;
	return `${named} (${files.length > 1 ? "all " : ""}${said})`;
};

/** What the decision is about, the files that still hold first. */
const aboutText = (about: readonly About[]): string => {
	const byState = Map.groupBy(about, ({ state }) => state ?? "holds");
	const held = byState.get("holds");
	byState.delete("holds");
	return [
		...(held ? [namedText(held, "holds")] : []),
		...[...byState].map(([state, files]) => namedText(files, state)),
	].join(", ");
};

const unprovenText = (about: readonly About[]): string => {
	const proofs = [...new Set(about.flatMap(({ unproven }) => unproven))];
	return proofs.length === 0
		? ""
		: ` without proof of ${cut(proofs.join(", "), MAX_BESIDE)}`;
};

/** An answer; that words were typed comes first, where a cut never drops it. */
const answerText = ({ asked, picked, typed }: Answer): string => {
	const what = [
		...(typed ? ["typed answer"] : []),
		...(picked === null ? [] : [`"${picked}"`]),
	].join(", ");
	return asked === null ? what : `${asked}: ${what}`;
};

const LAST_ANSWER = "; last answer: ";

const decisionLine = (decision: Decision): string => {
	const { kind, at, about, notes, answers } = decision;
	const time = at.slice(0, 16).replace("T", " ");
	const start = `  - ${time} ${VERBS[kind]} ${aboutText(about)}${unprovenText(about)}`;
	const room = (used: string): number =>
		Math.max(MIN_TEXT, MAX_LINE - used.length);
	const answered = answers.map(answerText).join("; ");
	const [note] = notes;
	if (note === undefined)
		return `${start}${LAST_ANSWER}${cut(answered, room(start + LAST_ANSWER))}`;
	const end = `${LAST_ANSWER}${cut(answered, MAX_BESIDE)}`;
	const noted = (text: string): string =>
		`${start}, noted ${withMore(`"${text}"`, notes.length - 1)}${end}`;
	return noted(cut(note, room(noted(""))));
};

/** The folders, those of another checkout after its path, which is said once. */
const foldersText = (folders: readonly string[]): string => {
	const homeOf = (folder: string): string =>
		folder.slice(0, folder.lastIndexOf("/.odin/") + 1).replace(/\/$/, "");
	return [...Map.groupBy(folders, homeOf)]
		.map(([home, own]) =>
			home === ""
				? own.join(", ")
				: `${home}: ${own.map((f) => f.slice(home.length + 1)).join(", ")}`,
		)
		.join("; ");
};

const headLine = (report: DecisionsReport): string => {
	const { total, unreadable, folders, shown } = report;
	const newest =
		total > shown.length ? `, the newest ${shown.length} here` : "";
	const count =
		total === 0
			? "none readable"
			: `${total}${newest} (times in UTC), kept in ${foldersText(folders)}`;
	const skipped =
		unreadable > 0 ? `; ${unreadable} unreadable (see diagnostics)` : "";
	return `developer decisions: ${count}${skipped}`;
};

/** The card's lines for `report`; none without one. */
export const decisionLines = (report: DecisionsReport | null): string[] =>
	report === null ? [] : [headLine(report), ...report.shown.map(decisionLine)];
