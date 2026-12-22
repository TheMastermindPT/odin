// next-state.ts: the rows of `odin next` (odin-next-v1) that judge one built slice and
// what follows the slices: each a function of what was read (the Look, next-read.ts),
// never of agent prose. A row is a Step: its state, stage, who moves, the exact `next`
// (a command or skill call, or `none (<who decides what>)`), one reason line and the
// gate that decides it with its evidence. What cannot be read or told is an Unsure,
// thrown: the command prints it as a broken envelope (exit 2), never as a step.
//
// Within a slice, broken or unsure comes before failed, and failed before missing:
//   gate-broken     a preflight line `broken`, or a proof row `broken`/`unsure`, at the
//                   candidate (a person reads it, exit 1);
//   proof-failed    a row `not-red`/`not-green` at the candidate (exit 1);
//   preflight-owed  no preflight line for the contract at the candidate (a command);
//   preflight-failed  that line says `changes-required` (agent work);
//   red-owed        a behaviour with no proven red or pin at the candidate (a proven
//                   one at another commit is `stale`): the reprove-red line preflight's
//                   own check prints, else agent work when no runner is known.
// After the slices (postBuild), slice-owed (its design) while the intent plans one more
// and no review of the last slice waits for a fix; else by the review whose `commit:` is
// in the last slice's range (its base, exclusive, to the head), then the validation reports of the scope's
// document: more-or-finish or flat-decision, deep-review-owed, review-cap or
// review-blocked (fix commits counted after the newest slice commit only),
// accept-before-validate (a flat design: always asked until a validation report on it
// exists), validate-owed, then the newest report by `date:` decides: validation-failed
// or pr-confirm (newest reports that disagree are an Unsure). On a merge of the target
// (target-merge.ts) only a report on the merge commit counts. `/odin:pr` is never an
// exit-0 step: the commit a report validated is prose.
//
// Importable: Unsure, unsure, judgeBuilt, postBuild, step, short, Step, Built, Owed,
// Review, Ending, SliceLook, ChainLook.

import type { PreflightLine } from "./proof-show.ts";
import type { TargetMerges } from "./target-merge.ts";

export type Who = "command" | "agent" | "human";

type Stage =
	| "start"
	| "discover"
	| "research"
	| "design"
	| "implement"
	| "deep-review"
	| "validate"
	| "pr";

type GateState =
	| "pending"
	| "passed"
	| "failed"
	| "broken"
	| "stale"
	| "awaiting"
	| "void"
	| "unknown";

type Gate = {
	readonly name: string;
	readonly state: GateState;
	readonly evidence: readonly string[];
};

export type Step = {
	readonly state: string;
	readonly stage: Stage;
	readonly who: Who;
	readonly next: string;
	readonly reason: string;
	readonly gate: Gate | null;
};

/** What odin next cannot read or tell: why, and the `next` that says what to settle. */
export class Unsure extends Error {
	override name = "Unsure";
	readonly next: string;
	readonly detail: readonly string[];
	constructor(why: string, next: string, detail: readonly string[] = []) {
		super(why);
		this.next = next;
		this.detail = detail;
	}
}

/** An Unsure whose next step is `none (<settle>)`. */
export const unsure = (
	why: string,
	settle: string,
	detail: readonly string[] = [],
): Unsure => new Unsure(why, `none (${settle})`, detail);

/** How the note begins that says which of two bases a step counts from. */
export const BASE_MARK = "base: ";

export const short = (sha: string): string => sha.slice(0, 7);

/** Who moves for `next`: a person for `none (...)`, else `command` for an odin
    command and `agent` for a skill call. */
const whoOf = (next: string): Who => {
	if (next.startsWith("none (")) return "human";
	return next.startsWith("odin ") ? "command" : "agent";
};

type StepFields = Omit<Step, "who"> & { readonly who?: Who };

export const step = (fields: StepFields): Step => ({
	...fields,
	who: fields.who ?? whoOf(fields.next),
});

/** A proof row as `odin proof show` gives it (proof-show.ts). */
type ProofRow = {
	readonly feature: string | null;
	readonly slice: string | null;
	readonly behaviour: string;
	readonly test: string | null;
	readonly kind: string;
	readonly state: string;
	readonly commit: string;
};

