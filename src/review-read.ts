// review-read.ts: what the review record (skills/_shared/review-record.mjs) says of one
// slice's candidate, for `odin next` in the normal lane.
//
// A commit is clean when, for every role, the newest report that counts for it is clean: on
// a packet of this commit, base and contract, in candidate mode, read whole, its inspection
// complete, no check left to run, and its text no contradiction of its result line. A
// report that names no known packet counts by the commit it names, and is never clean.
// A blocker that a result line counts stays with its commit, whatever packet, base or
// contract it was reported on, until there is a new commit. One at another commit of the
// slice, with a packet line or not, counts until a newer report of every role on a commit
// that is not before it. A blocker stated in a report that does not count it holds until a
// later complete report of the same role; one told only in prose is not seen.
//
// A fix packet stands for the full one for artifact-code-reviewer alone, and only when that
// role's report on a full packet of the commit before the fix was complete.
//
// Clean reviews of the newest other commit still count when what changed since is only
// tests, documents and `.odin/` (isUnread): those files are named, since nobody read them.
//
// Anything else is `open`, with what is known. A line that cannot be read, or a blocker in a
// report that names no commit git knows, may be of this candidate, so it keeps the slice
// open until there is a newer packet and a newer report of every role.
//
// Importable: reviewState, ReviewState, Reads, Ask.

import { basename } from "node:path";
import type {
	FixPacketLine,
	PacketLine,
	ReviewLine,
	readReviewRecord,
} from "../skills/_shared/review-record.mjs";
import { REVIEW_ROLES } from "../skills/_shared/review-report.mjs";
import {
	isSource,
	isTest,
	isToolHome,
} from "../skills/_shared/source-vocab.mjs";
import type { RepoPath, Rev } from "./packet-types.ts";
import type { ContractName } from "./proof-read.ts";

export type Reads = {
	readonly record: ReturnType<typeof readReviewRecord>;
	/** The files that differ between two commits, or null when git cannot tell. */
	readonly changed: (from: Rev, to: Rev) => readonly RepoPath[] | null;
	/** Whether git knows a commit by this hash. */
	readonly isCommit: (sha: Rev) => boolean;
	readonly isAncestor: (commit: Rev, tip: Rev) => boolean;
	/** Whether a commit git knows is one of base..candidate, or was one before an amend. */
	readonly isInHistory: (commit: Rev) => boolean;
};

/** A contract built at base..candidate. */
export type Ask = {
	readonly name: ContractName;
	readonly base: Rev;
	readonly candidate: Rev;
};

export type ReviewState =
	| { readonly kind: "none" }
	| {
			readonly kind: "clean";
			/** The commit the reviewers read. */
			readonly at: Rev;
			readonly concerns: number;
			readonly suggestions: number;
			/** What changed since then, read by nobody. */
			readonly unread: readonly RepoPath[];
	  }
	| { readonly kind: "open"; readonly known: readonly string[] };

const CODE_REVIEWER = "artifact-code-reviewer";

const short = (sha: Rev): string => sha.slice(0, 7);

const DOCUMENT =
	/(^|\/)(AGENTS|CLAUDE|README|CHANGELOG|CONTRIBUTING)\.md$|^docs?\/.*\.(md|rst|adoc)$/;

/** A file a clean review need not read again: a test by its own name, a document by its
    name or in the top `docs` folder, or odin's own. When unsure, a file is production
    code: a folder called `test`, `e2e` or `fixtures` tells nothing. */
const isUnread = (path: RepoPath): boolean => {
	const name = basename(path);
	return (
		isToolHome(path) || DOCUMENT.test(path) || (isSource(name) && isTest(name))
	);
};

const unreadLine = ({ result, doubt }: ReviewLine): string => {
	if (result !== "no-result-line")
		return `its text contradicts its result line (${doubt})`;
	return `its report has no result line${doubt ? ` (${doubt})` : ""}`;
};

/** What keeps the report `review` on `commit` from being complete, or null. */
const gapIn = (review: ReviewLine, commit: Rev): string | null => {
	const { result, inspection, mode, candidate, read } = review;
	if (result !== "read") return unreadLine(review);
	if (inspection !== "complete") return `its inspection is ${inspection}`;
	if (mode !== "candidate") return "it does not say it reviewed a candidate";
	if (candidate !== commit) return "it names another candidate";
	if (read === "unknown-packet") return "it names no packet odin knows";
	return read === "full" ? null : "nothing shows it read the whole packet";
};

const counted = (n: number, what: string): string =>
	`${n} ${what}${n === 1 ? "" : "s"}`;

