// agents-shim.mjs — the one test of a CLAUDE.md "shim": a file whose every non-blank
// line, trimmed, is `@AGENTS.md`, so Claude reads the sibling AGENTS.md through it and
// the file holds no rules of its own. The packet's rule files (src/packet-rules.ts), the
// guidance staleness (src/guidance-staleness.ts) and the standing-decisions block
// (regen-decisions-index.mjs) all ask it here.
//
// Importable: isAgentsShim.

const SHIM_LINE = "@AGENTS.md";

/** True when `text` holds at least one non-blank line and every one, trimmed, is
    `@AGENTS.md`. */
export const isAgentsShim = (text) => {
	const lines = text
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line !== "");
	return lines.length > 0 && lines.every((line) => line === SHIM_LINE);
};
