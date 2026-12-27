// night-notes.ts: what the night chose without the developer (night-choices.ts), as they are
// told it in the question where they say yes: `decision_notes` of `odin next` and `odin
// accept` (next.ts, accept-gate.ts), which every accept question of `odin run` ends with.
//
// Every question about a feature tells all its choices that the developer has not answered:
// in full those of the slices it is about, in one line those of its other slices. A slice's
// choices are told until it is accepted: one taken before its newest acceptance was seen
// then, and one taken after it, as by a deep review, is told in full at the next question
// of all. So is a choice whose slice has no file (a name typed wrong, a slice that was
// renamed), and one that cannot be read. Product choices come first. One that the developer
// kept is told no more. What the sessions did not record is named as far as git, the run
// log (night-commits.ts) and the readers of the contract (night-named.ts) can tell.
//
// Which commits rest on a choice is worked out here, by git, from the commit that was
// checked out when it was taken; nobody writes it down.
//
// A product choice needs a word of its own: `odin run` asks for it before the yes
// (run-decision.ts), and `odin accept`, `odin approve record` and the pull request wait
// until they gave it (choiceStop). One that they turned round is theirs to settle too: a
// session makes the change, and then they are asked whether what changed is what they
// wanted (changedSince). No commit settles it.
//
// Importable: nightLead, nightNotes, waitingChoices, choiceStop, changedSince, askFor, choiceAt,
// fileOfChoice, ruleChoice, NightAsk.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { acceptancesOf } from "../skills/_shared/acceptance.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { type Choice, KINDS, readChoices, ruleOn } from "./night-choices.ts";
import { commitsText, nightWork } from "./night-commits.ts";
import { namedText } from "./night-named.ts";
import { normativeOf } from "./packet-writeset.ts";
import { sliceSays } from "./slice-says.ts";
import {
	type FeatureView,
	isTrial,
	type SliceView,
} from "./status-artifacts.ts";
import { readGit } from "./status-git.ts";
import { readStatus, type StatusRead } from "./status-read.ts";
import { handMade, keptName, leftBranches } from "./trial-commits.ts";

