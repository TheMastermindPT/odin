// status-decisions-given.ts: the approvals and acceptances with a human answer behind them,
// for status-decisions.ts, read from the evidence folders of a feature's intent and slices:
// the sidecar of each approved copy and each acceptance record.
//
// Whether one still holds is not judged here: it is the state that status worked out for
// the file (status-artifacts.ts, acceptance-state.ts), given to the one record that state
// is about, the governing copy (inspectApproval) or the latest acceptance (acceptancesOf).
// Any other record of the file was replaced. A record with no answered question is no
// decision of the developer and is left out; one that cannot be read or is malformed is a
// problem, also when it claims no human answer.

import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
	type AcceptanceRecord,
	acceptanceProblem,
	acceptancesOf,
} from "../skills/_shared/acceptance.mjs";
import { isProvenance, type Provenance } from "../skills/_shared/approval.mjs";
import { evidenceDirs } from "../skills/_shared/approval-copies.mjs";
import {
	inspectApproval,
	sidecarTime,
} from "../skills/_shared/approval-match.mjs";
import { once } from "./acceptance-history.ts";
import type { AbsPath, RepoPath } from "./packet-types.ts";
import {
	approvalState,
	type FeatureView,
	type FileView,
	type SliceView,
} from "./status-artifacts.ts";

export const DECISION_KINDS = ["decision", "approval", "acceptance"] as const;
export type Kind = (typeof DECISION_KINDS)[number];

/** `changed`: the file, since its approval; `gone`: the approved copy; `replaced`: a newer
    record of the file governs; `unknown`: status cannot tell either. */
export const STANDINGS = [
	"holds",
	"changed",
	"void",
	"gone",
	"replaced",
	"unknown",
] as const;
export type Standing = (typeof STANDINGS)[number];

/** A file a decision is about, and whether the decision still holds for it. */
export type About = {
	/** Repository-relative. */
	readonly file: RepoPath;
	/** Null for a logged decision: nothing says whether one still holds. */
	readonly state: Standing | null;
	/** Why it is void, as status says it; else null. */
	readonly why: string | null;
	/** The proofs it was accepted without. */
	readonly unproven: readonly string[];
};

/** One record with the human answer behind it. */
export type Part = {
	readonly kind: Kind;
	readonly provenance: Provenance;
	/** When it was recorded (ms). */
	readonly recordedAt: number;
	readonly about: About;
	/** What the session noted as decided; null for an approval or an acceptance. */
	readonly note: string | null;
	readonly path: AbsPath;
	/** The folder the head line names for it. */
	readonly folder: AbsPath;
};

export type Found = {
	readonly parts: readonly Part[];
	/** Why each record that cannot be read was skipped. */
	readonly problems: readonly string[];
};

/** The code of a file error, never its message, which holds the whole path. */
const codeOf = (error: unknown): string =>
	(error as NodeJS.ErrnoException).code ?? "unreadable";

/** An evidence path as every checkout names it, from its `.odin/`. */
const fromHome = (path: AbsPath): string =>
	path.slice(path.lastIndexOf("/.odin/evidence/") + 1);

export const isThere = (path: AbsPath): boolean =>
	lstatSync(path, { throwIfNoEntry: false }) !== undefined;

export const skipped = (shown: string, why: string): string =>
	`decisions: ${shown} skipped: ${why}`;

export const MALFORMED_ANSWER = "its human answer is malformed";

/** True when the developer answered one of the questions. */
export const isAnswered = ({ questions }: Provenance): boolean =>
	questions.some(({ answer }) => answer !== null);

// ---- whether a record still holds ----

type Judged = Pick<About, "state" | "why">;

const as = (state: Standing, why: string | null = null): Judged => ({
	state,
	why,
});

/** `make`'s value, or undefined when it throws: status told that already. */
const orNone = <T>(make: () => T): T | undefined => {
	try {
		return make();
	} catch {
		return undefined;
	}
};

type Stored = {
	readonly path: AbsPath;
	readonly recordedAt: number;
	readonly record: { readonly [field: string]: unknown };
};

/** Judges the approval records of the file `view` at `abs`. */
const approvalJudge = (view: FileView, abs: AbsPath) => {
	const governing = once(() =>
		orNone(() => {
			const seen = inspectApproval(abs);
			return "copy" in seen
				? { name: basename(seen.copy, ".md"), at: sidecarTime(seen.copy) }
				: undefined;
		}),
	);
	return ({ path, recordedAt }: Stored): Judged => {
		if (!existsSync(path.replace(/\.json$/, ".md"))) return as("gone");
		const state = approvalState(view.approval);
		const latest = governing();
		if (["unknown", "broken"].includes(state) || latest === undefined)
			return as("unknown");
		// By name and time, not by path: both checkouts may keep the same copy.
		if (latest.name !== basename(path, ".json") || latest.at !== recordedAt)
			return as("replaced");
		return as(state === "reopens" ? "changed" : "holds");
	};
};

