// run-past.ts: whether `odin run` may leave a session whose end no run saw. It has to
// follow the newest one, since that may still work or have asked something. But one that is
// over, for a slice that the developer accepted since, holds nothing back: when `odin next`
// names the work of another slice, that work starts.
//
// Importable: isPast.

import { planAt } from "./run-decision.ts";
import type { Host } from "./run-host.ts";
import type { Step } from "./run-log.ts";
import { Stopped } from "./run-step.ts";
import { isTurnOver } from "./run-watch.ts";
import { stoodCommit } from "./status-artifacts.ts";
import { readStatus } from "./status-read.ts";

/** True when the developer accepted the slice the step was about, whatever a deep-review
    fix voids since. */
const isAccepted = (root: string, { label }: Step): boolean => {
	const { feature } = readStatus(root).observed;
	if (feature === null) return false;
	return feature.slices.some(
		(slice) =>
			`${feature.slug} ${slice.id}` === label && stoodCommit(slice) !== null,
	);
};

/** Whether `odin next ...args` names the work of another slice. When it cannot tell, the
    session is followed as ever. */
const isElsewhere = (
	root: string,
	args: readonly string[],
	{ label }: Step,
): boolean => {
	try {
		const plan = planAt(root, args);
		return plan.kind !== "person" && plan.label !== label;
	} catch (error) {
		if (error instanceof Stopped) return false;
		throw error;
	}
};

/** Whether the session of `step`, the newest in the worktree at `root`, may be left. */
export const isPast = (
	{
		root,
		args,
		host,
		now,
	}: {
		readonly root: string;
		readonly args: readonly string[];
		readonly host: Host;
		readonly now: number;
	},
	step: Step,
): boolean =>
	isAccepted(root, step) &&
	isElsewhere(root, args, step) &&
	isTurnOver({ host, turn: step, since: step.since, now });
