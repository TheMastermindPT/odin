// Types of reprove-cases.mjs's isRedTest, for src/ (allowJs is off).

import type { NamedTest } from "./reprove-red.mjs";

/** True for a named test that is red at the base: it failed, or some cases of its table
    did and the others passed. */
export declare const isRedTest: (test: NamedTest) => boolean;
