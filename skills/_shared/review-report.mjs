// review-report.mjs: what the review record (review-record.mjs) takes from the report of a
// slice reviewer. A reviewer ends its report with one fixed line, and only that line says
// what the review came to (agents/slice-verifier.md, artifact-code-reviewer.md and
// artifact-coverage-reviewer.md, **The result line**):
//
//   odin-review: mode=... candidate=... inspection=... blockers=... concerns=...
//   suggestions=... needs-run=... packet=... lines=... last="..."     (on one line)
//
// None, two, a malformed one or text after it is `no-result-line`.
//
// The rest of the report is read for doubt alone (doubtIn): a word that says more than the
// line admits makes it `contradicts`, and a person is asked. That reading can never make a
// report clean.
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
		"needs-run=(\\d{1,4}) packet=([0-9a-f]{64}|none)",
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
	const [blockers, concerns, suggestions, needs_run, packet, count, last] =
		rest;
	return {
		mode,
		candidate: orNull(candidate),
		packet_sha256: orNull(packet),
		inspection,
		blockers: Number(blockers),
		concerns: Number(concerns),
		suggestions: Number(suggestions),
		needs_run: Number(needs_run),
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
	lines: 0,
	last: "",
};

// ---- doubt ----------------------------------------------------------------------

/** The only ways to say that there is none: "no blockers" or "0 violations found" as a whole
    phrase, and "blockers: 0" or "violations: none" at the end of a line, cell or sentence.
    Any other use of the words is a doubt. */
const DENIALS =
	/\b(?:no|0) (?:blockers?|violations?)(?: found| reported)?(?=[ \t]*(?:$|[.,;:)|]|and\b))|\b(?:blockers?|violations?): (?:0|none)(?=[ \t]*(?:$|[;)|]|\.(?:\s|$)))/gim;

const PARTIAL =
	/\b(?:partial(?:ly)?|partly|in part|incomplete|unavailable|not (?:\w+ )?read)\b/i;
/** The line is about the review itself: the same words are common about code. */
const OF_THE_REVIEW = /\b(?:inspection|packet)\b/i;
const NOT_INSPECTED =
	/\bnot (?:\w+ )?(?:inspected|reviewed)\b|\b(?:did|could) not (?:\w+ )?(?:inspect|read|review)\b/i;

/** Each word of doubt: whether the text has it, and whether the result line admits it. */
const DOUBTS = [
	{
		word: "blocker",
		isIn: (text) =>
			/\b(?:blockers?|violations?)\b/i.test(text.replace(DENIALS, "")),
		isAdmitted: ({ blockers }) => blockers > 0,
	},
	{
		word: "failed",
		isIn: (text) => /\bresult\b(?: is| was)?\W*failed\b/i.test(text),
		isAdmitted: ({ blockers, inspection }) =>
			blockers > 0 || inspection !== "complete",
	},
	{
		word: "partial",
		isIn: (text) =>
			NOT_INSPECTED.test(text) ||
			linesOf(text).some((l) => PARTIAL.test(l) && OF_THE_REVIEW.test(l)),
		isAdmitted: ({ inspection }) => inspection !== "complete",
	},
	{
		word: "needs-run",
		isIn: (text) => /\bneeds[- ]run\b(?!\W*(?:none|0)\b)/i.test(text),
		isAdmitted: ({ needs_run }) => needs_run > 0,
	},
];

/** The first thing the report says that `result` does not admit, or null. */
const doubtIn = (lines, result) => {
	const text = lines
		.filter((line) => !line.includes(MARK))
		.join("\n")
		.replace(/[*_`]/g, "");
	const found = DOUBTS.find((d) => !d.isAdmitted(result) && d.isIn(text));
	return found?.word ?? null;
};

/** What the report `text` comes to: the fields of its result line, `result` (`read`,
    `contradicts` or `no-result-line`), and in `doubt` the word that contradicts it. */
export const reviewReport = (text) => {
	const lines = linesOf(text);
	const line = resultLine(lines);
	const doubt = doubtIn(lines, line ?? { ...NO_LINE, inspection: "complete" });
	const read = doubt === null ? "read" : "contradicts";
	return {
		...(line ?? NO_LINE),
		result: line === null ? "no-result-line" : read,
		doubt,
	};
};
