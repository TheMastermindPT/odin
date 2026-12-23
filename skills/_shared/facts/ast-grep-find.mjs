// facts/ast-grep-find.mjs: which ast-grep the JS/TS facts adapter runs:
//
//   1. `.odin/config.json` `facts.astGrep` (a path, from the repository root). Final: one
//      that cannot be used is no ast-grep, never a reason to look further.
//   2. `ast-grep`, then `sg`, on PATH.
//
// One inside the repository being read (a committed file, its `node_modules/.bin`), its main
// checkout or another of its worktrees, as written or once links are resolved, is anyone's
// code and never runs. The one found must
// say it is ast-grep: `sg` is another program on many Linux systems.
//
// Importable: findAstGrep.

import { dirname, resolve } from "node:path";
import { findCommand, spawnToolSync } from "../spawn-tool.mjs";
import { listWorktrees } from "../worktrees.mjs";
import { inRepository, shown } from "./python-find.mjs";

const TIMEOUT_MS = 30_000;

/** The file to run: `{ bin, how, name }`, or `{ why }`. */
const located = (root, configured, env) => {
	if (configured !== undefined) {
		const bin = findCommand(resolve(root, configured), { env });
		const name = `facts.astGrep ${configured}`;
		return bin === ""
			? { why: `${name} does not exist` }
			: { bin, how: "configured", name };
	}
	for (const name of ["ast-grep", "sg"]) {
		const bin = findCommand(name, { env });
		if (bin !== "")
			return { bin: resolve(bin), how: "PATH", name: `${name} on PATH` };
	}
	return { why: "no ast-grep or sg on PATH" };
};

/** Every folder that holds the repository's files: `root`, its main checkout and its other
    worktrees; `root` alone when git names none (it is no repository). */
const checkouts = (root) => {
	try {
		return [root, ...listWorktrees(root).map(({ path }) => path)];
	} catch {
		return [root];
	}
};

/** The ast-grep to run for the repository at `root`: `{ bin (absolute), version, how:
    "configured" or "PATH" }`, or `{ why }` when none is usable. `configured` is the
    `facts.astGrep` entry; `spawn` stands in for spawnToolSync in tests. */
export const findAstGrep = ({
	root,
	configured,
	env = process.env,
	spawn = spawnToolSync,
}) => {
	const { why, bin, how, name } = located(root, configured, env);
	if (why !== undefined) return { why };
	if (checkouts(root).some((folder) => inRepository(folder, bin)))
		return {
			why: `ast-grep resolves inside the repository: ${configured ?? shown(root, bin)}`,
		};
	// In the tool's own folder: a Windows `.cmd` shim looks for `node` where it runs first,
	// and the caller may stand in the repository.
	const res = spawn(bin, ["--version"], {
		cwd: dirname(bin),
		encoding: "utf-8",
		timeout: TIMEOUT_MS,
		windowsHide: true,
	});
	const version = /^ast-grep\s+(\S+)/im.exec(String(res.stdout ?? ""))?.[1];
	return res.status === 0 && version !== undefined
		? { bin, version, how }
		: { why: `${name} is not ast-grep` };
};
