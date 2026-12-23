// status-decisions.ts: the developer's recorded decisions about the current feature, for
// the card of plain `odin status`. It only shows what other commands already keep:
//   decision    `odin decide --owner human` on a file of the feature (decision-log.ts, read
//               in the home it writes to). Its `choice` is the text the session noted;
//   approval    the sidecar of an approved copy of its intent or a slice;
//   acceptance  the record that a slice was accepted.
// The last two count only with a human answer behind them (`provenance`), and those that
// one answer gave are one decision. `at` is when the developer answered, or for a logged
// decision without that, when it was logged.
//
// Of the answer itself only the header of its question and the picked option label were
// ever kept: the hook hashes the question and writes `other` for typed words
// (hooks/record-cycle-event.mjs), and so does this say that they were not kept. The answer
// is the latest one when the record was made, which may have been to another question.
//
// At most MAX_SHOWN are given, newest first, with the total. A text that a secret rule hits
// is redacted. A record that cannot be read is counted and told in a diagnostic. With
// nothing recorded and nothing unreadable there is no report, so status is as it was, and
// without a log folder git is not asked where the log is.

import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isProvenance, type Provenance } from "../skills/_shared/approval.mjs";
import { evidenceDirs } from "../skills/_shared/approval-copies.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { lineRuleIds } from "../skills/_shared/secret-rules.mjs";
import {
	type DecisionEntry,
	decisionsFor,
	LOG_DIR,
	short,
} from "./decision-log.ts";
import { shownPath } from "./packet-input.ts";
import type { AbsPath, RepoPath } from "./packet-types.ts";
import type { FeatureView } from "./status-artifacts.ts";
import { logHomeOf } from "./status-brief.ts";
import type { StatusRead } from "./status-read.ts";

const MAX_SHOWN = 5;
/** The files a line names before it counts the rest. */
const MAX_NAMED = 3;

export const DECISION_KINDS = ["decision", "approval", "acceptance"] as const;
type Kind = (typeof DECISION_KINDS)[number];

type Answer = {
	/** The header of the question, or null when it had none. */
	readonly asked: string | null;
	/** The picked option label; null when the developer typed an answer instead. */
	readonly picked: string | null;
};

type Decision = {
	readonly kind: Kind;
	readonly at: string;
	/** The files it is about, repository-relative. */
	readonly about: readonly RepoPath[];
	/** What the session noted as decided; null for an approval or an acceptance. */
	readonly choice: string | null;
	readonly answers: readonly Answer[];
	/** The files that hold it: from the worktree's top folder, else absolute. */
	readonly recorded: readonly string[];
};

export type DecisionsReport = {
	readonly total: number;
	readonly unreadable: number;
	/** The newest first, at most MAX_SHOWN. */
	readonly shown: readonly Decision[];
};

type Found = {
	readonly decisions: readonly Decision[];
	/** Why each record that cannot be read was skipped. */
	readonly problems: readonly string[];
};

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

const isThere = (path: AbsPath): boolean =>
	lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/** `text` on one short line, or the rule that found a secret in it. */
const shownText = (text: string): string => {
	const [rule] = text.split(/\r?\n/).flatMap((line) => lineRuleIds(line));
	return rule === undefined ? short(text) : `[redacted: ${rule}]`;
};

const answersOf = (provenance: Provenance | null): Answer[] =>
	(provenance?.questions ?? []).flatMap(({ header, answer }) =>
		answer === null
			? []
			: [
					{
						asked: header === null ? null : shownText(header),
						picked: answer === "other" ? null : shownText(answer),
					},
				],
	);

// ---- the decision log ----

/** Whether a log folder is where the worktree or its main checkout would have it. */
const hasLog = ({ repo }: StatusRead): boolean =>
	[repo.root, dirname(repo.commonDir)].some((top) =>
		isThere(join(top, LOG_DIR)),
	);

