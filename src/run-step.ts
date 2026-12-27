// run-step.ts: what `odin run` (run.ts) does for one answer of `odin next`. Only an
// answer it knows whole may start anything: the closed shape next.ts gives, a state of
// the list below, who that state is for, the exit code that goes with it, and then
//   command   `odin preflight`, `odin reprove-red` or the full suite through `odin queue`,
//             its words read into a list of arguments (never a shell);
//   agent     one call of the five skills below, the whole text, as a session's prompt;
//   person    the decision, which starts nothing.
// Everything else is a Stopped (exit 2): an unknown state, who, field, command or skill.
// So no approval, acceptance, push, merge or pull request can start here, whatever
// `odin next` says.
//
// Importable: planOf, STATES, QUESTION_OPEN, Stopped, WhichFeature, Plan, Work, Answer.

import { shellWords } from "../skills/_shared/shell-word.mjs";
import type { Command, Envelope, ExitCode } from "./contract.ts";
import { validate } from "./json-schema-check.ts";
import { nextCommand } from "./next.ts";
import { ASK_WITH, SUPPOSED, type Where } from "./next-parts.ts";
import { PICK_FEATURE } from "./next-scope.ts";
import { BASE_MARK, type Step } from "./next-state.ts";
import { preflightCommand } from "./preflight.ts";
import { reproveRedCommand } from "./reprove-red.ts";
import { suiteRun } from "./run-suite.ts";

/** Why `odin run` cannot go on (exit 2), and what to do about it. */
export class Stopped extends Error {
	override name = "Stopped";
	readonly detail: readonly string[];
	/** Whether a session broke off for want of a connection (run-outage.ts). */
	outage: "known" | "words" | null = null;
	/** The command that comes next, when it is known. */
	readonly next: string | undefined;
	constructor(why: string, detail: readonly string[] = [], next?: string) {
		super(why);
		this.detail = detail;
		this.next = next;
	}
}

/** `odin next` cannot tell which of several features on the branch is meant. */
export class WhichFeature extends Stopped {}

type Starter = "command" | "agent";

const AGENT: readonly Starter[] = ["agent"];
const PERSON: readonly Starter[] = [];

/** The state of a worktree where a question that is not `odin run`'s may be open. */
export const QUESTION_OPEN = "question-open";

/** Every state `odin next` gives, with who may be started for it; each of them may also
    be a person's step, which starts nothing. */
export const STATES: { readonly [state: string]: readonly Starter[] } = {
	"accept-again": PERSON,
	"accept-before-validate": PERSON,
	"accept-owed": PERSON,
	approve: PERSON,
	"brief-unfinished": AGENT,
	"build-owed": AGENT,
	"continue-or-accept": PERSON,
	"contract-invalid": AGENT,
	"deep-review-owed": AGENT,
	"design-owed": AGENT,
	draft: PERSON,
	"flat-decision": PERSON,
	"gate-broken": PERSON,
	"more-or-finish": PERSON,
	"new-or-old-work": PERSON,
	"night-choice": PERSON,
	"pr-confirm": PERSON,
	"preflight-failed": AGENT,
	"preflight-owed": ["command"],
	"proof-failed": PERSON,
	[QUESTION_OPEN]: PERSON,
	"re-approve": PERSON,
	"red-owed": ["command", "agent"],
	"research-owed": AGENT,
	"review-blocked": AGENT,
	"review-cap": PERSON,
	"review-or-accept": PERSON,
	"slice-owed": AGENT,
	"slices-apart": PERSON,
	start: PERSON,
	"suite-failed": PERSON,
	"suite-owed": ["command"],
	"validate-owed": AGENT,
	"validation-failed": PERSON,
};

const COMMANDS: { readonly [name: string]: Command } = {
	preflight: preflightCommand,
	queue: suiteRun,
	"reprove-red": reproveRedCommand,
};

const SKILL_CALL =
	/^\/odin:(?:design|research|implement|deep-review|validate)(?: [^\r\n]+)?$/;

export type Answer = {
	readonly envelope: Envelope;
	readonly exitCode: ExitCode;
};

/** A step that starts something. */
export type Work = (
	| {
			readonly kind: "command";
			readonly name: string;
			readonly command: Command;
			readonly args: readonly string[];
	  }
	| { readonly kind: "agent"; readonly stage: string }
) & { readonly next: string };

export type Plan = (
	| Work
	| {
			readonly kind: "person";
			readonly decision: string;
			readonly next: string;
	  }
) & {
	readonly state: string;
	/** The feature and slice, or the scope, as the printed lines name the work. */
	readonly label: string;
	readonly feature: string | null;
	/** The slice file of the step, as `odin next` gives it; null without one. */
	readonly slice_file: string | null;
	/** The files that a yes to an approval stop covers, from the home of `.odin/`; absent
	    for any other step. */
	readonly toApprove?: readonly string[];
	/** The records that decide the step, as `odin next` names them. */
	readonly evidence: readonly string[];
	/** What the developer must see before they accept, as `odin next` lists it. */
	readonly decisionNotes: readonly string[];
	/** After a night: what the slice does and how to try it, which its question begins
	    with; null for none. */
	readonly lead: string | null;
	/** What `odin next` was asked to suppose for it (next.ts); empty by day. */
	readonly supposed: readonly string[];
	/** The product choices of the night that come before the developer's yes, by number:
	    those they said nothing of, and those they turned round (night-notes.ts). */
	readonly choices: {
		readonly open: readonly number[];
		readonly turned: readonly number[];
	};
	/** What the session of the step is told besides its call; absent for nothing. */
	readonly told?: string;
	/** The same for two answers that are the same step. */
	readonly key: string;
	/** Which of two bases the step counts from, when one was passed over. */
	readonly base: string | null;
	/** Why the full suite is owed still, the runs that do not count named; null for any
	    other step. No part of the key: one more such run moves nothing on. */
	readonly owes: string | null;
};

