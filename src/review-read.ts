// review-read.ts: what the review record (skills/_shared/review-record.mjs) says of one
// slice's candidate, for `odin next` in the normal lane.
//
// A review counts for one commit, base, contract hash and packet. It is clean when its
// role's newest report names that candidate in candidate mode, proves that it read the
// whole packet, completed its inspection, and no report of the role on that commit had a
// blocker or a check left to run: a second run that finds none does not undo the first. A
// fix packet stands for its full packet, for artifact-code-reviewer alone.
//
// Clean reviews of another commit on the same base still count when what changed since is
// only tests, documents and `.odin/`: those files are named, since nobody read them. When
// unsure, a file is production code. Only the newest commit with reviews is asked, and
// only when no report on the candidate itself is bad.
//
// Anything else is `open`, with what is known. A line that cannot be read may be a blocker
// of this candidate unless it is older than its packet, so it keeps the slice open.
//
// Importable: reviewState, ReviewState, Reads, Ask.

import type {
	Doubt,
	FixPacketLine,
	PacketLine,
	ReviewLine,
	readReviewRecord,
} from "../skills/_shared/review-record.mjs";
import { REVIEW_ROLES } from "../skills/_shared/review-report.mjs";
import {
	extOf,
	isFixtureOrMock,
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
	| {
			readonly kind: "open";
			readonly known: readonly string[];
			/** The reviewed candidates of the slice that had a blocker, oldest first. */
			readonly blocked: readonly Rev[];
	  };

type Clean = Extract<ReviewState, { readonly kind: "clean" }>;

const CODE_REVIEWER = "artifact-code-reviewer";

const short = (sha: Rev): string => sha.slice(0, 7);
const counted = (n: number, what: string): string =>
	`${n} ${what}${n === 1 ? "" : "s"}`;

// ---- which files a review need not read again -----------------------------------

const IN_SRC = /(^|\/)src\//;
const TEST_FOLDER = /(^|\/)(tests?|e2e|__tests__)\//;
const isTestFile = (path: RepoPath): boolean =>
	(isTest(path) && isSource(path)) ||
	(!IN_SRC.test(path) && (TEST_FOLDER.test(path) || isFixtureOrMock(path)));

/** Folders whose Markdown is what a tool runs, not what a person reads. */
const PROMPT_FOLDER = /(^|\/)(skills|agents|commands|prompts|hooks)\//;
const isDocument = (path: RepoPath): boolean =>
	/(^|\/)(AGENTS|CLAUDE)\.md$/.test(path) ||
	(["md", "rst", "adoc"].includes(extOf(path)) && !PROMPT_FOLDER.test(path));

const isProduction = (path: RepoPath): boolean =>
	!(isToolHome(path) || isTestFile(path) || isDocument(path));

// ---- one role at one commit -----------------------------------------------------

type RoleState = {
	readonly role: string;
	/** What keeps it from being clean; null when it is. */
	readonly why: string | null;
	readonly isMissing: boolean;
	readonly concerns: number;
	readonly suggestions: number;
};

const NO_FULL_READ = "nothing shows it read the whole packet";

/** What is wrong with a report on a packet of `commit`, or null. */
const problemOf = (review: ReviewLine, commit: Rev): string | null => {
	const { mode, candidate, read, inspection } = review;
	if (inspection === "unreadable") return "its report cannot be read";
	if (inspection !== "completed") return `its inspection is ${inspection}`;
	if (mode !== "candidate") return "it does not say it reviewed a candidate";
	if (candidate === null) return "it names no candidate";
	if (!commit.startsWith(candidate)) return "it names another candidate";
	return read === "full" ? null : NO_FULL_READ;
};

const most = (
	reviews: readonly ReviewLine[],
	field: "blockers" | "needs_run",
) => Math.max(0, ...reviews.map((review) => review[field]));

const whyNot = (
	reviews: readonly ReviewLine[],
	newest: ReviewLine,
	commit: Rev,
): string | null => {
	const blockers = most(reviews, "blockers");
	if (blockers > 0) return `${counted(blockers, "blocker")} reported`;
	const problem = problemOf(newest, commit);
	if (problem !== null) return problem;
	const runs = most(reviews, "needs_run");
	return runs > 0 ? `${counted(runs, "needs-run check")} to settle` : null;
};

/** The record's lines, sorted by kind, and how they join. */
class Reviews {
	readonly packets: readonly PacketLine[];
	readonly fixes: readonly FixPacketLine[];
	readonly reviews: readonly ReviewLine[];

	constructor({ records }: Reads["record"], { name }: Ask) {
		const { feature, slice, hash, isShared } = name;
		this.packets = records.filter(
			(r): r is PacketLine =>
				r.kind === "packet" &&
				r.feature === feature &&
				r.slice === slice &&
				(!isShared || r.contract === hash),
		);
		this.fixes = records.filter(
			(r): r is FixPacketLine => r.kind === "fix-packet",
		);
		this.reviews = records.filter((r): r is ReviewLine => r.kind === "review");
	}

	/** The full packets of the slice that a fix packet stands for. */
	fullOf(sha: string | null): readonly PacketLine[] {
		return this.fixes
			.filter((fix) => fix.packet_sha256 === sha)
			.flatMap((fix) =>
				this.packets.filter(
					(p) =>
						p.packet_sha256 === fix.full_packet_sha256 &&
						p.commit === fix.commit,
				),
			);
	}

	/** The packets of the slice that `review` counts for. */
	packetsOf({ role, packet_sha256: sha }: ReviewLine): readonly PacketLine[] {
		const own = this.packets.filter((p) => p.packet_sha256 === sha);
		return role === CODE_REVIEWER ? [...own, ...this.fullOf(sha)] : own;
	}

	/** The reports on any of `packets`. */
	on(packets: readonly PacketLine[]): readonly ReviewLine[] {
		return this.reviews.filter((review) =>
			this.packetsOf(review).some((p) => packets.includes(p)),
		);
	}

	/** Why a role with no report on `packets` has none, as far as the record shows. */
	missing(role: string, packets: readonly PacketLine[]): string {
		const from = packets[0]?.at ?? "";
		const later = this.reviews.filter((r) => r.role === role && r.at >= from);
		if (packets.length === 0) return "";
		if (later.some((r) => this.fullOf(r.packet_sha256).length > 0))
			return " (it read a fix packet)";
		return later.some((r) => r.read === "unknown-packet" && r.mode !== "intent")
			? " (a report of it names no packet odin knows)"
			: "";
	}

	/** Each role's state on the packets of `commit`. */
	at(commit: Rev, packets: readonly PacketLine[]): readonly RoleState[] {
		const all = this.on(packets);
		return REVIEW_ROLES.map((role) => {
			const own = all.filter((review) => review.role === role);
			const newest = own.at(-1);
			if (newest === undefined)
				return {
					role,
					why: `${role} is not on record at ${short(commit)}${this.missing(role, packets)}`,
					isMissing: true,
					concerns: 0,
					suggestions: 0,
				};
			const why = whyNot(own, newest, commit);
			return {
				role,
				why: why === null ? null : `${role}: ${why} at ${short(commit)}`,
				isMissing: false,
				concerns: newest.concerns,
				suggestions: newest.suggestions,
			};
		});
	}

	/** The commits of the slice's packets with a blocker on record, oldest first. */
	blocked(): readonly Rev[] {
		const commits = this.reviews
			.filter((review) => review.blockers > 0)
			.flatMap((review) => this.packetsOf(review).map((p) => p.commit));
		return [...new Set(commits)];
	}
}

// ---- the slice ------------------------------------------------------------------

/** What the record says of a commit: whether it has a packet, every role's state on its
    packets, and what keeps it from being clean. */
type Reviewed = {
	readonly commit: Rev;
	readonly isPacked: boolean;
	readonly roles: readonly RoleState[];
	readonly problems: readonly string[];
	/** True when a problem is more than a role that is missing. */
	readonly isBad: boolean;
};

/** The unreadable lines that may be a report on one of `packets`. */
const doubtsOn = (
	doubts: readonly Doubt[],
	packets: readonly PacketLine[],
): string[] => {
	const first = Math.min(...packets.map((p) => Date.parse(p.at)));
	return packets.length === 0
		? []
		: doubts.filter((d) => d.until > first).map((d) => d.why);
};

const cleanOf = (
	{ commit, roles }: Reviewed,
	unread: readonly RepoPath[],
): Clean => {
	const sum = (field: "concerns" | "suggestions") =>
		roles.reduce((total, role) => total + role[field], 0);
	return {
		kind: "clean",
		at: commit,
		concerns: sum("concerns"),
		suggestions: sum("suggestions"),
		unread,
	};
};

/** What stands between the older reviews and the candidate, or the files nobody read. */
const carried = (
	{ changed }: Reads,
	older: Reviewed,
	{ candidate }: Ask,
): { readonly why: string } | { readonly unread: readonly RepoPath[] } => {
	const from = short(older.commit);
	const files = changed(older.commit, candidate);
	if (files === null)
		return {
			why: `it was reviewed at ${from}, which is no longer in git to compare with`,
		};
	const production = files.filter(isProduction);
	return production.length === 0
		? { unread: files }
		: {
				why: `it was reviewed at ${from}, production files changed since: ${production.join(", ")}`,
			};
};

type Outcome = Clean | { readonly known: readonly string[] };

/** The reviews of the newest other commit that has a report, when what changed since
    leaves them standing; else that and what is missing on the candidate itself. */
const orOlder = (
	reads: Reads,
	ask: Ask,
	own: Reviewed,
	older: Reviewed | undefined,
): Outcome => {
	if (own.isBad || older === undefined) return { known: own.problems };
	const since = carried(reads, older, ask);
	const isWhole = older.problems.length === 0;
	if ("unread" in since && isWhole) return cleanOf(older, since.unread);
	return {
		known: [
			...(own.isPacked ? own.problems : []),
			...("why" in since ? [since.why] : []),
			...older.problems,
		],
	};
};

/** What the reviews on `packets`, those of the contract as it reads now, come to. */
const outcomeOf = (
	reads: Reads,
	ask: Ask,
	all: Reviews,
	packets: readonly PacketLine[],
): Outcome => {
	const { base, candidate } = ask;
	const onBase = packets.filter((p) => p.base === base);
	if (onBase.length === 0)
		return {
			known: [`its packet was built on another base than ${short(base)}`],
		};
	const reviewed = (commit: Rev): Reviewed => {
		const at = packets.filter((p) => p.commit === commit);
		const own = at.filter((p) => p.base === base);
		const roles = all.at(commit, own);
		const bad = [
			...roles.flatMap(({ why, isMissing }) =>
				why === null || isMissing ? [] : [why],
			),
			// A blocker stays with its commit, whatever base the packet was built on.
			...all
				.on(at.filter((p) => p.base !== base))
				.filter(({ blockers }) => blockers > 0)
				.map(
					({ role }) =>
						`${role}: a blocker reported at ${short(commit)}, on another base`,
				),
			...doubtsOn(reads.record.doubts, own),
		];
		const missing = roles.flatMap(({ why, isMissing }) =>
			why !== null && isMissing ? [why] : [],
		);
		return {
			commit,
			isPacked: own.length > 0,
			roles,
			problems: [...bad, ...missing],
			isBad: bad.length > 0,
		};
	};
	const own = reviewed(candidate);
	if (own.problems.length === 0) return cleanOf(own, []);
	const last = onBase.findLast(
		(p) => p.commit !== candidate && all.on([p]).length > 0,
	);
	return orOlder(reads, ask, own, last && reviewed(last.commit));
};

/** What the review record says of the slice of `ask` (see the header). */
export const reviewState = (reads: Reads, ask: Ask): ReviewState => {
	const all = new Reviews(reads.record, ask);
	if (all.packets.length === 0) return { kind: "none" };
	const current = all.packets.filter((p) => p.contract === ask.name.hash);
	const outcome =
		current.length === 0
			? { known: ["its contract changed after its packet was built"] }
			: outcomeOf(reads, ask, all, current);
	return "kind" in outcome
		? outcome
		: { kind: "open", known: outcome.known, blocked: all.blocked() };
};
