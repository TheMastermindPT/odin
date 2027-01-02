// accept.ts: `odin accept <slice-file> --commit <sha>`, acceptance.mjs in-process as an
// action command (no verdict): the developer accepted this built revision of a slice.
// `data.decision` is recorded (exit 0, with the new `record` file, the full `commit`,
// the `contract_hash` it was accepted under and the `provenance` the record keeps, or
// null with `provenance_note` for one from written evidence) or refused (exit 1, nothing
// recorded: no approval of the slice's contract holds, with the `changes` since the approved
// copy, its `build_branch` is no local branch that holds the commit, a proof is missing, or
// the developer gave no yes to just this slice at this commit). For that last one
// `data.question` is the question to ask, with an id as its header (bound-question.mjs);
// `--check` gives it too once it says `ready`.
//
// The proofs (accept-gate.ts): the proof record must show a passing preflight and every
// red and pin it lists proven for this slice at this commit, with or without `--commit`
// and `--evidence`. Each missing one is in `data.owed` with the command that makes it
// (`run`), or, when the command of an earlier one makes it too, with that one's place in
// the list, from 0 (`settled_by`), and is the agent's work: `next` is the first command. A record that cannot be read is
// exit 2, never a pass. `--check` says the same before the developer is asked: `ready`
// (exit 0) or the refusal, and records nothing. `data.decision_notes` lists what the
// proofs cannot settle and the developer must see before they accept, such as a file inside
// `src` overlaid as test support (src-support.mjs), whose use nobody checked; the summary of
// `ready` and the --unproven question say it too.
//
// `--unproven "<why>"` is for a proof that cannot be made here (a missing dependency, no
// runner), or a red whose test passed without the slice's code and is right to (it says
// what must not happen, odin#101), or a table whose red rows Odin cannot tell to be its own
// while none fails on the commit (table-cases.ts): the question says which. The call is
// refused with the question to ask in `data.question`; once the developer answered that
// very question with its yes, in a window of any worktree, the same call records the acceptance with the gap and the
// reason (`unproven`), which `odin status` shows. A question that would be too long for the
// dialog is a shorter one that names a file with the whole list (waiver-text.ts): that file,
// in the git folder, is all that a refusal writes, with `--check` too, and it is removed once
// the acceptance is recorded. Any other proof that ran and failed, and
// a preflight, are never waived. A slice accepted again after a deep-review fix alone keeps
// the gap it was accepted with before: it is told, and goes on into the new record.
//
// `--evidence <path:line>` is for an acceptance given before records existed: it names the
// written line that shows it, and the record then claims no human answer. When a proof of
// that old commit cannot be made, the call is `--unproven` alone: its question is asked
// now, and that answer is the acceptance. A broken call (a file that is no feature slice, a commit git cannot resolve, an earlier
// record that cannot be read) is exit 2.
// With no `<slice-file>` or no `--commit`, the slice built on the branch and its head are
// worked out (call-context.ts) and told in the `context:` diagnostic; `next` is the
// accepted feature's next step once the acceptance is recorded (status-read.ts
// nextOfFeature), whatever branch this checkout is on.

import {
	type AcceptanceResult,
	planAcceptance,
	recordAcceptance,
	type Unproven,
} from "../skills/_shared/acceptance.mjs";
import { approvalFile, type Provenance } from "../skills/_shared/approval.mjs";
import type { Question, ToAccept } from "../skills/_shared/bound-question.mjs";
import {
	type AcceptPlace,
	missingAt,
	type WaiverAnswer,
	waivedBy,
} from "./accept-gate.ts";
import { checkedAll, type Judged } from "./accept-several.ts";
import { bothGaps } from "./accepted-gaps.ts";
import { PROVENANCE, QUESTION } from "./approve.ts";
import { parseCall } from "./args.ts";
import { fillContext } from "./call-context.ts";
import {
	type Command,
	type CommandResult,
	schema,
	UsageError,
	withGuidance,
} from "./contract.ts";
import { type Missing, short, Unsure } from "./next-state.ts";
import { acceptNext } from "./next-step.ts";
import { nextOfFeature } from "./status-read.ts";
import { UNPROVEN } from "./status-schema.ts";
import { dropLists, keepList } from "./waiver-list.ts";

