// seed-tree.mjs: turn a case's checked-in snapshot folder into a throwaway git
// repository with one commit, so an eval runs on exactly those files and nothing else.
//
// A case names its snapshot as `seed_tree` (relative to the case file). Only the files
// git tracks under that folder are seeded, so a stray untracked file (an editor's
// `.DS_Store`) never reaches a run. The seeded repository also gets a `.gitignore`
// holding `.odin/*`, so the review's own output leaves it clean; that line is not part
// of the snapshot or its digest list. The commit uses a fixed identity and date and
// sha1 objects, with the caller's global and system git config, hooks and signing
// switched off, so the same tree always gives the same commit; the caller passes that
// commit to the grader as the review's base. Inherited GIT_* variables are dropped
// first: a caller's GIT_DIR would otherwise point init and commit at another
// repository. A missing, empty, untracked or not-in-git tree is an error naming it,
// never an empty repository.
//
// The repository is created under os.tmpdir() and returned by its canonical path
// (realPath), the form `git rev-parse --show-toplevel` reports. It is kept after the
// run, so the exact tree a review ran on can be opened later; run-eval records its
// path and commit in the run's eval_metadata.json.
//
// Importable-only: no CLI. Importable: seedTree.

import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { realPath } from "../../skills/_shared/real-path.mjs";

const FIXED_DATE = "2000-01-01T00:00:00Z";
const IDENTITY = { name: "odin-eval", email: "odin-eval@example.invalid" };
const IGNORE_LINE = ".odin/*\n";
/** The null config file. Git for Windows reads "/dev/null" as the null device but
    rejects os.devNull ("\\.\nul"), so the POSIX name is used everywhere. */
const NO_CONFIG = "/dev/null";

/** process.env without GIT_* variables. */
const withoutGitVars = () =>
	Object.fromEntries(
		Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)),
	);

/** The environment the seeded repository is built in: no inherited GIT_* variables,
    no global or system config, and the fixed commit identity and date. */
const seedEnv = () => ({
	...withoutGitVars(),
	GIT_CONFIG_GLOBAL: NO_CONFIG,
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_AUTHOR_NAME: IDENTITY.name,
	GIT_AUTHOR_EMAIL: IDENTITY.email,
	GIT_AUTHOR_DATE: FIXED_DATE,
	GIT_COMMITTER_NAME: IDENTITY.name,
	GIT_COMMITTER_EMAIL: IDENTITY.email,
	GIT_COMMITTER_DATE: FIXED_DATE,
});

const run = (cwd, args, env) =>
	spawnSync("git", args, { cwd, env, encoding: "utf-8" });

const git = (cwd, args, env) => {
	const res = run(cwd, args, env);
	if (res.status !== 0)
		throw new Error(
			`seed_tree: git ${args.join(" ")} failed in ${cwd}: ${res.stderr || res.error?.message}`,
		);
	return res.stdout.trim();
};

/** The files git tracks under `treeDir`, relative to it. Throws, naming `treeDir`,
    when it is not inside a git repository or tracks nothing. */
const trackedFiles = (treeDir) => {
	const res = run(treeDir, ["ls-files", "-z", "--", "."], withoutGitVars());
	if (res.status !== 0)
		throw new Error(
			`seed_tree: ${treeDir} is not inside a git repository: ${res.stderr || res.error?.message}`,
		);
	const files = res.stdout.split("\0").filter(Boolean);
	if (files.length === 0)
		throw new Error(
			`seed_tree: the snapshot folder ${treeDir} has no tracked files`,
		);
	return files;
};

/** Copy each tracked `files` entry from `treeDir` into `dir`. */
const copyTracked = (treeDir, files, dir) => {
	for (const path of files) {
		const from = join(treeDir, path);
		if (!existsSync(from))
			throw new Error(`seed_tree: ${from} is tracked but missing on disk`);
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		copyFileSync(from, join(dir, path));
	}
};

/** Add `.odin/*` to the seeded repository's .gitignore, after any lines it has. */
const ignoreOdinOutput = (dir) => {
	const path = join(dir, ".gitignore");
	const had = existsSync(path) ? readFileSync(path, "utf-8") : "";
	const sep = had === "" || had.endsWith("\n") ? "" : "\n";
	writeFileSync(path, `${had}${sep}${IGNORE_LINE}`);
};

/** A new single-commit repository in a temp folder holding the tracked files of
    `treeDir`. Returns `{ dir, ref }`: the repository's canonical folder and its full
    commit SHA. Throws, naming `treeDir`, when it is missing, not a folder, empty, not
    inside a git repository or tracks nothing. */
export function seedTree(treeDir) {
	if (!existsSync(treeDir) || !statSync(treeDir).isDirectory())
		throw new Error(`seed_tree: no snapshot folder at ${treeDir}`);
	if (readdirSync(treeDir).length === 0)
		throw new Error(`seed_tree: the snapshot folder ${treeDir} is empty`);
	const files = trackedFiles(treeDir);
	const dir = realPath(mkdtempSync(join(tmpdir(), "odin-seed-tree-")));
	copyTracked(treeDir, files, dir);
	ignoreOdinOutput(dir);
	const env = seedEnv();
	const exact = ["-c", "core.autocrlf=false", "-c", "core.safecrlf=false"];
	git(
		dir,
		["init", "-q", "--template=", "--object-format=sha1", "-b", "main"],
		env,
	);
	git(dir, [...exact, "add", "-A"], env);
	git(
		dir,
		[
			...exact,
			"commit",
			"-q",
			"--no-verify",
			"--no-gpg-sign",
			"-m",
			"seeded snapshot",
		],
		env,
	);
	return { dir, ref: git(dir, ["rev-parse", "HEAD"], env) };
}
