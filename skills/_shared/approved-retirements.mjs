// approved-retirements.mjs: the `- Retires` lines (proof-lines.mjs) the developer approved
// in a slice's contract, the only ones that count.
//
// They are read from the approved copy that governs the slice (approval.mjs), never from
// the slice file, and only while that approval holds (`matches` or `append-only`). The
// frontmatter, code fences, HTML comments and the sections that keep an approval when
// they grow (append-only.mjs) are left out: text there is never shown to the developer
// for approval, so a retirement written there would let an agent authorize itself.
//
// An approval that cannot be told or read, or a copy that changed after it was recorded,
// throws: the preflight is broken, never "no retirement".
//
// Importable: approvedRetirements, writtenRetirements.

import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { linesByApproval } from "./append-only.mjs";
import { inspectApproval } from "./approval.mjs";
import { isRetirement } from "./proof-lines.mjs";
import { contentHashOf } from "./validate-artifact.mjs";

const read = (path) => readFileSync(path, "utf-8").replace(/\r\n/g, "\n");

const retirementsIn = (lines) =>
	lines.map((line) => line.trim()).filter(isRetirement);

/** The retirement lines the slice file `artifact` holds now: `{ contract, appended }`,
    the ones in its contract text and the ones in a section that needs no approval. */
export const writtenRetirements = (artifact) => {
	const { contract, appended } = linesByApproval(read(artifact));
	return {
		contract: retirementsIn(contract),
		appended: retirementsIn(appended),
	};
};

// Why no line counts, by approval state; a state not here holds.
const NOT_HELD = {
	none: "the slice contract has no approval",
	reopens: "the slice contract changed since it was approved",
};

/** The text of the approved copy `copy`; throws unless its body still has the content hash
    it is named by (a copy with no sidecar has no other check). */
const copyText = (copy) => {
	const text = read(copy);
	if (basename(copy) !== `approved-${contentHashOf(text)}.md`)
		throw new Error(
			`approved copy does not match the content hash in its name: ${copy}`,
		);
	return text;
};

/** The retirement lines the approved contract of the slice file `artifact` names:
    `{ lines, unrecorded }` (`unrecorded` when that approval has no human answer on
    record), or `{ lines: [], problem }` when no approval holds. Throws when the approval
    cannot be told. */
export const approvedRetirements = (artifact) => {
	const seen = inspectApproval(artifact);
	if (seen.state === "unknown")
		throw new Error(`the slice approval cannot be told: ${seen.reason}`);
	const problem = NOT_HELD[seen.state];
	if (problem) return { lines: [], problem };
	return {
		lines: retirementsIn(linesByApproval(copyText(seen.copy)).contract),
		unrecorded: seen.provenance === "none",
	};
};
