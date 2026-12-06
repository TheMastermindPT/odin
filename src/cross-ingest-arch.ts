// cross-ingest-arch.ts — the verify and sweep answers of `odin cross` (an architectural
// review's claims re-verified, or its findings swept for compounds by another model),
// checked against the input's ids and the repository at the revision. Read-only: it
// reports, and never writes the review store (.odin/artifacts/).
//
// Broken (throws): an evidence path that escapes the repository.
//
// verify, per row `rejected-by-ingest`: an id not in the input; an id two or more rows
// answer (every row for it is rejected, and the id is unanswered); a blank
// justification; Verified or Weakened without evidence; any evidence that does not hold
// at the revision (Falsified, Resolved and Unverifiable may leave evidence out; when
// given it is checked). `unanswered` lists the input ids no accepted row answers.
// Verdict: uncertain when any id is unanswered or every row was rejected; else
// acceptable.
//
// sweep, per compound `rejected-by-ingest`: a blank headline, root_cause or
// why_it_compounds; a constituent not in the input; fewer than 2 distinct constituents;
// any evidence that does not hold; evidence from fewer than 2 distinct files. Verdict:
// `compounds: []` is an honest empty sweep (acceptable); every compound rejected is
// uncertain; else acceptable.
//
// For both, evidence git could not read at the revision (any failure but a missing
// path, cross-ground.ts) rejects its row or compound as `broken:` and leaves the
// verdict uncertain, never acceptable.
//
// crossVerifyOutcome is the Step 6 precedence of the architectural review: what a cross
// row means beside Claude's own claim-verifier tag.

import {
	cleanPath,
	evidenceNote,
	headOf,
	type IngestContext,
	type Ingested,
	type Revision,
	rejectedNotes,
	requireEvidenceInside,
	revisionOf,
	who,
	withBrokenReads,
	withStatus,
} from "./cross-ground.ts";
import type {
	Compound,
	SweepAnswer,
	VerifyAnswer,
	VerifyRow,
	VerifyTag,
} from "./cross-result.ts";

const blank = (text: string): boolean => text.trim() === "";

/** How many times each value of `values` occurs. */
const counts = (values: readonly string[]): Map<string, number> => {
	const out = new Map<string, number>();
	for (const value of values) out.set(value, (out.get(value) ?? 0) + 1);
	return out;
};

const knownOf = (ctx: IngestContext): ReadonlySet<string> =>
	new Set(ctx.known ?? []);

const NEEDS_EVIDENCE: ReadonlySet<VerifyTag> = new Set([
	"Verified",
	"Weakened",
]);

type RowCheck = {
	readonly known: ReadonlySet<string>;
	readonly seen: ReadonlyMap<string, number>;
	readonly at: Revision;
};

/** Why a verify row is rejected, or undefined when it is accepted. */
const rowProblem = (row: VerifyRow, check: RowCheck): string | undefined => {
	if (!check.known.has(row.id)) return `unknown id ${row.id}`;
	if ((check.seen.get(row.id) ?? 0) > 1)
		return `id ${row.id} is answered by more than one row`;
	if (blank(row.justification)) return "blank justification";
	const evidence = row.evidence ?? [];
	if (evidence.length === 0)
		return NEEDS_EVIDENCE.has(row.tag)
			? `${row.tag} needs evidence`
			: undefined;
	return evidenceNote(evidence, check.at);
};

export const ingestVerify = (
	answer: VerifyAnswer,
	ctx: IngestContext,
): Ingested => {
	requireEvidenceInside(answer.rows, "rows");
	const check: RowCheck = {
		known: knownOf(ctx),
		seen: counts(answer.rows.map((row) => row.id)),
		at: revisionOf(ctx),
	};
	const rows = answer.rows.map((row) =>
		withStatus(row, rowProblem(row, check)),
	);
	const accepted = new Set(
		rows.filter((row) => row.ingest_status === "ok").map((row) => row.id),
	);
	const unanswered = (ctx.known ?? []).filter((id) => !accepted.has(id));
	const rejected = rows.length - accepted.size;
	const allRejected = rows.length > 0 && rejected === rows.length;
	const uncertain = unanswered.length > 0 || allRejected;
	return withBrokenReads(
		{
			verdict: uncertain ? "uncertain" : "acceptable",
			summary: `cross verify by ${who(ctx)}: ${rows.length} row(s), ${rejected} rejected by ingest, ${unanswered.length} id(s) unanswered`,
			data: { ...headOf("verify", ctx, rejected), rows, unanswered },
			diagnostics: [
				...rejectedNotes(rows),
				...(unanswered.length ? [`unanswered: ${unanswered.join(", ")}`] : []),
			],
		},
		check.at,
	);
};