const USAGE =
	'odin accept [<slice-file>] [--commit <sha>] [--check [<slice-file>]...] [--evidence <path:line>] [--unproven "<why it cannot be proven here>"]';

const str = schema.string;

const DATA_SCHEMA = schema.oneOf(
	schema.object({
		decision: schema.constant("recorded"),
		slice_file: str(),
		record: str(),
		commit: str(),
		contract_hash: str(),
		build_branch: schema.oneOf(str(), schema.null()),
		recorded_at: str(),
		provenance: schema.oneOf(PROVENANCE, schema.null()),
		provenance_note: schema.oneOf(str(), schema.null()),
		unproven: schema.oneOf(UNPROVEN, schema.null()),
		decision_notes: schema.array(str()),
	}),
	schema.object({
		decision: schema.constant("ready"),
		slice_file: str(),
		commit: str(),
		decision_notes: schema.array(str()),
		slice_files: schema.array(str()),
		question: QUESTION,
	}),
	schema.object({
		decision: schema.constant("refused"),
		slice_file: str(),
		decision_notes: schema.array(str()),
		reason: str(),
		changes: schema.array(str()),
		owed: schema.array(
			schema.oneOf(
				schema.object({ what: str(), run: str() }),
				schema.object({ what: str(), settled_by: schema.integer() }),
			),
		),
		question: QUESTION,
	}),
);

type Refusal = {
	readonly reason: string;
	readonly changes?: readonly string[];
	readonly owed?: readonly Missing[];
	readonly question?: Question | null;
};

/** The missing proofs as printed: each distinct call once, at the first proof it makes;
    another one it makes too has that one's place in the list instead (`settled_by`). */
const owedShown = (owed: readonly Missing[]) => {
	const firstAt = new Map<string, number>();
	for (const [i, { run }] of owed.entries())
		if (!firstAt.has(run)) firstAt.set(run, i);
	return owed.map(({ what, run }, i) => {
		const at = firstAt.get(run) ?? i;
		return at === i
			? { row: { what, run }, line: run }
			: {
					row: { what, settled_by: at },
					line: `the call of ${owed[at]?.name} settles it too`,
				};
	});
};

const refusal = (
	sliceFile: string,
	{ reason, changes = [], owed = [], question }: Refusal,
): CommandResult => ({
	status: "ok",
	exitCode: 1,
	summary: `acceptance refused: ${reason}`,
	data: {
		decision: "refused",
		slice_file: sliceFile,
		reason,
		changes: [...changes],
		owed: owedShown(owed).map(({ row }) => row),
		question: question ?? null,
	},
	diagnostics: owedShown(owed).flatMap(({ row, line }) => [
		`owed: ${row.what}`,
		`run: ${line}`,
	]),
});

const resultFor = (
	sliceFile: string,
	result: AcceptanceResult,
): CommandResult => {
	if (result.decision === "refused") return refusal(sliceFile, result);
	const { record, path } = result;
	return {
		status: "ok",
		exitCode: 0,
		summary: `acceptance recorded at ${short(record.commit)}: ${path}`,
		data: {
			decision: result.decision,
			slice_file: sliceFile,
			record: path,
			commit: record.commit,
			contract_hash: record.contract_hash,
			build_branch: record.build_branch ?? null,
			recorded_at: record.recorded_at,
			provenance: record.provenance,
			provenance_note: record.provenance_note ?? null,
			unproven: record.unproven ?? null,
		},
	};
};

/** Why the acceptance stops at the missing proofs. With a reason given and every one
    waivable, the question that lets the developer accept without them. */
const owedRefusal = (
	place: AcceptPlace,
	owed: readonly Missing[],
	why: string | undefined,
	said: WaiverAnswer | null,
): CommandResult => {
	const missing = `${owed.length} proof${owed.length > 1 ? "s" : ""} missing at ${short(place.commit)}`;
	if (why === undefined)
		return refusal(place.file, {
			reason: `${missing}; each is the agent's to make, with the command named for it. Only for one that cannot be made here, whose test is right to pass without the slice's code, whose test cannot pass on this computer (it needs a service that is not here), or whose red rows Odin cannot tell from another test's, run this call again with --unproven "<why>" and without --evidence: it prints the question for the developer`,
			owed,
		});
	const fixed = owed.filter((m) => m.waivable === null);
	if (fixed.length > 0)
		return refusal(place.file, {
			reason: `${missing}, and --unproven cannot stand for ${fixed.map((m) => m.name).join(", ")}: make or fix it`,
			owed,
		});
	keepList(place, owed, why);
	const { note, question } = { note: "", question: null, ...said };
	return refusal(place.file, {
		reason: `${missing}, and the developer has not accepted that gap: ${note}`,
		owed,
		question,
	});
};