/** A behaviour of the contract and the proof it owes: a red, a pin, or none. */
export type Owed = {
	readonly id: string;
	readonly kind: "red" | "pin" | "none";
};

/** A built slice (or flat design) to judge at its candidate. */
export type Built = {
	/** As the caller opens it, and absolute. */
	readonly file: string;
	readonly abs: string;
	readonly feature: string | null;
	readonly contract: string;
	readonly base: string;
	readonly candidate: string;
	/** The preflight call that works these out again, or that names them. */
	readonly preflight: string;
};

/** The reads judgeBuilt needs. */
export type SliceLook = {
	readonly preflightAt: (
		feature: string | null,
		contract: string,
		commit: string,
	) => PreflightLine | null;
	/** The proof rows of the built contract, at any commit. */
	readonly rows: (built: Built) => readonly ProofRow[];
	readonly behaviours: (built: Built) => readonly Owed[];
	/** The reprove-red line for `behaviour` that preflight's own check prints, or null
	    when it names none with a runner. */
	readonly reproveLine: (built: Built, behaviour: string) => string | null;
};

const implement = (file: string): string => `/odin:implement ${file}`;

const gateBroken = (what: string, evidence: readonly string[]): Step =>
	step({
		state: "gate-broken",
		stage: "implement",
		next: `none (a person reads ${what})`,
		reason: `a recorded gate is broken or unsure: ${what}`,
		gate: { name: "proof", state: "broken", evidence },
	});

const isProven = (row: ProofRow): boolean => row.state === "proven";

/** The broken or failed rows of the contract at the candidate, worst first. */
const badRow = (
	rows: readonly ProofRow[],
	pattern: RegExp,
): ProofRow | undefined => rows.find((row) => pattern.test(row.state));

/** The first behaviour not proven at the candidate, and the step it owes. */
/** A proven row of `owed`'s behaviour, at any commit. */
const provenAnywhere = (rows: readonly ProofRow[], owed: Owed) =>
	rows.find((r) => r.behaviour === owed.id && isProven(r));

/** True when `owed` is proven, as its kind, at the built candidate. */
const isProvenAt = (rows: readonly ProofRow[], owed: Owed, built: Built) =>
	rows.some(
		(r) =>
			r.behaviour === owed.id &&
			r.commit === built.candidate &&
			r.kind === owed.kind &&
			isProven(r),
	);

const owedLine = (rows: readonly ProofRow[], owed: Owed, built: Built) => {
	const c7 = short(built.candidate);
	const older = provenAnywhere(rows, owed);
	return older === undefined
		? `${owed.id}: no ${owed.kind} at ${c7}`
		: `${owed.id}: ${owed.kind} proven at ${short(older.commit)}, not at ${c7}`;
};

const owedStep = (look: SliceLook, built: Built, rows: readonly ProofRow[]) => {
	const c7 = short(built.candidate);
	const owed = look
		.behaviours(built)
		.filter((b) => b.kind !== "none" && !isProvenAt(rows, b, built));
	const [first] = owed;
	if (first === undefined) return null;
	const evidence = owed.map((b) => owedLine(rows, b, built));
	const stale = owed.some((b) => provenAnywhere(rows, b) !== undefined);
	const line = look.reproveLine(built, first.id);
	return step({
		state: "red-owed",
		stage: "implement",
		next: line === null ? implement(built.file) : `odin reprove-red ${line}`,
		reason: `${first.id} owes its ${first.kind} at ${c7}`,
		gate: { name: "proof", state: stale ? "stale" : "pending", evidence },
	});
};

const preflightStep = (
	built: Built,
	line: PreflightLine | null,
): Step | null => {
	const c7 = short(built.candidate);
	if (line === null)
		return step({
			state: "preflight-owed",
			stage: "implement",
			next: built.preflight,
			reason: `the candidate ${c7} has no preflight yet`,
			gate: {
				name: "preflight",
				state: "pending",
				evidence: [
					`proof: no preflight line for ${built.feature ?? "-"} ${built.contract} at ${c7}`,
				],
			},
		});
	if (line.verdict !== "changes-required") return null;
	return step({
		state: "preflight-failed",
		stage: "implement",
		next: implement(built.file),
		reason: `the preflight at ${c7} found what to fix`,
		gate: {
			name: "preflight",
			state: "failed",
			evidence: [
				`proof ${line.where}: preflight changes-required, ${line.findings ?? "unknown"} findings at ${c7}`,
			],
		},
	});
};

