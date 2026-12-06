// cross-ground.ts — what every `odin cross` role shares when it checks an answer against
// the repository: who answered and about which revision, the paths it may cite (never
// one that escapes the repository: empty, absolute, a drive, a `..` step), and whether
// one evidence entry holds at the revision: its file is there, its line range is sane
// and its quoted lines are found, trimmed and in order, within startLine..endLine ±3 of
// the file as it is at the revision (its final newline ends the last line; it adds no
// empty one). Only git's own "path not in the revision" (`ls-tree` lists nothing) is
// `<path> is not in <rev>`, and cached; any other `git show` failure is `broken: cannot
// read <path> at <rev> (<git reason>)` for that entry, never cached, and leaves the
// ingest uncertain with a `broken:` diagnostic (withBrokenReads). Nothing here spawns
// a model.

import type { Evidence, Role } from "./cross-result.ts";
import { SCHEMA_VERSION } from "./cross-result.ts";
import { gitProblem, runGit } from "./git.ts";
import type { AbsPath } from "./packet-types.ts";

/** Who answered, and the revision the answer is about; `known` is the ids a verify or
    sweep answer may name (its input's claims or findings). */
export type IngestContext = {
	readonly root: AbsPath;
	readonly rev: string;
	readonly driver: string;
	readonly provider: string;
	readonly model: string;
	readonly known?: readonly string[];
};

export type Ingested = {
	readonly verdict: "acceptable" | "uncertain";
	readonly summary: string;
	readonly data: Record<string, unknown>;
	readonly diagnostics: readonly string[];
};

/** `path` with `\` read as `/` and a leading `./` dropped. */
export const cleanPath = (path: string): string =>
	path.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");

/** True when `path` leaves the repository: empty, absolute, a drive or a `..` step. */
const escapes = (path: string): boolean => {
	const clean = cleanPath(path);
	return (
		clean === "" ||
		clean.startsWith("/") ||
		/^[A-Za-z]:/.test(clean) ||
		clean.split("/").includes("..")
	);
};

/** Throws for a cited path that leaves the repository. */
export const requireInside = (path: string, where: string): void => {
	if (escapes(path))
		throw new Error(`${where} escapes the repository: ${JSON.stringify(path)}`);
};

/** Throws for any evidence path of `items` that leaves the repository. */
export const requireEvidenceInside = (
	items: readonly { readonly evidence?: readonly Evidence[] }[],
	what: string,
): void => {
	items.forEach((item, i) => {
		for (const ev of item.evidence ?? [])
			requireInside(ev.path, `${what}[${i}] evidence path`);
	});
};

/** A file at the revision: its lines, null when git says the path is not in it, or
    why git could not read it. */
type Lines = readonly string[] | null | { readonly broken: string };

/** The files at the revision: each read once (null: not there). A read git could not
    make for another reason is never cached, and is kept in `broken`. */
export type Revision = {
	readonly short: string;
	readonly lines: (path: string) => Lines;
	readonly broken: () => readonly string[];
};

/** True when git says `path` is not in `rev`: `ls-tree` runs and lists nothing. */
const notInRevision = (ctx: IngestContext, path: string): boolean => {
	const listed = runGit(ctx.root, [
		"--literal-pathspecs",
		"ls-tree",
		"-z",
		"--name-only",
		ctx.rev,
		"--",
		path,
	]);
	return listed.ok && listed.stdout === "";
};

export const revisionOf = (ctx: IngestContext): Revision => {
	const short = ctx.rev.slice(0, 12);
	const cache = new Map<string, readonly string[] | null>();
	const broken: string[] = [];
	const read = (path: string): Lines => {
		const run = runGit(ctx.root, ["show", `${ctx.rev}:${path}`]);
		if (run.ok)
			return run.stdout.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
		if (notInRevision(ctx, path)) return null;
		const why = `cannot read ${path} at ${short} (${gitProblem(run)})`;
		broken.push(why);
		return { broken: why };
	};
	const lines = (path: string): Lines => {
		const cached = cache.get(path);
		if (cached !== undefined) return cached;
		const got = read(path);
		if (got === null || !("broken" in got)) cache.set(path, got);
		return got;
	};
	return { short, lines, broken: () => [...new Set(broken)] };
};

/** `ingested` made honest about the revision reads git could not make: each is a
    `broken:` diagnostic, and the verdict is never acceptable. */
export const withBrokenReads = (ingested: Ingested, at: Revision): Ingested => {
	const broken = at.broken();
	if (broken.length === 0) return ingested;
	return {
		...ingested,
		verdict: "uncertain",
		diagnostics: [
			...ingested.diagnostics,
			...broken.map((why) => `broken: ${why}`),
		],
	};
};

/** Where the first quoted line not found, in order, inside the window is, or -1. */
const missingQuote = (lines: readonly string[], ev: Evidence): number => {
	const last = Math.min(lines.length, ev.endLine + 3);
	let at = Math.max(1, ev.startLine - 3);
	for (const [k, quote] of ev.quoted.entries()) {
		const want = quote.trim();
		while (at <= last && lines[at - 1]?.trim() !== want) at += 1;
		if (at > last) return k;
		at += 1;
	}
	return -1;
};

/** Why one evidence entry does not hold at the revision, or null when it does. */
const evidenceProblem = (ev: Evidence, at: Revision): string | null => {
	const path = cleanPath(ev.path);
	const lines = at.lines(path);
	const { short } = at;
	if (lines === null) return `${path} is not in ${short}`;
	if ("broken" in lines) return `broken: ${lines.broken}`;
	if (ev.startLine < 1 || ev.endLine < ev.startLine)
		return `bad line range ${ev.startLine}-${ev.endLine}`;
	if (ev.quoted.length === 0) return "no quoted lines";
	const missing = missingQuote(lines, ev);
	if (missing === -1) return null;
	const span =
		ev.endLine === ev.startLine
			? `${ev.startLine}`
			: `${ev.startLine}-${ev.endLine}`;
	return `quoted line ${missing + 1} not found in ${path}:${span} (±3) at ${short}`;
};

/** The first evidence entry of `evidence` that does not hold, as `evidence[i]: why`. */
export const evidenceNote = (
	evidence: readonly Evidence[],
	at: Revision,
): string | undefined => {
	for (const [i, ev] of evidence.entries()) {
		const why = evidenceProblem(ev, at);
		if (why !== null) return `evidence[${i}]: ${why}`;
	}
	return undefined;
};

/** `item` with its ingest status: ok when `note` is undefined, else rejected with it. */
export const withStatus = <T extends object>(
	item: T,
	note: string | undefined,
) =>
	note === undefined
		? { ...item, ingest_status: "ok" as const }
		: {
				...item,
				ingest_status: "rejected-by-ingest" as const,
				ingest_note: note,
			};

/** The diagnostics of the rejected items of `items`. */
export const rejectedNotes = (
	items: readonly { readonly id: string; readonly ingest_note?: string }[],
): string[] =>
	items.flatMap((item) =>
		item.ingest_note === undefined
			? []
			: [`${item.id}: rejected by ingest: ${item.ingest_note}`],
	);

export const headOf = (role: Role, ctx: IngestContext, rejected: number) => ({
	role,
	driver: ctx.driver,
	provider: ctx.provider,
	model: ctx.model,
	rev: ctx.rev,
	schema_version: SCHEMA_VERSION,
	rejected_count: rejected,
});

export const who = (ctx: IngestContext) =>
	`${ctx.driver} ${ctx.provider}/${ctx.model}`;