/** What the developer accepts without, and the yes that said so. */
type Waived = { readonly unproven: Unproven; readonly answer: Provenance };

/** What the developer answered to the question about exactly that gap; null when it cannot
    be asked: no reason is given, or a proof that is missing may not be waived. */
const saidOf = (
	place: AcceptPlace,
	owed: readonly Missing[],
	why: string | undefined,
): WaiverAnswer | null =>
	why === undefined || owed.some((m) => m.waivable === null)
		? null
		: waivedBy(place, owed, why);

/** What the developer accepts without, when they said yes to exactly that, else null. */
const waivedOf = (
	said: WaiverAnswer | null,
	owed: readonly Missing[],
	reason = "",
): Waived | null => {
	const answer = said?.answer ?? null;
	if (answer === null) return null;
	return { unproven: { proofs: owed.map((m) => m.name), reason }, answer };
};

type Options = {
	readonly check: boolean;
	readonly evidence: string | undefined;
	readonly unproven: string | undefined;
};

type Target = {
	readonly cwd: string;
	readonly sliceFile: string;
	readonly commit: string;
};

/** A place whose notes for the developer are known. */
type Placed = AcceptPlace & { readonly decisionNotes: readonly string[] };

/** `--check` found nothing missing. */
const ready = (place: Placed, waived: Waived | null): CommandResult => ({
	status: "ok",
	exitCode: 0,
	summary: [
		`ready to accept at ${short(place.commit)}: ${waived === null ? "every proof is on record" : "the developer accepted the gap"}${place.decisionNotes.length > 0 ? "." : ""}`,
		...place.decisionNotes,
	].join(" "),
	data: {
		decision: "ready",
		slice_file: place.file,
		commit: place.commit,
	},
});

/** `result` with what the developer must see before they accept (`decision_notes`). */
const withNotes = (
	result: CommandResult,
	notes: readonly string[],
): CommandResult =>
	result.status === "ok"
		? {
				...result,
				data: { ...Object(result.data), decision_notes: [...notes] },
			}
		: result;

/** The acceptance of `place` under the contract `hash`, as Odin's question names it. */
const toAccept = (place: Placed, hash: string): ToAccept => ({
	artifact: place.file,
	hash,
	commit: place.commit,
	notes: place.decisionNotes,
});

/** Why no yes may be recorded yet, or null. `--check` is about the proofs: it still says
    what the question must tell. */
const stopFor = (stop: string | null, { check }: Options): string | null =>
	check ? null : stop;

/** The acceptance of `target`: its plan, then its proofs, then the record. */
const judged = (target: Target, options: Options): Judged => {
	const { cwd, sliceFile } = target;
	const plan = planAcceptance(sliceFile, target.commit, cwd);
	if (plan.decision === "refused")
		return { result: withNotes(refusal(sliceFile, plan), []) };
	const { commit, worktree, contract } = plan;
	const asked = {
		file: sliceFile,
		commit,
		worktree,
		cwd,
		hash: contract.hash,
		approvedAt: contract.at,
	};
	const { owed, stop, notes, ...told } = missingAt(asked);
	const { decisionNotes } = told;
	const reason = stopFor(stop, options);
	if (reason !== null)
		return {
			result: withNotes(refusal(sliceFile, { reason }), decisionNotes),
		};
	const place = { ...asked, ...told };
	if (owed.length === 0 && options.unproven !== undefined)
		throw new UsageError(
			`nothing is missing at ${short(commit)}: leave --unproven out`,
		);
	const result = withNotes(decided(place, owed, options), decisionNotes);
	return {
		result: {
			...result,
			diagnostics: [...(result.diagnostics ?? []), ...notes],
		},
		toAsk: owed.length === 0 ? toAccept(place, contract.hash) : undefined,
	};
};

