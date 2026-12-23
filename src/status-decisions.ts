// status-decisions.ts: the developer's recorded decisions about the current feature, for
// plain `odin status` (status-decisions-card.ts prints them). It only shows what other
// commands already keep:
//   decision    `odin decide --owner human` on a file of the feature (decision-log.ts, read
//               in the home it writes to). Its note is the text the session wrote;
//   approval    the sidecar of an approved copy of its intent or a slice;
//   acceptance  the record that a slice was accepted (both: status-decisions-given.ts).
// Each has a human answer behind it, and what one answer gave of one kind is one decision.
// `at` is when the developer answered.
//
// Of the answer itself only the header of its question and the picked option label were
// ever kept: the hook hashes the question and writes `other` for typed words
// (hooks/record-cycle-event.mjs), so `picked` is null for those. The answer is the latest
// one when the record was made, which may have been to another question.
//
// At most MAX_SHOWN are given, newest first, with the total. Every text is cleaned
// (status-decisions-text.ts). A record that cannot be read is counted and told in a
// diagnostic, and so is a logged one that claims the developer but names no answer of
// theirs, or whose target is no plain path. With nothing recorded and nothing unreadable
// there is no report, so status is as it was, and without a log folder git is not asked
// where the log is.

import { dirname, join } from "node:path";
import { isProvenance } from "../skills/_shared/approval.mjs";
import {
	type DecisionEntry,
	type DecisionLog,
	decisionsFor,
	LOG_DIR,
} from "./decision-log.ts";
import { shownPath } from "./packet-input.ts";
import type { AbsPath, RepoPath } from "./packet-types.ts";
import type { FeatureView } from "./status-artifacts.ts";
import { logHomeOf } from "./status-brief.ts";
import {
	type About,
	type Found,
	isAnswered,
	isThere,
	type Kind,
	MALFORMED_ANSWER,
	type Part,
	readGiven,
	skipped,
} from "./status-decisions-given.ts";
import { type Cleaner, makeCleaner } from "./status-decisions-text.ts";
import type { StatusRead } from "./status-read.ts";

const MAX_SHOWN = 5;

export type Answer = {
	/** The header of the question, or null when it had none. */
	readonly asked: string | null;
	/** The picked option label, or several joined; null when only words were typed. */
	readonly picked: string | null;
	/** Whether the developer typed words, which are not kept. */
	readonly typed: boolean;
};

export type Decision = {
	readonly kind: Kind;
	readonly at: string;
	readonly about: readonly About[];
	/** What the session noted as decided; none for an approval or an acceptance. */
	readonly notes: readonly string[];
	readonly answers: readonly Answer[];
	/** The files that hold it: from the worktree's top folder, else absolute. */
	readonly recorded: readonly string[];
};

export type DecisionsReport = {
	readonly total: number;
	readonly unreadable: number;
	/** The folders that hold them all, shown like `recorded`, each with a last `/`. */
	readonly folders: readonly string[];
	/** The newest first, at most MAX_SHOWN. */
	readonly shown: readonly Decision[];
};

// ---- the decision log ----

/** Whether a log folder is where the worktree or its main checkout would have it. */
const hasLog = ({ repo }: StatusRead): boolean =>
	[repo.root, dirname(repo.commonDir)].some((top) =>
		isThere(join(top, LOG_DIR)),
	);

const isPlainPath = (path: string): boolean =>
	!/[\p{Cc}\\]/u.test(path) &&
	path.split("/").every((part) => !["", ".", ".."].includes(part));

/** The logged decision `entry` with its human answer, or why it cannot be the
    developer's. */
const partOf = (entry: DecisionEntry): Part | string => {
	const { target, provenance } = entry;
	if (!isPlainPath(target))
		return "its target is no plain path in the feature's folder";
	if (provenance !== null && !isProvenance(provenance)) return MALFORMED_ANSWER;
	if (provenance === null || !isAnswered(provenance))
		return "it names no human answer";
	return {
		kind: "decision",
		provenance,
		recordedAt: Date.parse(entry.decided),
		about: { file: target, state: null, why: null, unproven: [] },
		note: entry.choice,
		path: entry.abs,
		folder: dirname(entry.abs),
	};
};

/** The diagnostics of `log`, each file name in them cleaned. Each names the file at its
    place in `corrupt`, or the folder itself. */
const skippedFiles = (log: DecisionLog, clean: Cleaner): string[] =>
	log.diagnostics.map((told, i) => {
		const file = log.corrupt[i];
		return file === undefined || file === LOG_DIR
			? told
			: told.replace(file, () => clean.logFile(file));
	});