/** How the latest acceptance of `slice` stands, as status says it. */
const latestStanding = ({ acceptance }: SliceView): Judged => {
	if (acceptance?.state === "accepted") return as("holds");
	return acceptance?.state === "void"
		? as("void", acceptance.reason)
		: as("unknown");
};

/** Judges the acceptance records of the slice `view` at `abs`. */
const acceptanceJudge = (view: SliceView, abs: AbsPath) => {
	const kept = once(() => orNone(() => acceptancesOf(abs).latest));
	return ({ record }: Stored): Judged => {
		const latest = kept();
		if (!latest) return as("unknown");
		const isLatest =
			latest.recorded_at === record.recorded_at &&
			latest.commit === record.commit;
		return isLatest ? latestStanding(view) : as("replaced");
	};
};

// ---- reading ----

const RECORD_FILE = /^(approved|accepted)-.*\.json$/;

/** What is wrong with the record in a file of this `kind`, or null. */
const problemOf = (kind: Kind, record: Stored["record"]): string | null => {
	const { provenance = null } = record;
	if (provenance !== null && !isProvenance(provenance)) return MALFORMED_ANSWER;
	if (kind === "acceptance") return acceptanceProblem(record);
	return Number.isNaN(Date.parse(String(record.recorded_at)))
		? "no recorded_at"
		: null;
};

/** The record in the file `path`, or why it cannot be read. */
const readStored = (path: AbsPath, kind: Kind): Stored | string => {
	let record: unknown;
	try {
		record = JSON.parse(readFileSync(path, "utf-8"));
	} catch (error) {
		return error instanceof SyntaxError ? "not JSON" : codeOf(error);
	}
	if (typeof record !== "object" || record === null) return "not an object";
	const fields = record as Stored["record"];
	return (
		problemOf(kind, fields) ?? {
			path,
			recordedAt: Date.parse(String(fields.recorded_at)),
			record: fields,
		}
	);
};

/** The records about one file of the feature, whose `.odin/` is read in `home`. */
class FileRecords {
	readonly parts: Part[] = [];
	readonly problems: string[] = [];
	readonly #view: SliceView | FileView;
	readonly #judges: {
		readonly [kind in "approval" | "acceptance"]: (stored: Stored) => Judged;
	};

	constructor(view: SliceView | FileView, home: AbsPath) {
		const abs = join(home, view.file);
		this.#view = view;
		this.#judges = {
			approval: approvalJudge(view, abs),
			acceptance: acceptanceJudge(view as SliceView, abs),
		};
		// The paths stay as they are reached: a link in one is not followed to its target.
		for (const dir of evidenceDirs(abs).filter(isThere))
			this.#readDir(dir.replaceAll("\\", "/"));
	}

	#skip(path: AbsPath, why: string): void {
		this.problems.push(skipped(fromHome(path), why));
	}

	#readDir(dir: AbsPath): void {
		let names: string[];
		try {
			names = readdirSync(dir).filter((name) => RECORD_FILE.test(name));
		} catch (error) {
			this.#skip(dir, codeOf(error));
			return;
		}
		for (const name of names) this.#read(`${dir}/${name}`);
	}

	#read(path: AbsPath): void {
		const kind = basename(path).startsWith("approved-")
			? "approval"
			: "acceptance";
		const stored = readStored(path, kind);
		if (typeof stored === "string") {
			this.#skip(path, stored);
			return;
		}
		const { provenance = null, unproven } =
			stored.record as Partial<AcceptanceRecord>;
		if (provenance === null || !isAnswered(provenance)) return;
		this.parts.push({
			kind,
			provenance,
			recordedAt: stored.recordedAt,
			about: {
				file: this.#view.file,
				...this.#judges[kind](stored),
				unproven: unproven?.proofs ?? [],
			},
			note: null,
			path,
			folder: path.replace(/(\/\.odin\/evidence\/features\/[^/]+)\/.*$/, "$1"),
		});
	}
}

/** The approvals and acceptances of the intent and the slices of `feature`. */
export const readGiven = (feature: FeatureView, home: AbsPath): Found => {
	const views = [
		...(feature.intent ? [feature.intent] : []),
		...feature.slices,
	];
	const read = views.map((view) => new FileRecords(view, home));
	return {
		parts: read.flatMap(({ parts }) => parts),
		problems: read.flatMap(({ problems }) => problems),
	};
};