const loggedDecision = (entry: DecisionEntry, root: AbsPath): Decision => ({
	kind: "decision",
	at: entry.provenance?.asked_at ?? entry.decided,
	about: [entry.target],
	choice: shownText(entry.choice),
	answers: answersOf(entry.provenance),
	recorded: [shownPath(root, entry.abs)],
});

/** The developer's logged decisions on a file of `feature`. */
const readLogged = (read: StatusRead, feature: FeatureView): Found => {
	if (!hasLog(read)) return { decisions: [], problems: [] };
	const located = logHomeOf(read);
	if ("unreadable" in located)
		return {
			decisions: [],
			problems: [`decisions: ${LOG_DIR} skipped: ${located.unreadable}`],
		};
	const log = decisionsFor(located.home);
	const own = log.entries.filter(
		({ owner, target }) =>
			owner === "human" && target.startsWith(`${feature.path}/`),
	);
	const isSound = ({ provenance }: DecisionEntry) =>
		provenance === null || isProvenance(provenance);
	return {
		decisions: own
			.filter(isSound)
			.map((entry) => loggedDecision(entry, read.repo.root)),
		problems: [
			...log.diagnostics,
			...own
				.filter((entry) => !isSound(entry))
				.map(({ file }) => malformed(file)),
		],
	};
};

// ---- approvals and acceptances ----

const RECORD_FILE = /^(approved|accepted)-.*\.json$/;

const malformed = (file: string): string =>
	`decisions: ${file} skipped: its human answer is malformed`;

type Given = {
	readonly kind: Kind;
	readonly about: RepoPath;
	readonly provenance: Provenance;
	readonly recorded: string;
};

type Read = { readonly given: Given } | { readonly problem: string } | null;

/** The human answer the record `file` holds, null when it claims none, or why it cannot
    be read. `kept` is the file as it is shown. */
const readRecord = (
	file: AbsPath,
	{ kind, about, recorded }: Omit<Given, "provenance">,
): Read => {
	const skipped = (why: string) => ({
		problem: `decisions: ${recorded} skipped: ${why}`,
	});
	let record: unknown;
	try {
		record = JSON.parse(readFileSync(file, "utf-8"));
	} catch (error) {
		return skipped(
			error instanceof SyntaxError ? "not JSON" : messageOf(error),
		);
	}
	if (typeof record !== "object" || record === null)
		return skipped("not an object");
	const provenance = "provenance" in record ? record.provenance : null;
	if (provenance === null) return null;
	return isProvenance(provenance)
		? { given: { kind, about, provenance, recorded } }
		: { problem: malformed(recorded) };
};

/** The records about the file `about` of the feature in the evidence folder `dir`. */
const recordsIn = (dir: AbsPath, about: RepoPath, root: AbsPath): Read[] => {
	if (!isThere(dir)) return [];
	try {
		return readdirSync(dir)
			.filter((name) => RECORD_FILE.test(name))
			.map((name) => {
				const file = join(dir, name);
				const kind = name.startsWith("approved-") ? "approval" : "acceptance";
				const recorded = shownPath(root, realPosix(file));
				return readRecord(file, { kind, about, recorded });
			});
	} catch (error) {
		const shown = shownPath(root, realPosix(dir));
		return [{ problem: `decisions: ${shown} skipped: ${messageOf(error)}` }];
	}
};

/** The approvals or acceptances that one answer gave, as one decision. */
const givenDecision = (all: readonly Given[]): Decision[] => {
	const [first] = all;
	if (first === undefined) return [];
	return [
		{
			kind: first.kind,
			at: first.provenance.asked_at,
			about: [...new Set(all.map(({ about }) => about))],
			choice: null,
			answers: answersOf(first.provenance),
			recorded: all.map(({ recorded }) => recorded),
		},
	];
};

