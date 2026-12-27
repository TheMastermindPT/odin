// run-said.ts: the developer's last word on each decision of `odin run` that was no yes, so
// that a night does not go past it (run-shift.ts). The answer that a worktree keeps
// (run-answer.ts) is gone with the next one, and counts for minutes only; a no stands for
// as long as nothing took it back:
//   no     "Request changes", or words that are no label of Odin's, to the approval of a
//          contract or to the result of a slice. The one stands until that contract is
//          approved, the other until the slice is accepted later than it. Work on the change
//          does not lift it: the developer has not seen that;
//   later  "Not now": until they start the feature again.
// What the developer said beside the label, as the window gives it, is kept as `words`: it
// is what a session is told to change, and proves nothing.
// They are in `said.json` in the run's folder, the last word for each thing asked. A no that
// a session got as the answer to its own question is in the run log already, and counts too.
//
// With it stands what they saw (`seen`), so that a change they made themselves since is not
// made once more.
//
// Importable: keepSaid, standingWord, isChangedSince, besideNote, changeText, wordsIn, Said.

import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { acceptancesOf } from "../skills/_shared/acceptance.mjs";
import { isRequestForChanges } from "../skills/_shared/answer-scope.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { tokenRuleIds } from "../skills/_shared/secret-rules.mjs";
import { commitsText } from "./night-commits.ts";
import type { AbsPath } from "./packet-types.ts";
import { reviewedText } from "./review-log.ts";
import { tipOf } from "./run-asked.ts";
import type { Newest, RunLog } from "./run-log.ts";
import { readJson, writeJson } from "./run-overlap-file.ts";
import { changedBeside } from "./slice-files.ts";
import {
	approvalOf,
	type FeatureView,
	isApproved,
} from "./status-artifacts.ts";
import { readStatus } from "./status-read.ts";

export type Said = {
	readonly kind: "no" | "later" | "go";
	/** The label that was picked. */
	readonly picked: string;
	/** The feature and slice of the step it was asked at. */
	readonly label: string;
	readonly feature: string | null;
	/** What a yes would have proven. */
	readonly asks: "accept" | "approve" | null;
	/** The files it is about; none for the whole feature. */
	readonly files: readonly AbsPath[];
	readonly at: string;
	/** What to change; null when they did not say. */
	readonly words: string | null;
	/** What stood there when they said it, for each of `files`; none for a word that a
	    session got as the answer to its own question. */
	readonly seen?: readonly Seen[];
};

/** The contract in a slice file, as a hash, and the commit of the slice's branch. */
type Seen = {
	readonly file: AbsPath;
	readonly text: string;
	readonly tip: string | null;
};

const seenAt = (root: AbsPath, file: AbsPath): Seen => ({
	file,
	text: reviewedText(readFileSync(file, "utf-8")),
	tip: tipOf(root, file)[0] ?? null,
});

/** Whether the thing they said `said` to changed since: its contract, or for the result of
    a slice its branch too, with a file of the slice. Then the change they asked for may be made already, by the
    developer in a window of their own, and they are to look again. */
export const isChangedSince = (
	root: AbsPath,
	{ asks, seen = [] }: Said,
): boolean =>
	seen
		.filter(({ file }) => existsSync(file))
		.some((then) => {
			const now = seenAt(root, then.file);
			if (now.text !== then.text) return true;
			if (asks === "approve" || now.tip === then.tip) return false;
			return besideIn(root, then, now) === null;
		});

/** The commits since they said it that touch none of the slice's files (slice-files.ts);
    null when there is none such, or another one too. */
const besideIn = (
	root: AbsPath,
	{ file, tip: from }: Seen,
	{ tip: to }: Seen,
): readonly string[] | null =>
	from === null || to === null || from === to
		? null
		: changedBeside(root, file, { from, to });

/** Tells a no to the result of the slice in `file`. */
const isNoTo =
	(file: AbsPath) =>
	({ kind, asks, files }: Said): boolean =>
		kind === "no" && asks === "accept" && files.includes(file);

/** What the question about the result of the slice in `file` tells of commits that came
    after a no and touch none of the slice's files: they are not taken for the change that
    was asked for. `folder` is that of the run's log. */
export const besideNote = (
	{ folder, root }: { readonly folder: AbsPath; readonly root: AbsPath },
	file: AbsPath,
): string | null => {
	const said = Object.values(keptIn(folder)).find(isNoTo(file));
	const then = said?.seen?.find((one) => one.file === file);
	if (said === undefined || then === undefined) return null;
	const now = seenAt(root, file);
	const made = now.text === then.text ? besideIn(root, then, now) : null;
	return made === null ? null : besideText(said, made);
};