const checksIn = ({ needs_run: n }: ReviewLine): string | null =>
	n === 0 ? null : `${counted(n, "needs-run check")} to settle`;

/** The blockers counted in the reports `all` of a role at one commit, the most one report
    has, or null with none. */
const blockersIn = (all: readonly ReviewLine[]): string | null => {
	const most = Math.max(0, ...all.map(({ blockers }) => blockers));
	return most === 0 ? null : `${counted(most, "blocker")} reported`;
};

/** What the record says of a commit. */
type Reviewed = {
	readonly commit: Rev;
	/** The newest report of each role that has one that counts. */
	readonly reports: readonly ReviewLine[];
	/** The roles with none. */
	readonly missing: readonly string[];
	/** Everything else that keeps it from being clean. */
	readonly bad: readonly string[];
};

/** A reader of the record's reports, for the packets `packets` of the slice of `ask`. */
const reviewsOf = (
	{ record: { records, doubts }, isCommit, isAncestor, isInHistory }: Reads,
	packets: readonly PacketLine[],
) => {
	const reviews = records.filter((r): r is ReviewLine => r.kind === "review");
	const fixes = records.filter(
		(r): r is FixPacketLine => r.kind === "fix-packet",
	);
	const commits = new Map(
		records.flatMap((r) =>
			r.kind === "review" ? [] : [[r.packet_sha256, r.commit] as const],
		),
	);
	/** Every report at `commit`, by the packet it names or else by its own word. */
	const at = (commit: Rev, role: string): ReviewLine[] =>
		reviews.filter(
			(r) =>
				r.role === role &&
				(r.candidate === commit ||
					commits.get(r.packet_sha256 ?? "") === commit),
		);
	const isOnFull = (review: ReviewLine, commit: Rev): boolean =>
		packets.some(
			(p) => p.commit === commit && p.packet_sha256 === review.packet_sha256,
		);
	/** The fix packet of `commit` that the code reviewer's `review` is on. */
	const fixOf = (review: ReviewLine, commit: Rev): FixPacketLine | undefined =>
		fixes.find(
			(fix) =>
				review.role === CODE_REVIEWER &&
				fix.packet_sha256 === review.packet_sha256 &&
				fix.commit === commit &&
				packets.some((p) => p.packet_sha256 === fix.full_packet_sha256),
		);
	/** What keeps a report on a fix packet from standing for a full one, or null. */
	const baseGapIn = (review: ReviewLine, commit: Rev): string | null => {
		const prior = fixOf(review, commit)?.prior_commit;
		if (prior === undefined) return null;
		return at(prior, CODE_REVIEWER).some(
			(r) => isOnFull(r, prior) && gapIn(r, prior) === null,
		)
			? null
			: `it read a fix packet, and there is no complete report of it on the full packet of ${short(prior)}`;
	};
	const counts = (review: ReviewLine, commit: Rev): boolean =>
		review.read === "unknown-packet" ||
		isOnFull(review, commit) ||
		fixOf(review, commit) !== undefined;
	/** What may be a blocker of any commit: the lines that cannot be read, and the blockers
	    in reports that name no packet and no commit. */
	const homeless = [
		...doubts,
		...reviews
			.filter(
				(r) =>
					(r.blockers > 0 ||
						(r.result === "no-result-line" && r.doubt === "blocker")) &&
					r.mode !== "intent" &&
					!commits.has(r.packet_sha256 ?? "") &&
					!(r.candidate && isCommit(r.candidate)),
			)
			.map(({ role, at }) => ({
				why: `a blocker of ${role} names no commit odin knows`,
				until: Date.parse(at),
			})),
	];
	/** Those that may be of `commit`: not older than both its newest packet and `reports`. */
	const unread = (commit: Rev, reports: readonly ReviewLine[]): string[] => {
		const packet = packets.findLast((p) => p.commit === commit);
		if (packet === undefined) return [];
		const since = Math.min(
			...[packet, ...reports].map(({ at }) => Date.parse(at)),
		);
		return homeless.filter(({ until }) => until > since).map(({ why }) => why);
	};
	/** Whether every packet built at `commit` is of another slice. */
	const isOfOther = (commit: Rev): boolean => {
		const built = records.filter(
			(r): r is PacketLine => r.kind === "packet" && r.commit === commit,
		);
		return (
			built.length > 0 &&
			!built.some((p) =>
				packets.some((q) => q.feature === p.feature && q.slice === p.slice),
			)
		);
	};
	/** The commits of the slice that have a blocker, and the newest report of one. */
	const blocked = new Map(
		reviews
			.filter((r) => r.blockers > 0 && r.mode !== "intent")
			.flatMap((r) =>
				[r.candidate, commits.get(r.packet_sha256 ?? "")].flatMap((commit) =>
					commit ? [[commit, r] as const] : [],
				),
			),
	);
	for (const commit of blocked.keys())
		if (isOfOther(commit) || !isCommit(commit) || !isInHistory(commit))
			blocked.delete(commit);
	/** The blockers at other commits that the reviews `reports` of `commit` do not cover. */
	const uncovered = (commit: Rev, reports: readonly ReviewLine[]): string[] => {
		const since = Math.min(...reports.map(({ at }) => Date.parse(at)));
		return [...blocked]
			.filter(
				([other, { at }]) =>
					other !== commit &&
					(Date.parse(at) > since || isAncestor(commit, other)),
			)
			.map(([other, r]) => `${r.role}: ${blockersIn([r])} at ${short(other)}`);
	};
	return (commit: Rev): Reviewed => {
		const own = REVIEW_ROLES.map((role) => {
			const all = at(commit, role);
			const newest = all.findLast((review) => counts(review, commit));
			const why =
				blockersIn(all) ??
				(newest &&
					(gapIn(newest, commit) ??
						checksIn(newest) ??
						baseGapIn(newest, commit)));
			return { role, newest, why };
		});
		const reports = own.flatMap(({ newest }) => newest ?? []);
		return {
			commit,
			reports,
			missing: own.flatMap(({ role, newest }) => (newest ? [] : [role])),
			bad: [
				...own.flatMap(({ role, why }) =>
					why ? [`${role}: ${why} at ${short(commit)}`] : [],
				),
				...uncovered(commit, reports),
				...unread(commit, reports),
			],
		};
	};
};