/** The approvals and acceptances of the intent and the slices of `feature`. */
const readGiven = (read: StatusRead, feature: FeatureView): Found => {
	const files = [feature.intent, ...feature.slices].flatMap((view) =>
		view === null ? [] : [view.file],
	);
	const records = files.flatMap((file) =>
		evidenceDirs(join(read.home, file)).flatMap((dir) =>
			recordsIn(dir, file, read.repo.root),
		),
	);
	const given = records.flatMap((r) => (r && "given" in r ? [r.given] : []));
	const byAnswer = Map.groupBy(given, ({ kind, provenance }) =>
		JSON.stringify([kind, provenance.asked_at, provenance.session_id]),
	);
	return {
		decisions: [...byAnswer.values()].flatMap(givenDecision),
		problems: records.flatMap((r) => (r && "problem" in r ? [r.problem] : [])),
	};
};

// ---- the report ----

const newestFirst = (a: Decision, b: Decision): number =>
	Date.parse(b.at) - Date.parse(a.at) ||
	(b.recorded[0] ?? "").localeCompare(a.recorded[0] ?? "");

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
	const found = [readLogged(read, feature), readGiven(read, feature)];
	const all = found.flatMap(({ decisions }) => decisions).sort(newestFirst);
	const problems = found.flatMap((f) => f.problems);
	if (all.length + problems.length === 0)
		return { report: null, diagnostics: [] };
	return {
		report: {
			total: all.length,
			unreadable: problems.length,
			shown: all.slice(0, MAX_SHOWN),
		},
		diagnostics: problems,
	};
};

// ---- the card ----

const VERBS = {
	decision: "decided on",
	approval: "approved",
	acceptance: "accepted",
} as const satisfies Record<Kind, string>;

/** `intent`, `01-s1`: a file of the feature by its name. */
const nameOf = (file: RepoPath): string =>
	(file.split("/").at(-1) ?? file).replace(/\.md$/, "");

const namesOf = (files: readonly RepoPath[]): string => {
	const more = files.length - MAX_NAMED;
	const names = files.slice(0, MAX_NAMED).map(nameOf).join(", ");
	return more > 0 ? `${names} and ${more} more` : names;
};

const answerText = ({ asked, picked }: Answer): string => {
	const what =
		picked === null ? "typed an answer, words not kept" : `"${picked}"`;
	return asked === null ? what : `${asked}: ${what}`;
};

/** Where a decision is: its log file, or the evidence folder of its first record, whose
    file is named by a long hash. */
const placeOf = ({ kind, recorded }: Decision): string => {
	const [first = ""] = recorded;
	if (kind === "decision") return first;
	const more = recorded.length > 1 ? ` and ${recorded.length - 1} more` : "";
	return `${dirname(first)}/${more}`;
};

const decisionLine = (decision: Decision): string => {
	const { kind, at, about, choice, answers } = decision;
	const noted = choice === null ? "" : `, noted as "${choice}"`;
	const answered =
		answers.length > 0 ? ` (${answers.map(answerText).join("; ")})` : "";
	return `  - ${at} ${VERBS[kind]} ${namesOf(about)}${noted}${answered}, in ${placeOf(decision)}`;
};

const headLine = (
	{ total, unreadable, shown }: DecisionsReport,
	slug: string,
): string => {
	const older = total - shown.length;
	const count = total === 0 ? "none readable" : `${total} recorded`;
	const rest =
		older > 0
			? `, the newest ${shown.length} shown; ${older} older in ${LOG_DIR}/ and .odin/evidence/features/${slug}/`
			: "";
	const skipped =
		unreadable > 0 ? `; ${unreadable} unreadable (see diagnostics)` : "";
	return `developer decisions: ${count}${rest}${skipped}`;
};

/** The card's lines for `report` about the feature `slug`; none without a report. */
export const decisionLines = (
	report: DecisionsReport | null,
	slug: string,
): string[] =>
	report === null
		? []
		: [headLine(report, slug), ...report.shown.map(decisionLine)];
