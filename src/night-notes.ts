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
// A product choice needs a word of its own: `odin run` asks for it before the yes
// (run-decision.ts), and `odin accept` and `odin approve record` refuse while one is open,
// or was turned round and nothing changed since (choiceStop).
//
// Importable: nightNotes, waitingChoices, choiceStop, askFor, choiceAt, fileOfChoice,
// ruleChoice, NightAsk.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { acceptancesOf } from "../skills/_shared/acceptance.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { type Choice, KINDS, readChoices, ruleOn } from "./night-choices.ts";
import { normativeOf } from "./packet-writeset.ts";
import {
	type FeatureView,
	isTrial,
	type SliceView,
} from "./status-artifacts.ts";
import { readGit } from "./status-git.ts";
import { readStatus, type StatusRead } from "./status-read.ts";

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
	const turned =
		ruling?.ruled === "turn"
			? ` (you turned this one round, to: ${ruling.to})`
			: "";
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

const sliceOf = ({ feature }: NightAsk, { slice }: Choice) =>
	feature.slices.find(({ id }) => id === slice);

/** The hash of what the contract of the choice's slice says now, or null without a file. */
const contractNow = (ask: NightAsk, choice: Choice): string | null => {
	const slice = sliceOf(ask, choice);
	if (slice === undefined) return null;
	const text = normativeOf(readFileSync(join(ask.home, slice.file), "utf-8"));
	return createHash("sha256").update(text).digest("hex");
};

/** Whether nothing changed since the developer turned `choice` round: the contract is the
    same, and the commit asked about was there then. */
const isUnchanged = (ask: NightAsk, choice: Choice): boolean => {
	const { ruling } = choice;
	if (ruling?.ruled !== "turn") return false;
	if (ruling.contract !== contractNow(ask, choice)) return false;
	if (ask.tip === null || ruling.commit === null) return true;
	const args = ["merge-base", "--is-ancestor", ask.tip, ruling.commit];
	return readGit(ask.root, args).ok;
};

/** The product choices that come before the developer's yes: those they said nothing of
    yet (`open`), and those they turned round and nobody changed since (`turned`). */
export const waitingChoices = (
	ask: NightAsk,
): { readonly open: readonly Choice[]; readonly turned: readonly Choice[] } => {
	const product = choicesFor(ask).own.filter(({ kind }) => kind === "product");
	return {
		open: product.filter(({ ruling }) => ruling === null),
		turned: product.filter((choice) => isUnchanged(ask, choice)),
	};
};

/** Why no yes may be recorded yet for what `ask` is about, or null. */
export const choiceStop = (ask: NightAsk): string | null => {
	const { open, turned } = waitingChoices(ask);
	const named = (all: readonly Choice[]): string =>
		all.map(({ n }) => `#${n}`).join(", ");
	if (open.length > 0)
		return `the night took a product choice (${named(open)}) that the developer has neither kept nor turned round: odin run asks them, one at a time`;
	return turned.length > 0
		? `the developer turned a product choice of the night round (${named(turned)}), and nothing changed since: odin run gives that change to a session`
		: null;
};

/** What `ask` is about for the slice file `file` (absolute), at its branch or at `tip`;
    null when no feature that status reads has it. */
export const askFor = (
	{ repo, home, parts }: StatusRead,
	file: string,
	tip?: string,
): NightAsk | null => {
	const { features } = parts;
	const all: readonly FeatureView[] = Array.isArray(features) ? features : [];
	const real = realPosix(file);
	for (const feature of all) {
		const slices = feature.slices.filter(
			(slice) => realPosix(join(home, slice.file)) === real,
		);
		const { commonDir, root } = repo;
		const branch = slices[0]?.build_branch;
		if (slices.length > 0)
			return {
				...{ commonDir, root, home, feature, slices },
				tip: tip ?? tipOf(root, branch),
			};
	}
	return null;
};

/** Where the local `branch` stands, else HEAD. */
const tipOf = (root: string, branch: string | undefined): string | null => {
	const refs = branch === undefined ? [] : [`refs/heads/${branch}`];
	for (const ref of [...refs, "HEAD"]) {
		const run = readGit(root, ["rev-parse", "--verify", "-q", ref]);
		if (run.ok) return run.stdout.trim();
	}
	return null;
};

/** The choice `n`; throws when it is gone or cannot be read. */
export const choiceAt = (commonDir: string, n: number): Choice => {
	const found = readChoices(commonDir).choices.find((one) => one.n === n);
	if (found === undefined)
		throw new Error(`the choice #${n} of the night cannot be read`);
	return found;
};

/** The slice file (absolute) that the choice is about, or null when it has none. */
export const fileOfChoice = (
	cwd: string,
	{ feature: slug, slice: id }: Choice,
): string | null => {
	const { home, parts } = readStatus(cwd);
	const { features } = parts;
	const all: readonly FeatureView[] = Array.isArray(features) ? features : [];
	const feature = all.find((one) => one.slug === slug);
	const slice = feature?.slices.find((one) => one.id === id);
	return slice === undefined ? null : realPosix(join(home, slice.file));
};

/** Keeps what the developer said in the worktree at `cwd` of the choice `n`: `to` is the
    option they want instead, null to keep it. */
export const ruleChoice = (cwd: string, n: number, to: string | null): void => {
	const read = readStatus(cwd);
	const { commonDir, root } = read.repo;
	const choice = choiceAt(commonDir, n);
	if (to === null) {
		ruleOn(commonDir, n, { ruled: "keep" });
		return;
	}
	const file = fileOfChoice(cwd, choice);
	const ask = file === null ? null : askFor(read, file);
	ruleOn(commonDir, n, {
		...{ ruled: "turn", to },
		commit: ask?.tip ?? tipOf(root, undefined),
		contract: ask === null ? null : contractNow(ask, choice),
	});
};
