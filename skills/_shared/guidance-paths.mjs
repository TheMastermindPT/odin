// guidance-paths.mjs: the one owner of where a Living Guidance file lives
// (shared-vocab-union). Inline guidance is a folder's AGENTS.md; shadow guidance is
// `.odin/guidance/<folder>/architecture.md`, `.odin/guidance/architecture.md` for the
// root. Read by hooks/inject-guidance.mjs, src/guidance-staleness.ts,
// src/packet-rules.ts and src/lessons.ts, so no reader spells a location its own way.
//
// Importable: GUIDANCE_ROOT, SHADOW_GUIDE, INLINE_GUIDE, guidanceFileOf. Pure, no
// Node built-ins.

/** The root of the shadow guidance tree, from the repository root. */
export const GUIDANCE_ROOT = ".odin/guidance";
/** The file name of a shadow guidance file. */
export const SHADOW_GUIDE = "architecture.md";
/** The file name of an inline guidance file. */
export const INLINE_GUIDE = "AGENTS.md";

/** The guidance file of `folder` ("." or "" for the root, else a `/`-separated folder
    path from the root) in `mode` ("inline" or "shadow"), from the repository root. */
export const guidanceFileOf = (folder, mode) => {
	const prefix = folder === "." || folder === "" ? "" : `${folder}/`;
	return mode === "shadow"
		? `${GUIDANCE_ROOT}/${prefix}${SHADOW_GUIDE}`
		: `${prefix}${INLINE_GUIDE}`;
};
