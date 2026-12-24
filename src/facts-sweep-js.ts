// facts-sweep-js.ts: what `odin facts-sweep --lang js` prints and judges: the comparison
// of the JS/TS test scanner and the syntax tree ast-grep reads, over every git-tracked
// `*.test.*` and `*.spec.*` file (skills/_shared/facts/js-sweep.mjs).
//
//   any disagreement, on a test or on how a title is read  -> changes-required, exit 1
//   else ast-grep unavailable or a call broken, or anything
//   unsure, unread by the scanner or unreadable            -> uncertain, exit 0
//   else no test compared at all                           -> uncertain, exit 0
//   else                                                  -> acceptable, exit 0
//
// Importable: JS_DATA_SCHEMA, jsSweep.

import type {
	JsSweep,
	JsSweepSummary,
	TitleDisagreement,
} from "../skills/_shared/facts/js-sweep.d.mts";
import { sweepJsFacts } from "../skills/_shared/facts/js-sweep.mjs";
import { schema } from "./contract.ts";
import {
	BROKEN,
	brokenLine,
	count,
	DISAGREEMENTS,
	disagreementLine,
	nullable,
	plural,
	REASON,
	reasonLine,
	section,
	UNREADABLE,
	unlessEmpty,
} from "./facts-sweep-parts.ts";

const TOOL = schema.object({
	bin: schema.string(),
	version: schema.string(),
	how: schema.oneOfValues(["configured", "PATH"]),
});

export const JS_DATA_SCHEMA = schema.object({
	lang: { const: "js" },
	summary: schema.object({
		status: schema.oneOfValues(["ok", "unavailable", "broken"]),
		why: nullable(schema.string()),
		tool: nullable(TOOL),
		calls: count(),
		ms: count(),
		files: count(),
		tests: count(),
		compared: count(),
		agreed: count(),
		disagreed: count(),
		unsure: count(),
		unsure_files: count(),
		scanner_unread: count(),
		scanner_unread_files: count(),
		broken_files: count(),
		broken_tests: count(),
		unavailable_files: count(),
		unavailable_tests: count(),
		unreadable: count(),
		titles_compared: count(),
		titles_disagreed: count(),
		computed_titles: count(),
	}),
	disagreements: DISAGREEMENTS,
	title_disagreements: schema.array(
		schema.object({
			path: schema.string(),
			test: schema.string(),
			differs: schema.oneOfValues(["title cut", "title pattern"]),
			scanner: nullable(schema.string()),
		}),
	),
	unsure: schema.array(REASON),
	scanner_unread: schema.array(REASON),
	broken: BROKEN,
	unreadable: UNREADABLE,
	out: nullable(schema.string()),
});

const countsLine = (s: JsSweepSummary): string => {
	const files = (n: number) => plural(n, "file");
	const parts = [
		`${s.compared} compared`,
		`${s.agreed} agreed`,
		`${s.disagreed} disagreed`,
		`${s.unsure} unsure in ${files(s.unsure_files)}`,
		`${s.scanner_unread} the scanner cannot read in ${files(s.scanner_unread_files)}`,
		`${s.broken_tests} broken tests in ${files(s.broken_files)}`,
		`${s.unavailable_tests} unavailable tests in ${files(s.unavailable_files)}`,
	];
	const titles = `${s.titles_disagreed} of ${s.titles_compared} titles with \${} parts read differently`;
	return `${files(s.files)}, ${plural(s.tests, "test")}: ${parts.join(", ")}; ${titles}`;
};

const toolLine = (s: JsSweepSummary): string => {
	const tool = s.tool === null ? "" : ` ${s.tool.version} (${s.tool.how})`;
	const why = s.why === null ? "" : `: ${s.why}`;
	const ran = s.tool === null ? "" : `, ${plural(s.calls, "call")}, ${s.ms} ms`;
	return `ast-grep${tool}: ${s.status}${why}${ran}`;
};

const titleLine = (d: TitleDisagreement): string =>
	`  ${d.path}::${d.test}  ${d.differs}  read as: ${d.scanner ?? "nothing"}`;

const textOf = (verdict: string, sweep: JsSweep): string => {
	const { summary, disagreements, title_disagreements: titles } = sweep;
	const none = disagreements.length + titles.length === 0;
	const lines = [
		`facts-sweep (js): ${verdict}`,
		countsLine(summary),
		toolLine(summary),
		...(summary.computed_titles === 0
			? []
			: [
					`${plural(summary.computed_titles, "test")} with a computed title, not compared`,
				]),
		...sweep.notes.map((note) => `note: ${note}`),
		...(none ? ["", "no disagreements"] : []),
		...section("disagreements", disagreements.map(disagreementLine)),
		...section("title disagreements", titles.map(titleLine)),
		...section("unsure", sweep.unsure.map(reasonLine)),
		...section("the scanner cannot read", sweep.scanner_unread.map(reasonLine)),
		...section("broken files", sweep.broken.map(brokenLine)),
		...section("unreadable", sweep.unreadable.map(reasonLine)),
	];
	return `${lines.join("\n")}\n`;
};

/** The verdict and exit code of a sweep (see the header). */
const judge = (s: JsSweepSummary) => {
	if (s.disagreed + s.titles_disagreed > 0)
		return { verdict: "changes-required", exitCode: 1 } as const;
	const unsettled = s.unsure_files + s.scanner_unread_files + s.unreadable;
	return s.status !== "ok" || unsettled > 0
		? ({ verdict: "uncertain", exitCode: 0 } as const)
		: ({ verdict: "acceptable", exitCode: 0 } as const);
};

/** The JS/TS sweep of the repository at `top` under `folder`, as the command answers it:
    its envelope fields, its readable `text` and its JSONL `lines`. */
export const jsSweep = (where: {
	readonly top: string;
	readonly folder: string;
}) => {
	const swept = sweepJsFacts(where);
	const { verdict, exitCode, notes } = unlessEmpty(
		{ ...judge(swept.summary), notes: swept.notes },
		swept.summary,
	);
	const sweep = { ...swept, notes };
	const { lines, notes: _notes, ...found } = sweep;
	return {
		exitCode,
		verdict,
		summary: countsLine(sweep.summary),
		data: { lang: "js", ...found },
		diagnostics: [...notes],
		text: textOf(verdict, sweep),
		lines,
	};
};
