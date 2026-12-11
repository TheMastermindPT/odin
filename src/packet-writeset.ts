// packet-writeset.ts — the allowed write-set a slice file declares, and the files a
// candidate changed. The write-set is the union of
//   - every test path the slice's `Test Contract: <id>` names (test-contract.mjs reads
//     them), except a pin's: a pin's file must already pass and is not the slice's to
//     change;
//   - every path in backticks inside every write-set section (a heading of HEADINGS), or
//     on a list item labelled that way (`- **Write set**: \`src/a.ts\`, \`src/b.ts\``); a
//     `\` in a path is read as `/`. In a section's prose, off its lists and tables, a
//     token with no folder counts only when it looks like a file (a known extension, a
//     dotfile, a glob): `config.load` is code. The write-set bounds what a slice may
//     change, so a doubtful token counts, and one left out is reported.
// An entry ending in `/` allows that folder; one holding `*` is a glob (`**` crosses
// folders); a bare name or a plugin-relative path allows any path that ends with it.

import { splitFrontmatter } from "../skills/_shared/frontmatter.mjs";
import { CITE_EXT, extOf, isMedia } from "../skills/_shared/source-vocab.mjs";
import {
	type ContractBehavior,
	parseTestContract,
} from "../skills/_shared/test-contract.mjs";
import { gitProblem, nulFields, runGit } from "./git.ts";
import { dropSections, findSections, headingTitles } from "./markdown.ts";
import type {
	AbsPath,
	Markdown,
	RepoPath,
	Rev,
	SliceId,
	Slug,
} from "./packet-types.ts";

// The write-set names the skills write: `Write set`, a plan phase's `Changes Required`,
// the design's Next Slice "affected source/test paths", and the older names.
const WRITE_SET_NAME =
	"write[- ]?set|files|changes required|affected(?: (?:source|test)(?:/test| and test)?)? (?:paths|files)|allowed (?:paths|files|writes)";
// `Paths` and its kin are everyday words, so they must be the whole title.
const WRITE_SET_TITLE = new RegExp(
	`^(?:(?:${WRITE_SET_NAME})\\b|(?:(?:changed )?paths|changed files)\\s*(?:$|[:(]))`,
	"i",
);
const HEADINGS = [
	"Write set",
	"Files",
	"Paths",
	"Changed paths",
	"Changed files",
	"Changes Required",
	"Affected paths",
	"Affected files",
	"Affected source/test paths",
	"Allowed paths",
	"Allowed files",
	"Allowed writes",
];
const LABEL_LINE = new RegExp(
	`^\\s*[-*]\\s+(?:\\*\\*)?(?:${WRITE_SET_NAME})(?:\\*\\*)?\\s*:(?:\\*\\*)?(.*)$`,
	"i",
);
const PATH_TOKEN = /^[\w.@~+*/-]+$/;

/** True for a backticked token that names a path: no spaces, and a folder or an
    extension. */
const isPathToken = (token: string): boolean =>
	PATH_TOKEN.test(token) && (token.includes("/") || /\.\w+$/.test(token));

