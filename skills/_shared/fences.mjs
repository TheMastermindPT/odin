// fences.mjs — the single owner of Markdown code-fence parsing for odin's helpers and hooks
// (D26 of .odin/artifacts/designs/2026-10-04_19-05-47_risk-lanes-short-cycles.md).
//
// Line-anchored and marker-aware, after CommonMark: an opener is up to 3 spaces, a run of 3+
// of ONE marker character (backtick or tilde) and an info string; a backtick info string holds
// no backtick, a tilde one may. A closer is up to 3 spaces and a run of the SAME marker at
// least as long as the opener's, followed only by spaces or tabs. Inside an open fence nothing
// else opens, so a 3-backtick line inside a 4-backtick fence, or any backtick line inside a
// tilde fence, is content. Lines split on \r?\n. An opener that never closes is reported,
// never silently dropped.
//
// Importable: parseFences.

const OPENER = /^ {0,3}(?:(`{3,})([^`]*)|(~{3,})(.*))$/;
const CLOSER = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

/** The opener `line` starts, or null: { marker, ticks, info, lang }. */
function opener(line) {
	const m = line.match(OPENER);
	if (!m) return null;
	const run = m[1] ?? m[3];
	const info = (m[2] ?? m[4]).trim();
	return {
		marker: run[0],
		ticks: run.length,
		info,
		lang: info.split(/\s+/)[0].toLowerCase(),
	};
}

/** Whether `line` closes the fence `open`: same marker, a run at least as long. */
function closes(line, open) {
	const m = line.match(CLOSER);
	return m !== null && m[1][0] === open.marker && m[1].length >= open.ticks;
}

/**
 * Every fenced code block in `text`.
 * Returns { fences, unterminated }: each fence is { start, end, marker, ticks, info, lang,
 * lines } with 1-based opening/closing line numbers, `marker` "`" or "~" and `ticks` the
 * opener's run length; `unterminated` is null or { start, marker, ticks, info, lang, lines }
 * for an opener never closed (its lines run to the end of the text).
 */
export function parseFences(text) {
	const fences = [];
	let open = null;
	text.split(/\r?\n/).forEach((line, i) => {
		if (open === null) {
			const o = opener(line);
			if (o) open = { start: i + 1, ...o, lines: [] };
			return;
		}
		if (closes(line, open)) {
			fences.push({ ...open, end: i + 1 });
			open = null;
			return;
		}
		open.lines.push(line);
	});
	return { fences, unterminated: open };
}
