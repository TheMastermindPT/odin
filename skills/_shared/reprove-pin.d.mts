// Types of reprove-pin.mjs's pinVerdict, for src/ (allowJs is off).

import type { ReproveResult } from "./reprove-red.mjs";

export type PinVerdict =
	| {
			readonly verdict: "acceptable" | "changes-required" | "uncertain";
			readonly reason: string;
	  }
	| { readonly broken: string };

export declare const UNREAD_WAYS: string;

/** A refactor pin's verdict on a `--expect green` re-proof result. */
export declare const pinVerdict: (result: ReproveResult) => PinVerdict;
