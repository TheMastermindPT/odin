// tests/fixtures/zoo/repo.mjs — the fixture zoo's base builders: small, real-shaped git
// repositories made at test time (nothing nested is committed), and the calls a developer
// makes on them through the real `odin` command. Each builder is a plain function, never
// a vitest hook, so `odin doctor` can build the same repositories. Every folder made here
// is removed by `cleanupZoo()`.

import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { TEMP_PREFIX } from "../../../skills/_shared/odin-temp.mjs";
import { realPath } from "../../../skills/_shared/real-path.mjs";
import { GIT_LOCATION } from "../../../skills/_shared/reprove-red.mjs";
import { repoCopy } from "../../helpers/repo-copy.ts";

export const ODIN_BIN = fileURLToPath(
	new URL("../../../bin/odin", import.meta.url),
);
export const ZOO_TIMEOUT = 120_000;

const made = [];

/** A fresh, empty folder in the system's temporary folder (its real path). */
export const zooFolder = (prefix = TEMP_PREFIX.zoo) => {
	const dir = realPath(mkdtempSync(join(tmpdir(), prefix)));
	made.push(dir);
	return dir;
};

/** Removes every folder the zoo made. */
export const cleanupZoo = () => {
	for (const dir of made.splice(0))
		rmSync(dir, { recursive: true, force: true });
};

/** `env` merged over this process's environment; `undefined` removes a variable (any
    case, as Windows reads names). */
export const withEnv = (env = {}) => {
	const merged = { ...process.env };
	for (const [key, value] of Object.entries(env)) {
		for (const name of Object.keys(merged))
			if (name.toLowerCase() === key.toLowerCase()) delete merged[name];
		if (value !== undefined) merged[key] = value;
	}
	return merged;
};

/** The environment the zoo's git runs with: this process's, without any variable that
    points git at a repository (reprove-red.mjs's GIT_LOCATION, in any case), then `env`
    merged over it (S3-3). */
export const zooGitEnv = (env = {}) =>
	withEnv({
		...Object.fromEntries([...GIT_LOCATION].map((name) => [name, undefined])),
		...env,
	});

/** git in `cwd`, with no inherited GIT_DIR and its kin unless `env` sets them; its
    trimmed stdout, or an error naming the call. */
export const gitIn = (cwd, args, env = {}) => {
	const res = spawnSync("git", args, {
		cwd,
		encoding: "utf-8",
		env: zooGitEnv(env),
	});
	if (res.status !== 0)
		throw new Error(`git ${args.join(" ")} in ${cwd}: ${res.stderr}`);
	return res.stdout.trim();
};

/** A repository at `dir` (made if missing) on `main`, its tools' config set:
    `autocrlf` (default false) and `longpaths` (Windows' core.longpaths). Returns its
    handles: `put` a file, `commit` everything (the new SHA), `git`, `snapshot`. */
export const zooRepo = (
	dir = zooFolder(),
	{ autocrlf = false, longpaths = false } = {},
) => {
	repoCopy(`zoo ${autocrlf} ${longpaths}`, dir, (at) => {
		const git = (...args) => gitIn(at, args);
		git("init", "-q", "-b", "main");
		git("config", "user.email", "zoo@example.invalid");
		git("config", "user.name", "zoo");
		git("config", "core.autocrlf", String(autocrlf));
		git("config", "gc.auto", "0");
		git("config", "maintenance.auto", "false");
		if (longpaths) git("config", "core.longpaths", "true");
	});
	return repoHandles(dir);
};

/** The handles of the existing repository at `dir` (see zooRepo). */
export const repoHandles = (dir) => {
	const git = (...args) => gitIn(dir, args);
	const put = (path, text) => {
		const at = join(dir, ...path.split("/"));
		mkdirSync(dirname(at), { recursive: true });
		writeFileSync(at, text);
		return at;
	};
	const commit = (message) => {
		git("add", "-A");
		git("commit", "-q", "-m", message);
		return git("rev-parse", "HEAD");
	};
	return {
		dir,
		git,
		put,
		read: (path) => readFileSync(join(dir, ...path.split("/")), "utf-8"),
		commit,
		snapshot: () => snapshotOf(dir),
	};
};

