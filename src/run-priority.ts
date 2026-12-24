// run-priority.ts: puts this process below normal priority, and with it every program it
// starts, so that the developer's programs go first (run-load.ts). Used by `odin run`
// for its own steps, by the process behind each session (run-launch.ts), and by the one
// behind each command of `odin queue` (queue-launch.ts).
//
// Importable: stepBack.

import { constants, getPriority, setPriority } from "node:os";

/** Lowers this process. Never raises it: Linux refuses that. A failure here must not
    cost the work. */
export const stepBack = (): void => {
	try {
		const { PRIORITY_BELOW_NORMAL: below } = constants.priority;
		if (getPriority() < below) setPriority(below);
	} catch {
		// The work goes on at the priority it has.
	}
};