/** The slices of `feature` that a question is about, and the commit it asks about. */
export type NightAsk = {
	readonly commonDir: string;
	readonly root: string;
	/** The home of `.odin/`, where the slice files are. */
	readonly home: string;
	readonly feature: Pick<FeatureView, "slug" | "slices" | "branch">;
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

/** Whether `choice` was taken for a slice that was accepted before: no question about that
    slice comes any more, so the next one about the feature asks for it. */
const isLate = (ask: NightAsk, choice: Choice): boolean => {
	const slice = sliceOf(ask, choice);
	return slice !== undefined && acceptedAt(ask.home, slice) > 0;
};

/** The choices of the feature that the developer has not answered and the question is about
    (`own`): one of another slice comes with the question about that one. */
const choicesFor = (ask: NightAsk) => {
	const { choices, problems } = readChoices(ask.commonDir);
	const { feature } = ask;
	const left = choices.filter(
		(one) => isAbout({ ...ask, slices: feature.slices }, one) && !isKept(one),
	);
	const isOwn = (one: Choice) => isAbout(ask, one) || isLate(ask, one);
	const rank = ({ kind }: Choice): number => KINDS.indexOf(kind);
	const sorted = left.toSorted((a, b) => rank(a) - rank(b) || a.n - b.n);
	return {
		own: sorted.filter(isOwn),
		all: choices.filter((one) => one.feature === feature.slug),
		problems,
	};
};

/** How many commits were made since the choice was taken, up to the one that is asked about. */
const restingOn = ({ root, tip }: NightAsk, { commit }: Choice): string => {
	const unknown = "which commits rest on it cannot be told";
	if (commit === null || tip === null) return unknown;
	const base = readGit(root, ["merge-base", commit, tip]);
	if (!base.ok) return unknown;
	const range = `${base.stdout.trim()}..${tip}`;
	const run = readGit(root, ["rev-list", "--count", range]);
	if (!run.ok) return unknown;
	const count = Number(run.stdout.trim());
	if (count === 0) return "no commit rests on it";
	return count === 1 ? "one commit rests on it" : `${count} commits rest on it`;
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
	return `${LEAD[kind]} #${n} taken in the night without you${turned}: ${sentence(what)} Taken: ${took}. Instead of: ${instead.join(" | ")}. Why: ${why}. To undo it: ${undo}; ${restingOn(ask, choice)}.`;
};

/** What a slice that was built without its approval is (run-trial.ts), said with it, and
    then what may be the developer's own on it. */
const trialText = (ask: NightAsk, slice: SliceView): readonly string[] => {
	const { root, feature } = ask;
	const { slices } = feature;
	const { id, build_branch: branch = "" } = slice;
	const run = readGit(root, ["rev-parse", "--short=7", `refs/heads/${branch}`]);
	const lead = `${id} is a trial of the night: you have not approved its contract, and`;
	if (!run.ok)
		return [
			`${lead} the branch ${branch} it was built on is gone, so a yes to the contract builds it anew.`,
		];
	const at = `${lead} the work on it stands on the branch ${branch}`;
	const last = slices[slices.findIndex((slice) => slice.id === id) - 1];
	const home = baseOf(feature, slice);
	const before = last?.id ?? "start of the feature";
	const isOn = ["merge-base", "--is-ancestor", home, branch];
	const stack = [slice, ...standingOn(slices, id)];
	const above = aboveText(stack.slice(1));
	const what =
		home === "" || readGit(root, isOn).ok
			? `${at}. A yes to the contract moves the feature's branch to that work and accepts nothing.${above}`
			: `${at}, but it was built on an old ${before}, which changed since. A yes to the contract puts that work on the ${before} of now and accepts nothing: all its proofs are owed again.${above}`;
	return [what, ...handText(ask, stack)];
};

/** The branch that `slice` stands on: that of the slice before it, else the feature's. */
const baseOf = (
	{ slices, branch }: NightAsk["feature"],
	{ id }: SliceView,
): string => {
	const last = slices[slices.findIndex((one) => one.id === id) - 1];
	return last?.build_branch ?? branch ?? "";
};

/** The trials right after the trial `id`, each on the one before. */
const standingOn = (
	slices: readonly SliceView[],
	id: string,
): readonly SliceView[] => {
	const later = slices.slice(slices.findIndex((one) => one.id === id) + 1);
	const end = later.findIndex((slice) => !isTrial(slice));
	return later.slice(0, end === -1 ? later.length : end);
};

/** What a drop of the trials `stack` keeps: the branches with a commit that no session is
    known to have made, and those commits. */
const handText = (
	ask: NightAsk,
	stack: readonly SliceView[],
): readonly string[] => {
	const { commonDir, root, feature } = ask;
	return stack.flatMap((slice) => {
		const { build_branch: trial = "" } = slice;
		const base = baseOf(feature, slice);
		const own = handMade({
			...{ commonDir, root, feature: feature.slug, trial, base },
		});
		if (own?.length === 0) return [];
		const what =
			own === null
				? `Nobody can tell whether a commit on ${trial} is yours.`
				: `No session of odin run is known to have made these commits on ${trial}, so they may be yours: ${commitsText(own)}.`;
		return [
			`${what} To drop the trial keeps them, on the branch ${keptName(root, trial)}.`,
		];
	});
};

/** The branches of old trials that nothing uses, with the command that deletes each. */
const leftText = (
	{ root, feature: { slug } }: NightAsk,
	slice: SliceView,
): readonly string[] =>
	leftBranches(root, slug, slice).map(
		(branch) =>
			`Old work on ${slice.id} is still on the branch ${branch}, and nothing uses it. When you do not need it: git branch -D ${branch}.`,
	);

/** What stands on a trial: the trials `stack`. */
const aboveText = (stack: readonly SliceView[]): string => {
	if (stack.length === 0) return "";
	const [those, them] =
		stack.length === 1 ? ["that one", "it"] : ["those", "them"];
	return ` The night built ${stack.map((one) => one.id).join(" and ")} on it: to drop this trial drops ${those} too, and a change of it makes ${them} old.`;
};

/** `what` as a sentence. */
const sentence = (what: string): string =>
	/[?!]$/.test(what) ? what : `${what}.`;

/** What the list of choices cannot tell: only a session itself records what it chose. */
const workText = (ask: NightAsk, all: readonly Choice[]): readonly string[] => {
	const { home, feature, slices, tip } = ask;
	const times = (slices.length > 0 ? slices : feature.slices).map((slice) =>
		acceptedAt(home, slice),
	);
	const { hasTurns, unexplained } = nightWork(ask, {
		...{ feature: feature.slug, tip, seen: Math.max(0, ...times) },
		chosen: all.map(({ at }) => Date.parse(at)),
	});
	if (!hasTurns) return [];
	const lead =
		"The night's choices are listed as its sessions recorded them, so one that a session left out is not here.";
	return unexplained.length === 0
		? [lead]
		: [
				`${lead} These commits of the night belong to no slice and to no recorded choice, so look at them: ${commitsText(unexplained)}.`,
			];
};

/** What the question of the morning begins with: what the one slice it is about does and how
    to try it, and that a later trial is in the app they would open, while `branch` is
    checked out. About several slices, what each of them does. Null when it is about none. */
export const nightLead = (ask: NightAsk, branch: string): string | null => {
	const { root, home, feature } = ask;
	const [slice, ...more] = ask.slices;
	if (slice === undefined) return null;
	const says = ask.slices
		.map(({ id, file }) =>
			sliceSays(id, readFileSync(join(home, file), "utf-8")),
		)
		.join(" ");
	if (more.length > 0) return says;
	const { slices } = feature;
	const top = slices.findIndex((one) => one.build_branch === branch);
	const later = slices.slice(slices.indexOf(slice) + 1, top + 1);
	const own = slice.build_branch;
	if (!later.some(isTrial) || own === undefined) return says;
	const ids = later.map(({ id }) => id).join(" and ");
	return `${says} The app in ${root} now holds the night's work on ${ids} too, since ${branch} is checked out there: git switch ${own} shows ${slice.id} alone.`;
};

/** What the readers of the contract of `slice` named as open and none of `all`, the
    recorded choices, clearly answers. Told like a choice: until the slice is accepted. What was read
    by day was told then, unless the night built on it without an approval. */
const readersText = (
	{ commonDir, home }: NightAsk,
	{
		slice,
		all,
	}: { readonly slice: SliceView; readonly all: readonly Choice[] },
): readonly string[] => {
	const { id, file } = slice;
	const seen = acceptedAt(home, slice);
	return namedText({
		...{ commonDir, home, id, file },
		recorded: all.filter((one) => one.slice === id).map(({ what }) => what),
		isTold: ({ at, night }) =>
			(night || isTrial(slice)) && Date.parse(at) > seen,
	});
};

/** What the question must tell of the night: what is a trial, then one text for each
    choice that it is about, and what no list tells. In a long question the last ones are
    left out first (question-notes.ts), so what is only tidying comes at the end. */
export const nightNotes = (ask: NightAsk): string[] => {
	const { own, all, problems } = choicesFor(ask);
	return [
		...ask.slices.filter(isTrial).flatMap((slice) => trialText(ask, slice)),
		...own.map((choice) => textOf(ask, choice)),
		...ask.slices.flatMap((slice) => readersText(ask, { slice, all })),
		...problems.map(
			(why) =>
				`A choice of the night cannot be read, so look at its file before you say yes: ${why}.`,
		),
		...workText(ask, all),
		...ask.slices.flatMap((slice) => leftText(ask, slice)),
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
    same, and the work was there then: the commit asked about, or for a choice of another
    slice the one where that slice stands. */
const isUnchanged = (ask: NightAsk, choice: Choice): boolean => {
	const { ruling } = choice;
	if (ruling?.ruled !== "turn") return false;
	if (ruling.contract !== contractNow(ask, choice)) return false;
	const slice = sliceOf(ask, choice);
	const isAsked = slice === undefined || ask.slices.includes(slice);
	const tip = isAsked ? ask.tip : tipOf(ask.root, slice.build_branch);
	if (tip === null || ruling.commit === null) return true;
	const args = ["merge-base", "--is-ancestor", tip, ruling.commit];
	return readGit(ask.root, args).ok;
};

/** What changed since the developer turned `choice` round, in words: the contract, and each
    commit with its files. Whether that is what they wanted, only they can say. */
export const changedSince = (cwd: string, choice: Choice): string => {
	const file = fileOfChoice(cwd, choice);
	const ask = file === null ? null : askFor(readStatus(cwd), file);
	const { ruling } = choice;
	if (ask === null || ruling?.ruled !== "turn")
		return "nothing that can be told";
	const contract =
		ruling.contract === contractNow(ask, choice) ? [] : ["its contract"];
	const said = [...contract, ...commitsAfter(ask, ruling.commit)];
	return said.length === 0 ? "nothing" : said.join("; ");
};

const SHOWN = 5;

/** The commits after `from` up to the one asked about: `abc1234 subject (files)`. */
const commitsAfter = (
	{ root, tip }: NightAsk,
	from: string | null,
): readonly string[] => {
	if (from === null || tip === null) return [];
	const names = ["--format=%x00%h %s", "--name-only", "--reverse"];
	const run = readGit(root, ["log", ...names, `${from}..${tip}`, "--"]);
	if (!run.ok) return ["commits that git cannot list"];
	const all = run.stdout
		.split("\0")
		.map((one) => one.split("\n").filter((line) => line !== ""))
		.filter((lines) => lines.length > 0)
		.map(([subject, ...files]) => `${subject} (${files.join(", ")})`);
	const more = all.length > SHOWN ? [`and ${all.length - SHOWN} more`] : [];
	return [...all.slice(0, SHOWN), ...more];
};

/** The product choices that come before the developer's yes: those that need their word
    (`open`), since they said nothing yet, or turned them round and something changed; and
    those they turned round and nobody changed since (`turned`). */
export const waitingChoices = (
	ask: NightAsk,
): { readonly open: readonly Choice[]; readonly turned: readonly Choice[] } => {
	const product = choicesFor(ask).own.filter(({ kind }) => kind === "product");
	return {
		open: product.filter((choice) => !isUnchanged(ask, choice)),
		turned: product.filter((choice) => isUnchanged(ask, choice)),
	};
};

/** Why no yes may be recorded yet for what `ask` is about, or null. */
export const choiceStop = (ask: NightAsk): string | null => {
	const { open, turned } = waitingChoices(ask);
	const named = (all: readonly Choice[]): string =>
		all.map(({ n }) => `#${n}`).join(", ");
	if (open.length > 0)
		return `a product choice of the night (${named(open)}) waits for the developer's word: odin run asks them, one at a time`;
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
