// Types of guidance-paths.mjs, for src/ (allowJs is off).

import type { GuidanceMode } from "./odin-config.mjs";

/** The root of the shadow guidance tree, from the repository root. */
export declare const GUIDANCE_ROOT: ".odin/guidance";
/** The file name of a shadow guidance file. */
export declare const SHADOW_GUIDE: "architecture.md";
/** The file name of an inline guidance file. */
export declare const INLINE_GUIDE: "AGENTS.md";
/** The guidance file of `folder` ("." or "" for the root) in `mode`, from the
    repository root. */
export declare const guidanceFileOf: (
	folder: string,
	mode: GuidanceMode,
) => string;