/** The step a built slice owes at its candidate, or null when its gates pass. */
export const judgeBuilt = (look: SliceLook, built: Built): Step | null => {
	const c7 = short(built.candidate);
	const rows = look.rows(built);
	const here = rows.filter((r) => r.commit === built.candidate);
	const unmapped = here.find((r) => r.behaviour === "unmapped");
	if (unmapped !== undefined)
		throw unsure(
			`cannot tell the proof of ${built.contract}: test ${unmapped.test} is named by no behaviour`,
			`name the test after its behaviour, then run odin next again`,
		);
	const line = look.preflightAt(built.feature, built.contract, built.candidate);
	if (line?.verdict === "broken")
		return gateBroken(`the broken preflight at ${c7}: ${line.summary}`, [
			`proof ${line.where}: preflight broken: ${line.summary}`,
		]);
	const broken = badRow(here, /^(broken|unsure)/);
	if (broken !== undefined)
		return gateBroken(`${broken.behaviour} at ${c7}: ${broken.state}`, [
			`proof: ${broken.behaviour} ${broken.state}`,
		]);
	const failed = badRow(here, /^not-(red|green)/);
	if (failed !== undefined)
		return step({
			state: "proof-failed",
			stage: "implement",
			next: `none (a person decides on ${failed.behaviour}: ${failed.state})`,
			reason: `${failed.behaviour} did not prove at ${c7}`,
			gate: {
				name: "proof",
				state: "failed",
				evidence: [`proof: ${failed.behaviour} ${failed.state} at ${c7}`],
			},
		});
	return preflightStep(built, line) ?? owedStep(look, built, rows);
};

/** A deep-review file: its path, the full commit it names, and its merge status. */
export type Review = {
	readonly file: string;
	readonly sha: string;
	readonly status: string;
};

/** The reads postBuild needs. */
export type ChainLook = {
	/** The reviews whose `branch:` is the branch; an unresolvable commit throws. */
	readonly reviews: () => readonly Review[];
	/** The verdicts and `date:` of the validation reports whose `parent` is `doc`. */
	readonly validations: (doc: string) => readonly {
		readonly file: string;
		readonly verdict: string;
		readonly date: string;
		/** The commit it says it validated; null when it names none git knows. */
		readonly commit?: string | null;
	}[];
	/** True when `commit` is `tip` or in its history. */
	readonly reaches: (commit: string, tip: string) => boolean;
	/** The fix commits (a `Review:` trailer) at the top of base..head, newest first. */
	readonly fixesSinceSliceCommit: (range: {
		readonly base: string;
		readonly head: string;
	}) => number;
};

/** Where the slices ended: the scope's document, the last slice's range, the lane,
    and the slices a person has still to accept (none for a flat design). */
export type Ending = {
	readonly kind: "feature" | "design";
	/** The intent (or flat design), as `/odin:validate` takes it. */
	readonly doc: string;
	readonly folder: string;
	readonly base: string;
	readonly head: string;
	/** What the merges of the target on top of `head` stand on (target-merge.ts). */
	readonly merged?: TargetMerges | null;
	/** Every merge of the target in base..head: a validation before one does not count. */
	readonly merges?: readonly string[];
	readonly fast: boolean;
	readonly toAccept: readonly string[];
	/** The first slice the intent still plans and nobody designed, or null. */
	readonly later: string | null;
};

/** The head and the commits a review of which still covers it: those under merges of the
    target that had no conflict. */
const covered = ({ head, merged }: Ending): readonly string[] =>
	merged?.clean ?? [head];

/** The commit the slices are accepted at: the feature's own last one, never a merge of
    the target. */
const acceptedAt = ({ head, merged }: Ending): string =>
	short(merged?.work ?? head);

/** The fix rounds since the last slice commit, or since a merge solved by hand. */
const fixRounds = (look: ChainLook, end: Ending): number =>
	look.fixesSinceSliceCommit({
		base: end.base,
		head: covered(end).at(-1) ?? end.head,
	});

