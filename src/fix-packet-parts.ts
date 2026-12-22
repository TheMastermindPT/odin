// fix-packet-parts.ts: the parts `odin fix-packet` (fix-packet.ts) builds a fix packet
// from: the prior findings the fix claims to address, the paths they cite, the fix
// patch and what it touches, and the lines outside the fix that name what it changed.
// Each reader throws when git or a file cannot be read; nothing is guessed.

import { statSync } from "node:fs";
import { join } from "node:path";
import { classifyResolution } from "../skills/_shared/review-yield.mjs";
import { CITE_EXT, extOf } from "../skills/_shared/source-vocab.mjs";
import { gitProblem, nulFields, runGit } from "./git.ts";
import type { AbsPath, GivenPath, RepoPath, Rev } from "./packet-types.ts";

const MAX_NAMES = 10;
const MAX_CALLERS = 40;

/** The prior findings a fix claims to address: the rows of the review's tables whose
    `resolution` (or `triage`) cell says fixed, under their table's header; with how
    many tables the review has, how many have no such column, and how many have the
    column but no fixed row. */
export type Fixed = {
	readonly table: string;
	readonly rows: number;
	readonly tables: number;
	readonly noColumn: number;
	readonly noneFixed: number;
};

/** A table's fixed rows with its header, or why it has none. */
type TableRows =
	| { readonly kind: "fixed"; readonly lines: readonly string[] }
	| { readonly kind: "no-column" | "none-fixed" };

const cellsOf = (line: string): string[] =>
	line
		.split(/(?<!\\)\|/)
		.slice(1, -1)
		.map((cell) => cell.trim());

const SEPARATOR = /^\|[\s:|-]+\|$/;

/** The fixed rows of the table whose header is at line `at`, with its header. */
const fixedRowsAt = (lines: readonly string[], at: number): TableRows => {
	const header = cellsOf(lines[at] ?? "").map((h) => h.toLowerCase());
	const column = header.findIndex((h) => h === "resolution" || h === "triage");
	if (column === -1) return { kind: "no-column" };
	const rows: string[] = [];
	for (let i = at + 2; (lines[i] ?? "").startsWith("|"); i++) {
		const cell = cellsOf(lines[i] ?? "")[column];
		if (classifyResolution(cell) === "acted") rows.push(lines[i] ?? "");
	}
	if (rows.length === 0) return { kind: "none-fixed" };
	return {
		kind: "fixed",
		lines: [lines[at] ?? "", lines[at + 1] ?? "", ...rows],
	};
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
	const kept = tables.flatMap((t) => (t.kind === "fixed" ? [t.lines] : []));
	const count = (kind: TableRows["kind"]) =>
		tables.filter((t) => t.kind === kind).length;
	return {
		table: kept.map((t) => t.join("\n")).join("\n\n"),
		rows: kept.reduce((n, t) => n + t.length - 2, 0),
		tables: tables.length,
		noColumn: count("no-column"),
		noneFixed: count("none-fixed"),
	};
};

/** The warnings for tables none of whose rows counts as fixed: a table with no
    resolution or triage column, and one whose column marks no row fixed. */