/** Why a sweep compound is rejected, or undefined when it is accepted. */
const compoundProblem = (
	compound: Compound,
	known: ReadonlySet<string>,
	at: Revision,
): string | undefined => {
	const empty = (["headline", "root_cause", "why_it_compounds"] as const).find(
		(field) => blank(compound[field]),
	);
	if (empty) return `blank ${empty}`;
	const unknown = compound.constituents.filter((id) => !known.has(id));
	if (unknown.length) return `unknown constituent(s): ${unknown.join(", ")}`;
	if (new Set(compound.constituents).size < 2)
		return "fewer than 2 distinct constituents";
	const bad = evidenceNote(compound.evidence, at);
	if (bad) return bad;
	const files = new Set(compound.evidence.map((ev) => cleanPath(ev.path)));
	return files.size < 2
		? "evidence from fewer than 2 distinct files"
		: undefined;
};

export const ingestSweep = (
	answer: SweepAnswer,
	ctx: IngestContext,
): Ingested => {
	requireEvidenceInside(answer.compounds, "compounds");
	const known = knownOf(ctx);
	const at = revisionOf(ctx);
	const compounds = answer.compounds.map((c) =>
		withStatus(c, compoundProblem(c, known, at)),
	);
	const rejected = compounds.filter((c) => c.ingest_status !== "ok").length;
	const allRejected = compounds.length > 0 && rejected === compounds.length;
	return withBrokenReads(
		{
			verdict: allRejected ? "uncertain" : "acceptable",
			summary: `cross sweep by ${who(ctx)}: ${compounds.length} compound(s), ${rejected} rejected by ingest`,
			data: { ...headOf("sweep", ctx, rejected), compounds },
			diagnostics: rejectedNotes(compounds),
		},
		at,
	);
};

/** A cross verify row as ingest reported it (`data.rows[i]`). */
export type CrossVerifyRow = Pick<VerifyRow, "tag" | "justification"> & {
	readonly ingest_status: "ok" | "rejected-by-ingest";
};

export type CrossVerifyOutcome = {
	readonly outcome: "agreed" | "disputed" | "none";
	/** `cross:<provider>/<model> said <tag>: <justification>`; null without a usable row. */
	readonly note: string | null;
};

/** The tags that keep a finding, and the tags that drop it (Unverifiable keeps it,
    but settles nothing either way). */
const KEEPS: ReadonlySet<VerifyTag> = new Set(["Verified", "Weakened"]);
const DROPS: ReadonlySet<VerifyTag> = new Set(["Falsified", "Resolved"]);

/** The outcome of two tags, the cross one never Unverifiable. */
const outcomeOf = (
	claude: VerifyTag,
	cross: VerifyTag,
): CrossVerifyOutcome["outcome"] => {
	const crossKeeps = KEEPS.has(cross);
	if (claude === "Unverifiable") return crossKeeps ? "none" : "disputed";
	return KEEPS.has(claude) === crossKeeps ? "agreed" : "disputed";
};

/** What the cross row means beside Claude's tag: none when there is no usable row
    (null, rejected, unanswered), it is Unverifiable, or Claude's Unverifiable meets a
    cross Verified or Weakened (no side disagrees on keeping it); agreed on the same
    side (Verified/Weakened, or Falsified/Resolved); disputed across the keep/drop
    boundary. */
export const crossVerifyOutcome = (
	claude: VerifyTag,
	cross: CrossVerifyRow | null,
	by: { readonly provider: string; readonly model: string },
): CrossVerifyOutcome => {
	if (cross === null || cross.ingest_status !== "ok")
		return { outcome: "none", note: null };
	const note = `cross:${by.provider}/${by.model} said ${cross.tag}: ${cross.justification}`;
	const outcome =
		KEEPS.has(cross.tag) || DROPS.has(cross.tag)
			? outcomeOf(claude, cross.tag)
			: "none";
	return { outcome, note };
};
