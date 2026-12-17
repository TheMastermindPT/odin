// drift-exports.ts: which changed code modules of a range change a name they exported at
// the base, for `odin drift` (drift.ts). Read from git only: no module is run.
//
// A module changes its exports when, between base and candidate:
//   - a name it exported at the base is gone (removed, or the module deleted);
//   - the declaration of a name it keeps changed: its header (a function's signature
//     over all its lines, a constant's line), or for a class the lines one level into
//     its body (fields and method headers, not method bodies), or for a TypeScript
//     type, interface or enum its whole body;
//   - its names could only be guessed at either end (surface-python.ts and
//     surface-names.ts say when): nothing here can tell, so it counts.
// A name only added breaks no caller and does not count. Tests, tool config files and
// lane-excluded paths are not modules (the same rule as `odin surface`).

import { posix } from "node:path";
import { isLaneExcluded } from "../skills/_shared/lane.mjs";
import {
	extOf,
	isTest,
	isToolConfig,
	JS_CODE_EXTS,
} from "../skills/_shared/source-vocab.mjs";
import { fileAt } from "./git-rev.ts";
import type { AbsPath, RepoPath, Rev } from "./packet-types.ts";
import { isPython } from "./surface-entry.ts";
import { jsExports } from "./surface-names.ts";
import { pyExports } from "./surface-python.ts";

/** One module whose exports changed, and how. */
export type ExportChange = { readonly path: RepoPath; readonly detail: string };

type Names = { readonly names: readonly string[]; readonly guessed: boolean };

const MAX_LINES = 200;

const isModule = (path: RepoPath): boolean =>
	(isPython(path) || JS_CODE_EXTS.includes(extOf(path))) &&
	!isTest(path) &&
	!isToolConfig(path) &&
	!isLaneExcluded(path);

const namesOf = (path: RepoPath, text: string): Names =>
	isPython(path)
		? pyExports(text, { barrel: posix.basename(path) === "__init__.py" })
		: jsExports(text);

const escapeRegExp = (name: string): string =>
	name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** How far `line` opens brackets of `open` and closes those of `close`. */
const depthOf = (line: string, open: RegExp, close: RegExp): number =>
	(line.match(open)?.length ?? 0) - (line.match(close)?.length ?? 0);

const PARENS = [/[([]/g, /[)\]]/g] as const;
const BRACES = [/\{/g, /\}/g] as const;

/** The lines from `start` while the brackets `kind` opened on them stay open. */
const whileOpen = (
	lines: readonly string[],
	start: number,
	[open, close]: readonly [RegExp, RegExp],
): string[] => {
	const out: string[] = [];
	let depth = 0;
	for (let i = start; i < lines.length && out.length < MAX_LINES; i++) {
		const line = lines[i] ?? "";
		out.push(line);
		depth += depthOf(line, open, close);
		if (depth <= 0) break;
	}
	return out;
};

const indentOf = (line: string): number => /^\s*/.exec(line)?.[0].length ?? 0;

/** A Python class body's lines one level in (fields and method headers), each method
    header over all its lines. */
const pyClassBody = (lines: readonly string[], start: number): string[] => {
	const out: string[] = [];
	let level = -1;
	for (let i = start + 1; i < lines.length && out.length < MAX_LINES; i++) {
		const line = lines[i] ?? "";
		if (line.trim() === "") continue;
		const indent = indentOf(line);
		if (indent === 0) break;
		if (level === -1) level = indent;
		if (indent === level) out.push(...whileOpen(lines, i, PARENS));
	}
	return out;
};

/** A TypeScript class body's lines one level in (fields and member headers). */
const jsClassBody = (lines: readonly string[], start: number): string[] => {
	const out: string[] = [];
	let depth = 0;
	for (let i = start; i < lines.length && out.length < MAX_LINES; i++) {
		const line = lines[i] ?? "";
		if (depth === 1) out.push(line);
		depth += depthOf(line, ...BRACES);
		if (i > start && depth <= 0) break;
	}
	return out;
};

const pyDeclaration = (lines: readonly string[], name: string) => {
	const n = escapeRegExp(name);
	const header = new RegExp(`^(?:async\\s+def|def|class)\\s+${n}\\b`);
	const assigned = new RegExp(`^${n}\\s*(?::[^=]*)?=`);
	const at = lines.findIndex((l) => header.test(l) || assigned.test(l));
	if (at === -1) return null;
	const head = whileOpen(lines, at, PARENS);
	return /^class\b/.test(lines[at] ?? "")
		? [...head, ...pyClassBody(lines, at)]
		: head;
};

const jsDeclaration = (lines: readonly string[], name: string) => {
	const n = escapeRegExp(name);
	const header = new RegExp(
		`^\\s*export\\s+(?:default\\s+)?(?:declare\\s+)?(?:async\\s+)?(?:abstract\\s+)?(function\\*?|class|const|let|var|type|interface|enum)\\s+${n}\\b`,
	);
	const at = lines.findIndex((l) => header.test(l));
	if (at === -1) return null;
	const kind = header.exec(lines[at] ?? "")?.[1] ?? "";
	if (kind === "class") return jsClassBody(lines, at);
	if (["type", "interface", "enum"].includes(kind))
		return whileOpen(lines, at, BRACES);
	return whileOpen(lines, at, PARENS);
};

/** The declaration text of `name` in a module's `text`, its whitespace folded, or null
    when no line declares it (a re-export, a name bound some other way). */
export const declarationOf = (
	text: string,
	name: string,
	python: boolean,
): string | null => {
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	const found = python
		? pyDeclaration(lines, name)
		: jsDeclaration(lines, name);
	return found === null ? null : found.join("\n").replace(/\s+/g, " ").trim();
};

/** What changed in the exports of a module read as `before` and `after` (undefined
    where it is not), or null when nothing a caller relies on changed. */
export const exportChange = (
	path: RepoPath,
	before: string | undefined,
	after: string | undefined,
): string | null => {
	if (before === undefined) return null;
	const old = namesOf(path, before);
	const now =
		after === undefined ? { names: [], guessed: false } : namesOf(path, after);
	if (old.guessed || now.guessed) return "exported names could only be guessed";
	const removed = old.names.filter((n) => !now.names.includes(n));
	if (removed.length) return `removed: ${removed.join(", ")}`;
	const python = isPython(path);
	const changed = old.names.filter(
		(n) =>
			declarationOf(before, n, python) !==
			declarationOf(after ?? "", n, python),
	);
	return changed.length ? `declaration changed: ${changed.join(", ")}` : null;
};

/** The modules among `paths` whose exports `base..candidate` changes. Throws when git
    cannot read one of them. */
export const exportChanges = (
	root: AbsPath,
	{ base, candidate }: { readonly base: Rev; readonly candidate: Rev },
	paths: readonly RepoPath[],
): ExportChange[] =>
	paths.filter(isModule).flatMap((path) => {
		const detail = exportChange(
			path,
			fileAt({ root, rev: base, path }),
			fileAt({ root, rev: candidate, path }),
		);
		return detail === null ? [] : [{ path, detail }];
	});
