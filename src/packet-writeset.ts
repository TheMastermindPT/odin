// packet-writeset.ts — the allowed write-set a slice file declares, and the files a
// candidate changed. The write-set is the union of
//   - every test path the slice's `Test Contract: <id>` names (test-contract.mjs reads
//     them), except a pin's: a pin's file must already pass and is not the slice's to
//     change;
//   - every path its write-set sections and labels list (packet-writeset-text.ts).
// An entry ending in `/` allows that folder; one holding `*` is a glob (`**` crosses
// folders); a bare name or a plugin-relative path allows any path that ends with it.

import { splitFrontmatter } from "../skills/_shared/frontmatter.mjs";
import {
	type ContractBehavior,
	parseTestContract,
} from "../skills/_shared/test-contract.mjs";
import { gitProblem, nulFields, runGit } from "./git.ts";
import { dropSections } from "./markdown.ts";
import { trackedFiles } from "./packet-impact.ts";
import type {
	AbsPath,
	Markdown,
	Notes,
	RepoPath,
	Rev,
	SliceId,
	Slug,
} from "./packet-types.ts";
import {
	type IsTracked,
	type ListedWriteSet,
	listedWriteSet,
} from "./packet-writeset-text.ts";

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

/** The whole write-set: what the slice lists, and the contract's non-pin test paths. */
export type WriteSet = ListedWriteSet & {
	/** True when the slice lists a file itself, beside its Test Contract's. */
	readonly listsFiles: boolean;
};

/** The declared write-set of a slice's normative text, its paths sorted and unique. */
export const declaredWriteSet = (
	normative: Markdown,
	behaviors: readonly ContractBehavior[],
	isTracked: IsTracked,
): WriteSet => {
	const listed = listedWriteSet(normative, isTracked);
	const tests = behaviors
		.filter((b) => !b.pin)
		.flatMap((b) => b.tests.map((t) => t.path));
	return {
		...listed,
		paths: [...new Set([...tests, ...listed.paths])].sort(),
		listsFiles: listed.paths.length > 0,
	};
};

/** Whether git tracks a token at one of `revs` (null: in the index), read once and only
    when asked. A revision git cannot list is a note: the token then stays left out, and
    named. */
export const trackedAt = (
	root: AbsPath,
	revs: readonly (Rev | null)[],
	notes: Notes,
): IsTracked => {
	let files: ReadonlySet<string> | undefined;
	const read = (): ReadonlySet<string> => {
		const found = new Set<string>();
		for (const rev of new Set(revs))
			try {
				for (const path of trackedFiles(root, rev)) addEnds(found, path);
			} catch (error) {
				notes.push(
					`write-set: files git tracks not checked: ${error instanceof Error ? error.message : String(error)}`,
				);
			}
		return found;
	};
	return (token) => {
		files ??= read();
		return files.has(token.replace(/^\.\//, ""));
	};
};

/** Adds `path` and every shorter end of it (`a/b/c`, `b/c`, `c`) to `found`: a
    write-set entry allows any path that ends with it. */
const addEnds = (found: Set<string>, path: RepoPath) => {
	for (let at = 0; at !== -1; ) {
		found.add(path.slice(at));
		const next = path.indexOf("/", at);
		at = next === -1 ? -1 : next + 1;
	}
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
export const allows = (entry: RepoPath, path: RepoPath): boolean => {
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