/** All the slice is accepted without: what an earlier acceptance lacked, and `now`. */
const gapOf = (
	kept: Unproven | undefined,
	now: Unproven | undefined,
): Unproven | undefined => {
	if (kept === undefined || now === undefined) return now ?? kept;
	return bothGaps(kept, now);
};

/** The decision once the proofs are read: refused, ready, or recorded. */
const decided = (
	place: Placed,
	owed: readonly Missing[],
	options: Options,
): CommandResult => {
	const { file: sliceFile, commit, cwd } = place;
	const { unproven: why, evidence } = options;
	const said = saidOf(place, owed, why);
	const waived = waivedOf(said, owed, why);
	if (owed.length > 0 && waived === null)
		return owedRefusal(place, owed, why, said);
	if (options.check) return ready(place, waived);
	const done = recordAcceptance(sliceFile, commit, cwd, {
		evidence,
		notes: place.decisionNotes,
		...waived,
		checked: place.isWhole === true,
		unproven: gapOf(place.kept, waived?.unproven),
	});
	const result = resultFor(sliceFile, done);
	const left = done.decision === "recorded" ? dropLists(place) : null;
	return left === null ? result : { ...result, diagnostics: [left] };
};

/** What cannot be told about the proofs, as a broken result naming what to settle. */
const tellOr = (run: () => CommandResult): CommandResult => {
	try {
		return run();
	} catch (error) {
		if (!(error instanceof Unsure)) throw error;
		return {
			status: "broken",
			summary: error.message,
			diagnostics: [...error.detail],
			next: error.next,
		};
	}
};

const refuseMore = (others: readonly string[]): void => {
	if (others.length > 0)
		throw new UsageError(
			`unexpected argument: ${others.join(" ")} (only --check takes several slices, without --unproven)`,
		);
};

const parse = (args: readonly string[]) => {
	const { values, positionals } = parseCall(args, {
		commit: { type: "string" },
		evidence: { type: "string" },
		check: { type: "boolean" },
		unproven: { type: "string" },
	});
	const { commit, evidence, check = false } = values;
	const unproven = reasonOf(values.unproven, evidence);
	const [file, ...others] = positionals;
	if (!check || unproven !== undefined) refuseMore(others);
	if (commit === "") throw new UsageError("--commit needs a value");
	return { file, others, commit, evidence, check, unproven };
};

/** The reason `--unproven` gives, or undefined without the flag. */
const reasonOf = (
	given: string | undefined,
	evidence: string | undefined,
): string | undefined => {
	if (given === undefined) return undefined;
	const reason = given.trim();
	if (reason === "")
		throw new UsageError(
			"--unproven needs the reason the proof cannot be made",
		);
	if (evidence !== undefined)
		throw new UsageError(
			"--unproven asks the developer now, so the acceptance written before is not needed: run this call again without --evidence",
		);
	return reason;
};

export const acceptCommand: Command = {
	name: "accept",
	summary:
		"Record that the developer accepted a built slice whose proofs are on record at a commit; --check only says whether they are.",
	usage: USAGE,
	judges: false,
	dataSchema: DATA_SCHEMA,
	run: (args, { cwd }) => {
		const options = parse(args);
		const filled = fillContext(
			cwd,
			{ "slice-file": options.file, candidate: options.commit },
			["slice-file", "candidate"],
			{ "slice-file": "<slice-file>", candidate: "--commit <sha>" },
		);
		const sliceFile = approvalFile(filled.values["slice-file"] ?? "", cwd);
		const commit = filled.values.candidate ?? "";
		const others = options.others.map((file) => approvalFile(file, cwd));
		const more = [...new Set(others)].filter((file) => file !== sliceFile);
		const judgedOne = (file: string): Judged =>
			judged({ cwd, sliceFile: file, commit }, options);
		const result = tellOr(() =>
			options.check
				? checkedAll(cwd, [judgedOne(sliceFile), ...more.map(judgedOne)])
				: judgedOne(sliceFile).result,
		);
		return withGuidance(result, {
			...(filled.context === undefined ? {} : { context: filled.context }),
			...(result.status === "broken"
				? {}
				: { next: acceptNext(result, () => nextOfFeature(cwd, sliceFile)) }),
		});
	},
};