const problemsOf = ({ commit, bad, missing }: Reviewed): string[] => [
	...bad,
	...missing.map((role) => `${role} is not on record at ${short(commit)}`),
];

const cleanOf = (
	{ commit, reports }: Reviewed,
	unread: readonly RepoPath[],
): ReviewState => {
	const sum = (field: "concerns" | "suggestions") =>
		reports.reduce((total, report) => total + report[field], 0);
	return {
		kind: "clean",
		at: commit,
		concerns: sum("concerns"),
		suggestions: sum("suggestions"),
		unread,
	};
};

const open = (...known: readonly string[]): ReviewState => ({
	kind: "open",
	known,
});

/** The state of a candidate that has only missing reports, by the reviews of `older`. */
const carried = (
	older: Reviewed,
	files: readonly RepoPath[] | null,
	missing: readonly string[],
): ReviewState => {
	const from = short(older.commit);
	if (files === null)
		return open(
			`it was reviewed at ${from}, which is no longer in git to compare with`,
		);
	const production = files.filter((path) => !isUnread(path));
	const problems = problemsOf(older);
	if (production.length === 0 && problems.length === 0)
		return cleanOf(older, files);
	const since =
		production.length === 0
			? []
			: [
					`it was reviewed at ${from}, production files changed since: ${production.join(", ")}`,
				];
	return open(...missing, ...since, ...problems);
};

/** The packets built on the base and the contract of `ask`, or the state without any. */
const packetsOf = (
	{ records }: Reads["record"],
	{ name, base }: Ask,
): readonly PacketLine[] | ReviewState => {
	const packets = records.filter(
		(r): r is PacketLine =>
			r.kind === "packet" &&
			r.feature === name.feature &&
			r.slice === name.slice &&
			(!name.isShared || r.contract === name.hash),
	);
	if (packets.length === 0) return { kind: "none" };
	const current = packets.filter((p) => p.contract === name.hash);
	if (current.length === 0)
		return open("its contract changed after its packet was built");
	const onBase = current.filter((p) => p.base === base);
	return onBase.length > 0
		? onBase
		: open(`its packet was built on another base than ${short(base)}`);
};

/** What the review record says of the slice of `ask` (see the header). */
export const reviewState = (reads: Reads, ask: Ask): ReviewState => {
	const { candidate } = ask;
	const packets = packetsOf(reads.record, ask);
	if ("kind" in packets) return packets;
	const reviewedAt = reviewsOf(reads, packets);
	const own = reviewedAt(candidate);
	const problems = problemsOf(own);
	if (problems.length === 0) return cleanOf(own, []);
	const older = packets
		.filter((p) => p.commit !== candidate)
		.map((p) => reviewedAt(p.commit))
		.findLast(({ reports, bad }) => reports.length + bad.length > 0);
	if (own.bad.length > 0 || older === undefined) return open(...problems);
	const isPacked = packets.some((p) => p.commit === candidate);
	const files = reads.changed(older.commit, candidate);
	return carried(older, files, isPacked ? problems : []);
};
