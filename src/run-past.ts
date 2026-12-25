// run-past.ts: whether `odin run` may leave a session whose end no run saw. It has to
// follow the newest one, since that may still work, have asked something or have failed.
// But one that ended well and asked nothing, for a slice that the developer accepted after
// it began, holds nothing back: when `odin next` names the work of another slice, that
// work starts.
//
// Importable: isPast.

import { join } from "node:path";
import { acceptancesOf } from "../skills/_shared/acceptance.mjs";
import { planAt } from "./run-decision.ts";
import type { Host } from "./run-host.ts";
import type { Step } from "./run-log.ts";
import { Stopped } from "./run-step.ts";
import { hasEndedWell } from "./run-watch.ts";
import { stoodCommit } from "./status-artifacts.ts";
import { readStatus } from "./status-read.ts";

/** True when the developer accepted the slice of the step after the step began, whatever a
    deep-review fix voids since. An acceptance from before is about other work. */
const isAcceptedSince = (root: string, { label, since }: Step): boolean => {
	const { observed, home } = readStatus(root);
	const { feature } = observed;
	const slice = feature?.slices.find(
		({ id }) => `${feature.slug} ${id}` === label,
	);
	if (slice === undefined || stoodCommit(slice) === null) return false;
	const { latest } = acceptancesOf(join(home, slice.file));
	return latest !== null && Date.parse(latest.recorded_at) > since;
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
	isAcceptedSince(root, step) &&
	isElsewhere(root, args, step) &&
	hasEndedWell({ host, turn: step, since: step.since, now });
