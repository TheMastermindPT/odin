// review-report.mjs: the strict reader of what a slice reviewer hands back, for the review
// record (review-record.mjs). The formats are the Output sections of
// agents/artifact-code-reviewer.md, artifact-coverage-reviewer.md and slice-verifier.md.
//
// It reads fixed words, counts and hashes, never a finding's text. What it cannot read
// whole is `unreadable`, never 0 blockers (degrade-distinguishes-broken):
//   - every reviewer states its inspection; the worst word said holds;
//   - a pair reviewer ends on its findings table, a header with no rows being none, or on
//     the words "No findings" alone;
//   - slice-verifier ends on its three rows, each OK, WARNING or VIOLATION; one that is
//     INCOMPLETE, UNAVAILABLE or BROKEN is what its inspection is;
//   - `needs-run:` lines are counted: a review with one is not clean.
// Blockers are counted even in a table that is unreadable, so none is lost.
//
// packetFacts gives what a packet line keeps of a packet, and reportProof compares a
// report with it. A reviewer quotes the packet's last line in its own markup, so the line
// is compared by its letters and digits alone: the report must hold a stretch of the same
// length with the same hash.
//
// Importable: REVIEW_ROLES, packetFacts, reviewReport, reportedPacket, reportProof.

import { createHash } from "node:crypto";

const VERIFIER = "slice-verifier";

/** The reviewers of a slice candidate in the normal lane. */
export const REVIEW_ROLES = Object.freeze([
	VERIFIER,
	"artifact-code-reviewer",
	"artifact-coverage-reviewer",
]);

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

/** The letters and digits of `text`. */
const bare = (text) => text.replace(/[^\p{L}\p{N}]/gu, "");

/** A line without its markup: bullets, heading marks, numbers, bold and code. */
const plain = (line) =>
	line
		.replace(/[*_`]/g, "")
		.replace(/^[\s>#-]*(?:\d+[.)]\s+)?/, "")
		.trim();

const linesOf = (text) => text.split(/\r?\n/);

// ---- the packet -----------------------------------------------------------------

/** What a packet line keeps of the packet `text`: its hash, its line count as `wc -l`
    prints it, and its last line by the hash and the length of its letters and digits. */
export const packetFacts = (text) => {
	const last = bare(linesOf(text.trimEnd()).at(-1));
	return {
		packet_sha256: sha256(text),
		lines: text.split("\n").length - 1,
		last_line_sha256: sha256(last),
		last_line_chars: last.length,
	};
};

const PACKET_HASH = /packet_sha256[^\n]{0,60}?\b([0-9a-f]{64})\b/g;

/** The packet hash a report gives beside its name, or null for none or several. */
export const reportedPacket = (text) => {
	const found = new Set([...text.matchAll(PACKET_HASH)].map((m) => m[1]));
	return found.size === 1 ? [...found][0] : null;
};

/** True when the report gives `count` on a line about lines. */
const givesLineCount = (text, count) =>
	linesOf(text).some(
		(line) =>
			/\blines?\b|\bwc\b/i.test(line) &&
			(
				line.replace(/(?<=\d),(?=\d{3}\b)/g, "").match(/\b\d+\b/g) ?? []
			).includes(String(count)),
	);

/** True when the report quotes the packet's last line (see the header). */
const quotesLastLine = (text, { last_line_sha256, last_line_chars: size }) => {
	const said = bare(text);
	for (let at = 0; at + size <= said.length; at++)
		if (sha256(said.slice(at, at + size)) === last_line_sha256) return true;
	return false;
};

const readProof = (text, packet) => {
	if (!givesLineCount(text, packet.lines)) return "no-line-count";
	return quotesLastLine(text, packet) ? "full" : "no-last-line";
};

const MODE = /\bmode\b\W{0,8}(intent|candidate)\b/i;
const CANDIDATE =
	/\bcandidate(?:[ _](?:revision|commit))?\W{1,8}([0-9a-f]{7,40})\b/i;

/** What a report says of the packet it is on: its mode, the first candidate commit it
    names (each null when it says none), and whether it proves that it read `packet`
    whole. */
export const reportProof = (text, packet) => ({
	mode: MODE.exec(text)?.[1].toLowerCase() ?? null,
	candidate: CANDIDATE.exec(text)?.[1].toLowerCase() ?? null,
	read: readProof(text, packet),
});

// ---- the outcome ----------------------------------------------------------------

const INSPECTION =
	/\binspection\b(?:\s+(?:outcome|status|is|was))?[\s:=|]*(completed|incomplete|unavailable|broken)\b/gi;

/** The inspection the report states: the first word that is not `completed` when it says
    several, or `unreadable` when it says none. */
const inspectionOf = (lines) => {
	const said = lines
		.filter((line) => !line.startsWith("|"))
		.flatMap((line) => [...plain(line).matchAll(INSPECTION)])
		.map((m) => m[1].toLowerCase());
	return said.find((word) => word !== "completed") ?? said[0] ?? "unreadable";
};

/** Whether what follows `needs-run:` says that there is none. */
const isNone = (text) => /^(?:none)?\W*$/i.test(text);

const NEEDS_RUN = /^needs-run\b(?:\s+lines?)?\s*:?(?:\s+lines?\b)?\s*(.*)$/i;
const isHeading = (line) => /^\s*(?:#|\*\*[^*]+\*\*\W*$)/.test(line);

const ROW_NAMES = ["Decisions", "Cross-slice", "Research"];
const isRow = (text) => ROW_NAMES.some((name) => text.startsWith(`${name}:`));

const endsChecks = (text) => /^(?:polish\b|\|)/i.test(text) || isRow(text);

/** What a line is to the count of checks: a `title` over them (a heading such as
    "needs-run and polish" is no check), one check by its own words, the `end` of the
    lines under a title, or other `text`. */
const needsRunKind = (line) => {
	const text = plain(line);
	const named = NEEDS_RUN.exec(text);
	if (named === null) {
		if (isHeading(line) || endsChecks(text)) return "end";
		return isNone(text) ? "none" : "text";
	}
	const own = isHeading(line) ? "" : named[1];
	if (own === "") return "title";
	return isNone(own) ? "none" : "check";
};

/** How many checks the report leaves to run: each `needs-run:` line, and each line under
    a `needs-run` heading, that is not "none". */
const needsRunIn = (lines) => {
	let count = 0;
	let isUnder = false;
	for (const kind of lines.map(needsRunKind)) {
		if (kind === "title") isUnder = true;
		if (kind === "end") isUnder = false;
		const counts = isUnder ? ["check", "text"] : ["check"];
		if (counts.includes(kind)) count += 1;
	}
	return count;
};

// ---- a pair reviewer's table ----------------------------------------------------

const COLUMNS =
	"plan-loc|codebase-loc|severity|dimension|finding|recommendation";
const SEVERITIES = ["blocker", "concern", "suggestion"];
const DIMENSIONS = [
	"code-quality",
	"codebase-fit",
	"actionability",
	"test-contract",
	"verification-coverage",
];

const cellsOf = (line) =>
	line
		.trim()
		.split(/(?<!\\)\|/)
		.slice(1, -1)
		.map((cell) => cell.replace(/[*_`]/g, "").trim().toLowerCase());