export const fixedWarnings = (fixed: Fixed): string[] => {
	const { tables, noColumn, noneFixed } = fixed;
	const lines: string[] = [];
	if (noColumn === 1)
		lines.push(
			`warning: 1 of ${tables} findings tables has no resolution or triage column, so none of its rows can count as fixed`,
		);
	else if (noColumn > 1)
		lines.push(
			`warning: ${noColumn} of ${tables} findings tables have no resolution or triage column, so none of their rows can count as fixed`,
		);
	if (noneFixed === 1)
		lines.push(
			`warning: 1 of ${tables} findings tables marks no row fixed in its resolution or triage column`,
		);
	else if (noneFixed > 1)
		lines.push(
			`warning: ${noneFixed} of ${tables} findings tables mark no row fixed in their resolution or triage column`,
		);
	return lines;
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

const isFeatureFile = (path: RepoPath): boolean => path.startsWith(".odin/");

/** A segment that rules a token out as a touched file: `..` leaves the repository, and
    `.odin` anywhere is a feature file or one whose absolute prefix (a drive's `C:`)
    the token scan dropped. */
const OUT_OF_SCOPE = /(?:^|\/)(?:\.\.|\.odin)(?:\/|$)/;

/** The repository an intent fix is read against: its root, and whether it holds a
    repository-relative path (tracked in its index or present on disk). */
export type Repo = {
	readonly root: AbsPath;
	readonly holds: (path: string) => boolean;
};

/** The repository at `root`; throws when git cannot list its index. */
export const repoAt = (root: AbsPath): Repo => {
	const run = runGit(root, ["ls-files", "-z"]);
	if (!run.ok)
		throw new Error(`cannot list the repository's files: ${gitProblem(run)}`);
	const tracked = new Set(nulFields(run.stdout));
	return {
		root,
		holds: (path) =>
			tracked.has(path) ||
			(statSync(join(root, path), { throwIfNoEntry: false })?.isFile() ??
				false),
	};
};

const ABSOLUTE = /^(?:[A-Za-z]:)?\//;
const DRIVE = /^[a-z]:\//;
const GIT_BASH_DRIVE = /^\/([A-Za-z])\//;

/** Could `path` name a file? Not when its extension is all digits (`2.5`), nor when it
    has no `/` and no known file extension (`pkg.module`, `S1.B2`), unless the
    repository holds it. */
const couldBeFile = (path: RepoPath, repo: Repo): boolean => {
	if (OUT_OF_SCOPE.test(path)) return false;
	if (repo.holds(path)) return true;
	const ext = extOf(path);
	return !/^\d+$/.test(ext) && (path.includes("/") || CITE_EXT.has(ext));
};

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
export const fileDiff = (cwd: AbsPath, before: GivenPath, after: GivenPath) => {
	const run = runGit(cwd, ["diff", "--no-index", "--no-color", before, after]);
	if (run.status !== 0 && run.status !== 1)
		throw new Error(`git diff --no-index failed: ${gitProblem(run)}`);
	return run.stdout;
};

/** The paths a backticked token could name in `repo` (couldBeFile): `\` read as
    `/`, a Git Bash `/c/` as `C:/`, an absolute path inside the repository made repository-relative, one
    outside it naming none. */
const pathsIn =
	(repo: Repo): ((token: string) => RepoPath[]) =>
	(token) => {
		const top = `${repo.root.replaceAll("\\", "/").toLowerCase()}/`;
		const slashed = token.replaceAll("\\", "/");
		// Git Bash spells a drive `C:/` as `/c/`, on a repository with a drive only.
		const path = DRIVE.test(top)
			? slashed.replace(GIT_BASH_DRIVE, "$1:/")
			: slashed;
		const inside = path.toLowerCase().startsWith(top);
		if (ABSOLUTE.test(path) && !inside) return [];
		const relative = inside ? path.slice(top.length) : path;
		return citedPaths(relative).filter((p) => couldBeFile(p, repo));
	};

/** The paths in backticks on a patch's changed lines that could name a file of
    `repo` (couldBeFile), held or not, so a new file counts: what an intent fix
    touches. A decimal, a module or behavior id, a path through `..`, outside the
    repository or under `.odin/` names none. */
export const touchedInText = (patch: string, repo: Repo): string[] => {
	const changed = patch
		.split("\n")
		.filter((l) => /^[+-]/.test(l) && !/^(?:\+\+\+|---) /.test(l));
	const tokens = changed.flatMap((l) =>
		[...l.matchAll(/`([^`\s]+)`/g)].map((m) => m[1] ?? ""),
	);
	return [...new Set(tokens.flatMap(pathsIn(repo)))].sort();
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
