// tests/helpers/outward-hook.mjs: how the tests of the outward-action approval hook
// (hooks/approve-outward-actions.mjs) run it and read its answer: the hook process, or
// its decision function in this process, and soft assertions over lists of commands.
// The events that need a fixture repository come from `eventsIn(fx)`.

import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { limitGitTime } from "../../hooks/_git-branch.mjs";
import { safeDecide } from "../../hooks/approve-outward-actions.mjs";
import { printedDuring } from "./printed.ts";
import { scaled } from "./timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const HOOK = join(ROOT, "hooks", "approve-outward-actions.mjs");

export function runHook(stdin, nodeArgs = [], spawnOptions = {}) {
	const res = spawnSync(process.execPath, [...nodeArgs, HOOK], {
		input: stdin,
		encoding: "utf-8",
		timeout: scaled(10_000),
		...spawnOptions,
	});
	return { status: res.status, stdout: res.stdout ?? "" };
}

/** What `runHook(stdin)` returns, from the hook's own decision function in this process:
    the hook's main only reads the event and writes this one object. A long list of
    commands asks here, where a process for each would be nearly all of its time. */
export function decideHere(stdin) {
	// A new process starts with no git time spent; an earlier decision here may have.
	limitGitTime(Number.POSITIVE_INFINITY);
	const started = Date.now();
	// Anything the decision prints would sit in front of the hook's JSON.
	const { value: reason, printed } = printedDuring(() =>
		safeDecide(JSON.parse(stdin)),
	);
	// runHook stops a hook at 10 s, which leaves no exit status.
	const status = Date.now() - started > scaled(10_000) ? null : 0;
	if (!reason) return { status, stdout: printed };
	const hookSpecificOutput = {
		hookEventName: "PreToolUse",
		permissionDecision: "ask",
		permissionDecisionReason: `[odin-hook] ${reason}`,
	};
	return {
		status,
		stdout: `${printed}${JSON.stringify({ hookSpecificOutput })}`,
	};
}

const isJson = (text) => {
	try {
		JSON.parse(text);
		return true;
	} catch {
		return false;
	}
};

/** The answer for case `i` of a list: the first case goes through the real hook process,
    and so does an event the hook cannot read (its main reads it); the others are decided
    here. */
export const listAnswer = (stdin, i) =>
	i === 0 || !isJson(stdin) ? runHook(stdin) : decideHere(stdin);

export const mcpEvent = (toolName) =>
	JSON.stringify({ tool_name: toolName, tool_input: {} });

/** Returns a failure description, or null when the hook asked with `prefix`. */
export const askFailure = (label, stdin, prefix, spawnOptions = {}) =>
	askProblem(label, runHook(stdin, [], spawnOptions), prefix);

export function askProblem(label, { status, stdout }, prefix) {
	if (status !== 0) return `${label}: exit ${status}`;
	const out = parseAskObject(stdout);
	if (typeof out === "string") return `${label}: ${out}`;
	const problem = reasonProblem(out.permissionDecisionReason, prefix);
	return problem ? `${label}: ${problem}` : null;
}

const ASK_KEYS = "hookEventName,permissionDecision,permissionDecisionReason";

/** The `hookSpecificOutput` of exactly one PreToolUse ask object, or a problem. */
export function parseAskObject(stdout) {
	let parsed;
	try {
		parsed = JSON.parse(stdout);
	} catch {
		return `stdout is not one JSON object: ${JSON.stringify(stdout)}`;
	}
	const out = parsed?.hookSpecificOutput;
	const keys = Object.keys(parsed ?? {});
	if (keys.join(",") !== "hookSpecificOutput" || !out)
		return `unexpected shape ${stdout}`;
	if (Object.keys(out).sort().join(",") !== ASK_KEYS)
		return `unexpected keys ${stdout}`;
	const isAsk =
		out.hookEventName === "PreToolUse" && out.permissionDecision === "ask";
	return isAsk ? out : `not a PreToolUse ask ${stdout}`;
}

/** A reason must start with `prefix`; an outward reason never carries the
    broken prefix. */