/** The validation reports that count. Once the target was merged, only those of a commit
    git knows that no merge came after. */
const reportsOn = (look: ChainLook, { doc, merges = [] }: Ending) =>
	look
		.validations(doc)
		.filter(
			({ commit }) =>
				merges.length === 0 ||
				(!!commit &&
					!merges.some((m) => m !== commit && look.reaches(commit, m))),
		);

/** The call that designs the planned slice `later`. */
const designOf = ({ doc }: Ending, later: string): string =>
	`/odin:design ${doc} ${later}`;

/** The stop while the intent plans another slice but some wait for their acceptance. */
const acceptBeforeLater = (end: Ending, later: string): Step =>
	step({
		state: "more-or-finish",
		stage: "deep-review",
		next: `none (the developer accepts ${end.toAccept.join(", ")} at ${acceptedAt(end)} with odin accept, and then ${designOf(end, later)} comes; or designs ${later} first)`,
		reason: `the intent plans ${later}, and not every slice before it is accepted`,
		gate: null,
	});

const moreOrFinish = (end: Ending): Step =>
	step({
		state: "more-or-finish",
		stage: "deep-review",
		next: end.fast
			? `none (the developer accepts the combined result at ${acceptedAt(end)}, or drafts another slice)`
			: `none (the developer decides: another slice with /odin:design ${end.folder}, or /odin:deep-review)`,
		reason:
			"every slice is finished, and later_slices in the intent names no other",
		gate: null,
	});

/** The design of the next planned slice, once every slice before it is accepted. Its
    contract is the developer's to approve. */
const laterOwed = (end: Ending): Step | null => {
	const { later } = end;
	if (later === null || end.toAccept.length > 0) return null;
	return step({
		state: "slice-owed",
		stage: "design",
		next: designOf(end, later),
		reason: `every slice file is accepted, and the intent plans ${later}, which has none`,
		gate: {
			name: "approval",
			state: "pending",
			evidence: [`${later}: no slice file`],
		},
	});
};

const flatDecision = (): Step =>
	step({
		state: "flat-decision",
		stage: "deep-review",
		next: "none (flat brief: next step is a developer decision: record the acceptance in Developer Context, then /odin:deep-review)",
		reason: "a flat brief's acceptance is prose: odin accept takes none",
		gate: null,
	});

const reviewedStep = (
	look: ChainLook,
	end: Ending,
	atHead: readonly Review[],
): Step | null => {
	const states = [...new Set(atHead.map((r) => r.status))];
	const only = states.length === 1 ? states[0] : undefined;
	if (only !== "clear" && only !== "blocked")
		throw unsure(
			`cannot tell the review of ${short(end.head)}: merge_status ${states.join(" and ") || "none"}`,
			"a person settles which review holds, then runs odin next again",
			atHead.map((r) => `${r.file}: ${r.status}`),
		);
	if (only === "clear") return null;
	const [first] = atHead;
	const evidence = atHead.map((r) => `${r.file}: merge_status blocked`);
	if (fixRounds(look, end) > 0)
		return step({
			state: "review-cap",
			stage: "deep-review",
			next: "none (the developer decides: one more fix round, accept as residual risk, pause, or reopen)",
			reason: "deep-review allows one fix round, and it ran",
			gate: { name: "deep-review", state: "failed", evidence },
		});
	return step({
		state: "review-blocked",
		stage: "deep-review",
		next: implement(first?.file ?? ""),
		reason: `the review of ${short(end.head)} is blocked: one fix round`,
		gate: { name: "deep-review", state: "failed", evidence },
	});
};

type Report = ReturnType<ChainLook["validations"]>[number];

/** The newest report by its `date:` (ties by file name never decide: reports of the
    newest date that disagree are an Unsure), and every report, newest first. */
