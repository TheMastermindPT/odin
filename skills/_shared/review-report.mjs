// review-report.mjs: what the review record (review-record.mjs) takes from the report of a
// slice reviewer. A reviewer ends its report with one fixed line, and only that line says
// what the review came to (agents/slice-verifier.md, artifact-code-reviewer.md and
// artifact-coverage-reviewer.md, **The result line**):
//
//   odin-review: mode=... candidate=... inspection=... blockers=... concerns=...
//   suggestions=... needs-run=... open-choices=... packet=... lines=... last="..."
//                                                                       (on one line)
//
// None, two, a malformed one or text after it is `no-result-line`. `open-choices` counts
// the product choices that the contract leaves open and that later slices rest on. A line without it, as older reviewers
// wrote, gives null: not known, so nobody takes it for none.
//
// The rest of the report can only contradict that line, and only by a blocker or a
// `needs-run:` line in the form those agent files give (SHAPES), against a count of 0: the
// report is then `contradicts`, and a person is asked. Prose never is read: a blocker told
// only in prose, under a line that counts none, is not seen.
//
// A reviewer proves that it read its packet by the packet's line count and its last line
// that has a letter or a digit, compared by letters and digits alone.
//
// Importable: REVIEW_ROLES, packetFacts, reviewReport, readProof.

import { createHash } from "node:crypto";

/** The reviewers of a slice candidate in the normal lane. */
export const REVIEW_ROLES = Object.freeze([
	"slice-verifier",
	"artifact-code-reviewer",
	"artifact-coverage-reviewer",
]);

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const bare = (text) => text.replace(/[^\p{L}\p{N}]/gu, "");
const linesOf = (text) => text.split(/\r?\n/);

/** What a packet line keeps of the packet `text`: its hash, its line count as `wc -l`
    prints it, and the hash of the letters and digits of its last line that has any. */
export const packetFacts = (text) => ({
	packet_sha256: sha256(text),
	lines: text.split("\n").length - 1,
	last_line_sha256: sha256(linesOf(text).map(bare).findLast(Boolean) ?? ""),
});

/** Whether a result line proves that its reviewer read all of `packet`. */
export const readProof = ({ lines, last }, packet) => {
	if (lines !== packet.lines) return "no-line-count";
	const said = bare(last);
	return said !== "" && sha256(said) === packet.last_line_sha256
		? "full"
		: "no-last-line";
};

// ---- the result line ------------------------------------------------------------

const MARK = "odin-review:";
const RESULT = new RegExp(
	[
		`^${MARK} mode=(intent|candidate)`,
		"candidate=([0-9a-f]{40}|none)",
		"inspection=(complete|incomplete|unavailable|broken)",
		"blockers=(\\d{1,4}) concerns=(\\d{1,4}) suggestions=(\\d{1,4})",
		"needs-run=(\\d{1,4})(?: open-choices=(\\d{1,4}))? packet=([0-9a-f]{64}|none)",
		'lines=(\\d{1,7}) last="(.*)"$',
	].join(" "),
);

const orNull = (word) => (word === "none" ? null : word);

/** The fields of the one result line, or null when it is not there as asked. It may stand
    in backticks or in a fence. */
const resultLine = (lines) => {
	const said = lines.filter((line) => !/^\s*(?:```\w*)?\s*$/.test(line));
	const isOne = said.filter((line) => line.includes(MARK)).length === 1;
	const found = RESULT.exec(
		said
			.at(-1)
			?.trim()
			.replace(/^`(.*)`$/, "$1") ?? "",
	);
	if (!isOne || found === null) return null;
	const [, mode, candidate, inspection, ...rest] = found;
	const [blockers, concerns, suggestions, needs_run, open, ...read] = rest;
	const [packet, count, last] = read;
	return {
		mode,
		candidate: orNull(candidate),
		packet_sha256: orNull(packet),
		inspection,
		blockers: Number(blockers),
		concerns: Number(concerns),
		suggestions: Number(suggestions),
		needs_run: Number(needs_run),
		open_choices: open === undefined ? null : Number(open),
		lines: Number(count),
		last,
	};
};

const NO_LINE = {
	mode: null,
	candidate: null,
	packet_sha256: null,
	inspection: "unknown",
	blockers: 0,
	concerns: 0,
	suggestions: 0,
	needs_run: 0,
	open_choices: null,
	lines: 0,
	last: "",
};

// ---- doubt ----------------------------------------------------------------------

/** A line of a report that states a blocker or a check, as the agent files' **Output**
    sections write it, with no emphasis or backticks. */
const SHAPES = {
	blocker: [
		// A row of the findings table: its third cell is the severity.
		/^\s*\|(?:(?:\\.|[^|\\])*\|){2}\s*blocker\s*\|/i,
		// A finding of slice-verifier: "V1 (Decisions, violation): ...".
		/^[\s#\d.)-]*V\d+\W+(?:Decisions|Cross-slice|Research)\W+violation\b/i,
		// Its summary row: "- Decisions: VIOLATION: V1 ...", after a warning or not.
		/^[\s-]*(?:Decisions|Cross-slice|Research): (?:.*; ?)?VIOLATION:? V\d/i,
	],
	// "needs-run: lines" alone is the heading of the agent files' own list.
	"needs-run": [/^[\s#\d.)-]*needs-run:\s*(?!none\b|0\b|lines\W*$)\S/i],
};

/** What the report states in its own shape and `result` counts 0 of, or null. */
const doubtIn = (lines, { blockers, needs_run }) => {
	const plain = lines.map((line) => line.replace(/[*_`]/g, ""));
	const isIn = (word) =>
		plain.some((line) => SHAPES[word].some((shape) => shape.test(line)));
	if (blockers === 0 && isIn("blocker")) return "blocker";
	return needs_run === 0 && isIn("needs-run") ? "needs-run" : null;
};

/** What the report `text` comes to: the fields of its result line, `result` (`read`,
    `contradicts` or `no-result-line`), and in `doubt` what it states beside that line. */
export const reviewReport = (text) => {
	const lines = linesOf(text);
	const line = resultLine(lines);
	const doubt = doubtIn(lines, line ?? NO_LINE);
	const read = doubt === null ? "read" : "contradicts";
	return {
		...(line ?? NO_LINE),
		result: line === null ? "no-result-line" : read,
		doubt,
	};
};