/** What "the repository is untouched" compares: HEAD, the branch, every ref, the
    status (untracked files included), the index's bytes and the local config. */
export const snapshotOf = (dir) => {
	const git = (...args) => gitIn(dir, args);
	const gitDir = git("rev-parse", "--absolute-git-dir");
	return {
		head: git("rev-parse", "HEAD"),
		branch: git("branch", "--show-current"),
		refs: git("for-each-ref", "--format=%(refname) %(objectname)"),
		status: git("status", "--porcelain=v1", "--untracked-files=all"),
		index: readFileSync(join(gitDir, "index")).toString("base64"),
		config: readFileSync(join(gitDir, "config"), "utf-8"),
	};
};

/** `node bin/odin ...args` in `cwd` with `env` merged over this process's environment:
    the exit code, the parsed envelope (`envelope`, throws in the caller when stdout is
    not one JSON value), and the raw streams. */
export const odinIn = (cwd, args, env = {}) => {
	const res = spawnSync(process.execPath, [ODIN_BIN, ...args], {
		cwd,
		encoding: "utf-8",
		timeout: ZOO_TIMEOUT,
		env: withEnv(env),
	});
	return {
		status: res.status,
		stdout: res.stdout,
		stderr: res.stderr,
		envelope: () => JSON.parse(res.stdout),
	};
};

/** A call line split as a POSIX shell splits it: a single-quoted part kept whole, a
    backslash escaping one character outside quotes. */
export const shellWords = (line) =>
	[...line.matchAll(/(?:'[^']*'|\\.|[^\s'\\])+/g)].map(([word]) =>
		word.replace(/'([^']*)'|\\(.)/g, (_, quoted, escaped) => quoted ?? escaped),
	);

export const SLICE_FILE = ".odin/artifacts/features/zoo/slices/01-s1.md";

/** A slice file holding one Test Contract `s1` with `behaviors` (`{ id, does, test,
    file }`: the test's title, or none for the whole file, and its file from the
    repository root). */
export const sliceContract = (behaviors) =>
	[
		"### Test Contract: s1",
		"",
		...behaviors.flatMap(({ id, does, test, file }) => [
			`- **Behavior ${id}**: ${does}`,
			test === undefined
				? `  - Test: \`${file}\``
				: `  - Test: \`${test}\` -> \`${file}\``,
		]),
		"",
	].join("\n");

/** What the developer runs on a committed slice: `odin preflight` on the slice file
    (written untracked at SLICE_FILE, holding `behaviors`), then `odin reprove-red` with
    each of its `data.reprove` lines, split as a shell splits them. `env` is set for both
    calls. Returns the preflight envelope and one `{ line, status, envelope }` per line. */
export const preflightThenReprove = (
	repo,
	{ base, candidate, behaviors, env = {} },
) => {
	repo.put(SLICE_FILE, sliceContract(behaviors));
	const pre = odinIn(
		repo.dir,
		[
			"preflight",
			"--slice-file",
			SLICE_FILE,
			"--base",
			base,
			"--candidate",
			candidate,
		],
		env,
	);
	const preflight = pre.envelope();
	const runs = (preflight.data?.reprove ?? []).map((line) => {
		const res = odinIn(repo.dir, ["reprove-red", ...shellWords(line)], env);
		return { line, status: res.status, envelope: res.envelope() };
	});
	return { preflight, status: pre.status, runs };
};

/** The one run of `preflightThenReprove` whose line names the test file `file`. */
export const runFor = (runs, file) => {
	const found = runs.filter(({ line }) => line.includes(file));
	if (found.length !== 1)
		throw new Error(
			`expected one re-proof line naming ${file}, got ${found.length}`,
		);
	return found[0];
};