const newestReport = (reports: readonly Report[]) => {
	const sorted = [...reports].sort(
		(a, b) => b.date.localeCompare(a.date) || a.file.localeCompare(b.file),
	);
	const [newest] = sorted;
	const tied = sorted.filter((r) => r.date === newest?.date);
	const evidence = sorted.map(
		(r) =>
			`${r.file}: verdict ${r.verdict} (${r.date === newest?.date ? "newest" : "older"})`,
	);
	if (new Set(tied.map((r) => r.verdict)).size > 1)
		throw unsure(
			`cannot tell the validation: the newest reports (date ${newest?.date || "none"}) disagree`,
			"a person settles which validation holds, then runs odin next again",
			evidence,
		);
	return { newest, evidence };
};

const validateOwed = (end: Ending): Step =>
	step({
		state: "validate-owed",
		stage: "validate",
		next: `/odin:validate ${end.doc}`,
		reason: end.merged
			? `${short(end.head)} merges the target and nothing validated it: the full suite and the validation of an earlier commit do not count for it`
			: `the review at ${short(end.head)} is clear and nothing validated it`,
		gate: { name: "validation", state: "pending", evidence: [] },
	});

const validationStep = (look: ChainLook, end: Ending): Step => {
	const reports = reportsOn(look, end);
	if (reports.length === 0) return validateOwed(end);
	const { newest, evidence } = newestReport(reports);
	if (newest?.verdict === "pass")
		return step({
			state: "pr-confirm",
			stage: "pr",
			next: `none (${newest.file} says pass, but which commit it validated is prose (candidate_revision); the developer confirms it is ${end.head.slice(0, 12)}, then /odin:pr ${end.doc})`,
			reason:
				"the newest validation says pass; the commit it checked is not a record",
			gate: { name: "validation", state: "unknown", evidence },
		});
	if (newest?.verdict === "fail")
		return step({
			state: "validation-failed",
			stage: "validate",
			next: `none (the developer settles the failed validation ${newest.file})`,
			reason: "the newest validation failed",
			gate: { name: "validation", state: "failed", evidence },
		});
	throw unsure(
		"cannot tell the validation: the newest report's verdict is neither pass nor fail",
		"a person fixes the report's verdict, then runs odin next again",
		evidence,
	);
};

/** The choice a passing validation report opens, or "": which commit it checked is prose,
    and it may be older than the fixes, so the developer is asked and never told. */
const validatedChoice = (look: ChainLook, end: Ending): string => {
	const reports = reportsOn(look, end);
	// The pull request comes after every acceptance.
	if (reports.length === 0 || end.toAccept.length > 0) return "";
	const { newest } = newestReport(reports);
	return newest?.verdict === "pass"
		? `, or /odin:pr ${end.doc} if ${newest.file} already validated ${end.head.slice(0, 12)}`
		: "";
};

/** The question when fix rounds ran past what an unasked review covers. */
const reviewCapStep = (
	look: ChainLook,
	end: Ending,
	{ fixes, gate }: { readonly fixes: number; readonly gate: Step["gate"] },
): Step => {
	const accepts =
		end.toAccept.length > 0
			? `accept ${end.toAccept.join(", ")} at ${acceptedAt(end)} and `
			: "";
	const onward =
		end.later === null
			? `/odin:validate ${end.doc} with the last fix round recorded as unreviewed${validatedChoice(look, end)}`
			: `${designOf(end, end.later)} with the last fix round recorded as unreviewed`;
	return step({
		state: "review-cap",
		stage: "deep-review",
		next: `none (the developer decides: /odin:deep-review once more, or ${accepts}${onward})`,
		reason: `${fixes} fix round${fixes > 1 ? "s" : ""} ran and no review names the head ${short(end.head)}`,
		gate,
	});
};

/** The head has no review. Only the developer starts another one after a second fix round,
    or after fixes picked from a clear review (candidate-workflow.md **Lanes**). */
const deepReviewOwed = (
	look: ChainLook,
	end: Ending,
	inRange: readonly Review[],
): Step => {
	const gate = {
		name: "deep-review",
		state: inRange.length > 0 ? "stale" : "pending",
		evidence: inRange.map((r) => `${r.file}: at ${short(r.sha)}`),
	} as const;
	const fixes = fixRounds(look, end);
	const unasked = inRange.some((r) => r.status === "clear") ? 0 : 1;
	if (fixes > unasked) return reviewCapStep(look, end, { fixes, gate });
	return step({
		state: "deep-review-owed",
		stage: "deep-review",
		next: "/odin:deep-review",
		reason: `no review names the head ${short(end.head)}`,
		gate,
	});
};

