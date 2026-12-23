// worktrees.mjs — the one reader of `git worktree list --porcelain` (W3c). Every helper
// that needs the worktrees of a repository keeps its own git call (and its own error
// text) and hands the text to parseWorktreePorcelain; listWorktrees is the call for a
// caller that has none of its own.
//
// The porcelain form (git 2.53, probed): one stanza per worktree, the main one first and
// the linked ones by name, each ended by a blank line. A stanza is `worktree <path>`
// (forward slashes, the full long name), then `HEAD <sha>` (absent for a bare
// repository; all zeros for an unborn branch), then `branch refs/heads/<name>` or
// `detached`, or `bare`, and the bare attributes `locked [<reason>]` and
// `prunable [<reason>]` (a prunable worktree keeps its branch line).
//
// Importable: parseWorktreePorcelain, listWorktrees.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { realPosix } from "./real-path.mjs";

const HEADS = "refs/heads/";
const NULL_SHA = /^0+$/;

/** The value after `name` on a line `name` or `name <value>`: undefined when the line
    is not that attribute, null when it has no value. */
const attribute = (line, name) => {
	if (line === name) return null;
	return line.startsWith(`${name} `) ? line.slice(name.length + 1) : undefined;
};

/** One stanza's lines as an entry; throws when it has no `worktree` line. */
const parseStanza = (lines) => {
	const value = (name) =>
		lines.map((line) => attribute(line, name)).find((v) => v !== undefined);
	const path = value("worktree");
	if (typeof path !== "string")
		throw new Error(
			`malformed worktree list: a stanza with no worktree line (${lines[0]})`,
		);
	const head = value("HEAD");
	const branch = value("branch");
	const locked = value("locked");
	const prunable = value("prunable");
	return {
		path,
		head: typeof head === "string" && !NULL_SHA.test(head) ? head : null,
		branch:
			typeof branch === "string" && branch.startsWith(HEADS)
				? branch.slice(HEADS.length)
				: (branch ?? null),
		detached: lines.includes("detached"),
		bare: lines.includes("bare"),
		locked: locked !== undefined,
		lockedReason: locked ?? null,
		prunable: prunable !== undefined,
		prunableReason: prunable ?? null,
	};
};

/** The worktrees `git worktree list --porcelain` printed in `text`, in its order, each
    `{ path, head, branch, detached, bare, locked, lockedReason, prunable,
    prunableReason }`: the path exactly as printed, head null for a bare or unborn one,
    branch without `refs/heads/` (null when detached or bare). Pure; a stanza with no
    `worktree` line throws (never dropped). */
export const parseWorktreePorcelain = (text) =>
	text
		.split(/\r?\n\r?\n/)
		.map((stanza) => stanza.split(/\r?\n/).filter((line) => line !== ""))
		.filter((lines) => lines.length > 0)
		.map(parseStanza);

/** Where the files of the main worktree listed at `path` are. Git lists a submodule by its
    git folder (`<parent>/.git/modules/<name>`), which has no `.git` in it and whose
    config names the working folder; `path` itself when git cannot tell. */
const workingFolder = (path) => {
	if (existsSync(join(path, ".git"))) return path;
	const res = spawnSync(
		"git",
		["--no-optional-locks", "-C", path, "rev-parse", "--show-toplevel"],
		{ encoding: "utf-8", windowsHide: true },
	);
	return (res.status === 0 && res.stdout.trim()) || path;
};

/** Every worktree of the repository at `cwd` (parseWorktreePorcelain), paths made
    realPosix, a submodule's main one its working folder; read with
    `--no-optional-locks`. Throws when git fails. */
export const listWorktrees = (cwd) => {
	const res = spawnSync(
		"git",
		["--no-optional-locks", "worktree", "list", "--porcelain"],
		{
			cwd,
			encoding: "utf-8",
			env: { ...process.env, LC_ALL: "C" },
			windowsHide: true,
		},
	);
	if (res.error || res.status !== 0) {
		const why = (res.stderr || res.error?.message || `exit ${res.status}`)
			.trim()
			.split(/\r?\n/)[0];
		throw new Error(`git worktree list failed: ${why}`);
	}
	return parseWorktreePorcelain(res.stdout).map((entry, i) => ({
		...entry,
		path: realPosix(
			i === 0 && !entry.bare ? workingFolder(entry.path) : entry.path,
		),
	}));
};
