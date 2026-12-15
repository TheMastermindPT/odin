// cross-ingest.ts — a cross-model answer checked and normalised, whoever produced it:
// `odin cross run` after a driver answered, `odin cross ingest` for a result made
// elsewhere (the T3 delegate_task path). Nothing here spawns a model.
//
// Broken (throws; the whole result is unusable): text that is no JSON, an answer that
// misses the role's schema (cross-result.ts), or a cited path that escapes the
// repository (absolute, a drive, a `..` step), in any evidence or a scout's `fails_at`.
//
// Rejected (that item only; the result stays usable): review evidence that does not hold
// at the revision (cross-ground.ts), or a scout option whose `fails_at` is neither `n/a`
// nor a valid `path:line` / `path:start-end` (a line range is accepted as its first line;
// the refused value is shown in the diagnostic after the pre-send gate's checks).
// Evidence git could not read at the revision (any failure but a missing path) rejects
// its finding as `broken:` and leaves the result uncertain, never acceptable.
//
// Verdict: a review whose every finding was rejected is uncertain, as is a scout whose
// every option was rejected or that has fewer than two valid options without a non-blank
// `fewer_than_two_reason`; otherwise acceptable. The verify and sweep roles are
// cross-ingest-arch.ts's.

import { showGatedValue } from "./cross-gate.ts";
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
	type ScoutOption,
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

// Matches `path:line` or `path:start-end` (1-based line numbers). Kept looser than
// FAILS_AT_PATTERN on `path` so a Windows drive path like `C:/x/cart.ts:4` still parses
// and trips `requireInside` (broken) rather than being softly rejected.
const FAILS_AT = /^(.+):([1-9]\d*)(?:-([1-9]\d*))?$/;

/** A scout option with its ingest status: ok (a line range normalised to its first line),
    or rejected when `fails_at` is malformed (the refused value gated before showing).
    Throws when `fails_at` names a path that escapes the repository. */
const groundOption = (option: ScoutOption) => {
	const { fails_at: failsAt, n } = option;
	if (failsAt === "n/a") return withStatus(option, undefined);
	const m = FAILS_AT.exec(failsAt);
	const path = m?.[1] ?? "";
	if (!m || path.trim() === "")
		return withStatus(
			option,
			`fails_at is neither n/a nor path:line: ${showGatedValue(failsAt)}`,
		);
	const start = Number(m[2]);
	const end = m[3] === undefined ? null : Number(m[3]);
	requireInside(path, `option ${n}: fails_at`);
	if (end !== null && end < start)
		return withStatus(
			option,
			`fails_at has reversed line range: ${showGatedValue(failsAt)}`,
		);
	const normalized =
		end === null ? option : { ...option, fails_at: `${path}:${start}` };
	return withStatus(normalized, undefined);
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

const scoutSummary = (
	ctx: IngestContext,
	total: number,
	rejected: number,
	allRejected: boolean,
	honest: boolean,
): string => {
	if (allRejected)
		return `cross scout by ${who(ctx)}: every option was rejected by ingest (${rejected})`;
	if (honest)
		return rejected > 0
			? `cross scout by ${who(ctx)}: ${total} option(s), ${rejected} rejected by ingest`
			: `cross scout by ${who(ctx)}: ${total} option(s)`;
	return rejected > 0
		? `cross scout by ${who(ctx)}: ${total - rejected} valid option(s) (${rejected} rejected by ingest) and no fewer_than_two_reason`
		: `cross scout by ${who(ctx)}: ${total} option(s) and no fewer_than_two_reason`;
};

const ingestScout = (answer: ScoutAnswer, ctx: IngestContext): Ingested => {
	const options = answer.options.map(groundOption);
	const rejected = options.filter((o) => o.ingest_status !== "ok").length;
	const valid = options.length - rejected;
	const allRejected = options.length > 0 && rejected === options.length;
	const honest =
		!allRejected &&
		(valid >= 2 || Boolean(answer.fewer_than_two_reason?.trim()));
	const anchored = answer.anchored?.trim();
	const optionNotes = options.flatMap((o) =>
		o.ingest_status === "ok"
			? []
			: [`option ${o.n}: rejected by ingest: ${o.ingest_note}`],
	);
	return {
		verdict: honest ? "acceptable" : "uncertain",
		summary: scoutSummary(ctx, options.length, rejected, allRejected, honest),
		data: { ...headOf("scout", ctx, rejected), ...answer, options },
		diagnostics: [
			...optionNotes,
			...(anchored ? [`cross model was anchored: ${anchored}`] : []),
		],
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
