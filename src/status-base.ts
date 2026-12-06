// status-base.ts — how a worktree stands against its base, read offline (nothing is
// fetched) for `odin status --all` and `--brief`:
//   base      the ref it is compared to: `@{upstream}`, else `origin/HEAD`, else
//             `main`, always named; with none, or with no merge-base (unrelated
//             history), or on an unborn branch, `unknown` with why;
//   behind    `rev-list --count HEAD..<ref>`, and the paths the ref changed since the
//             merge-base under the roots a lead reviews (`.odin/artifacts`,
//             `.odin/decisions`, `docs/maps`, `docs/spec`, `docs/adr`), with the note
//             that a fetch may show newer remote changes;
//   rebase    `ready`, `blocked (<files>)` when a dirty path (`status --porcelain=v1
//             -z --untracked-files=all`: both names of a rename, untracked files too)
//             also changed on the ref since the merge-base, or `unknown` when the base
//             is;
//   touched   the paths HEAD changed since the merge-base (`diff --name-only -z`).
// Every git call is a read (readGit: `--no-optional-locks`). A git call that fails
// where it should not is `unknown` with git's reason, never a clean answer.

import { type GitRun, gitProblem, nulFields } from "./git.ts";
import { readGit } from "./status-git.ts";

export const BASE_NOTE = "fetch to see newer remote changes";

/** The roots whose changes on the base a lead has to read. */
const LEAD_ROOTS = [
	".odin/artifacts/",
	".odin/decisions/",
	"docs/maps/",
	"docs/spec/",
	"docs/adr/",
] as const;

export const isLeadPath = (path: string): boolean =>
	LEAD_ROOTS.some((root) => path.startsWith(root));

/** A worktree to compare: its top folder, and whether HEAD has a commit. */
export type Checkout = { readonly root: string; readonly born: boolean };

export type Behind =
	| {
			readonly status: "ok";
			readonly ref: string;
			readonly behind: number;
			/** The ref's changes since the merge-base under the lead roots. */
			readonly changed: readonly string[];
			readonly note: typeof BASE_NOTE;
	  }
	| {
			readonly status: "unknown";
			readonly ref: string | null;
			readonly reason: string;
	  };

export type Rebase =
	| { readonly status: "ready" }
	| { readonly status: "blocked"; readonly files: readonly string[] }
	| { readonly status: "unknown"; readonly reason: string };

/** The base and what the comparison found, with what only this module keeps: the
    merge-base and every path the ref changed since it. */
export type BaseRead = {
	readonly behind: Behind;
	readonly mergeBase: string | null;
	readonly refChanged: readonly string[];
};

const git = (at: Checkout, args: readonly string[]): GitRun =>
	readGit(at.root, args);

/** The ref to compare HEAD with, by name, or null when none exists. */
const baseRef = (at: Checkout): string | null => {
	const upstream = git(at, [
		"rev-parse",
		"--abbrev-ref",
		"--symbolic-full-name",
		"@{upstream}",
	]);
	if (upstream.ok && upstream.stdout.trim() !== "")
		return upstream.stdout.trim();
	for (const [ref, full] of [
		["origin/HEAD", "refs/remotes/origin/HEAD"],
		["main", "refs/heads/main"],
	] as const)
		if (git(at, ["rev-parse", "--verify", "--quiet", full]).ok) return ref;
	return null;
};

const unknown = (behind: Omit<Behind & { status: "unknown" }, "status">) => ({
	behind: { status: "unknown", ...behind } as const,
	mergeBase: null,
	refChanged: [],
});

/** A git run's paths (`-z`), or why git could not tell. */
const pathsOf = (
	run: GitRun,
	what: string,
): { paths: string[] } | { reason: string } =>
	run.ok
		? { paths: nulFields(run.stdout) }
		: { reason: `git ${what} failed: ${gitProblem(run)}` };

const diffNames = (at: Checkout, range: readonly [string, string]) =>
	pathsOf(git(at, ["diff", "--name-only", "-z", ...range]), "diff");

/** How the worktree `at` stands against its base. */
export const readBase = (at: Checkout): BaseRead => {
	if (!at.born) return unknown({ ref: null, reason: "no commit yet" });
	const ref = baseRef(at);
	if (ref === null)
		return unknown({ ref, reason: "no @{upstream}, origin/HEAD or main" });
	const mb = git(at, ["merge-base", "HEAD", ref]);
	if (!mb.ok)
		return unknown({
			ref,
			reason:
				mb.status === 1
					? `no merge-base with ${ref} (unrelated history)`
					: `git merge-base failed: ${gitProblem(mb)}`,
		});
	const mergeBase = mb.stdout.trim();
	const count = git(at, ["rev-list", "--count", `HEAD..${ref}`]);
	if (!count.ok)
		return unknown({
			ref,
			reason: `git rev-list failed: ${gitProblem(count)}`,
		});
	const changed = diffNames(at, [mergeBase, ref]);
	if ("reason" in changed) return unknown({ ref, reason: changed.reason });
	return {
		behind: {
			status: "ok",
			ref,
			behind: Number(count.stdout.trim()),
			changed: changed.paths.filter(isLeadPath),
			note: BASE_NOTE,
		},
		mergeBase,
		refChanged: changed.paths,
	};
};

/** The dirty paths of porcelain v1 `-z` fields: each entry's path, and a rename's or
    copy's old name (the field after it). */
const dirtyPaths = (fields: readonly string[]): string[] => {
	const paths: string[] = [];
	for (let i = 0; i < fields.length; i++) {
		const field = fields[i] ?? "";
		paths.push(field.slice(3));
		if (/[RC]/.test(field.slice(0, 2))) paths.push(fields[++i] ?? "");
	}
	return paths.filter((path) => path !== "");
};

/** Whether the dirty files of `at` would block a rebase onto `base`'s ref. */
export const readRebase = (at: Checkout, base: BaseRead): Rebase => {
	if (base.behind.status === "unknown")
		return { status: "unknown", reason: base.behind.reason };
	const status = pathsOf(
		git(at, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]),
		"status",
	);
	if ("reason" in status) return { status: "unknown", reason: status.reason };
	const onRef = new Set(base.refChanged);
	const files = [...new Set(dirtyPaths(status.paths))]
		.filter((path) => onRef.has(path))
		.sort();
	return files.length > 0 ? { status: "blocked", files } : { status: "ready" };
};

export type Touched =
	| { readonly status: "ok"; readonly files: readonly string[] }
	| { readonly status: "unavailable"; readonly reason: string };

/** The paths HEAD changed since the merge-base with the base. */
export const readTouched = (at: Checkout, base: BaseRead): Touched => {
	if (base.behind.status === "unknown")
		return { status: "unavailable", reason: base.behind.reason };
	if (base.mergeBase === null)
		return { status: "unavailable", reason: "no merge-base" };
	const changed = diffNames(at, [base.mergeBase, "HEAD"]);
	return "reason" in changed
		? { status: "unavailable", reason: changed.reason }
		: { status: "ok", files: changed.paths };
};