const isHeader = (line) => cellsOf(line).join("|") === COLUMNS;
const isSeparator = (line) => /^\s*\|(?:\s*:?-+:?\s*\|){6}\s*$/.test(line);

/** Whether a row can be read. A raw `|` in the finding makes more cells after the
    dimension, which moves nothing that is read. */
const isFinding = (cells) =>
	cells.length >= 6 &&
	SEVERITIES.includes(cells[2]) &&
	DIMENSIONS.includes(cells[3]);

/** The rows of the one table the report ends on, or null. */
const findingsOf = (lines) => {
	const at = lines.findIndex(isHeader);
	if (at === -1)
		return /^No findings\W*$/i.test(plain(lastOf(lines))) ? [] : null;
	const [separator = "", ...rows] = lines.slice(at + 1);
	if (!isSeparator(separator)) return null;
	const cells = rows.filter((line) => line.trim() !== "").map(cellsOf);
	return cells.every(isFinding) ? cells : null;
};

const lastOf = (lines) => lines.findLast((line) => line.trim() !== "") ?? "";

const pairCounts = (lines) => {
	const rows = findingsOf(lines);
	const all = rows ?? lines.map(cellsOf);
	const count = (severity) =>
		all.filter((cells) => cells.includes(severity)).length;
	return {
		isRead: rows !== null,
		blockers: rows === null ? count("blocker") : bySeverity(rows, "blocker"),
		concerns: bySeverity(rows ?? [], "concern"),
		suggestions: bySeverity(rows ?? [], "suggestion"),
	};
};

const bySeverity = (rows, severity) =>
	rows.filter((cells) => cells[2] === severity).length;

// ---- slice-verifier's rows ------------------------------------------------------

const ROW_WORD =
	/\b(VIOLATION|WARNING|INCOMPLETE|UNAVAILABLE|BROKEN)\b(?=\s*:|\s*$)/;

/** The parts of a row's value, each `{ word, items }`: its word, and how many `V<n>`
    entries it lists (at least 1). Null when it says anything else. */
const partsOf = (value) => {
	if (/^OK\W*$/.test(value)) return [];
	const [before, ...rest] = value.replace(/^OK\s*[;|]\s*/, "").split(ROW_WORD);
	if (before !== "" || rest.length === 0) return null;
	const parts = [];
	for (let i = 0; i < rest.length; i += 2) {
		const items = rest[i + 1].match(/(?:^:|;)\s*V\d+\b/g) ?? [];
		parts.push({ word: rest[i], items: Math.max(1, items.length) });
	}
	return parts;
};

/** The parts of the three rows the report ends on, or null when they are not there. */
const rowParts = (lines) => {
	const last = lines
		.map(plain)
		.filter((line) => line !== "")
		.slice(-3);
	const rows = ROW_NAMES.map((name, i) =>
		last[i]?.startsWith(`${name}:`)
			? partsOf(last[i].slice(name.length + 1).trim())
			: null,
	);
	return rows.includes(null) ? null : rows.flat();
};

const verifierCounts = (lines) => {
	const parts = rowParts(lines);
	const said =
		parts ??
		lines
			.map(plain)
			.filter(isRow)
			.flatMap((row) => partsOf(row.replace(/^\S+\s*/, "")) ?? []);
	const items = (word) =>
		said
			.filter((part) => part.word === word)
			.reduce((sum, part) => sum + part.items, 0);
	return {
		isRead: parts !== null,
		stopped: said.find((p) => !["VIOLATION", "WARNING"].includes(p.word))?.word,
		blockers: items("VIOLATION"),
		concerns: items("WARNING"),
		suggestions: 0,
	};
};

/** What the report `text` of `role` says: `{ inspection, blockers, concerns, suggestions,
    needs_run }` (see the header). */
export const reviewReport = (role, text) => {
	const lines = linesOf(text);
	const { isRead, stopped, ...counts } = (
		role === VERIFIER ? verifierCounts : pairCounts
	)(lines);
	const said = inspectionOf(lines);
	const inspection =
		said === "completed" && stopped !== undefined
			? stopped.toLowerCase()
			: said;
	return {
		inspection: isRead ? inspection : "unreadable",
		...counts,
		needs_run: needsRunIn(lines),
	};
};
