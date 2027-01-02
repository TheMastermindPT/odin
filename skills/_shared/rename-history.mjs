// rename-history.mjs: where a test file a contract names went when later commits renamed
// it: one `git log -M --diff-filter=R` of a revision, replayed oldest first.
//
// Importable: renameHistory, lastName.

import { spawnSync } from "node:child_process";
import { askOnce } from "./git-once.mjs";

/** True when a commit in the history of `rev` touched the exact root path `path`. */
const everHeld = (root, rev, path) => {
	const args = ["log", "-1", "--format=%H", rev, "--", `:(top,literal)${path}`];
	const res = askOnce(root, args, () =>
		spawnSync("git", args, { cwd: root, encoding: "utf-8" }),
	);
	if (res.error || res.status !== 0)
		throw new Error(
			`git log failed: ${res.error?.message ?? res.stderr.trim().split("\n")[0]}`,
		);
	return res.stdout.trim() !== "";
};

/** The renames in the history of `rev`, oldest first (`{ renames: [{ from, to }],
    everHeld }`, `everHeld(path)` true when the history ever had that exact root path), or
    `{ error }` when git cannot read it. */
export const renameHistory = (root, rev) => {
	const res = spawnSync(
		"git",
		[
			"-c",
			"core.quotepath=false",
			"log",
			"-M",
			"--diff-filter=R",
			"--name-status",
			"--format=%H",
			"-n",
			"500",
			rev,
		],
		{ cwd: root, encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 },
	);
	if (res.error || res.status !== 0)
		return {
			error: `git log failed: ${res.error?.message ?? res.stderr.trim().split("\n")[0]}`,
		};
	const renames = res.stdout
		.split(/\r?\n/)
		.filter((line) => /^R\d*\t/.test(line))
		.map((line) => {
			const [, from, to] = line.split("\t");
			return { from, to };
		});
	return {
		renames: renames.reverse(),
		everHeld: (path) => everHeld(root, rev, path),
	};
};

/** The path in `tree` the path `written` was renamed to in `history` (old to new, then on
    from new); null when no chain ends at a file of `tree`. A path the history ever had at
    the root is that file only; any other is a short form, the end of a renamed path. */
export const lastName = ({ renames, everHeld }, tree, written) => {
	const wanted = written.replaceAll("\\", "/").replace(/^\.\//, "");
	const starts = renames.filter(
		({ from }) => from === wanted || from.endsWith(`/${wanted}`),
	);
	if (starts.length === 0) return null;
	const isExact =
		starts.some(({ from }) => from === wanted) || everHeld(wanted);
	let name = isExact ? wanted : starts[0].from;
	for (const { from, to } of renames) if (from === name) name = to;
	return tree.has(name) ? name : null;
};