const besideText = ({ picked }: Said, made: readonly string[]): string => {
	const [these, touch, are] =
		made.length === 1
			? ["This commit", "touches", "Is it"]
			: ["These commits", "touch", "Are they"];
	return `${these} came since you said "${picked}" and ${touch} none of the slice's files: ${commitsText(made)}. ${are} the change you asked for?`;
};

const SAID_FILE = "said.json";

type Kept = { readonly [about: string]: Said };

const keptIn = (folder: AbsPath): Kept =>
	Object(readJson(join(folder, SAID_FILE)));

const LABEL = /^\s*\d+\s*[.)]\s*(?:request changes)?[\s:,.;-]*/i;

/** What `given`, the window's words for an answer, says beside its label; null for nothing,
    or when it holds a secret. */
export const wordsIn = (given: string): string | null => {
	const words = given.replace(LABEL, "").replace(/\s+/g, " ").trim();
	const isWords = words !== "" && !/^request changes$/i.test(words);
	return isWords && tokenRuleIds(words).length === 0 ? words : null;
};

/** Keeps in the run's `folder` what the developer said of the worktree at `root`, in place
    of what they said before of the same thing. */
export const keepSaid = (
	{ folder, root }: { readonly folder: AbsPath; readonly root: AbsPath },
	{ given, ...said }: Omit<Said, "words" | "seen"> & { readonly given: string },
): void => {
	const { feature, asks, files, label, kind } = said;
	const about = JSON.stringify(asks === null ? label : [feature, asks, files]);
	const words = kind === "no" ? wordsIn(given) : null;
	const seen = files
		.filter((file) => existsSync(file))
		.map((file) => seenAt(root, file));
	const now: Said = { ...said, words, seen };
	writeJson(folder, SAID_FILE, { ...keptIn(folder), [about]: now });
};

/** The no that a session of the slice `id` got last as an answer, or null. */
const saidToSession = (
	turns: readonly Newest[],
	{ slug }: FeatureView,
	{ id, file }: { readonly id: string; readonly file: AbsPath },
): Said | null => {
	const label = `${slug} ${id}`;
	const [last] = turns
		.flatMap(({ step, answer }) =>
			step.label === label && answer !== null ? [{ step, answer }] : [],
		)
		.slice(-1);
	if (last === undefined || !isRequestForChanges(last.answer)) return null;
	return {
		...{ kind: "no", picked: "Request changes", label, feature: slug },
		asks: last.step.stage === "design" ? "approve" : "accept",
		...{ files: [file], at: last.answer.at, words: null },
	};
};

const isAcceptedAfter = (file: AbsPath, at: string): boolean => {
	const { latest } = acceptancesOf(file);
	return latest !== null && Date.parse(latest.recorded_at) > Date.parse(at);
};

/** Whether something took back what they said. */
const isOver = (
	{ kind, asks, files, label, at }: Said,
	{
		turns,
		all,
	}: { readonly turns: readonly Newest[]; readonly all: AbsPath[] },
): boolean => {
	if (kind === "go") return true;
	if (kind === "later")
		return turns.some(
			({ step }) => step.label === label && step.since > Date.parse(at),
		);
	const there = (files.length > 0 ? files : all).filter((f) => existsSync(f));
	return asks === "approve"
		? there.every((file) => isApproved(approvalOf(file).approval))
		: there.some((file) => isAcceptedAfter(file, at));
};

/** The word of the developer on `feature` in the worktree at `root` that a night does not
    go past, the newest; null for none. */
export const standingWord = (
	root: AbsPath,
	log: RunLog,
	feature: string | null,
): Said | null => {
	const { home, parts } = readStatus(root);
	const { features } = parts;
	const views: readonly FeatureView[] = Array.isArray(features) ? features : [];
	const view = views.find(({ slug }) => slug === feature);
	if (view === undefined) return null;
	const { turns } = log.read();
	const slices = view.slices.map(({ id, file }) => ({
		id,
		file: realPosix(join(home, file)),
	}));
	const found = [
		...Object.values(keptIn(log.root)).filter((s) => s.feature === feature),
		...slices.flatMap((slice) => saidToSession(turns, view, slice) ?? []),
	];
	const all = slices.map(({ file }) => file);
	return (
		found
			.filter((said) => !isOver(said, { turns, all }))
			.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0] ?? null
	);
};

/** What the session that makes the change is told; null when the developer did not say
    what to change. */
export const changeText = ({ words, files, label }: Said): string | null => {
	if (words === null) return null;
	const what = files.length === 1 ? basename(files[0] ?? "") : label;
	return `The developer looked at ${what}, did not say yes, and asked for this change: "${words}". Make that change in this step, with its tests, and nothing past it. It stays unapproved and unaccepted until they look again.`;
};
