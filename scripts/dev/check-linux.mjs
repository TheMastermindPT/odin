// check-linux.mjs — `pnpm check:linux`: run `pnpm check` on Linux through WSL, from a
// Windows checkout.
//
// The Linux run uses the committed tree: inside WSL it keeps its own clone at
// ~/odin-linux (cloned from this checkout through /mnt/<drive>/... when missing), fetches
// the current branch (or the HEAD commit when detached), checks it out with --force and
// removes untracked files (`git clean -fd`, ignored ones kept), then runs `pnpm install --frozen-lockfile` and `ODIN_REQUIRE_AST_GREP=1 ODIN_REQUIRE_BASH=1 pnpm check` with nvm's node
// (~/.nvm/nvm.sh is sourced first). Output streams through; the exit code is the Linux
// run's. Only a clone marked `.git/odin-check-linux` (one check:linux cloned, or found
// clean and took over) is reset that way; an unmarked clone with any local change,
// tracked or untracked, is broken (exit 2) and left as it is.
//
// It refuses (exit 2, one `check:linux: ...` line) when not on Windows, when WSL is
// absent (`wsl.exe` cannot start, or `wsl -l` fails), when this is a linked worktree
// (broken: run it from the main checkout, which the clone fetches; a malformed `git
// worktree list` is broken too, one line), or when this checkout has
// uncommitted changes ("commit first: the Linux run uses the committed tree").
// `--allow-dirty` turns that last refusal into a warning.
//
//   node scripts/dev/check-linux.mjs [--allow-dirty]

import { spawnSync } from "node:child_process";
import { dirname, join, posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { realPath } from "../../skills/_shared/real-path.mjs";
import { parseWorktreePorcelain } from "../../skills/_shared/worktrees.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const LINUX_CLONE = "$HOME/odin-linux";
// Marks a clone check:linux made (or took over clean): only such a clone is reset.
const MARKER = ".git/odin-check-linux";
const DIRTY_REFUSAL = "commit first: the Linux run uses the committed tree";

/** The WSL path (`/mnt/<drive>/...`) of the absolute Windows path `winPath` on a drive
    letter. Throws for anything else (relative, UNC or `\\wsl$` paths have no /mnt form). */
export function toWslPath(winPath) {
	const match = /^([A-Za-z]):[\\/]?(.*)$/.exec(winPath);
	if (!match)
		throw new Error(`not an absolute drive-letter Windows path: ${winPath}`);
	const rest = match[2]
		.split(/[\\/]+/)
		.filter(Boolean)
		.join("/");
	return `/mnt/${match[1].toLowerCase()}${rest ? `/${rest}` : ""}`;
}

/** A bash single-quoted word for `text`. */
const quoted = (text) => `'${text.replaceAll("'", `'\\''`)}'`;

/** The bash script WSL runs: `source` is this checkout's /mnt path, `ref` what to fetch
    and `sha` the commit the fetch must land on. Wrapped in a function so bash reads it
    whole from stdin before any command (pnpm, git) can read stdin itself. */
export function linuxScript({ source, ref, sha }) {
	return `main() {
	if [ ! -s "$HOME/.nvm/nvm.sh" ]; then
		echo "check:linux: broken: ~/.nvm/nvm.sh not found in WSL (node and pnpm are expected through nvm)" >&2
		return 2
	fi
	. "$HOME/.nvm/nvm.sh" || return 2
	set -euo pipefail
	local clone="${LINUX_CLONE}"
	if [ -e "$clone" ] && [ ! -d "$clone/.git" ]; then
		echo "check:linux: broken: $clone exists but is not a git clone" >&2
		return 2
	fi
	if [ ! -d "$clone/.git" ]; then
		echo "check:linux: cloning this checkout into $clone"
		git clone ${quoted(source)} "$clone"
		: > "$clone/${MARKER}"
	fi
	cd "$clone"
	if [ ! -e "${MARKER}" ]; then
		local changes
		changes="$(git status --porcelain | wc -l | tr -d ' ')"
		if [ "$changes" != "0" ]; then
			echo "check:linux: broken: $clone has local changes ($changes files) and was not created by check:linux; commit, stash or remove it" >&2
			return 2
		fi
		: > "${MARKER}"
	fi
	git fetch ${quoted(source)} ${quoted(ref)}
	git checkout --force FETCH_HEAD
	git clean -fd
	if [ "$(git rev-parse HEAD)" != ${quoted(sha)} ]; then
		echo "check:linux: broken: fetched $(git rev-parse HEAD), expected ${sha} (did the branch move?)" >&2
		return 2
	fi
	echo "check:linux: node $(node --version), pnpm $(pnpm --version), at ${sha}"
	pnpm install --frozen-lockfile
	ODIN_REQUIRE_AST_GREP=1 ODIN_REQUIRE_BASH=1 pnpm check
}
main </dev/null
`;
}

/** One line of output from a spawnSync result, decoding `wsl.exe`'s UTF-16 when present. */
const textOf = (buffer) => {
	if (!buffer) return "";
	const raw = Buffer.isBuffer(buffer) ? buffer : Buffer.from(String(buffer));
	const utf16 = raw.length > 1 && raw.includes(0);
	return (utf16 ? raw.toString("utf16le") : raw.toString("utf-8"))
		.replaceAll("\0", "")
		.trim();
};

/** Why WSL cannot be used, from the `wsl.exe -l -q` result, or null when it can. */
export function wslProblem(result) {
	if (result.error?.code === "ENOENT")
		return "WSL not found: wsl.exe is not on PATH (install WSL with `wsl --install`)";
	if (result.error)
		return `WSL could not start: wsl.exe (${result.error.code ?? result.error.message})`;
	if (result.status !== 0) {
		const detail = textOf(result.stderr) || textOf(result.stdout);
		return `WSL not usable: \`wsl -l\` failed (exit ${result.status})${detail ? `: ${detail.split(/\r?\n/)[0]}` : ""}`;
	}
	return null;
}

