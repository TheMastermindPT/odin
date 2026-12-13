// rename-history.mjs: where a test file a contract names went when later commits renamed
// it: one `git log -M --diff-filter=R` of a revision, replayed oldest first.
//
// Importable: renameHistory, lastName.

import { spawnSync } from "node:child_process";

/** The renames in the history of `rev`, oldest first (`{ renames: [{ from, to }] }`), or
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
	return { renames: renames.reverse() };
};

/** The path in `tree` the path `written` was renamed to by `renames` (old to new, then on
    from new); null when no chain ends at a file of `tree`. */
export const lastName = (renames, tree, written) => {
	const wanted = written.replaceAll("\\", "/").replace(/^\.\//, "");
	let name = null;
	for (const { from, to } of renames) {
		const first = name === null && from.endsWith(`/${wanted}`);
		if (from === (name ?? wanted) || first) name = to;
	}
	return name !== null && tree.has(name) ? name : null;
};
