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

type Brackets = readonly [RegExp, RegExp];

/** A line of a module's lines. */
type At = { readonly lines: readonly string[]; readonly at: number };

/** A module's text, and whether it is Python. */
type Module = { readonly text: string; readonly python: boolean };

/** How far `line` opens and closes the brackets `kind`. */
const depthOf = (line: string, [open, close]: Brackets): number =>
	(line.match(open)?.length ?? 0) - (line.match(close)?.length ?? 0);

const PARENS: Brackets = [/[([]/g, /[)\]]/g];
const BRACES: Brackets = [/\{/g, /\}/g];

/** The lines from `from` on until the brackets `kind` opened there close again, those
    whose bracket depth before them `keep` accepts. */
const bracketed = (
	{ lines, at }: At,
	kind: Brackets,
	keep: (depth: number) => boolean,
): string[] => {
	const out: string[] = [];
	let depth = 0;
	for (let i = at; i < lines.length && i - at < MAX_LINES; i++) {
		const line = lines[i] ?? "";
		if (keep(depth)) out.push(line);
		depth += depthOf(line, kind);
		if (depth <= 0) break;
	}
	return out;
};

/** The lines from `from` on while the brackets `kind` opened on them stay open. */
const whileOpen = (from: At, kind: Brackets): string[] =>
	bracketed(from, kind, () => true);

const indentOf = (line: string): number => /^\s*/.exec(line)?.[0].length ?? 0;

/** A Python class body's lines one level in (fields and method headers), each method
    header over all its lines. */
const pyClassBody = ({ lines, at }: At): string[] => {
	const out: string[] = [];
	let level = -1;
	for (let i = at + 1; i < lines.length && out.length < MAX_LINES; i++) {
		const line = lines[i] ?? "";
		if (line.trim() === "") continue;
		const indent = indentOf(line);
		if (indent === 0) break;
		if (level === -1) level = indent;
		if (indent === level) out.push(...whileOpen({ lines, at: i }, PARENS));
	}
	return out;
};

/** A TypeScript class body's lines one level in (fields and member headers). */
const jsClassBody = (from: At): string[] =>
	bracketed(from, BRACES, (depth) => depth === 1);

const pyDeclaration = (lines: readonly string[], header: RegExp) => {
	const at = lines.findIndex((l) => header.test(l));
	if (at === -1) return null;
	const head = whileOpen({ lines, at }, PARENS);
	return /^class\b/.test(lines[at] ?? "")
		? [...head, ...pyClassBody({ lines, at })]
		: head;
};

const jsDeclaration = (lines: readonly string[], header: RegExp) => {
	const at = lines.findIndex((l) => header.test(l));
	if (at === -1) return null;
	const kind = header.exec(lines[at] ?? "")?.[1] ?? "";
	if (kind === "class") return jsClassBody({ lines, at });
	const closed = ["type", "interface", "enum"].includes(kind);
	return whileOpen({ lines, at }, closed ? BRACES : PARENS);
};

/** The line that declares `name`: a def, class or assignment in Python, an exported
    declaration in JS/TS. */
const headerFor = (name: string, python: boolean): RegExp => {
	const n = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return python
		? new RegExp(
				`^(?:(?:async\\s+def|def|class)\\s+${n}\\b|${n}\\s*(?::[^=]*)?=)`,
			)
		: new RegExp(
				`^\\s*export\\s+(?:default\\s+)?(?:declare\\s+)?(?:async\\s+)?(?:abstract\\s+)?(function\\*?|class|const|let|var|type|interface|enum)\\s+${n}\\b`,
			);
};

/** The declaration text of `name` in `module`, its whitespace folded, or null when no
    line declares it (a re-export, a name bound some other way). */
const declarationOf = (module: Module, name: string): string | null => {
	const lines = module.text.replace(/\r\n/g, "\n").split("\n");
	const header = headerFor(name, module.python);
	const found = module.python
		? pyDeclaration(lines, header)
		: jsDeclaration(lines, header);
	return found === null ? null : found.join("\n").replace(/\s+/g, " ").trim();
};

/** What changed in the exports of a module read as `before` and `after` (undefined
    where it is not), or null when nothing a caller relies on changed. */
const exportChange = (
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
	const was = { text: before, python };
	const is = { text: after ?? "", python };
	const changed = old.names.filter(
		(n) => declarationOf(was, n) !== declarationOf(is, n),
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
