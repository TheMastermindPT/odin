// night-own.ts: what is only ever the developer's while `odin night` is on: `odin approve
// record` and `odin accept` refuse a call from a session of `odin run` (ODIN_RUN=1) then,
// unless the human answer behind it is a yes to that very thing, which the developer gave
// before they went to sleep. The rules of the night tell the session the same
// (run-night.ts); this holds when it does not listen. By day nothing is different.
//
// Importable: refuseAtNight.

import { provenanceFor } from "../skills/_shared/approval.mjs";
import { nightAround, nightHome } from "../skills/_shared/night.mjs";

/** The labels that say yes, as a session and `odin run` show them ("1. Accept"). */
const YES = {
	approve:
		/^(?:\d+\. )?(?:Approve|Approve and build|Approve without the build)$/,
	accept: /^(?:\d+\. )?(?:Accept|Accept without proof)$/,
} as const;

const WHAT = { approve: "approval", accept: "acceptance" } as const;

type Wanted = {
	readonly kind: keyof typeof YES;
	readonly file: string;
	readonly cwd: string;
};

/** Whether the call comes from a session of `odin run` while the night is on. */
const isAtNight = (cwd: string): boolean => {
	if (process.env.ODIN_RUN !== "1") return false;
	const { common } = nightHome(cwd);
	return common !== undefined && nightAround(common).on;
};

/** Throws when the call may not record what it wants. */
export const refuseAtNight = ({ kind, file, cwd }: Wanted): void => {
	if (!isAtNight(cwd)) return;
	const { provenance } = provenanceFor(file, cwd, { kind });
	const answers = provenance?.questions ?? [];
	if (answers.some(({ answer }) => YES[kind].test(answer ?? ""))) return;
	throw new Error(
		`the night is on, and an ${WHAT[kind]} is only ever the developer's: nothing was recorded. End your turn; odin run asks them in the morning`,
	);
};
