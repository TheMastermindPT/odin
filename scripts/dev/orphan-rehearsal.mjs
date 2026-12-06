// orphan-rehearsal.mjs: does the test suite pass in a repository with no history? A
// published copy of Odin may start from one commit, so a test that reads an older
// commit of this repository passes here and fails there. This exports HEAD's tracked
// files (HEAD's tree, as `git archive` would give it, written through a throwaway
// index) into a fresh temp folder, makes one commit there whose tree is HEAD's tree
// exactly (the same bytes and executable modes; anything else is broken), installs
// with the frozen lockfile and runs `pnpm test`. It is a release gate run by hand, not
// part of `pnpm test`. Importable: seedOrphan (the export and commit, without the run).
//
//   node scripts/dev/orphan-rehearsal.mjs [--in <parent folder>] [--shard <i>/<n>] [--keep]
//
// --in picks where the copy goes (default: the OS temp folder). --shard runs one Vitest
// shard, so a long suite can run as several shorter calls. --keep leaves the copy for
// inspection (it is also kept when anything fails). Prints one line
// `orphan-rehearsal: <ok|failed|broken>: <detail>` and exits 0 ok, 1 tests failed,
// 2 broken (bad option, export, commit or install failed, or the trees differ).

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../../skills/_shared/is-main.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const FIXED_DATE = "2000-01-01T00:00:00Z";

const say = (verdict, detail, code) => {
	process.stdout.write(`orphan-rehearsal: ${verdict}: ${detail}\n`);
	process.exit(code);
};

/** The options, or a `broken` exit naming the bad one. */
function parseArgs(argv) {
	const opts = { parent: tmpdir(), shard: null, keep: false };
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--keep") opts.keep = true;
		else if (arg === "--in" && argv[i + 1]) opts.parent = argv[++i];
		else if (arg === "--shard" && /^\d+\/\d+$/.test(argv[i + 1] ?? ""))
			opts.shard = argv[++i];
		else say("broken", `unknown or incomplete option: ${arg}`, 2);
	}
	return opts;
}

/** Run `cmd args` in `cwd`; stream output only when `loud`. */
const run = (cmd, args, cwd, { env = process.env, loud = false } = {}) =>
	spawnSync(cmd, args, {
		cwd,
		env,
		encoding: "utf-8",
		stdio: loud ? "inherit" : "pipe",
		shell: process.platform === "win32" && cmd === "pnpm",
		maxBuffer: 256 * 1024 * 1024,
	});

/** process.env without GIT_* variables, plus a fixed commit identity and date. */
const commitEnv = () => ({
	...Object.fromEntries(
		Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)),
	),
	GIT_AUTHOR_NAME: "odin-rehearsal",
	GIT_AUTHOR_EMAIL: "odin-rehearsal@example.invalid",
	GIT_AUTHOR_DATE: FIXED_DATE,
	GIT_COMMITTER_NAME: "odin-rehearsal",
	GIT_COMMITTER_EMAIL: "odin-rehearsal@example.invalid",
	GIT_COMMITTER_DATE: FIXED_DATE,
});

/** Run git and return its trimmed stdout; throw naming the step when it fails. */
const gitOrThrow = (args, cwd, env) => {
	const res = run("git", args, cwd, { env });
	if (res.status !== 0)
		throw new Error(`git ${args.join(" ")} failed: ${res.stderr.trim()}`);
	return res.stdout.trim();
};

/** Write `source`'s HEAD tree into `repo` through a throwaway index; never the real
    one. */
function exportHead(source, work, repo) {
	const env = { ...process.env, GIT_INDEX_FILE: join(work, "export.index") };
	const prefix = `${repo.replaceAll("\\", "/")}/`;
	// No autocrlf: the files keep the bytes HEAD stores (a system config may say true).
	const exact = ["-c", "core.autocrlf=false"];
	gitOrThrow([...exact, "read-tree", "HEAD"], source, env);
	gitOrThrow(
		[...exact, "checkout-index", "-a", "-f", `--prefix=${prefix}`],
		source,
		env,
	);
}

/** The paths `source`'s HEAD tree records as executable (mode 100755). */
const executablesAtHead = (source) =>
	gitOrThrow(["ls-tree", "-r", "-z", "HEAD"], source)
		.split("\0")
		.filter((entry) => entry.startsWith("100755 "))
		.map((entry) => entry.slice(entry.indexOf("\t") + 1));

/** One commit of everything in `repo`, with no history behind it. `executables` are
    marked executable in the index first: `git add` on a file system without modes
    (Windows) would record them as plain files. */
function commitAll(repo, executables) {
	const env = commitEnv();
	gitOrThrow(["init", "-q", "--template=", "-b", "main"], repo, env);
	gitOrThrow(["-c", "core.autocrlf=false", "add", "-A"], repo, env);
	if (executables.length)
		gitOrThrow(["update-index", "--chmod=+x", "--", ...executables], repo, env);
	gitOrThrow(
		["commit", "-q", "--no-gpg-sign", "--no-verify", "-m", "orphan rehearsal"],
		repo,
		env,
	);
	return gitOrThrow(["rev-parse", "HEAD"], repo, env);
}

/** Export `source`'s HEAD into `<work>/odin` and commit it there as a single commit
    whose tree is HEAD's tree exactly (bytes and modes). Returns `{ repo, commit }`;
    throws when a git step fails or the trees differ. */
export function seedOrphan(source, work) {
	const repo = join(work, "odin");
	mkdirSync(repo);
	exportHead(source, work, repo);
	const commit = commitAll(repo, executablesAtHead(source));
	const want = gitOrThrow(["rev-parse", "HEAD^{tree}"], source);
	const got = gitOrThrow(["rev-parse", "HEAD^{tree}"], repo);
	if (got !== want)
		throw new Error(
			`the orphan commit's tree ${got} is not HEAD's tree ${want}; compare \`git ls-tree -r HEAD\` in both`,
		);
	return { repo, commit };
}

function main() {
	const opts = parseArgs(process.argv.slice(2));
	mkdirSync(opts.parent, { recursive: true });
	const work = mkdtempSync(join(opts.parent, "odin-orphan-"));
	const head = run("git", ["rev-parse", "--short", "HEAD"], ROOT).stdout.trim();
	let seeded;
	try {
		seeded = seedOrphan(ROOT, work);
	} catch (error) {
		say("broken", `${error.message}; kept ${work}`, 2);
	}
	const { repo, commit } = seeded;
	process.stdout.write(
		`orphan-rehearsal: HEAD ${head} exported to ${repo} as single commit ${commit.slice(0, 10)}\n`,
	);
	const install = run("pnpm", ["install", "--frozen-lockfile"], repo, {
		loud: true,
	});
	if (install.status !== 0)
		say(
			"broken",
			`pnpm install failed (exit ${install.status}); kept ${repo}`,
			2,
		);
	const testArgs = ["test", ...(opts.shard ? [`--shard=${opts.shard}`] : [])];
	const test = run("pnpm", testArgs, repo, { loud: true });
	const where = opts.shard ? ` (shard ${opts.shard})` : "";
	if (test.status !== 0)
		say("failed", `pnpm test${where} exit ${test.status}; kept ${repo}`, 1);
	if (!opts.keep) rmSync(work, { recursive: true, force: true });
	say("ok", `pnpm test${where} passed with no history behind HEAD ${head}`, 0);
}

if (isMain(import.meta.url)) main();