const acceptBeforeValidate = (end: Ending): Step =>
	step({
		state: "accept-before-validate",
		stage: "validate",
		next: `none (the developer accepts ${end.toAccept.join(", ")} at ${acceptedAt(end)}, then odin accept for each)`,
		reason: "the review is clear but not every slice is accepted",
		gate: {
			name: "acceptance",
			state: "awaiting",
			evidence: [...end.toAccept],
		},
	});

/** A flat design's acceptance is prose odin accept never records: with a clear review
    at the head it is asked, until a validation report on the design exists (row 24). */
const acceptFlat = (end: Ending): Step =>
	step({
		state: "accept-before-validate",
		stage: "validate",
		next: `none (the developer records the acceptance of ${end.doc} at ${short(end.head)} in its Developer Context, then /odin:validate ${end.doc})`,
		reason: "the review is clear; a flat design's acceptance is not a record",
		gate: { name: "acceptance", state: "awaiting", evidence: [end.doc] },
	});

/** The step when no review is in the range: a question, or a review owed. */
const unreviewedStep = (look: ChainLook, end: Ending): Step => {
	if (end.later !== null) return acceptBeforeLater(end, end.later);
	if (end.kind === "feature") return moreOrFinish(end);
	if (look.validations(end.doc).length === 0) return flatDecision();
	return deepReviewOwed(look, end, []);
};

/** The reviews of commits in the range: past `base`, reaching `head`. */
const reviewsIn = (look: ChainLook, end: Ending): Review[] =>
	look
		.reviews()
		.filter(
			(r) => look.reaches(r.sha, end.head) && !look.reaches(r.sha, end.base),
		);

/** True when a review in the range found blockers and no clear one came after it. */
const hasOpenBlock = (look: ChainLook, inRange: readonly Review[]): boolean => {
	const clear = inRange.filter((r) => r.status === "clear");
	return inRange.some(
		({ sha, status }) =>
			status !== "clear" &&
			!clear.some((c) => c.sha !== sha && look.reaches(sha, c.sha)),
	);
};

/** The step when no review is at the head: the fix of an open block is reviewed again
    before anything else comes. */
const noneAtHead = (
	look: ChainLook,
	end: Ending,
	inRange: readonly Review[],
): Step => {
	const later = hasOpenBlock(look, inRange) ? null : laterOwed(end);
	if (later !== null) return later;
	if (inRange.length === 0) return unreviewedStep(look, end);
	return deepReviewOwed(look, end, inRange);
};

/** True when a finished, validated feature only merged the target since, without a
    conflict: what was settled about its reviews stays settled. */
const isOnlyMerged = (look: ChainLook, end: Ending): boolean =>
	(end.merged?.clean.length ?? 0) > 1 &&
	end.toAccept.length === 0 &&
	end.later === null &&
	look
		.validations(end.doc)
		.some(
			({ commit, verdict }) =>
				covered(end).includes(commit ?? "") &&
				(commit === end.head || verdict === "pass"),
		);

/** The reviews of the newest reviewed commit among those that cover the head. */
const reviewsAtHead = (end: Ending, inRange: readonly Review[]): Review[] => {
	const at = covered(end).find((sha) => inRange.some((r) => r.sha === sha));
	return inRange.filter((r) => r.sha === at);
};

/** The step after the slices: by the reviews in the last slice's range, then the design
    of the next planned slice, then the validation reports of the scope's document. */
export const postBuild = (look: ChainLook, end: Ending): Step => {
	if (isOnlyMerged(look, end)) return validationStep(look, end);
	const inRange = reviewsIn(look, end);
	const atHead = reviewsAtHead(end, inRange);
	if (atHead.length === 0) return noneAtHead(look, end, inRange);
	const owed = reviewedStep(look, end, atHead) ?? laterOwed(end);
	if (owed !== null) return owed;
	if (end.toAccept.length > 0) return acceptBeforeValidate(end);
	if (end.kind === "design" && look.validations(end.doc).length === 0)
		return acceptFlat(end);
	return validationStep(look, end);
};
