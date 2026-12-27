// next-state.ts: the rows of `odin next` (odin-next-v1) that judge one built slice and
// what follows the slices: each a function of what was read (the Look, next-read.ts),
// never of agent prose. A row is a Step: its state, stage, who moves, the exact `next`
// (a command or skill call, or `none (<who decides what>)`), one reason line and the
// gate that decides it with its evidence. What cannot be read or told is an Unsure,
// thrown: the command prints it as a broken envelope (exit 2), never as a step.
//
// Within a slice, broken or unsure comes before failed, and failed before missing:
//   gate-broken     a preflight line `broken`, or a planned proof `broken`/`unsure`, at
//                   the candidate (a person reads it, exit 1);
//   proof-failed    a planned proof `not-red`/`not-green` at the candidate (exit 1);
//   preflight-owed  no preflight line for the contract at the candidate (a command);
//   preflight-failed  that line says `changes-required` (agent work);
//   red-owed        a call of preflight's own plan with no proven record at the candidate
//                   (its behaviour proven at another commit is `stale`), or a behaviour
//                   the plan has no call for: that reprove-red line, else agent work when
//                   no runner is known, or a person's when a Test line names several tests. Also a preflight whose base nothing tells (agent
//                   work). A bad record of one call is the two rows above, but
//                   `not-red (mixed)` from an odin that did not read the cases is owed again; a
//                   run of a test the plan does not name is only a note.
// missingOf lists the same for `odin accept` (accept-gate.ts): every proof, not the first.
// After the slices (postBuild), slice-owed (its design) while the intent plans one more
// and no review of the last slice waits for a fix; else by the review whose `commit:` is
// in the last slice's range (its base, exclusive, to the head), then the validation reports of the scope's
// document: more-or-finish or flat-decision, deep-review-owed, review-cap or
// review-blocked (fix commits counted after the newest slice commit only),
// accept-before-validate (a flat design: always asked until a validation report on it
// exists), validate-owed, then the newest report by `date:` decides: validation-failed
// or pr-confirm (newest reports that disagree are an Unsure). On a merge of the target
// (target-merge.ts) only a report on the merge commit counts. Commits of Odin's own records
// (record-commits.ts) on top of a commit change none of it: they are the same work. `/odin:pr` is never an
// exit-0 step: the commit a report validated is prose.
//
// Importable: Unsure, unsure, judgeBuilt, missingOf, suiteStep, postBuild, isBlockOpen, step, short, keptText,
// Step, Built, Owed, ProofCall, Missing, Review, Ending, SliceLook, ChainLook.

import type { Unproven } from "../skills/_shared/acceptance.mjs";
import {
	groupedLines,
	joinedLines,
} from "../skills/_shared/reprove-groups.mjs";
import { UNREAD_WAYS } from "../skills/_shared/reprove-pin.mjs";
import { factOf } from "./green-half.ts";
import type { SuiteOwed } from "./hand-merge.ts";
import type { PreflightLine, Run } from "./proof-read.ts";
import { MIXED_GREEN, UNREAD_MIXED } from "./table-cases.ts";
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
	/** "" when nothing tells it: then no call can be planned before a preflight ran. */
	readonly base: string;
	readonly candidate: string;
	/** The preflight call that works these out again, or that names them. */
	readonly preflight: string;
	/** True for a fix round: only what ran on `base` itself, the commit before the fix,
	    counts for it. */
	readonly isFix?: boolean;
	/** Set when no commit says it is the round's: the fix is not made yet, or nothing can
	    prove it. Why, and what a person does. */
	readonly halt?: { readonly why: string; readonly settle: string };
};

/** A behaviour with a Test line that names several tests: their ids, and what to write on
    the line. */
type Unnamed = {
	readonly id: string;
	readonly tests: readonly string[];
	readonly fix: string;
};

