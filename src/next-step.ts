// next-step.ts: the one next step a command names in its envelope's `next` (contract.ts
// prints it as the last `NEXT:` line): an exact command, or `none (<why>)` when a person
// has to decide, or the work is not a command (fixing findings). Each is derived from the
// result the command reached, never from a fixed happy path:
//   preflight    findings -> none (fix them); a red re-proof line -> `odin reprove-red`
//                with it; else -> `odin packet --mode candidate`;
//   reprove-red  a rerun call -> `odin reprove-red` with it; acceptable -> `odin packet
//                --mode candidate`; anything else -> none (what was not proven);
//   accept       recorded -> the accepted feature's next step; ready -> none (the developer
//                is asked); refused -> the first missing proof's command, or none (why);
//   status       its next action (status-next.ts) as a command or none (who decides);
//   doctor       every check ok -> `odin status`; else none (the checks to settle).
// A command line carries only the arguments the caller gave, never the ones worked out
// (call-context.ts): the next command works them out again from the same state, so the
// line stays short enough for any shell.
//
// Importable: preflightNext, reproveNext, acceptNext, statusNext, doctorNext.

import { shellLine } from "../skills/_shared/shell-word.mjs";
import type { Filled, Need } from "./call-context.ts";
import type { CommandResult } from "./contract.ts";
import type { Next } from "./status-next.ts";

type Data = { readonly [field: string]: unknown };

/** The data of an ok result, or null for a broken one. */
const dataOf = (result: CommandResult): Data | null =>
	result.status === "ok" ? (result.data as Data) : null;

const listOf = (data: Data, field: string): readonly string[] => {
	const value = data[field];
	return Array.isArray(value) ? (value as string[]) : [];
};

const CARRIED: readonly Need[] = ["slice-file", "base", "candidate"];

/** `--<need> <value>` for each value the caller gave, in a fixed order. */
const carried = (filled: Filled): string[] =>
	CARRIED.flatMap((need) => {
		const value = filled.values[need];
		return value === undefined || filled.inferred.has(need)
			? []
			: [`--${need}`, value];
	});

const candidatePacket = (words: readonly string[]): string =>
	shellLine(["odin", "packet", "--mode", "candidate", ...words]);

/** After `odin preflight`; undefined for a broken result. */
export const preflightNext = (
	result: CommandResult,
	filled: Filled,
): string | undefined => {
	const data = dataOf(result);
	if (data === null) return undefined;
	const findings = listOf(data, "findings").length;
	if (findings > 0)
		return `none (fix the ${findings} finding(s), commit, then run odin preflight again)`;
	const reprove = listOf(data, "reprove")[0] ?? listOf(data, "reprove_pin")[0];
	if (reprove !== undefined) return `odin reprove-red ${reprove}`;
	return candidatePacket(carried(filled));
};

/** After `odin reprove-red`; `given` holds the `--base` and `--candidate` words the
    caller gave. Undefined for a broken result. */
export const reproveNext = (
	result: CommandResult,
	given: readonly string[],
): string | undefined => {
	const data = dataOf(result);
	if (data === null || result.status !== "ok") return undefined;
	const rerun = listOf(data, "rerun")[0];
	if (rerun !== undefined) return `odin reprove-red ${rerun}`;
	if (result.verdict === "acceptable") return candidatePacket(given);
	return `none (not proven, a person decides how to go on: ${result.summary})`;
};

const draftNext = (target: string): string =>
	target.endsWith(".md")
		? `none (finish ${target}, then the developer approves it)`
		: `/odin:design ${target}`;

/** Each status next action as a command, or none with who decides. */
const BY_ACTION: {
	readonly [A in Next["action"]]: (target: string, reason: string) => string;
} = {
	implement: (target) => `/odin:implement ${target}`,
	handoff: (_, reason) => reason.replace(/ \(the pending handoff.*\)$/, ""),
	issue: () => "/odin:issue",
	next: () => "odin next",
	draft: draftNext,
	"contract-invalid": (target) => `/odin:design ${target}`,
	approve: (target) =>
		`none (the developer approves ${target}; then odin approve record ${target})`,
	"re-approve": (target) =>
		`none (the developer re-approves or revises ${target})`,
	// What is broken is already a diagnostic: the next step names only where to look.
	reconcile: (target) =>
		`none (a person reconciles ${target || "what the diagnostics name"}; see the diagnostics)`,
	checkout: (_, reason) => `none (${reason})`,
	start: (_, reason) => `none (the developer chooses what to start: ${reason})`,
};

/** What `odin status` names next, as a command or none. */
export const statusNext = (next: Next): string =>
	BY_ACTION[next.action](next.target ?? "", next.reason);

/** The step of a refused acceptance: the developer's answer to the question it carries,
    the first missing proof's own command, or the refusal itself. */
const refusedNext = (data: Data, summary: string): string => {
	const question = data.question as { readonly question: string } | null;
	if (question !== null)
		return `none (the developer answers: ${question.question})`;
	// The first one always has its command (accept.ts owedShown).
	const [first] = data.owed as readonly { readonly run: string }[];
	if (first === undefined)
		return `none (the developer settles the refusal: ${summary})`;
	// A run with a `<the ... to fill in>` or a fix before it is no command yet.
	return first.run.startsWith("odin ") && !first.run.includes("<the ")
		? first.run
		: `none (agent work: ${first.run})`;
};

/** After `odin accept`: what status names next once recorded, the developer's question
    once ready; undefined for broken. */
export const acceptNext = (
	result: CommandResult,
	statusAfter: () => Next,
): string | undefined => {
	const data = dataOf(result);
	if (data === null) return undefined;
	if (data.decision === "recorded") return statusNext(statusAfter());
	if (data.decision === "ready")
		return "none (the developer decides whether to accept it)";
	return refusedNext(data, result.summary);
};

type CheckLike = { readonly id: string; readonly status: string };

/** After `odin doctor`. */
export const doctorNext = (checks: readonly CheckLike[]): string => {
	const named = (status: string) =>
		checks.filter((c) => c.status === status).map((c) => c.id);
	const problems = named("problem");
	if (problems.length > 0)
		return `none (fix the problem check(s): ${problems.join(", ")}, then run odin doctor again)`;
	const unknown = named("unknown");
	if (unknown.length > 0)
		return `none (a person decides on the unknown check(s): ${unknown.join(", ")})`;
	return "odin status";
};