/** The developer's logged decisions on a file of `feature`. */
const readLogged = (
	read: StatusRead,
	feature: FeatureView,
	clean: Cleaner,
): Found => {
	if (!hasLog(read)) return { parts: [], problems: [] };
	const located = logHomeOf(read);
	if ("unreadable" in located)
		return { parts: [], problems: [skipped(LOG_DIR, located.unreadable)] };
	const log = decisionsFor(located.home);
	const parts: Part[] = [];
	const problems = skippedFiles(log, clean);
	for (const entry of log.entries) {
		const isTheirs = entry.owner === "human";
		if (!isTheirs || !entry.target.startsWith(`${feature.path}/`)) continue;
		const part = partOf(entry);
		if (typeof part === "string")
			problems.push(skipped(clean.logFile(entry.file), part));
		else parts.push(part);
	}
	return { parts, problems };
};

// ---- one decision per answer ----

type Group = readonly [Part, ...Part[]];

const answeredAt = ([{ provenance }]: Group): number =>
	Date.parse(provenance.asked_at);

/** `parts` by the answer that gave them, the newest answer first, and in each the first
    recorded first. */
const groupsOf = (parts: readonly Part[]): Group[] => {
	const inOrder = parts.toSorted(
		(a, b) => a.recordedAt - b.recordedAt || a.path.localeCompare(b.path),
	);
	const byAnswer = Map.groupBy(inOrder, ({ kind, provenance }) =>
		JSON.stringify([kind, provenance.asked_at, provenance.session_id]),
	);
	return [...byAnswer.values()]
		.map((group) => group as unknown as Group)
		.sort(
			(a, b) =>
				answeredAt(b) - answeredAt(a) || b[0].recordedAt - a[0].recordedAt,
		);
};

/** What decisionOf needs to show a part: the worktree's top folder, the feature and the
    cleaner of its texts. */
type View = {
	readonly root: AbsPath;
	readonly feature: FeatureView;
	readonly clean: Cleaner;
};

/** `about` as it is printed. A file that status lists itself is shown as it is there. */
const shownAbout = (about: About, { feature, clean }: View): About => {
	const { file, why, unproven } = about;
	const listed: (RepoPath | undefined)[] = [
		feature.intent?.file,
		...feature.slices.map((slice) => slice.file),
	];
	return {
		...about,
		file: listed.includes(file)
			? file
			: clean.path(file, feature.path.length + 1),
		why: why === null ? null : clean.text(why),
		unproven: unproven.map(clean.text),
	};
};

/** The answer kept as `kept`: the hook joins several picks with `, ` and writes `other`
    for typed words, alone or as one of them. */
const answerOf = (kept: string, { clean }: View): Omit<Answer, "asked"> => {
	const all = kept.split(", ");
	const picks = all.filter((pick) => pick !== "other");
	return {
		picked: picks.length === 0 ? null : clean.text(picks.join(", ")),
		typed: picks.length < all.length,
	};
};

const answersOf = ([{ provenance }]: Group, view: View): Answer[] =>
	provenance.questions.flatMap(({ header, answer }) => {
		if (answer === null) return [];
		const asked = header === null ? null : view.clean.text(header);
		return [{ asked, ...answerOf(answer, view) }];
	});

const decisionOf = (group: Group, view: View): Decision => {
	// The last record of a file says where it stands.
	const byFile = new Map(group.map(({ about }) => [about.file, about]));
	const recorded = group.map(({ kind, path }) => {
		const shown = shownPath(view.root, path);
		return kind === "decision" ? view.clean.logFile(shown) : shown;
	});
	return {
		kind: group[0].kind,
		at: new Date(answeredAt(group)).toISOString(),
		about: [...byFile.values()].map((about) => shownAbout(about, view)),
		notes: group.flatMap(({ note }) =>
			note === null ? [] : [view.clean.text(note)],
		),
		answers: answersOf(group, view),
		recorded,
	};
};

// ---- the report ----

/** The developer's decisions about the current feature of `read` and the diagnostics of
    what could not be read; no report when there is neither. */
export const readDecisions = (
	read: StatusRead,
): {
	readonly report: DecisionsReport | null;
	readonly diagnostics: readonly string[];
} => {
	const feature = read.picked.current;
	if (feature === null) return { report: null, diagnostics: [] };
	const { root } = read.repo;
	const clean = makeCleaner();
	const found = [
		readLogged(read, feature, clean),
		readGiven(feature, read.home),
	];
	const parts = found.flatMap((f) => f.parts);
	const problems = found.flatMap((f) => f.problems);
	if (parts.length + problems.length === 0)
		return { report: null, diagnostics: [] };
	const groups = groupsOf(parts);
	const folders = new Set(
		parts.map(({ folder }) => `${shownPath(root, folder)}/`),
	);
	return {
		report: {
			total: groups.length,
			unreadable: problems.length,
			folders: [...folders],
			shown: groups
				.slice(0, MAX_SHOWN)
				.map((group) => decisionOf(group, { root, feature, clean })),
		},
		diagnostics:
			clean.problem === null ? problems : [...problems, clean.problem],
	};
};
