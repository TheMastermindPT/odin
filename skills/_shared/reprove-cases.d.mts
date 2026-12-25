// Types of what src/ takes from reprove-cases.mjs (allowJs is off).

import type { NamedTest } from "./reprove-red.mjs";

/** Stands in a why between what happened and the way on. */
export declare const TO_GO_ON: string;

/** True for a named test that failed at the base, in every case or in some. */
export declare const hasRedCase: (test: NamedTest) => boolean;

/** True for a named test that is red at the base: it failed, or some cases of its table
    did and count. */
export declare const isRedTest: (test: NamedTest) => boolean;
