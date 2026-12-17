// fold-findings.mjs: groups the rows of a merged review table that two reviewers raised
// about the same thing, so the developer triages each group once
// (artifact-review-dispatch.md section 4). Two rows fold when their sources differ and
//   - they cite the same file within 10 lines (review-yield.mjs sharesLocation, the
//     match the yield report uses), read from the `codebase-loc` cell (any cell when the
//     table has none) as `path:line` or `path:start-end`; or
//   - they name the same behavior or decision id (`B3`, `D2`), read from the `plan-loc`
//     cell (any cell when the table has none).
// Folding is transitive. One source never folds with itself: a reviewer's two rows are
// two findings. Nothing is hidden: every row is printed, under a leading `group` cell
// that names the group and every source in it (`G1 (code, coverage)`). Groups run from
// the most severe (blocker, critical, violation; then concern, important, warning;
// then suggestion), ties in table order; rows keep table order within a group.
//
// CLI, run only as the entry point:
//   node fold-findings.mjs <review.md>
// Prints `fold-findings: <n> rows, <g> groups, <f> rows folded`, then each review
// table, folded (exit 0). A file that cannot be read, no table with a `source` (or
// `reviewer`) column, or a row whose cell count differs from its header is broken: it
// prints `fold-findings: broken: <detail>` on stderr, nothing on stdout, and exits 2.
//
// Importable: foldTable (pure: the file's text in, `{ text, rows, groups, folded }`
// out; throws on a broken table).

import { readFileSync } from "node:fs";
import { isMain } from "./is-main.mjs";
import { normalizeSources, sharesLocation } from "./review-yield.mjs";

const SEPARATOR = /^\|[\s:|-]+\|$/;
const LOCATION = /([\w./-]+\.[A-Za-z0-9]+):(\d+)(?:-(\d+))?/g;
const ID = /\b([BD]\d+)\b/g;

const cellsOf = (line) =>
	line
		.split(/(?<!\\)\|/)
		.slice(1, -1)
		.map((cell) => cell.trim());

const RANKS = [
	/^(blocker|critical|violation)/i,
	/^(concern|important|warning)/i,
	/^suggestion/i,
];

const rankOf = (severity) => {
	const at = RANKS.findIndex((re) => re.test(String(severity ?? "").trim()));
	return at === -1 ? RANKS.length : at;
};

/** The columns a table's header names, or null when it has no source column. */
const columnsOf = (header) => {
	const names = cellsOf(header).map((h) => h.toLowerCase());
	const source = names.findIndex((h) => h === "source" || h === "reviewer");
	if (source === -1) return null;
	return {
		count: names.length,
		source,
		loc: names.indexOf("codebase-loc"),
		plan: names.indexOf("plan-loc"),
		severity: names.indexOf("severity"),
	};
};

const cellOr = (cells, at) => (at === -1 ? cells.join(" ") : (cells[at] ?? ""));

/** One table row as a finding the matchers read. */
const findingOf = (line, cells, cols, index) => ({
	index,
	line,
	sources: normalizeSources(cells[cols.source]),
	rank: rankOf(cols.severity === -1 ? "" : cells[cols.severity]),
	ids: [...cellOr(cells, cols.plan).matchAll(ID)].map((m) => m[1]),
	evidence: [...cellOr(cells, cols.loc).matchAll(LOCATION)].map((m) => ({
		path: m[1],
		startLine: Number(m[2]),
		endLine: Number(m[3] ?? m[2]),
	})),
});

const sameSources = (a, b) =>
	a.sources.length === b.sources.length &&
	a.sources.every((s) => b.sources.includes(s));

const matches = (a, b) =>
	!sameSources(a, b) &&
	(a.ids.some((id) => b.ids.includes(id)) || sharesLocation(a, b));

/** Group number per finding: connected components of `matches`. */
const componentsOf = (findings) => {
	const parent = findings.map((_, i) => i);
	const root = (i) => (parent[i] === i ? i : (parent[i] = root(parent[i])));
	findings.forEach((a, i) => {
		for (let j = i + 1; j < findings.length; j++)
			if (matches(a, findings[j])) parent[root(j)] = root(i);
	});
	return findings.map((_, i) => root(i));
};

/** The rows of one table as groups, most severe first. */
const groupsOf = (findings) => {
	const roots = componentsOf(findings);
	const byRoot = new Map();
	findings.forEach((f, i) => {
		const list = byRoot.get(roots[i]) ?? [];
		list.push(f);
		byRoot.set(roots[i], list);
	});
	const rankOfGroup = (g) => Math.min(...g.map((f) => f.rank));
	return [...byRoot.values()].sort(
		(a, b) => rankOfGroup(a) - rankOfGroup(b) || a[0].index - b[0].index,
	);
};

/** The table whose header is at line `at` of `lines`, folded; `next` is the group
    number to start from. Throws on a row with the wrong cell count. */
const foldAt = (lines, at, cols, next) => {
	const findings = [];
	let end = at + 2;
	for (; (lines[end] ?? "").startsWith("|"); end++) {
		const cells = cellsOf(lines[end]);
		if (cells.length !== cols.count)
			throw new Error(
				`line ${end + 1}: ${cells.length} cells, header has ${cols.count}`,
			);
		findings.push(findingOf(lines[end], cells, cols, end));
	}
	const groups = groupsOf(findings);
	const rows = groups.flatMap((group, g) => {
		const sources = [...new Set(group.flatMap((f) => f.sources))].sort();
		const label = `G${next + g} (${sources.join(", ")})`;
		return group.map((f) => `| ${label} ${f.line}`);
	});
	const head = [`| group ${lines[at]}`, `| --- ${lines[at + 1]}`];
	return {
		end,
		out: [...head, ...rows],
		rows: findings.length,
		groups: groups.length,
	};
};

/** The review file's `text` with every review table folded, and the counts. Throws when
    no table has a source column, or a row's cell count is wrong. */
export const foldTable = (text) => {
	const lines = text
		.replace(/\r\n/g, "\n")
		.split("\n")
		.map((l) => l.trim());
	const out = [];
	let rows = 0;
	let groups = 0;
	for (let i = 0; i < lines.length; i++) {
		const cols =
			lines[i].startsWith("|") && SEPARATOR.test(lines[i + 1] ?? "")
				? columnsOf(lines[i])
				: null;
		if (cols === null) continue;
		const table = foldAt(lines, i, cols, groups + 1);
		out.push(...table.out, "");
		rows += table.rows;
		groups += table.groups;
		i = table.end - 1;
	}
	if (out.length === 0) throw new Error("no review table with a source column");
	return { text: out.join("\n"), rows, groups, folded: rows - groups };
};

if (isMain(import.meta.url)) {
	try {
		const [path, ...rest] = process.argv.slice(2);
		if (!path || rest.length)
			throw new Error("usage: fold-findings.mjs <review.md>");
		const { text, rows, groups, folded } = foldTable(
			readFileSync(path, "utf8"),
		);
		process.stdout.write(
			`fold-findings: ${rows} rows, ${groups} groups, ${folded} rows folded\n\n${text}`,
		);
	} catch (error) {
		const detail = String(error?.message ?? error).split("\n")[0];
		process.stderr.write(`fold-findings: broken: ${detail}\n`);
		process.exitCode = 2;
	}
}