/** The reads judgeBuilt needs. */
export type SliceLook = {
	/** The newest preflight line of the built contract at its candidate. */
	readonly preflight: (built: Built) => PreflightLine | null;
	/** The proof rows of the built contract, at any commit. */
	readonly rows: (built: Built) => readonly ProofRow[];
	/** Each test that ran for the built contract at its candidate. */
	readonly runs: (built: Built) => readonly Run[];
	readonly behaviours: (built: Built) => readonly Owed[];
	/** Every reprove-red call of preflight's own check for the built slice, one per test. */
	readonly calls: (built: Built) => readonly ProofCall[];
	/** The behaviours with a Test line that names several tests, and what to write on it. */
	readonly unnamed: (built: Built) => readonly Unnamed[];
	/** What the contract holds that no test answers for, a sentence each. */
	readonly untested: (built: Built) => readonly string[];
	/** Tells the caller something that changes no step. */
	readonly note: (text: string) => void;
	/** The same for what the developer must see before they accept. */
	readonly toDecide: (text: string) => void;
};

/** One reprove-red call of preflight's check, and what the record holds of it. */
type ProofCall = {
	readonly kind: "red" | "pin";
	/** The words after `odin reprove-red`; without a runner they stop before `--`. */
	readonly line: string;
	readonly hasRunner: boolean;
	/** The `--test` id, or null for a call that runs whole files. */
	readonly test: string | null;
	/** The contract's behaviours the call proves. */
	readonly behaviours: readonly string[];
	/** True when it runs on the candidate itself: ast-grep cannot read the test's file. */
	readonly isUnread: boolean;
	/** The state of its newest record at the candidate, or null with none. */
	readonly state: string | null;
	/** The red cases of that record when only some cases made its red (table-cases.ts). */
	readonly cases?: string | null;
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

type Stated = Pick<ProofRow, "behaviour" | "state"> & {
	readonly isUnread?: boolean;
};

const FAILED = /^not-(red|green)/;

/** The state of a red whose test passed on the base (proof-show.ts). */
const PASSED_ON_BASE = "not-red (passed)";

/** The step of a proof at the candidate that did not hold, a broken one before a failed
    one, or null when none is bad. */
const badStep = (rows: readonly Stated[], c7: string): Step | null => {
	const broken = rows.find(({ state }) => /^(broken|unsure)/.test(state));
	if (broken !== undefined)
		return gateBroken(`${broken.behaviour} at ${c7}: ${broken.state}`, [
			`proof: ${broken.behaviour} ${broken.state}`,
		]);
	const failed = rows.find(({ state }) => FAILED.test(state));
	if (failed === undefined) return null;
	return step({
		state: "proof-failed",
		stage: "implement",
		next: `none (a person decides on ${failed.behaviour}: ${failed.state})`,
		reason: `${failed.behaviour} did not prove at ${c7}${failed.isUnread ? `: ${UNREAD_WAYS}` : ""}`,
		gate: {
			name: "proof",
			state: "failed",
			evidence: [`proof: ${failed.behaviour} ${failed.state} at ${c7}`],
		},
	});
};

/** A proof not on record at the candidate: what it is of, and the call that makes it
    (null when preflight names none for the behaviour). */
type OwedProof = {
	readonly label: string;
	readonly kind: string;
	readonly state: string | null;
	readonly call: ProofCall | null;
	/** What to write in the contract first: no run proves it as it is written. */
	readonly fix?: string;
	/** The test that ran for a behaviour the plan names no call for. */
	readonly ran?: string;
};

/** What `call` proves, in a word or two: its behaviours, with the test when another call
    proves the same ones. */
const labelOf = (call: ProofCall, all: readonly ProofCall[]): string => {
	const named = call.behaviours.join(", ");
	const test = call.test ?? "its whole test files";
	if (named === "") return test;
	const twins = all.filter((c) => c.behaviours.join(", ") === named);
	return twins.length > 1 ? `${named} (${test})` : named;
};

/** What a behaviour the plan names no call for owes, by the tests of its name that ran:
    each one that did not hold, by itself, so that none hides another from the developer
    or from the gate; else nothing when one is proven, else its proof. A test that was not
    found says nothing of the behaviour. */
const bareProofs = (
	runs: readonly Run[],
	{ id, kind }: Owed,
): readonly OwedProof[] => {
	const ran = runs.filter(
		({ behaviour, kind: of, state }) =>
			behaviour === id &&
			of === kind &&
			state !== null &&
			!state.endsWith("(not-found)"),
	);
	const bad = ran.filter(({ state }) => state !== "proven");
	if (bad.length === 0)
		return ran.length > 0 ? [] : [{ label: id, kind, state: null, call: null }];
	return bad.map(({ test, state }) => ({
		label: bad.length > 1 ? `${id} (${test})` : id,
		kind,
		state,
		call: null,
		ran: test,
	}));
};

/** The behaviours whose Test line names several tests that are not all proven: which of
    them stands for it is then the developer's to say. All proven, it does not matter. */
const unnamedIn = (
	look: SliceLook,
	built: Built,
	calls: readonly ProofCall[],
): readonly Unnamed[] => {
	const isProvenTest = (test: string): boolean => {
		const own = calls.filter((c) => c.test === test);
		return own.length > 0 && own.every((c) => c.state === "proven");
	};
	return look.unnamed(built).filter(({ tests }) => !tests.every(isProvenTest));
};

/** True when `call` runs one of the tests of an unnamed behaviour, and only for it: the
    behaviour owes a name then, not that run. */
const isCandidate = (
	{ test, behaviours }: ProofCall,
	unnamed: readonly Unnamed[],
): boolean =>
	unnamed.some(
		({ id, tests }) =>
			tests.includes(test ?? "") && behaviours.every((b) => b === id),
	);

/** `<contract> <what>: red in 1 of 3 cases: ...` for each proven red of the built slice that
    only some cases of a table made, plain sentences for the developer who accepts:
    they see which rows they were, since an old row that failed by chance reads as a red
    too. The one place that says it. None while nothing tells the slice's base or commit: its
    proofs cannot be planned then. */
const redInCases = (look: SliceLook, built: Built): string[] => {
	if (built.base === "" || built.halt !== undefined) return [];
	const calls = look.calls(built);
	const said = (label: string, cases: string | null | undefined): string[] =>
		cases ? [`${built.contract} ${label}: ${cases}.`] : [];
	const planned = new Set(calls.flatMap((c) => c.behaviours));
	return [
		...calls
			.filter((call) => call.state === "proven")
			.flatMap((call) => said(labelOf(call, calls), call.cases)),
		...look
			.runs(built)
			.filter((r) => r.state === "proven" && !planned.has(r.behaviour))
			.filter((r) => calls.every((c) => c.test !== r.test))
			.flatMap((r) => said(`${r.behaviour} (${r.test})`, r.cases)),
	];
};

/** Notes each run of `others` as one that decides nothing, and what would. */
const noteOthers = (
	look: SliceLook,
	built: Built,
	others: readonly Run[],
): void => {
	for (const { test, kind, state } of others) {
		const whole = look
			.calls(built)
			.find((c) => test.startsWith(`${c.test}[`))?.test;
		look.note(
			`${built.contract}: the ${kind} of ${test} (${state ?? "not told"}) counts for nothing: ${whole === undefined ? "the preflight lists no such proof" : `one case does not show the others, so prove ${whole}, whose run counts its red cases`}`,
		);
	}
};

/** Every red and pin the built slice owes: first each behaviour whose Test line names
    several tests (unnamedIn), then each other call of preflight's plan whose own record
    at the candidate is not proven, then each behaviour the plan names no call for. A call
    counts by its test, not by its behaviour: a behaviour with tests in two files owes
    both runs. A run of any other test (a title typed wrong, a helper's test) decides
    nothing: it is only noted. The proven reds that only some cases made, and what the
    contract holds that no test answers for, go to the developer who accepts. */
const owedProofs = (look: SliceLook, built: Built): OwedProof[] => {
	for (const said of look.untested(built))
		look.toDecide(`${built.contract}: ${said}.`);
	for (const said of redInCases(look, built)) look.toDecide(said);
	const calls = look.calls(built);
	const planned = new Set(calls.flatMap((c) => c.behaviours));
	const runs = look.runs(built);
	const behaviours = look.behaviours(built);
	const bare = behaviours.filter(
		(b) => b.kind !== "none" && !planned.has(b.id),
	);
	const unnamed = unnamedIn(look, built, calls);
	const isOwn = (run: Run): boolean =>
		calls.some((c) => c.test === run.test && c.kind === run.kind) ||
		bare.some((b) => b.id === run.behaviour);
	noteOthers(
		look,
		built,
		runs.filter((run) => !isOwn(run)),
	);
	const all: OwedProof[] = [
		...unnamed.map(({ id, fix }) => ({
			label: id,
			kind: behaviours.find((b) => b.id === id)?.kind ?? "red",
			state: null,
			call: null,
			fix,
		})),
		...calls
			.filter((call) => !isCandidate(call, unnamed))
			.map((call) => ({
				label: labelOf(call, calls),
				kind: call.kind,
				state: call.state,
				call,
			})),
		...bare.flatMap((b) => bareProofs(runs, b)),
	];
	return all.filter((o) => o.state !== "proven");
};

/** The proven row, at another commit, of what `owed` is of. */
const olderOf = (
	rows: readonly ProofRow[],
	{ call, label }: OwedProof,
	{ candidate }: Built,
) =>
	rows.find(
		(r) =>
			isProven(r) &&
			r.commit !== candidate &&
			(call?.behaviours ?? [label]).includes(r.behaviour),
	);

const owedLine = (
	rows: readonly ProofRow[],
	owed: OwedProof,
	built: Built,
): string => {
	const c7 = short(built.candidate);
	const again = isUnreadMixed(owed)
		? ", by an older odin that did not read its cases: the same run again may prove it"
		: "";
	if (owed.state !== null)
		return `${owed.label}: ${owed.kind} ${owed.state} at ${c7}${again}`;
	const older = olderOf(rows, owed, built);
	return older === undefined
		? `${owed.label}: no ${owed.kind} at ${c7}`
		: `${owed.label}: ${owed.kind} proven at ${short(older.commit)}, not at ${c7}`;
};

/** What a person does about a Test line that names several tests. */
const nameTest = (file: string, fix: string): string =>
	`${fix}; do it in ${file}, then the developer approves the contract again`;

/** What makes the first proof owed: preflight's own call, with the others owed that the same
    run proves (reprove-groups.mjs), or who works on the file. */
const nextOf = (file: string, owed: readonly OwedProof[]): string => {
	const [first] = owed;
	if (first?.fix !== undefined) return `none (${nameTest(file, first.fix)})`;
	if (!first?.call?.hasRunner) return implement(file);
	const lines = owed.flatMap(({ call, fix }) =>
		call !== null && fix === undefined ? [call.line] : [],
	);
	return `odin reprove-red ${groupedLines(lines)[0]}`;
};

/** True for a planned red whose record is from before Odin read the cases of a `mixed` test
    (proof-show.ts): the same call may prove it now, so it is owed again. */
const isUnreadMixed = ({ state, call }: OwedProof): boolean =>
	state === UNREAD_MIXED && call !== null;

/** The step of a planned proof that ran at the candidate and did not hold. */
const badProof = (owed: readonly OwedProof[], c7: string): Step | null =>
	badStep(
		owed.flatMap((one) => {
			const { label, state, call } = one;
			return state === null || isUnreadMixed(one)
				? []
				: [{ behaviour: label, state, isUnread: call?.isUnread === true }];
		}),
		c7,
	);

const owedStep = (
	look: SliceLook,
	built: Built,
	owed: readonly OwedProof[],
): Step | null => {
	const c7 = short(built.candidate);
	const rows = look.rows(built);
	const [first] = owed;
	if (first === undefined) return null;
	const evidence = owed.map((o) => owedLine(rows, o, built));
	const stale = owed.some((o) => olderOf(rows, o, built) !== undefined);
	return step({
		state: "red-owed",
		stage: "implement",
		next: nextOf(built.file, owed),
		reason: `${first.label} owes its ${first.kind} at ${c7}`,
		gate: { name: "proof", state: stale ? "stale" : "pending", evidence },
	});
};

/** The step of a built slice with no preflight at its candidate. With no base told the
    call has a part to fill in, so it is an agent's step and no command. */
const noPreflight = (built: Built): Step => {
	const c7 = short(built.candidate);
	const reason = `the candidate ${c7} has no preflight yet`;
	const gate: Gate = {
		name: "preflight",
		state: "pending",
		evidence: [
			`proof: no preflight line for ${built.feature ?? "-"} ${built.contract} at ${c7}`,
		],
	};
	if (built.base === "")
		return step({
			state: "red-owed",
			stage: "implement",
			next: implement(built.file),
			reason: `${reason}, and nothing names its base`,
			gate,
		});
	return step({
		state: "preflight-owed",
		stage: "implement",
		next: built.preflight,
		reason,
		gate,
	});
};

const preflightStep = (
	built: Built,
	line: PreflightLine | null,
): Step | null => {
	const c7 = short(built.candidate);
	if (line === null) return noPreflight(built);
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

/** The preflight line that counts for the built slice. With no base told, a line that
    passed tells no plan of proofs, so the preflight is owed again, on a named base. */
const countedLine = (look: SliceLook, built: Built): PreflightLine | null => {
	const line = look.preflight(built);
	const isBad = ["broken", "changes-required"].includes(line?.verdict ?? "");
	return built.base === "" && !isBad ? null : line;
};

/** The step of a fix round no commit says it is of. */
const haltStep = (
	{ contract }: Built,
	{ why, settle }: NonNullable<Built["halt"]>,
): Step =>
	step({
		state: "red-owed",
		stage: "implement",
		next: `none (${settle})`,
		reason: `${contract} owes its proofs: ${why}`,
		gate: { name: "proof", state: "pending", evidence: [why] },
	});

/** The step a built slice owes at its candidate, or null when its gates pass. */
export const judgeBuilt = (look: SliceLook, built: Built): Step | null => {
	if (built.halt !== undefined) return haltStep(built, built.halt);
	const c7 = short(built.candidate);
	const line = countedLine(look, built);
	if (line?.verdict === "broken")
		return gateBroken(`the broken preflight at ${c7}: ${line.summary}`, [
			`proof ${line.where}: preflight broken: ${line.summary}`,
		]);
	const preflight = preflightStep(built, line);
	// With the preflight still owed, the plan is worked out only for proofs that ran.
	const isPlanned =
		built.base !== "" && (preflight === null || look.runs(built).length > 0);
	const owed = isPlanned ? owedProofs(look, built) : [];
	return badProof(owed, c7) ?? preflight ?? owedStep(look, built, owed);
};

/** The step after a merge of the target solved by hand (hand-merge.ts): the full suite runs
    there, or, when it failed, the merge is repaired. */
export const suiteStep = ({ isRed, run, why, cause }: SuiteOwed): Step =>
	isRed
		? step({
				state: "suite-failed",
				stage: "implement",
				next: `none (${run})`,
				reason: why,
				gate: { name: "suite", state: "failed", evidence: [why] },
			})
		: step({
				state: "suite-owed",
				stage: "implement",
				next: run,
				reason: why,
				gate: { name: "suite", state: "pending", evidence: [cause] },
			});

/** One proof an acceptance still needs: what is missing, what makes it, and whether the
    developer may accept without it: `unmade`, it could not be made here; `green`, its test
    passed without the slice's code, so no red exists for it as written (odin#101);
    `red`, its test does not pass on the slice's commit in a clean copy, which is also how a
    test looks whose database or service this computer lacks (green-half.ts); `failed`, the
    full suite after a merge solved by hand ran and is red (hand-merge.ts); `mixed`, some
    cases of its test were red without the slice's code, Odin cannot tell whether they are
    its red, and none fails on the slice's commit (table-cases.ts MIXED_GREEN).
    null, they may not: a preflight, and a proof that ran and went wrong any other way. */
export type Missing = {
	readonly what: string;
	/** What it is of, with no commit: the words for the developer. */
	readonly name: string;
	readonly run: string;
	readonly waivable: "unmade" | "green" | "red" | "failed" | "mixed" | null;
	/** What the record says happened, for the question to the developer; absent when no run
	    is on record. */
	readonly told?: string;
	/** The behaviours it is of, and its test (`<path>::<title>`) when one is known. */
	readonly about?: {
		readonly contract: string;
		readonly behaviours: readonly string[];
		readonly test?: string;
	};
};

const aboutOf = (
	{ contract }: Built,
	{ label, call, ran }: OwedProof,
): NonNullable<Missing["about"]> => {
	const test = call === null ? ran : call.test;
	return {
		contract,
		behaviours: call?.behaviours ?? [label.replace(/ \(.*$/s, "")],
		...(test == null ? {} : { test }),
	};
};

const TOLD_MAX = 400;
/** A table tells its red rows, their failures and why Odin cannot tell. */
const TABLE_MAX = 1200;

const isMixedGreen = ({ state }: OwedProof): boolean =>
	state?.startsWith(MIXED_GREEN) === true;

/** The why in the recorded state of a proof that ran, or undefined. */
const whyIn = (owed: OwedProof): string | undefined =>
	isMixedGreen(owed)
		? owed.state?.slice(MIXED_GREEN.length, -1)
		: /^(?:not-green|unsure|broken) \((.*)\)$/s.exec(owed.state ?? "")?.[1];

/** What happened, out of the recorded state of a proof: its why, without the way on. */
const toldOf = (owed: OwedProof): Pick<Missing, "told"> => {
	const why = whyIn(owed);
	if (why === undefined) return {};
	const fact = factOf(why).replace(/\s+/g, " ");
	const most = isMixedGreen(owed) ? TABLE_MAX : TOLD_MAX;
	return { told: fact.length > most ? `${fact.slice(0, most)}...` : fact };
};

/** What a slice was accepted without before, in words. */
export const keptText = ({ proofs, reason }: Unproven): string =>
	`accepted before without proof of ${proofs.join(", ")}: ${reason}`.replace(
		/\s+/g,
		" ",
	);

const RUNNER =
	"-- <the project's test runner, with {report} and {tests} in its arguments>";

/** What makes the proof `owed`: preflight's own call, completed by hand when no runner is
    known, or the form of one. */
const callOf = (built: Built, { label, kind, call }: OwedProof): string => {
	if (call !== null)
		return `odin reprove-red ${call.line}${call.hasRunner ? "" : ` ${RUNNER}`}`;
	const pin = kind === "pin" ? " --expect green" : "";
	return `odin reprove-red --slice-file ${built.file} --slice ${built.contract}${pin} --commit ${built.candidate} --base ${built.base} --test <the test of ${label}, as path::title> ${RUNNER}`;
};

/** The same call, after the fix it needs when the test ran and did not hold: running it
    again alone would say the same. */
const runOf = (built: Built, owed: OwedProof): string => {
	if (owed.fix !== undefined) return nameTest(built.file, owed.fix);
	const call = callOf(built, owed);
	if (isMixedGreen(owed))
		return `when its rows can be told apart, do that and prove it again: ${call}; else the developer decides: odin accept with --unproven "<why the red rows are this slice's>"`;
	const ways = owed.call?.isUnread ? UNREAD_WAYS : "fix the test or the code";
	const again = isNotGreen(owed)
		? "when the test needs an ignored file, a build or a service, make it in the command"
		: "only when the run itself went wrong";
	return waitsForFix(owed)
		? `${ways}, commit, and prove the new commit; ${again}, run again: ${call}`
		: call;
};

/** `owed` with each call that only has to run joined with the others that make the same run
    (reprove-groups.mjs). One whose test ran and failed keeps its own: it waits for a fix. */
const withJoinedCalls = (owed: readonly OwedProof[]): OwedProof[] => {
	const lines = owed
		.filter((o) => !waitsForFix(o))
		.flatMap(({ call }) => call?.line ?? []);
	const lineFor = new Map(joinedLines(lines).map((to, i) => [lines[i], to]));
	return owed.map((o) => {
		if (o.call === null) return o;
		const { line } = o.call;
		return { ...o, call: { ...o.call, line: lineFor.get(line) ?? line } };
	});
};

/** True for a proof whose test ran and did not hold: the same call says the same again. */
const waitsForFix = (owed: OwedProof): boolean =>
	hasFailed(owed) && !isUnreadMixed(owed);

/** True for a red whose test did not pass on the slice's commit. */
const isNotGreen = ({ kind, state }: OwedProof): boolean =>
	kind === "red" && state?.startsWith("not-green") === true;

const hasFailed = ({ state }: OwedProof): boolean => FAILED.test(state ?? "");

const waivableOf = (owed: OwedProof): Missing["waivable"] => {
	if (owed.fix !== undefined) return null;
	if (owed.state === PASSED_ON_BASE) return "green";
	if (isMixedGreen(owed)) return "mixed";
	if (isNotGreen(owed)) return "red";
	return hasFailed(owed) ? null : "unmade";
};

const PREFLIGHT_FIX: { readonly [state: string]: string } = {
	"gate-broken": "fix what the preflight names, then ",
	"preflight-failed": "fix the findings and commit, then ",
};

const missingPreflight = (built: Built, owed: Step): Missing => ({
	what: `${built.contract}: ${owed.reason}`,
	name: `${built.contract}: preflight`,
	run: `${PREFLIGHT_FIX[owed.state] ?? ""}${built.preflight}`,
	waivable: null,
});

/** Each red and pin that the built slice still owes. */
const missingProofs = (look: SliceLook, built: Built): Missing[] => {
	const rows = look.rows(built);
	return withJoinedCalls(owedProofs(look, built)).map((o) => ({
		what: `${built.contract} ${owedLine(rows, o, built)}`,
		name: `${built.contract} ${o.label} (${o.kind})`,
		run: runOf(built, o),
		waivable: waivableOf(o),
		about: aboutOf(built, o),
		...toldOf(o),
	}));
};

/** The preflight that never ran, of a slice accepted before, with the proofs that are owed
    behind it: else the preflight would seem to bring them (odin#124). With no base told
    they cannot be planned, so it says that they follow. */
const unseen = (look: SliceLook, built: Built, first: Missing): Missing[] =>
	built.base === ""
		? [
				{
					...first,
					what: `${first.what}; the reds and pins it lists are owed too`,
				},
			]
		: [first, ...missingProofs(look, built)];

/** Everything a program has still to see of the built slice before it is accepted, by
    judgeBuilt's own judgement: none exactly when that owes no step. A new slice is told its
    preflight first and the proofs after it; one that `isAgain`, accepted before, all at
    once. */
export const missingOf = (
	look: SliceLook,
	built: Built,
	isAgain = false,
): Missing[] => {
	const owed = judgeBuilt(look, built);
	if (owed === null) return [];
	const { contract, halt } = built;
	if (halt !== undefined)
		return [
			{
				what: owed.reason,
				name: `${contract}: ${halt.why}`,
				run: halt.settle,
				waivable: null,
			},
		];
	const line = countedLine(look, built);
	if (line !== null && !["broken", "changes-required"].includes(line.verdict))
		return missingProofs(look, built);
	const first = missingPreflight(built, preflightStep(built, line) ?? owed);
	return line === null && isAgain ? unseen(look, built, first) : [first];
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
	/** The commit under those of Odin's own records on top of `commit`: what a review or
	    a validation of it read (record-commits.ts). */
	readonly workOf: (commit: string) => string;
	/** The fix commits (a `Review:` trailer) at the top of base..head, newest first, any
	    commit of Odin's own records among them left out. */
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
	/** The work a review of which covers `head`, newest first (target-merge.ts
	    coveredWork); `head` alone when left out. */
	readonly covered?: readonly string[];
	/** Every merge of the target in base..head: a validation before one does not count. */
	readonly merges?: readonly string[];
	readonly fast: boolean;
	readonly toAccept: readonly string[];
	/** The first slice the intent still plans and nobody designed, or null. */
	readonly later: string | null;
	/** True when the caller asks what comes next if `toAccept` were accepted (next.ts). */
	readonly isSupposed?: boolean;
};

const covered = (end: Ending): readonly string[] => end.covered ?? [end.head];

/** The commits a validation of the head may name, for the developer who compares them. */
const validatedAt = (end: Ending): string => {
	const [work = end.head] = covered(end);
	return work === end.head
		? end.head.slice(0, 12)
		: `${work.slice(0, 12)} or a later commit that only adds Odin's own records`;
};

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
		next:
			end.fast && end.toAccept.length > 0
				? `none (the developer accepts the combined result at ${acceptedAt(end)}, or drafts another slice)`
				: `none (the developer decides: another slice with /odin:design ${end.folder}, or /odin:deep-review)`,
		reason:
			"every slice is finished, and later_slices in the intent names no other",
		gate: null,
	});

/** The design of the next planned slice, once every slice before it is accepted. Its
    contract is the developer's to approve. */
const laterOwed = (end: Ending): Step | null => {
	const { later, toAccept, isSupposed = false } = end;
	const waits = toAccept.length > 0;
	if (later === null) return null;
	if (waits && !isSupposed) return null;
	const before = waits
		? `${toAccept.join(", ")} would be accepted`
		: "every slice file is accepted";
	return step({
		state: "slice-owed",
		stage: "design",
		next: designOf(end, later),
		reason: `${before}, and the intent plans ${later}, which has none`,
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
			next: `none (${newest.file} says pass, but which commit it validated is prose (candidate_revision); the developer confirms it is ${validatedAt(end)}, then /odin:pr ${end.doc})`,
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
		? `, or /odin:pr ${end.doc} if ${newest.file} already validated ${validatedAt(end)}`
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
	// The plan names no other slice, so what is recommended is the review of the whole.
	if (end.kind === "feature")
		return end.isSupposed === true
			? deepReviewOwed(look, end, [])
			: moreOrFinish(end);
	if (look.validations(end.doc).length === 0) return flatDecision();
	return deepReviewOwed(look, end, []);
};

/** The reviews of commits in the range: past `base`, reaching `head`. One that found
    blockers in the work of the base itself, where the slice before it stands, is not
    closed by the next slice. */
const reviewsIn = (
	look: ChainLook,
	end: Pick<Ending, "base" | "head">,
): Review[] => {
	const isPast = ({ sha, status }: Review): boolean =>
		!look.reaches(sha, end.base) ||
		(status !== "clear" && look.workOf(sha) === look.workOf(end.base));
	return look
		.reviews()
		.filter((r) => look.reaches(r.sha, end.head) && isPast(r));
};

/** True when a review in the range found blockers and no clear one of later work came
    after it. */
const hasOpenBlock = (look: ChainLook, inRange: readonly Review[]): boolean => {
	const clear = inRange.filter((r) => r.status === "clear");
	return inRange.some(
		({ sha, status }) =>
			status !== "clear" &&
			!clear.some(
				(c) =>
					look.workOf(c.sha) !== look.workOf(sha) && look.reaches(sha, c.sha),
			),
	);
};

/** True when a review that found blockers in the work of `base`..`until` still waits for a
    clear one, up to `head`. */
export const isBlockOpen = (
	look: ChainLook,
	range: Pick<Ending, "base" | "head"> & { readonly until: string },
): boolean =>
	hasOpenBlock(
		look,
		reviewsIn(look, range).filter(
			(r) => r.status === "clear" || look.reaches(r.sha, range.until),
		),
	);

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
    conflict: what was settled about its reviews stays settled. An open block on the work
    they cover is never settled by a validation. */
const isOnlyMerged = (
	look: ChainLook,
	end: Ending,
	inRange: readonly Review[],
): boolean => {
	const works = covered(end);
	if (works.length === 1 || end.later !== null) return false;
	if (end.toAccept.length > 0) return false;
	const covering = inRange.filter((r) => works.includes(look.workOf(r.sha)));
	if (hasOpenBlock(look, covering)) return false;
	return look.validations(end.doc).some(({ commit, verdict }) => {
		const work = commit ? look.workOf(commit) : "";
		return works.includes(work) && (work === works[0] || verdict === "pass");
	});
};

/** The reviews of the newest reviewed work among those that cover the head: every one of
    that work, whatever records were committed between them. */
const reviewsAtHead = (
	look: ChainLook,
	end: Ending,
	inRange: readonly Review[],
): Review[] => {
	const at = covered(end).find((work) =>
		inRange.some((r) => look.workOf(r.sha) === work),
	);
	return inRange.filter((r) => look.workOf(r.sha) === at);
};

/** The step after the slices: by the reviews in the last slice's range, then the design
    of the next planned slice, then the validation reports of the scope's document. */
export const postBuild = (look: ChainLook, end: Ending): Step => {
	const inRange = reviewsIn(look, end);
	if (isOnlyMerged(look, end, inRange)) return validationStep(look, end);
	const atHead = reviewsAtHead(look, end, inRange);
	if (atHead.length === 0) return noneAtHead(look, end, inRange);
	const owed = reviewedStep(look, end, atHead) ?? laterOwed(end);
	if (owed !== null) return owed;
	if (end.toAccept.length > 0) return acceptBeforeValidate(end);
	if (end.kind === "design" && look.validations(end.doc).length === 0)
		return acceptFlat(end);
	return validationStep(look, end);
};