/** The backticked path tokens of `text`, `\` read as `/` (a Windows-typed path). */
const ticked = (text: Markdown): string[] =>
	[...text.matchAll(/`([^`]+)`/g)].flatMap((m) => {
		const token = m[1]?.replaceAll("\\", "/");
		return token !== undefined && isPathToken(token) ? [token] : [];
	});

// The file extensions a slice names besides CITE_EXT's: no word that is also a common
// method or property (`log`, `map`, `env`).
const MORE_FILE_EXT = new Set(
	"mdx txt html htm xml svg vue svelte astro less sass jsonc json5 ini cfg conf csv sh bash ps1 cmd bat c h cc cpp hpp ex exs dart lua graphql proto prisma tf gradle lock ipynb snap patch c4".split(
		" ",
	),
);
// A call on a web handler's argument, though `json` is a file extension.
const HANDLER_CALL = /^(?:req|res)\.json$/;

/** True for a token in prose that is a path and not a dotted name in code. */
const isFileToken = (token: string): boolean => {
	if (/^\.|[/*]/.test(token)) return true;
	if (HANDLER_CALL.test(token)) return false;
	const ext = extOf(token);
	return CITE_EXT.has(ext) || MORE_FILE_EXT.has(ext) || isMedia(token);
};

const LISTED = /^\s*(?:[-*+]\s|\d+[.)]\s|\|)/;

/** The path tokens of a write-set section's `lines`, each with whether it counts. */
const sectionTokens = (lines: readonly string[]) => {
	let listed = false;
	return lines.flatMap((line) => {
		if (LISTED.test(line)) listed = true;
		// An indented or blank line keeps the list open.
		else if (/^\S/.test(line)) listed = false;
		return ticked(line).map((token) => ({
			token,
			counts: listed || isFileToken(token),
		}));
	});
};

/** The contract's non-pin test paths, or [] (and why) when it has no such section. */
export const contractOf = (
	text: Markdown,
	sliceId: SliceId,
): {
	readonly behaviors: readonly ContractBehavior[];
	readonly exempt: number;
	readonly problem?: string;
} => {
	try {
		const { behaviors, exempt } = parseTestContract(text, sliceId);
		return { behaviors, exempt: exempt.length };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		if (/unterminated code fence/.test(message)) throw error;
		return { behaviors: [], exempt: 0, problem: message };
	}
};

/** The slice body a reviewer judges, from the slice file's `text`: no frontmatter,
    Developer Context or TDD Evidence. */
export const normativeOf = (text: Markdown): Markdown =>
	dropSections(splitFrontmatter(text).body, (t) =>
		/^(?:developer context|tdd evidence)\b/i.test(t),
	);

const sortedUnique = (paths: readonly string[]): string[] =>
	[...new Set(paths)].sort();

/** The write-set the slice's normative text lists, and the tokens of its write-set
    prose left out as code; both sorted and unique. */
export const listedWriteSet = (
	normative: Markdown,
): { readonly paths: string[]; readonly ignored: string[] } => {
	const tokens = findSections(normative, (t) =>
		WRITE_SET_TITLE.test(t),
	).flatMap((section) => sectionTokens(section.lines.slice(1)));
	const labelled = normative
		.split("\n")
		.flatMap((line) => ticked(LABEL_LINE.exec(line)?.[1] ?? ""));
	const paths = sortedUnique([
		...tokens.filter((t) => t.counts).map((t) => t.token),
		...labelled,
	]);
	const left = tokens.filter((t) => !t.counts).map((t) => t.token);
	return {
		paths,
		ignored: sortedUnique(left).filter((t) => !paths.includes(t)),
	};
};

/** The declared write-set of a slice's normative text, sorted and unique. */
export const declaredWriteSet = (
	normative: Markdown,
	behaviors: readonly ContractBehavior[],
): string[] =>
	sortedUnique([
		...behaviors
			.filter((b) => !b.pin)
			.flatMap((b) => b.tests.map((t) => t.path)),
		...listedWriteSet(normative).paths,
	]);

const ticks = (names: readonly string[]): string =>
	names.map((name) => `\`${name}\``).join(", ");

/** The headings that open a write-set, and those the slice has. */
export const headingsHint = (normative: Markdown): string =>
	`accepted headings: ${ticks(HEADINGS)}; headings in the slice: ${ticks(headingTitles(normative)) || "none"}`;

/** The diagnostic for prose tokens left out of the write-set, or none. */
export const ignoredNotes = (normative: Markdown): string[] => {
	const { ignored } = listedWriteSet(normative);
	return ignored.length
		? [
				`write-set: not read as a file, since it is in prose: ${ticks(ignored)} (a file belongs on a list item)`,
			]
		: [];
};

const globRegExp = (glob: RepoPath): RegExp => {
	const body = glob
		.split("**")
		.map((part) =>
			part.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", "[^/]*"),
		)
		.join(".*");
	return new RegExp(`^(?:.*/)?${body}$`);
};

/** True when `path` (repository-relative) is allowed by the write-set entry `entry`. */
const allows = (entry: RepoPath, path: RepoPath): boolean => {
	const clean = entry.replace(/^\.\//, "");
	if (clean.includes("*")) return globRegExp(clean).test(path);
	if (clean.endsWith("/"))
		return path.startsWith(clean) || path.includes(`/${clean}`);
	return path === clean || path.endsWith(`/${clean}`);
};

/** The paths of `paths` no write-set entry allows. */
export const outsideWriteSet = (
	writeSet: readonly RepoPath[],
	paths: readonly RepoPath[],
): string[] => paths.filter((p) => !writeSet.some((e) => allows(e, p)));

/** True for a write-set entry that names one file (no glob, no folder). */
export const isConcrete = (entry: RepoPath): boolean =>
	!entry.includes("*") && !entry.endsWith("/");

export type ChangedFile = {
	readonly path: string;
	/** Undefined for a binary file. */
	readonly added?: number;
	readonly deleted?: number;
};

/** The files `base..candidate` changes, with their line counts; throws when git fails. */
export const changedFiles = (
	root: AbsPath,
	base: Rev,
	candidate: Rev,
): ChangedFile[] => {
	const run = runGit(root, [
		"diff",
		"--numstat",
		"-z",
		"--no-renames",
		base,
		candidate,
	]);
	if (!run.ok) throw new Error(`git diff failed: ${gitProblem(run)}`);
	return nulFields(run.stdout).map((field) => {
		const [added = "-", deleted = "-", ...rest] = field.split("\t");
		const path = rest.join("\t");
		return added === "-"
			? { path }
			: { path, added: Number(added), deleted: Number(deleted) };
	});
};

/** True for a path of the feature's own `.odin/` files (its artifacts and evidence),
    which a slice always writes and the write-set never lists. */
export const isFeatureOwn = (feature: Slug, path: RepoPath): boolean =>
	path.startsWith(`.odin/artifacts/features/${feature}/`) ||
	path.startsWith(`.odin/evidence/features/${feature}/`);