/** A Windows path in its canonical form when running on Windows (realPath expands 8.3
    short names such as `RUNNER~1`, which git never prints), else as given. */
const canonicalWin = (path) =>
	process.platform === "win32" ? realPath(path) : path;

/** `raw` (a folder git printed, maybe relative to `cwd`) as an absolute path, compared
    case-insensitively and in canonical form on Windows. */
const folderKey = (cwd, raw, platform) =>
	platform === "win32"
		? canonicalWin(win32.resolve(cwd, raw.trim())).toLowerCase()
		: posix.resolve(cwd, raw.trim());

/** The path on the first `worktree ` line of `git worktree list --porcelain`, or null
    when git cannot list them; `{ broken }` when the list it prints is malformed. */
const mainCheckout = (git) => {
	const list = git("worktree", "list", "--porcelain");
	if (list.error || list.status !== 0) return null;
	try {
		const [first] = parseWorktreePorcelain(list.stdout);
		return first ? first.path.trim() : null;
	} catch (error) {
		return { broken: `git worktree list cannot be read: ${error.message}` };
	}
};

/** The refusal for a linked worktree, naming the main checkout when it is known. */
const linkedWorktree = (main) =>
	`this is a linked worktree; run it from the main checkout${main ? ` (${main})` : ""}`;

/** The checkout's state: `{ dirty, ref, sha }`, or `{ broken }` when git fails or this
    is a linked worktree. */
export function checkoutState(exec, cwd, platform = process.platform) {
	const git = (...args) => exec("git", args, { cwd, encoding: "utf-8" });
	const gitDir = git("rev-parse", "--git-dir");
	const commonDir = git("rev-parse", "--git-common-dir");
	const status = git("status", "--porcelain");
	const branch = git("rev-parse", "--abbrev-ref", "HEAD");
	const head = git("rev-parse", "HEAD");
	const failed = [gitDir, commonDir, status, branch, head].find(
		(res) => res.error || res.status !== 0,
	);
	if (failed) {
		return {
			broken: `git could not read this checkout: ${failed.error?.message ?? textOf(failed.stderr)}`,
		};
	}
	// A linked worktree's git folder is not the common one the main checkout owns.
	const folder = (res) => folderKey(cwd, res.stdout, platform);
	if (folder(gitDir) !== folder(commonDir)) {
		const main = mainCheckout(git);
		return main?.broken ? main : { broken: linkedWorktree(main) };
	}
	const sha = head.stdout.trim();
	const name = branch.stdout.trim();
	const dirty = status.stdout.split("\n").filter((line) => line.trim()).length;
	return { dirty, sha, ref: name === "HEAD" ? sha : name };
}

/** The `check:linux` run: returns the exit code, writing through `out`/`err`.
    `exec` is spawnSync-shaped; tests pass fakes. */
export function checkLinux({
	args,
	platform = process.platform,
	cwd = ROOT,
	exec = spawnSync,
	out = (text) => process.stdout.write(text),
	err = (text) => process.stderr.write(text),
}) {
	const unknown = args.filter((arg) => arg !== "--allow-dirty");
	if (unknown.length > 0) {
		err(`check:linux: unknown option: ${unknown[0]} (only --allow-dirty)\n`);
		return 2;
	}
	if (platform !== "win32") {
		err(
			`check:linux: runs from Windows through WSL; this is ${platform}, so run \`pnpm check\` directly\n`,
		);
		return 2;
	}
	const wsl = wslProblem(exec("wsl.exe", ["-l", "-q"], {}));
	if (wsl) {
		err(`check:linux: ${wsl}\n`);
		return 2;
	}
	const state = checkoutState(exec, cwd, platform);
	if (state.broken) {
		err(`check:linux: broken: ${state.broken}\n`);
		return 2;
	}
	if (state.dirty > 0) {
		const line = `${DIRTY_REFUSAL} (${state.dirty} uncommitted change(s) here)`;
		if (!args.includes("--allow-dirty")) {
			err(`check:linux: ${line}; or pass --allow-dirty to run anyway\n`);
			return 2;
		}
		err(`check:linux: warning: ${line}; they are not part of this run\n`);
	}
	const source = toWslPath(canonicalWin(cwd));
	out(`check:linux: ${state.ref} (${state.sha}) from ${source}\n`);
	const run = exec("wsl.exe", ["--exec", "bash", "-s"], {
		input: linuxScript({ source, ref: state.ref, sha: state.sha }),
		stdio: ["pipe", "inherit", "inherit"],
	});
	if (run.error) {
		err(`check:linux: broken: wsl.exe could not start: ${run.error.message}\n`);
		return 2;
	}
	return run.status ?? 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	process.exitCode = checkLinux({ args: process.argv.slice(2) });
}
