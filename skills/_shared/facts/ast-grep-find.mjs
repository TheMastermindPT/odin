// facts/ast-grep-find.mjs: which ast-grep reads the JS/TS tests:
//
//   1. `.odin/config.json` `facts.astGrep` (a path, from the repository root). Final: one
//      that cannot be used is no ast-grep, never a reason to look further.
//   2. `ast-grep`, then `sg`, on PATH, in PATH order.
//
// One inside the repository being read (a committed file, its `node_modules/.bin`), its main
// checkout or another of its worktrees, as written or once links are resolved, is anyone's
// code and never runs: on PATH the next one is looked for, and the reason names the one
// passed over, so a project that has ast-grep as a dev dependency is told why it does not
// count. `sg` must say it is ast-grep: it is another program on many Linux systems.
//
// Looking starts no program, but for an `sg`. probeAstGrep, for `odin doctor`, `odin init`
// and the sweep, has a found one read the known line that a run also checks.
//
// Importable: findAstGrep, faultOf, probeAstGrep, usableAstGrep.

import { existsSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { AST_GREP_MIN_VERSION, isOldAstGrep } from "../ast-grep-tool.mjs";
import { findCommand, spawnToolSync } from "../spawn-tool.mjs";
import { listWorktrees } from "../worktrees.mjs";
import { runJsFacts } from "./js.mjs";
import { inRepository, shown } from "./python-find.mjs";

const TIMEOUT_MS = 30_000;
const NEVER_RUN =
	"is inside the repository, where anyone who changes the code could change it, so Odin never runs it";

/** Every folder that holds the repository's files: `root`, its main checkout and its other
    worktrees; `root` alone when git names none (it is no repository). */
const checkouts = (root) => {
	try {
		return [root, ...listWorktrees(root).map(({ path }) => path)];
	} catch {
		return [root];
	}
};

/** The version the program at `bin` gives, in its own folder (a Windows `.cmd` shim looks
    for `node` where it runs first, and the caller may stand in the repository), or null
    when it does not say it is ast-grep. */
const versionOf = (bin, spawn) => {
	const res = spawn(bin, ["--version"], {
		cwd: dirname(bin),
		encoding: "utf-8",
		timeout: TIMEOUT_MS,
		windowsHide: true,
	});
	if (res.status !== 0) return null;
	return /^ast-grep\s+(\S+)/im.exec(String(res.stdout ?? ""))?.[1] ?? null;
};

/** The files `name` is on PATH, in PATH order. */
const onPath = (name, env) =>
	String(env.PATH ?? env.Path ?? "")
		.split(delimiter)
		.filter(Boolean)
		.map((dir) => findCommand(name, { env: { ...env, PATH: dir, Path: dir } }))
		.filter((bin) => bin !== "")
		.map((bin) => resolve(bin));

/** The ast-grep a project has as a dev dependency, or none. */
const installedIn = (root) =>
	["ast-grep.cmd", "ast-grep"]
		.map((name) => join(root, "node_modules", ".bin", name))
		.filter(existsSync)
		.slice(0, 1);

const configuredOne = (root, configured, env, isInside) => {
	const name = `facts.astGrep ${configured}`;
	const bin = findCommand(resolve(root, configured), { env });
	if (bin === "") return { why: `${name} does not exist` };
	return isInside(bin)
		? { why: `${name} ${NEVER_RUN}` }
		: { bin, how: "configured" };
};

/** The ast-grep to run for the repository at `root`: `{ bin (absolute), how: "configured"
    or "PATH" }`, or `{ why }` when there is none. `configured` is the `facts.astGrep`
    entry; `spawn` stands in for spawnToolSync in tests. */
export const findAstGrep = ({
	root,
	configured,
	env = process.env,
	spawn = spawnToolSync,
}) => {
	const folders = checkouts(root);
	const isInside = (bin) => folders.some((folder) => inRepository(folder, bin));
	if (configured !== undefined)
		return configuredOne(root, configured, env, isInside);
	const passed = [];
	for (const name of ["ast-grep", "sg"])
		for (const bin of onPath(name, env)) {
			if (isInside(bin)) passed.push(shown(root, bin));
			else if (name === "ast-grep" || versionOf(bin, spawn) !== null)
				return { bin, how: "PATH" };
		}
	const [own] = [
		...passed,
		...installedIn(root).map((bin) => shown(root, bin)),
	];
	const none = "none is on PATH";
	return { why: own === undefined ? none : `${none}, and ${own} ${NEVER_RUN}` };
};

/** Why the program at `bin` is not usable, once a scan of it ended with `fault`: it is no
    ast-grep, one too old, or one that fails. */
export const faultOf = (bin, fault, spawn = spawnToolSync) => {
	const version = versionOf(bin, spawn);
	if (version === null) return `${bin} does not run as ast-grep`;
	return isOldAstGrep(version)
		? `${bin} is ${version}, older than ${AST_GREP_MIN_VERSION}`
		: `${bin} (${version}) fails: ${fault}`;
};

const EMPTY = [{ key: "", ext: "ts", text: "\n" }];

/** What the found program at `bin` is: `{ version }`, or `{ why }` when it is not usable.
    The known line of every scan (facts/js.mjs) decides, as it does in a run; the version
    only names what is wrong. */
export const probeAstGrep = (bin, spawn = spawnToolSync) => {
	const { why } = runJsFacts({ bin, sources: EMPTY, spawn });
	return why === undefined
		? { version: versionOf(bin, spawn) ?? "unknown" }
		: { why: faultOf(bin, why, spawn) };
};

/** findAstGrep's answer with its `version`, once the program is asked: `{ bin, how,
    version }`, or `{ why }` for none, a wrong or an old one. */
export const usableAstGrep = (options) => {
	const found = findAstGrep(options);
	if (found.why !== undefined) return found;
	const said = probeAstGrep(found.bin, options.spawn);
	return said.why === undefined ? { ...found, ...said } : said;
};
