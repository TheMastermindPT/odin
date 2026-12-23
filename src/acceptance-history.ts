// acceptance-history.ts: the git side of acceptance-state.ts, read for one worktree and
// kept for the run: the local branches, the branch that a gone name stands for now, which
// commits a branch holds, and the commits that came after one on it. One status run asks
// the same few questions for every slice, so each is put to git once.
//
// A name that is no local branch any more is followed through the branch reflogs, which
// `git branch -m` moves along: to the branch renamed from it that knew the commit, else to the branch the
// accepted commit was made on (its reflog has a `commit` entry for it; a merge, a branch
// created there or a reset is another kind of entry). With neither, the branch is gone.

import { isAncestor } from "../skills/_shared/acceptance.mjs";
import {
	commitsIn,
	type RangeCommit,
} from "../skills/_shared/commit-marks.mjs";
import { DETACHED } from "../skills/_shared/cycles.mjs";
import { gitProblem } from "./git.ts";
import type { AbsPath, Rev } from "./packet-types.ts";
import { type Repo, readGit } from "./status-git.ts";

/** `make`, called on first use only, its value kept. */
export const once = <T>(make: () => T): (() => T) => {
	let kept: { readonly value: T } | undefined;
	return () => {
		kept ??= { value: make() };
		return kept.value;
	};
};

/** The value of `key` in `map`, made and kept on first use. */
export const kept = <K, V>(map: Map<K, V>, key: K, make: () => V): V => {
	const known = map.get(key);
	if (known !== undefined) return known;
	const value = make();
	map.set(key, value);
	return value;
};

type Move = {
	readonly branch: string;
	readonly sha: Rev;
	readonly what: string;
};

/** The commits of one tip's own line (`--first-parent`). */
type Line = {
	/** How far each commit is from the tip. */
	readonly at: ReadonlyMap<Rev, number>;
	/** The commits after the oldest commit asked about so far, and its place. */
	after?: { readonly from: number; readonly commits: readonly RangeCommit[] };
};

const linesOf = (text: string): string[] =>
	text.split("\n").filter((line) => line !== "");

/** How the reflog entry of a rename of the branch `name` begins. */
const renameOf = (name: string): string =>
	`Branch: renamed refs/heads/${name} to `;

export class History {
	readonly root: AbsPath;
	/** The checked-out branch, or null when HEAD is detached. */
	readonly branch: string | null;
	readonly #branches = once(() => this.#readBranches());
	readonly #moves = once(() => this.#readMoves());
	readonly #lines = new Map<Rev, Line>();
	readonly #held = new Map<string, boolean>();
	readonly #offLine = new Map<string, readonly RangeCommit[]>();
	/** HEAD's commit, or undefined on an unborn branch. */
	readonly head = once((): Rev | undefined => {
		const args = ["rev-parse", "--verify", "--quiet", "HEAD"];
		const run = readGit(this.root, args);
		return run.ok ? run.stdout.trim() : undefined;
	});

	constructor({ root, facts }: Repo) {
		this.root = root;
		this.branch = facts.branch === DETACHED ? null : facts.branch;
	}

	#ask(args: readonly string[], what: string): string[] {
		const run = readGit(this.root, args);
		if (!run.ok) throw new Error(`cannot ${what}: ${gitProblem(run)}`);
		return linesOf(run.stdout);
	}

	#readBranches(): ReadonlyMap<string, Rev> {
		const format = "--format=%(objectname) %(refname:lstrip=2)";
		const lines = this.#ask(
			["for-each-ref", format, "refs/heads"],
			"list the branches",
		);
		return new Map(
			lines.map((line) => {
				const at = line.indexOf(" ");
				return [line.slice(at + 1), line.slice(0, at)];
			}),
		);
	}

	#readMoves(): readonly Move[] {
		return this.#ask(
			["log", "-g", "--branches", "--format=%H%x09%gs%x09%gD"],
			"read the branch reflogs",
		).map((line) => {
			const first = line.indexOf("\t");
			const last = line.lastIndexOf("\t");
			const ref = line.slice(last + 1);
			return {
				sha: line.slice(0, first),
				what: line.slice(first + 1, last),
				branch: ref
					.slice(0, ref.lastIndexOf("@{"))
					.replace(/^refs\/heads\//, ""),
			};
		});
	}

	/** The commit of the local branch `name`, or undefined when there is none. */
	tipOf(name: string): Rev | undefined {
		return this.#branches().get(name);
	}

	/** The live branch that one of `names` is or was renamed to, else (with `commit`)
	    the one `commit` was made on, else undefined. */
	liveOf(names: readonly string[], commit?: Rev): string | undefined {
		const live = names.find((name) => this.tipOf(name) !== undefined);
		if (live !== undefined) return live;
		const moves = this.#moves();
		const renamed = moves.find(
			({ what, branch }) =>
				names.some((name) => what.startsWith(renameOf(name))) &&
				(commit === undefined || this.#knew(branch, commit)),
		);
		const made = moves.find(
			({ sha, what }) => sha === commit && /^commit\b/.test(what),
		);
		return (renamed ?? made)?.branch;
	}

	/** The one of `names` that the checked-out branch had last before it was renamed, when
	    no branch has that name now; else undefined. */
	renamedHere(names: readonly string[]): string | undefined {
		// Newest first, as the reflog is read.
		const old = this.#moves()
			.filter(({ branch }) => branch === this.branch)
			.flatMap(({ what }) =>
				names.filter((name) => what.startsWith(renameOf(name))),
			)[0];
		return old === undefined || this.tipOf(old) !== undefined ? undefined : old;
	}

	/** True when the live branch `name` stood at `commit` once, or holds it now: a name
	    used again for other work is not the one that was renamed. */
	#knew(name: string, commit: Rev): boolean {
		const tip = this.tipOf(name);
		return (
			this.#moves().some((m) => m.branch === name && m.sha === commit) ||
			(tip !== undefined && this.holds(tip, commit))
		);
	}

	#lineOf(tip: Rev): Line {
		return kept(this.#lines, tip, () => {
			const commits = this.#ask(
				["rev-list", "--first-parent", tip],
				"read the history",
			);
			return { at: new Map(commits.map((sha, i) => [sha, i])) };
		});
	}

	/** True when `commit` is `tip` or an ancestor of it; throws when that cannot be told
	    (isAncestor). */
	holds(tip: Rev, commit: Rev): boolean {
		if (this.#lineOf(tip).at.has(commit)) return true;
		return kept(this.#held, `${commit}..${tip}`, () =>
			isAncestor(this.root, commit, tip),
		);
	}

	/** The commits after `commit` made on `tip`'s own line, oldest first: a merge and what
	    it brings in are left out. */
	after(tip: Rev, commit: Rev): readonly RangeCommit[] {
		const read = () => commitsIn(this.root, commit, tip, ["--first-parent"]);
		const line = this.#lineOf(tip);
		const from = line.at.get(commit);
		if (from === undefined)
			return kept(this.#offLine, `${commit}..${tip}`, read);
		if (line.after === undefined || line.after.from < from)
			line.after = { from, commits: read() };
		return line.after.commits.filter(
			({ sha }) => (line.at.get(sha) ?? from) < from,
		);
	}
}