function reasonProblem(reason, prefix) {
	if (typeof reason !== "string" || !reason.startsWith(prefix))
		return `reason ${JSON.stringify(reason)} lacks prefix ${prefix}`;
	const outwardAsk = prefix.startsWith("[odin-hook] outward action:");
	if (outwardAsk && reason.includes("[odin-hook] broken input:"))
		return "outward ask carries the broken prefix";
	return null;
}

export const silentFailure = (label, stdin, spawnOptions = {}) =>
	silentProblem(label, runHook(stdin, [], spawnOptions));

export function silentProblem(label, { status, stdout }) {
	if (status !== 0) return `${label}: exit ${status}`;
	if (stdout !== "") return `${label}: expected no opinion, got ${stdout}`;
	return null;
}

export const rawEvent = (s) => s;

export const OUTWARD = "[odin-hook] outward action: ";
export const BROKEN = "[odin-hook] broken input:";
export const COMMIT_GATE = "[odin-hook] commit off an approved branch:";
export const MARKER = "[odin-hook] approval marker:";

export const quoted = (path) => `"${path}"`;

/** The hook asks broken and its reason contains `text` (S2 revision 1). */
export function brokenWithFailure(label, stdin, text, spawnOptions) {
	const { status, stdout } = runHook(stdin, [], spawnOptions);
	if (status !== 0) return `${label}: exit ${status}`;
	const out = parseAskObject(stdout);
	if (typeof out === "string") return `${label}: ${out}`;
	const reason = out.permissionDecisionReason;
	if (!reason.startsWith(BROKEN) || !reason.includes(text))
		return `${label}: reason ${JSON.stringify(reason)} lacks ${BROKEN} … ${text}`;
	return null;
}

/** Milliseconds one hook decision takes. */
export function decisionMs(stdin) {
	const started = Date.now();
	runHook(stdin);
	return Date.now() - started;
}

/** The events and assertions that run in the fixture repositories `fx` (makeFixtures):
    by default on its approved branch. */
export const eventsIn = (fx) => {
	const bashEvent = (command, extra = {}) =>
		JSON.stringify({
			tool_name: "Bash",
			tool_input: { command },
			cwd: fx.ok,
			...extra,
		});
	const psEvent = (command, extra = {}) =>
		JSON.stringify({
			tool_name: "PowerShell",
			tool_input: { command },
			cwd: fx.ok,
			...extra,
		});
	// Soft assertions: one run reports every failing case group, not only the first.
	function expectAsks(cases, prefix, toEvent = bashEvent) {
		const failures = cases
			.map((c, i) =>
				askProblem(JSON.stringify(c), listAnswer(toEvent(c), i), prefix),
			)
			.filter(Boolean);
		expect.soft(failures).toEqual([]);
	}

	function expectSilent(cases, toEvent = bashEvent) {
		const failures = cases
			.map((c, i) =>
				silentProblem(JSON.stringify(c), listAnswer(toEvent(c), i)),
			)
			.filter(Boolean);
		expect.soft(failures).toEqual([]);
	}

	/** Each command holds a part the hook cannot read, and names nothing it guards: it is
	    silent as it is, and asks broken once its text names a git folder (in a comment, so
	    nothing else about it changes). */
	function expectUnread(cases, toEvent = bashEvent) {
		expectSilent(cases, toEvent);
		expectAsks(
			cases.map((c) => `${c} # .git`),
			BROKEN,
			toEvent,
		);
	}

	// S2 events run in a named fixture: `in_(FX.main)` builds Bash events there.
	const in_ = (cwd) => (command) => bashEvent(command, { cwd });
	const psIn = (cwd) => (command) => psEvent(command, { cwd });
	/** One soft assertion for `command` run in each fixture, labelled by fixture. */
	function expectAsksInEach(repos, command, prefix) {
		const failures = repos
			.map((cwd, i) =>
				askProblem(
					`${JSON.stringify(command)} in ${cwd.split("/").pop()}`,
					listAnswer(bashEvent(command, { cwd }), i),
					prefix,
				),
			)
			.filter(Boolean);
		expect.soft(failures).toEqual([]);
	}

	return {
		bashEvent,
		psEvent,
		expectAsks,
		expectSilent,
		expectUnread,
		in_,
		psIn,
		expectAsksInEach,
	};
};
