// run-interrupted.ts: whether the newest session of a worktree was interrupted, so that
// `odin run` (run.ts) must not start its step anew over its work unasked. It was when
//   its last turn ended in any way but well: the process died, an error of Claude, or a
//   usage limit whose wait was ended or given up; and
//   `odin next` still gives the same step (the same skill call for the same work), also
//   when an odin command, such as a failed preflight, ran since; and
//   something is lost with it: it used a tool, or got an answer of the developer. A
//   session that never reached Claude, or only spoke, left nothing: uncommitted files
//   beside it are not its own. A log that does not say so counts as work.
// It can be resumed while Claude Code has its transcript,
// `<config folder>/projects/<project>/<session id>.jsonl`. What cannot be read is a
// Stopped, never "nothing to resume". How the developer is asked is run-decision.ts.
//
// Importable: interruptionOf, isStepOf, isStoppedByHand, Interruption, RESUME.

import { readdirSync, statSync } from "node:fs";
import { homedir, uptime } from "node:os";
import { join } from "node:path";
import type { Newest, RunLog } from "./run-log.ts";
import { plain } from "./run-show.ts";
import { type Plan, Stopped } from "./run-step.ts";

export type Interruption = {
	/** The last turn of the session. */
	readonly turn: Newest;
	/** Why it ended, on one line, and whether resuming it failed since. */
	readonly why: string;
	/** False when its transcript is gone. */
	readonly isResumable: boolean;
};

/** What the session is told when it goes on. */
export const RESUME =
	"You were interrupted before your step was done; look at what is there, then continue where you stopped.";

/** `ended` without the words that say what to do about it. */
const reasonOf = (ended: string): string =>
	plain(ended)
		.replace(/^the session stopped before its step was done: /, "")
		.replace(/; run odin run .*$/, "");

type BrokenOff = Newest & { readonly ended: string };

/** Whether `turn` ended, and not well. */
const isBrokenOff = (turn: Newest | null): turn is BrokenOff => {
	if (turn === null || turn.ended === null) return false;
	return turn.ended !== "finished" && turn.isReached;
};

/** Said when a turn that was to resume the session never reached Claude. */
const lostTry = ({ step, tried }: Newest): string =>
	tried > step.turn ? "; the last try to resume it did not reach Claude" : "";

/** Whether `plan` is the step that the turn was at. */
export const isStepOf = (
	plan: Plan,
	{ step: { next, label } }: Newest,
): boolean =>
	plan.kind === "agent" && plan.next === next && plan.label === label;

/** Whether the session of `step` did something that starting anew would lose. */
const hasWork = (turns: readonly Newest[], { step }: Newest): boolean =>
	turns.some(
		(turn) =>
			turn.step.id === step.id &&
			(turn.asked !== null || turn.hasActed !== false),
	);

/** Whether Claude Code still has the transcript of the session `id`. */
const hasTranscript = (id: string, env: NodeJS.ProcessEnv): boolean => {
	const home = env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
	const root = join(home, "projects");
	try {
		return readdirSync(root).some((project) => {
			const file = join(root, project, `${id}.jsonl`);
			return statSync(file, { throwIfNoEntry: false }) !== undefined;
		});
	} catch (error) {
		const { code } = error as NodeJS.ErrnoException;
		if (code === "ENOENT") return false;
		throw new Stopped(
			`cannot tell whether the session ${id} can be resumed: ${root} cannot be read (${code})`,
		);
	}
};

// How a process ends that a person may have stopped: with Ctrl+C or a kill, by its signal,
// by the exit code a shell gives for that signal, or by the one of Windows for Ctrl+C. Task
// Manager and `taskkill` end one with exit 1 and leave no word, and so does a process that
// is gone. An error of Claude Code's own says what it was (run-watch.ts).
const BY_HAND =
	/\bSIG(?:INT|TERM|HUP|KILL)\b|\bexit (?:130|137|143|3221225786)\b|it was cut off, exit 1(?=;|$)|process is gone/;

/** Whether the session of a turn went down with the computer: it began before the last start
    of the system, at `boot` (ms), and was found gone after that. */
const isLostWithComputer = (
	{
		step: { since },
		ended,
		endedAt,
	}: Pick<Newest, "step" | "ended" | "endedAt">,
	boot: number,
): boolean =>
	since < boot &&
	Date.parse(endedAt ?? "") >= boot &&
	/process is gone/.test(ended ?? "");

/** Whether the developer may have stopped the session of `turn` themselves. What cannot be
    told counts as that: they are asked, and a night takes other work. While the computer
    stays on, a session that is gone cannot be told from one that was killed: Windows gives
    both exit 1, or no word at all. `boot` is when the system started (ms). */
export const isStoppedByHand = (
	turn: Pick<Newest, "step" | "ended" | "endedAt">,
	boot = Date.now() - uptime() * 1000,
): boolean =>
	turn.ended !== null &&
	BY_HAND.test(turn.ended) &&
	!isLostWithComputer(turn, boot);

/** The interrupted session of the step `plan`, or null for none. */
export const interruptionOf = (
	log: RunLog,
	plan: Plan,
	env: NodeJS.ProcessEnv,
): Interruption | null => {
	const turn = log.newest();
	if (!isBrokenOff(turn) || !isStepOf(plan, turn)) return null;
	if (!hasWork(log.read().turns, turn)) return null;
	return {
		turn,
		why: `${reasonOf(turn.ended)}${lostTry(turn)}`,
		isResumable: hasTranscript(turn.step.id, env),
	};
};
