// fix-packet-parts.ts: the parts `odin fix-packet` (fix-packet.ts) builds a fix packet
// from: the prior findings the fix claims to address, the paths they cite, the fix
// patch and what it touches, and the lines outside the fix that name what it changed.
// Each reader throws when git or a file cannot be read; nothing is guessed.

import { classifyResolution } from "../skills/_shared/review-yield.mjs";
import { gitProblem, nulFields, runGit } from "./git.ts";
import type { AbsPath, RepoPath, Rev } from "./packet-types.ts";

const MAX_NAMES = 10;
const MAX_CALLERS = 40;

/** The prior findings a fix claims to address: the rows of the review's tables whose
    `resolution` (or `triage`) cell says fixed, under their table's header. */
export type Fixed = { readonly table: string; readonly rows: number };

const cellsOf = (line: string): string[] =>
	line
		.split(/(?<!\\)\|/)
		.slice(1, -1)
		.map((cell) => cell.trim());

const SEPARATOR = /^\|[\s:|-]+\|$/;

/** The fixed rows of the table whose header is at line `at`, with its header. */
const fixedRowsAt = (lines: readonly string[], at: number): string[] => {
	const header = cellsOf(lines[at] ?? "").map((h) => h.toLowerCase());
	const column = header.findIndex((h) => h === "resolution" || h === "triage");
	if (column === -1) return [];
	const rows: string[] = [];
	for (let i = at + 2; (lines[i] ?? "").startsWith("|"); i++) {
		const cell = cellsOf(lines[i] ?? "")[column];
		if (classifyResolution(cell) === "acted") rows.push(lines[i] ?? "");
	}
	return rows.length ? [lines[at] ?? "", lines[at + 1] ?? "", ...rows] : [];
};

/** The fixed findings of a review file's `text`, every table's fixed rows kept with
    their header. */
export const fixedFindings = (text: string): Fixed => {
	const lines = text
		.replace(/\r\n/g, "\n")
		.split("\n")
		.map((l) => l.trim());
	const tables = lines.flatMap((line, i) =>
		line.startsWith("|") && SEPARATOR.test(lines[i + 1] ?? "")
			? [fixedRowsAt(lines, i)]
			: [],
	);
	const kept = tables.filter((t) => t.length > 0);
	return {
		table: kept.map((t) => t.join("\n")).join("\n\n"),
		rows: kept.reduce((n, t) => n + t.length - 2, 0),
	};
};

const PATH_TOKEN = /[\w.-]+(?:\/[\w.-]+)*\.[A-Za-z0-9]+/g;

/** The file paths a text cites (`src/a.ts:12` cites `src/a.ts`; a leading `./` is
    dropped), each once. */
export const citedPaths = (text: string): string[] => [
	...new Set(
		(text.match(PATH_TOKEN) ?? []).map((p) => p.replace(/^(?:\.\/)+/, "")),
	),
];

/** True when `cited` names `path` by its full repository-relative path. A bare file
    name (`index.ts`) never counts: it could be any `…/index.ts`, so the fix touches a
    file no finding pins down and the full packet is sent. */
export const isCited = (path: RepoPath, cited: readonly string[]): boolean =>
	cited.includes(path);

const isFeatureFile = (path: string): boolean => path.startsWith(".odin/");

/** The code paths `prior..candidate` changes, the feature's `.odin/` files aside. */
export const changedCode = (
	root: AbsPath,
	prior: Rev,
	candidate: Rev,
): RepoPath[] => {
	const run = runGit(root, [
		"diff",
		"--name-only",
		"-z",
		"--no-renames",
		prior,
		candidate,
	]);
	if (!run.ok) throw new Error(`git diff failed: ${gitProblem(run)}`);
	return nulFields(run.stdout).filter((p) => !isFeatureFile(p));
};

/** The patch of `paths` between `prior` and `candidate`, with `context` lines. */
export const codePatch = (
	root: AbsPath,
	{ prior, candidate }: { readonly prior: Rev; readonly candidate: Rev },
	paths: readonly RepoPath[],
	context = 3,
): string => {
	if (paths.length === 0) return "";
	const run = runGit(root, [
		"diff",
		"--no-color",
		"--no-renames",
		`-U${context}`,
		prior,
		candidate,
		"--",
		...paths,
	]);
	if (!run.ok) throw new Error(`git diff failed: ${gitProblem(run)}`);
	return run.stdout;
};

/** The unified diff of two files' text, from `cwd`. */
export const fileDiff = (cwd: AbsPath, before: string, after: string) => {
	const run = runGit(cwd, ["diff", "--no-index", "--no-color", before, after]);
	if (run.status !== 0 && run.status !== 1)
		throw new Error(`git diff --no-index failed: ${gitProblem(run)}`);
	return run.stdout;
};

/** The paths in backticks on a patch's changed lines, the feature's `.odin/` files
    aside: what an intent fix touches. */
export const touchedInText = (patch: string): string[] => {
	const changed = patch
		.split("\n")
		.filter((l) => /^[+-]/.test(l) && !/^(?:\+\+\+|---) /.test(l));
	const tokens = changed.flatMap((l) =>
		[...l.matchAll(/`([^`\s]+)`/g)].map((m) => m[1] ?? ""),
	);
	return [
		...new Set(
			tokens.flatMap((t) => citedPaths(t)).filter((p) => !isFeatureFile(p)),
		),
	].sort();
};

const DECLARED =
	/\b(?:def|class|function|const|let|var|interface|type|enum)\s+([A-Za-z_$][\w$]*)/g;

/** The names a zero-context patch declares or changes inside: each hunk header's
    enclosing declaration and each declaration on a changed line. */
export const changedNames = (patch: string): string[] => {
	const lines = patch
		.split("\n")
		.filter((l) => l.startsWith("@@") || /^[+-](?![+-]{2} )/.test(l));
	const names = lines.flatMap((l) =>
		[...l.matchAll(DECLARED)].map((m) => m[1] ?? ""),
	);
	return [...new Set(names)].filter(Boolean).slice(0, MAX_NAMES);
};

/** A `git grep` hit (`path:line:text`) as a caller line, or null when it is in a
    changed or feature file. */
const callerOf = (hit: string, changed: readonly RepoPath[]): string | null => {
	const m = /^(.*?):(\d+):(.*)$/.exec(hit);
	const path = m?.[1] ?? "";
	const outside = m !== null && !changed.includes(path) && !isFeatureFile(path);
	return outside ? `\`${path}:${m?.[2]}\`: ${m?.[3]}` : null;
};

/** The lines at `candidate` outside `changed` that name one of `names` as a word, as
    `path:line` and text, at most MAX_CALLERS. */
export const callerLines = (
	root: AbsPath,
	candidate: Rev,
	names: readonly string[],
	changed: readonly RepoPath[],
): string[] => {
	if (names.length === 0) return [];
	const patterns = names.flatMap((n) => ["-e", n]);
	const run = runGit(root, ["grep", "-n", "-w", "-F", ...patterns, candidate]);
	if (!run.ok && run.status !== 1)
		throw new Error(`git grep failed: ${gitProblem(run)}`);
	const prefix = `${candidate}:`;
	return run.stdout
		.split("\n")
		.filter((l) => l.startsWith(prefix))
		.flatMap((l) => callerOf(l.slice(prefix.length), changed) ?? [])
		.slice(0, MAX_CALLERS);
};
