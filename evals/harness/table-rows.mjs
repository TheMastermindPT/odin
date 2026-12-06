// table-rows.mjs — per-row checks over a reviewer's six-column findings table, for
// `checks.table_rows` in a case (grade-artifact.mjs runs them):
//
//   recall: [{ id, cites: [{ path, line?, radius? }], anchor?, anchors?, note? }]
//     passes when ONE row cites a listed file (within `radius` lines, default 60) AND
//     its finding or recommendation, citations cut out, matches the `anchor` regex
//     (case-insensitive) and names one of `anchors` (whole tokens, case-sensitive,
//     the rule in recall-anchors.mjs): location and meaning together. An item with
//     neither is graded on location alone and marked `recall: location-only`.
//   max:    [{ id, severity?, match?, max, note? }]
//     restraint: the rows with that severity and matching `match` number at most `max`.
//   cited:  [{ id, severity, match?, note? }]
//     every such row's codebase-loc cites a file and line that exist in the worktree.
//
// Restraint and citation checks earn nothing on an incomplete review (`complete`
// false), like the grader's other ceilings. Pure: the caller supplies the cite reader
// and the worktree lookups.
//
// Importable: findingRows, gradeTableRows.

import {
	hasAnchors,
	namesAnchor,
	recallMark,
	withoutCites,
} from "./recall-anchors.mjs";

const HEADER = "plan-loc";
const SEPARATOR = /^:?-{3,}:?$/;

/** The six cells of a markdown table line, honouring `\|`. */
const cellsOf = (line) =>
	line
		.trim()
		.split(/(?<!\\)\|/)
		.slice(1, -1)
		.map((cell) => cell.trim());

/** The body rows `{ cells, text }` of every six-column findings table in `body`. */
export const findingRows = (body) =>
	body
		.split(/\r?\n/)
		.filter((line) => line.trim().startsWith("|"))
		.map((line) => ({ cells: cellsOf(line), text: line.trim() }))
		.filter(
			({ cells }) =>
				cells.length === 6 &&
				cells[0] !== HEADER &&
				!cells.every((cell) => SEPARATOR.test(cell)),
		);

const nearLine = (cite, want) =>
	want.line == null ||
	(cite.line != null && Math.abs(cite.line - want.line) <= (want.radius ?? 60));

/** True when `row` cites one of `wants` (same file, near its line). */
const citesOneOf = (row, wants, deps) =>
	deps.cites(row.text).some((cite) => {
		const rel = deps.resolve(cite.tok);
		return wants.some(
			(want) =>
				rel != null &&
				rel === (deps.resolve(want.path) ?? want.path) &&
				nearLine(cite, want),
		);
	});

const selects = (item) => {
	const re = item.match ? new RegExp(item.match, "i") : null;
	return (row) =>
		(item.severity == null || row.cells[2] === item.severity) &&
		(re == null || re.test(row.text));
};

/** True when the row's codebase-loc cites a real file at a line it has. */
const realCite = (row, deps) =>
	deps.cites(row.cells[1]).some((cite) => {
		const rel = deps.resolve(cite.tok);
		return (
			rel != null &&
			cite.line != null &&
			cite.line >= 1 &&
			cite.line <= deps.lineCount(rel)
		);
	});

const INCOMPLETE = "current review integrity failed; restraint not established";

/** The row's finding and recommendation with every citation cut out, so an anchor
    never matches only a cited file's name. */
const prose = (row, deps) =>
	withoutCites(`${row.cells[4]} ${row.cells[5]}`, deps.cites);

/** What a row's prose must hold for `item`: its `anchor` regex and one of its
    `anchors` (recall-anchors.mjs), each only when the item sets it. */
const meaningOf = (item) => {
	const anchor = item.anchor ? new RegExp(item.anchor, "i") : null;
	const anchors = hasAnchors(item) ? item.anchors : null;
	const wants = [
		anchor && `matches /${item.anchor}/i`,
		anchors && `names one of [${anchors.join(", ")}]`,
	].filter(Boolean);
	return {
		anchored: wants.length > 0,
		label: wants.length ? ` and ${wants.join(" and ")}` : "",
		holds: (text) =>
			(anchor == null || anchor.test(text)) &&
			(anchors == null || namesAnchor(text, anchors)),
	};
};

const recallOf = (item, rows, deps) => {
	const meaning = meaningOf(item);
	const hits = rows.filter(
		(row) =>
			meaning.holds(prose(row, deps)) && citesOneOf(row, item.cites, deps),
	);
	const mark = recallMark(meaning.anchored);
	return {
		text: `table recall ${item.id}: one row cites ${item.cites.map((c) => `${c.path}${c.line ? `:${c.line}` : ""}`).join(" or ")}${meaning.label} — ${item.note ?? ""}`,
		passed: hits.length > 0,
		evidence: `${hits.length ? hits[0].text.slice(0, 200) : "no such row"}${mark.note}`,
		recall: mark.recall,
	};
};

const maxOf = (item, rows, complete) => {
	const n = rows.filter(selects(item)).length;
	return {
		text: `table restraint ${item.id}: <= ${item.max} ${item.severity ?? "any"} row(s)${item.match ? ` matching /${item.match}/i` : ""} — ${item.note ?? ""}`,
		passed: complete && n <= item.max,
		evidence: complete ? `rows: ${n}` : INCOMPLETE,
	};
};

const citedOf = (item, rows, deps, complete) => {
	const bad = rows.filter(selects(item)).filter((row) => !realCite(row, deps));
	return {
		text: `table cited ${item.id}: every ${item.severity} row's codebase-loc is a real path:line — ${item.note ?? ""}`,
		passed: complete && bad.length === 0,
		evidence: !complete
			? INCOMPLETE
			: bad.length
				? `uncited: ${bad[0].cells[1]}`
				: "all cited",
	};
};

/** Expectations `{ text, passed, evidence }` for `spec` over `rows`; `deps` is
    `{ cites(text) -> [{ tok, line }], resolve(tok) -> repo path | null,
    lineCount(repo path) -> number }`. */
export const gradeTableRows = (spec, rows, deps, complete) => [
	...(spec.recall ?? []).map((item) => recallOf(item, rows, deps)),
	...(spec.max ?? []).map((item) => maxOf(item, rows, complete)),
	...(spec.cited ?? []).map((item) => citedOf(item, rows, deps, complete)),
];