const SUITE_OWED = "suite-owed";

/** A checked answer: its data, with its `next`. */
type Data = Where &
	Step & {
		readonly decision_notes: readonly string[];
		readonly night_choices?: Plan["choices"];
		readonly night_lead?: string;
	};

const unknown = (why: string): Stopped =>
	new Stopped(`odin run does not know this answer of odin next: ${why}`);

/** Throws unless the state is known and its exit code fits who acts. */
const checkStarter = (
	{ state, who }: Pick<Data, "state" | "who">,
	exitCode: ExitCode,
): void => {
	if (!Object.hasOwn(STATES, state))
		throw unknown(`state ${JSON.stringify(state)}`);
	if ((who === "human") !== (exitCode === 1))
		throw unknown(`who ${who} with exit ${exitCode}`);
};

/** The step of a checked answer, its fields known to have the types next.ts gives. */
const readData = ({ envelope, exitCode }: Answer): Data => {
	if (exitCode === 2 || envelope.status === "broken") {
		const isWhich = envelope.next === `none (${PICK_FEATURE})`;
		throw new (isWhich ? WhichFeature : Stopped)(
			`odin next: ${envelope.summary}`,
			envelope.diagnostics.slice(1),
		);
	}
	const [error] = validate(envelope.data, nextCommand.dataSchema, "data");
	if (error !== undefined) throw unknown(error);
	const data = envelope.data as Omit<Data, "next">;
	checkStarter(data, exitCode);
	return { ...data, next: envelope.next ?? "" };
};

const refused = ({ next, state, who }: Data): Stopped =>
	new Stopped(
		`odin next says ${JSON.stringify(next)} for a ${who} at ${state}, which odin run never starts`,
	);

const commandOf = (data: Data): Work => {
	const { next } = data;
	const [odin, name = "", ...args] = shellWords(next);
	const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
	if (odin !== "odin" || command === undefined) throw refused(data);
	return { kind: "command", next, name, command, args };
};

const workOf = (data: Data): Work => {
	const { who, next } = data;
	if (who === "human" || !STATES[data.state]?.includes(who))
		throw refused(data);
	if (who === "command") return commandOf(data);
	if (!SKILL_CALL.test(next)) throw refused(data);
	return { kind: "agent", next, stage: data.stage };
};

const PERSON_NEXT = /^none \((.+)\)$/s;

const personOf = (data: Data) => {
	const { next, state, reason } = data;
	const decision = PERSON_NEXT.exec(next)?.[1]?.replace(ASK_WITH, "");
	if (decision === undefined) throw refused(data);
	// Its reason holds the way out when the window that asked is gone.
	const isOpen = state === QUESTION_OPEN;
	return {
		kind: "person",
		next,
		decision: isOpen ? `${decision}: ${reason}` : decision,
	} as const;
};

/** A flat design names no place where it was built, so one that is merged can read as
    owed: not taken in this version. */
const refuseFlat = (data: Data): void => {
	if (data.scope !== "design" || data.state === "new-or-old-work") return;
	throw new Stopped(
		`odin run does not take a flat design (${data.slice_file}): follow odin next by hand, or plan the work as a feature with /odin:design`,
	);
};

const baseNote = ({ diagnostics }: Envelope): string | null =>
	diagnostics
		.find((line) => line.startsWith(BASE_MARK))
		?.slice(BASE_MARK.length) ?? null;

const supposedIn = ({ diagnostics }: Envelope): string[] =>
	diagnostics
		.filter((line) => line.startsWith(SUPPOSED))
		.map((line) => line.slice(SUPPOSED.length));

/** The slice of the step: the one `odin next` is at, or the one that has no file yet and
    is only named at the end of its design call; null for a step of the whole feature. */
const sliceOf = ({ slice, state, next }: Data): string | null => {
	if (slice !== null || state !== "slice-owed") return slice;
	return /\.md["']? (\S+)$/.exec(next)?.[1] ?? null;
};

/** The files of an approval stop: its gate names them, `<file>: <what it waits for>`
    (next-parts.ts). */
const toApproveOf = ({ gate }: Data): Pick<Plan, "toApprove"> =>
	gate?.name === "approval"
		? { toApprove: gate.evidence.map((line) => line.replace(/: [a-z-]+$/, "")) }
		: {};

/** What to do for `odin next`'s answer (see the header). */
export const planOf = (answer: Answer): Plan => {
	const data = readData(answer);
	refuseFlat(data);
	const { next, feature, slice, scope, state, gate, reason, slice_file } = data;
	const owes = state === SUITE_OWED ? reason : null;
	const why = owes === null ? reason : null;
	return {
		...(data.who === "human" ? personOf(data) : workOf(data)),
		state,
		feature,
		slice_file,
		...toApproveOf(data),
		evidence: gate?.evidence ?? [],
		decisionNotes: data.decision_notes,
		supposed: supposedIn(answer.envelope),
		lead: data.night_lead ?? null,
		choices: data.night_choices ?? { open: [], turned: [] },
		label: [feature ?? scope, sliceOf(data)]
			.filter((part) => part !== null)
			.join(" "),
		key: JSON.stringify([state, feature, slice, next, why, gate?.evidence]),
		base: baseNote(answer.envelope),
		owes,
	};
};
