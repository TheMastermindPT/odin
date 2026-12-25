// night-notes.ts: what the night chose without the developer (night-choices.ts), as they are
// told it in the question where they say yes: `decision_notes` of `odin next` and `odin
// accept` (next.ts, accept-gate.ts), which every accept question of `odin run` ends with.
//
// A slice's choices are told until it is accepted: one taken before its newest acceptance
// was seen then. A choice whose slice has no file (a name typed wrong, a slice that was
// renamed) is told with every slice of its feature, and one that cannot be read with every
// slice, so that none is lost in silence. Product choices come first. One that the developer
// kept is told no more.
//
// Which commits rest on a choice is worked out here, by git, from the commit that was
// checked out when it was taken; nobody writes it down.
//
// Importable: nightNotes, openChoices, NightAsk.

import { join } from "node:path";
import { acceptancesOf } from "../skills/_shared/acceptance.mjs";
import { type Choice, KINDS, readChoices } from "./night-choices.ts";
import {
	type FeatureView,
	isTrial,
	type SliceView,
} from "./status-artifacts.ts";
import { readGit } from "./status-git.ts";

/** The slices of `feature` that a question is about, and the commit it asks about. */
export type NightAsk = {
	readonly commonDir: string;
	readonly root: string;
	/** The home of `.odin/`, where the slice files are. */
	readonly home: string;
	readonly feature: Pick<FeatureView, "slug" | "slices">;
	readonly slices: readonly SliceView[];
	readonly tip: string | null;
};

/** When the slice was accepted last (ms), or 0. An acceptance that cannot be read hides no
    choice: odin status names it. */
const acceptedAt = (home: string, { file }: SliceView): number => {
	try {
		const { latest } = acceptancesOf(join(home, file));
		return latest === null ? 0 : Date.parse(latest.recorded_at);
	} catch {
		return 0;
	}
};

const isAbout = (
	{ home, feature, slices }: NightAsk,
	{ feature: slug, slice: id, at }: Choice,
): boolean => {
	if (slug !== feature.slug) return false;
	const isKnown = feature.slices.some((slice) => slice.id === id);
	const own = slices.filter((slice) => slice.id === id || !isKnown);
	return own.some((slice) => acceptedAt(home, slice) < Date.parse(at));
};

const isKept = ({ ruling }: Choice): boolean => ruling?.ruled === "keep";

/** The choices the question is about, those that the developer kept left out. */
const choicesFor = (ask: NightAsk) => {
	const { choices, problems } = readChoices(ask.commonDir);
	const own = choices.filter((one) => isAbout(ask, one) && !isKept(one));
	const rank = ({ kind }: Choice): number => KINDS.indexOf(kind);
	return {
		own: own.toSorted((a, b) => rank(a) - rank(b) || a.n - b.n),
		problems,
	};
};

const SHOWN = 5;

/** The commits made since the choice was taken, up to the one that is asked about. */
const restingOn = ({ root, tip }: NightAsk, { commit }: Choice): string => {
	const unknown = "which commits rest on it cannot be told";
	if (commit === null || tip === null) return unknown;
	const base = readGit(root, ["merge-base", commit, tip]);
	if (!base.ok) return unknown;
	const range = `${base.stdout.trim()}..${tip}`;
	const run = readGit(root, [
		"rev-list",
		"--reverse",
		"--abbrev-commit",
		range,
	]);
	if (!run.ok) return unknown;
	const all = run.stdout.split("\n").filter((line) => line !== "");
	if (all.length === 0) return "no commit rests on it";
	const more = all.length > SHOWN ? ` and ${all.length - SHOWN} more` : "";
	return `on it rest ${all.slice(0, SHOWN).join(", ")}${more}`;
};

const LEAD = {
	product: "Product choice",
	finding: "Finding",
	procedure: "Procedure",
} as const;

const textOf = (ask: NightAsk, choice: Choice): string => {
	const { n, kind, what, took, instead, why, undo, ruling } = choice;
	const turned = ruling === null ? "" : " (you turned this one round)";
	return `${LEAD[kind]} #${n} taken in the night without you${turned}: ${what}${/[?!]$/.test(what) ? "" : "."} Taken: ${took}. Instead of: ${instead.join(" | ")}. Why: ${why}. To undo it: ${undo}; ${restingOn(ask, choice)}.`;
};

/** What a slice that was built without its approval is (run-trial.ts), said with it. */
const trialText = (
	{ root }: NightAsk,
	{ id, build_branch: branch }: SliceView,
): string => {
	const run = readGit(root, ["rev-parse", "--short=7", `refs/heads/${branch}`]);
	const at = run.ok
		? `the work on it stands on the branch ${branch} at ${run.stdout.trim()}`
		: `the branch ${branch} it was built on is gone`;
	return `${id} is a trial of the night: you have not approved its contract, and ${at}. A yes to the contract moves the feature's branch to that work and accepts nothing.`;
};

/** What the question must tell of the night: what is a trial, then one text for each
    choice. */
export const nightNotes = (ask: NightAsk): string[] => {
	const { own, problems } = choicesFor(ask);
	return [
		...ask.slices.filter(isTrial).map((slice) => trialText(ask, slice)),
		...own.map((choice) => textOf(ask, choice)),
		...problems.map(
			(why) =>
				`A choice of the night cannot be read, so look at its file before you say yes: ${why}.`,
		),
	];
};

/** The product choices of the question that the developer has not kept yet. */
export const openChoices = (ask: NightAsk): readonly Choice[] =>
	choicesFor(ask).own.filter(({ kind }) => kind === "product");
