// Types of reprove-shadow.mjs's shadowData, for src/ (allowJs is off).

import type { ReproveResult, ShadowVerdict } from "./reprove-red.mjs";

/** One run's shadow as `odin reprove-red`'s data writes it. */
export type ShadowDatum = {
	readonly verdict: ShadowVerdict;
	readonly broken: string | null;
	readonly reason: string | null;
	/** Where the shadow was turned on: the `--shadow` flag or `.odin/config.json`. */
	readonly source: "flag" | "config";
	readonly commit_exit: number | null;
	readonly commit_log: string | null;
	readonly units: readonly {
		readonly unit: string;
		readonly today: ShadowVerdict;
		readonly two_sided: ShadowVerdict;
	}[];
};

/** The `shadow` key of the data: present only under `--shadow two-sided`. */
export declare const shadowData: (result: ReproveResult) => {
	readonly shadow?: readonly ShadowDatum[];
};
