// approved-retirements.mjs: the `- Retires` lines (proof-lines.mjs) the developer approved
// in a slice's contract, the only ones that count, and the files its `Test support:` lines
// name, by the same rule.
//
// They are read from the approved copy that governs the slice (approval-match.mjs), never from
// the slice file, and only while that approval holds (`matches` or `append-only`) and has
// the developer's recorded answer: a copy recorded without one could be an agent's own.
// These places are left out, since an approval there is not asked for, not shown, or not
// the owning slice's: the frontmatter, code fences, HTML comments, the sections that keep
// an approval when they grow (append-only.mjs), and a fix round's `Test Contract: fix<N>`.
//
// An approval that cannot be told or read, or a copy that changed after it was recorded,
// throws: the preflight is broken, never "no retirement".
//
// Importable: approvedRetirements, approvedSupport, writtenRetirements, NOT_IN_CONTRACT.

import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { linesByApproval } from "./append-only.mjs";
import { contentHashOf, inspectApproval } from "./approval-match.mjs";
import { isRetirement } from "./proof-lines.mjs";
import { contractSections, supportFiles } from "./test-contract.mjs";

const read = (path) => readFileSync(path, "utf-8").replace(/\r\n/g, "\n");

/** Why a retirement outside the contract never counts. */
export const NOT_IN_CONTRACT =
	"only the approved contract of the slice can retire a test, never TDD evidence, Developer Context or Follow-up";

// Why a retirement never counts, by the place it is written in.
const IGNORED = {
	appended: NOT_IN_CONTRACT,
	frontmatter: "in the frontmatter",
	fence: "inside a code fence",
	comment: "inside an HTML comment",
	fix: "a fix round's contract never retires a test",
};

const HEADING = /^(#{1,6})\s+(.*)$/;
const FIX_CONTRACT = /^Test Contract:\s*fix\d+\b/;

/** `lines` with the contract ones of a fix round's Test Contract, to the next heading of
    its level or above, given the place `fix`. */
const withFixRounds = (lines) => {
	let level = 0;
	return lines.map(({ line, place }) => {
		if (place !== "contract") return { line, place };
		const heading = HEADING.exec(line);
		if (heading && FIX_CONTRACT.test(heading[2])) level = heading[1].length;
		else if (heading && heading[1].length <= level) level = 0;
		return { line, place: level > 0 ? "fix" : place };
	});
};

/** The retirement lines of a slice file's `text`, each `{ line, place }`. */
const retirementsIn = (text) =>
	withFixRounds(linesByApproval(text))
		.map(({ line, place }) => ({ line: line.trim(), place }))
		.filter(({ line }) => isRetirement(line));

const inContract = (found) =>
	found.filter((f) => f.place === "contract").map((f) => f.line);

/** The retirement lines the slice file `artifact` holds now: `{ contract, ignored }`, the
    ones in its contract text, and every other one as `{ line, why }`. */
export const writtenRetirements = (artifact) => {
	const found = retirementsIn(read(artifact));
	return {
		contract: inContract(found),
		ignored: found
			.filter((f) => f.place !== "contract")
			.map(({ line, place }) => ({ line, why: IGNORED[place] })),
	};
};

// Why no line counts, by approval state; a state not here holds.
const NOT_HELD = {
	none: "the slice contract has no approval",
	reopens: "the slice contract changed since it was approved",
};
const UNANSWERED =
	"no human answer is on record for the approval: ask the developer, then run `odin approve record` again";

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

/** What `pick` takes from the text of the approved contract of the slice file `artifact`:
    `{ lines }`, or `{ lines: [], problem }` when no approval that the developer answered
    holds. Throws when the approval cannot be told. */
const approvedLines = (artifact, pick) => {
	const seen = inspectApproval(artifact);
	if (seen.state === "unknown")
		throw new Error(`the slice approval cannot be told: ${seen.reason}`);
	const text = seen.copy === undefined ? "" : copyText(seen.copy);
	const problem = NOT_HELD[seen.state];
	if (problem) return { lines: [], problem };
	return seen.provenance === "recorded"
		? { lines: pick(text) }
		: { lines: [], problem: UNANSWERED };
};

/** The retirement lines the approved contract of the slice file `artifact` names, as
    approvedLines gives them. */
export const approvedRetirements = (artifact) =>
	approvedLines(artifact, (text) => inContract(retirementsIn(text)));

const FIX_ID = /^fix\d+$/;

/** The files the approved contract `sliceId` of the slice file `artifact` names as test
    support (test-contract.mjs supportFiles), as approvedLines gives them. A line under
    another contract of the file names none. A fix round's contract is not approved, so for
    one, and for no id (null), it is the slice's when the file holds only that. */
export const approvedSupport = (artifact, sliceId) => {
	const { lines: contracts, problem } = approvedLines(artifact, (text) =>
		contractSections(
			inContract(withFixRounds(linesByApproval(text))).join("\n"),
		),
	);
	if (problem !== undefined) return { lines: [], problem };
	const isAny = sliceId === null || FIX_ID.test(sliceId);
	const own = contracts.filter(({ id }) => isAny || id === sliceId);
	if (own.length === 1)
		return { lines: supportFiles(own[0].body.map(({ line }) => line)) };
	return {
		lines: [],
		problem:
			own.length === 0
				? "its approved copy holds no such contract"
				: "the slice file holds several contracts: name the slice's with --slice",
	};
};
