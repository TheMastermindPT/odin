// cross-ingest.ts — a cross-model answer checked and normalised, whoever produced it:
// `odin cross run` after a driver answered, `odin cross ingest` for a result made
// elsewhere (the T3 delegate_task path). Nothing here spawns a model.
//
// Broken (throws; the whole result is unusable): text that is no JSON, an answer that
// misses the role's schema (cross-result.ts), or a cited path that escapes the
// repository (absolute, a drive, a `..` step), in any evidence or a scout's `fails_at`
// (`n/a`, or a repository path `path:line`).
//
// Rejected (that finding only; the result stays usable): evidence that does not hold at
// the revision (cross-ground.ts). Evidence git could not read at the revision (any
// failure but a missing path) rejects its finding as `broken:` and leaves the result
// uncertain, never acceptable.
//
// Verdict: a review whose every finding was rejected is uncertain, as is a scout with
// fewer than two options that does not say why (a blank reason says nothing); otherwise
// acceptable. The verify and sweep roles are cross-ingest-arch.ts's.

import {
	evidenceNote,
	headOf,
	type IngestContext,
	type Ingested,
	type Revision,
	rejectedNotes,
	requireEvidenceInside,
	requireInside,
	revisionOf,
	who,
	withBrokenReads,
	withStatus,
} from "./cross-ground.ts";
import { ingestSweep, ingestVerify } from "./cross-ingest-arch.ts";
import {
	answerSchema,
	type Finding,
	type ReviewAnswer,
	type Role,
	type ScoutAnswer,
	type SweepAnswer,
	type VerifyAnswer,
} from "./cross-result.ts";
import { validate } from "./json-schema-check.ts";

/** The answer `text` holds, checked against the `role` schema; throws when it is not. */
const parseAnswer = (role: Role, text: string): unknown => {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		throw new Error(`cross ${role} answer is not valid JSON`);
	}
	const errors = validate(value, answerSchema(role));
	if (errors.length)
		throw new Error(
			`cross ${role} answer does not match its schema: ${errors.slice(0, 3).join("; ")}`,
		);
	return value;
};

const FAILS_AT = /^(.+):(\d+)$/;

/** Throws unless a scout option's `fails_at` is `n/a` or a repository `path:line`. */
const requireFailsAt = (option: ScoutAnswer["options"][number]): void => {
	const { fails_at: failsAt, n } = option;
	if (failsAt === "n/a") return;
	const m = FAILS_AT.exec(failsAt);
	if (!m) throw new Error(`option ${n}: fails_at is neither n/a nor path:line`);
	requireInside(m[1] ?? "", `option ${n}: fails_at`);
};

/** A finding with its ingest status: ok, or rejected with the first reason. */
const groundFinding = (finding: Finding, at: Revision) =>
	withStatus(
		finding,
		finding.evidence.length === 0
			? "no evidence"
			: evidenceNote(finding.evidence, at),
	);

const ingestReview = (answer: ReviewAnswer, ctx: IngestContext): Ingested => {
	requireEvidenceInside(answer.findings, "findings");
	const at = revisionOf(ctx);
	const findings = answer.findings.map((f) => groundFinding(f, at));
	const rejected = findings.filter((f) => f.ingest_status !== "ok").length;
	const allRejected = findings.length > 0 && rejected === findings.length;
	return withBrokenReads(
		{
			verdict: allRejected ? "uncertain" : "acceptable",
			summary: allRejected
				? `cross review by ${who(ctx)}: every finding was rejected by ingest (${rejected})`
				: `cross review by ${who(ctx)}: ${findings.length} finding(s), ${rejected} rejected by ingest`,
			data: { ...headOf("review", ctx, rejected), findings },
			diagnostics: rejectedNotes(findings),
		},
		at,
	);
};

const ingestScout = (answer: ScoutAnswer, ctx: IngestContext): Ingested => {
	for (const option of answer.options) requireFailsAt(option);
	const { options } = answer;
	const honest =
		options.length >= 2 || Boolean(answer.fewer_than_two_reason?.trim());
	const anchored = answer.anchored?.trim();
	return {
		verdict: honest ? "acceptable" : "uncertain",
		summary: honest
			? `cross scout by ${who(ctx)}: ${options.length} option(s)`
			: `cross scout by ${who(ctx)}: ${options.length} option(s) and no fewer_than_two_reason`,
		data: { ...headOf("scout", ctx, 0), ...answer },
		diagnostics: anchored ? [`cross model was anchored: ${anchored}`] : [],
	};
};

type Ingester = (answer: unknown, ctx: IngestContext) => Ingested;

const INGESTERS: { readonly [role in Role]: Ingester } = {
	review: (answer, ctx) => ingestReview(answer as ReviewAnswer, ctx),
	scout: (answer, ctx) => ingestScout(answer as ScoutAnswer, ctx),
	verify: (answer, ctx) => ingestVerify(answer as VerifyAnswer, ctx),
	sweep: (answer, ctx) => ingestSweep(answer as SweepAnswer, ctx),
};

/** The answer `text` for `role`, checked and normalised; throws when it is broken. */
export const ingestAnswer = (
	role: Role,
	text: string,
	ctx: IngestContext,
): Ingested => INGESTERS[role](parseAnswer(role, text), ctx);
