// night-own.ts: what is only ever the developer's while `odin night` is on: `odin approve
// record` and `odin accept` refuse a call from a session of `odin run` (ODIN_RUN=1) then,
// unless the human answer behind it is a yes to that very thing, which the developer gave
// before they went to sleep. The rules of the night tell the session the same
// (run-night.ts); this holds when it does not listen. By day nothing is different.
//
// Importable: nightRefusal.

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

/** Why the call may not record what it wants, or null when it may. */
export const nightRefusal = (
	{ kind, file, cwd }: Wanted,
	env = process.env,
): string | null => {
	if (env.ODIN_RUN !== "1") return null;
	const { common } = nightHome(cwd);
	if (common === undefined || !nightAround(common).on) return null;
	const { provenance } = provenanceFor(file, cwd, { kind });
	const isYes = provenance?.questions.some(({ answer }) =>
		YES[kind].test(answer ?? ""),
	);
	return isYes === true
		? null
		: `the night is on, and an ${WHAT[kind]} is only ever the developer's: nothing was recorded. End your turn; odin run asks them in the morning`;
};
