// cross-worktree.ts — the throwaway place a headless cross model reads the repository
// from: a detached worktree at the reviewed revision, `<git-common-dir>/odin/cross/<id>/wt`,
// and beside it, never inside it, `<id>/in/` with the packet and the answer schema. The
// model is handed the worktree as its working directory and the `in/` folder by path
// (`../in` from the worktree).
//
// After the run the worktree must be as it was made: `git status --porcelain
// --untracked-files=all` empty and HEAD still the revision (a model that commits keeps
// the status clean but moves HEAD). Cleanup (`git worktree remove --force`, then
// `git worktree prune`) never throws: a failure, such as a Windows file lock, is a
// diagnostic that never changes the verdict. Each run folder holds `owner.json`
// (`{ pid, host, started_at }`); one whose owner pid is alive on this host is live
// (runIsLive) and never removed, by the sweep here or by `odin clean`. Run folders older
// than a day and not live are removed before a new run; one that vanishes while they are listed (a concurrent run removed
// it) is already gone. `odin evidence` makes the same kind of worktree under
// `<git-common-dir>/odin/evidence/<id>/wt`, a snapshot of the range head its slice
// preflights read (evidence-gates.ts).

import { randomBytes } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { gitProblem, runGit } from "./git.ts";
import type { AbsPath } from "./packet-types.ts";

const STALE_MS = 24 * 3600 * 1000;

export type CrossRun = {
	readonly dir: AbsPath;
	readonly wt: AbsPath;
	readonly inDir: AbsPath;
};

/** Who the throwaway worktree is for: `odin cross`, or `odin evidence`'s head snapshot. */
export type RunArea = "cross" | "evidence";

/** `<git-common-dir>/odin` of the repository at `top`, `/`-separated; throws outside
    one. */
export const odinRoot = (top: AbsPath): AbsPath => {
	const run = runGit(top, [
		"rev-parse",
		"--path-format=absolute",
		"--git-common-dir",
	]);
	if (!run.ok) throw new Error(`git rev-parse failed: ${gitProblem(run)}`);
	return join(realPosix(run.stdout.trim()), "odin").replaceAll("\\", "/");
};

/** `<git-common-dir>/odin/<area>` of the repository at `top`; throws outside one. */
const areaRoot = (top: AbsPath, area: RunArea): AbsPath =>
	`${odinRoot(top)}/${area}`;

/** Removes the worktree of `dir` (if git still knows it) and the folder; never throws.
    Returns why it could not, or null. */
const removeRunDir = (top: AbsPath, dir: AbsPath): string | null => {
	const wt = join(dir, "wt");
	if (existsSync(wt)) {
		const run = runGit(top, ["worktree", "remove", "--force", "--force", wt]);
		if (!run.ok && existsSync(wt)) return gitProblem(run);
	}
	try {
		rmSync(dir, { recursive: true, force: true });
		return null;
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
};

/** The marker naming the process that owns a run folder. */
const OWNER_FILE = "owner.json";

const writeOwner = (dir: AbsPath): void => {
	const owner = {
		pid: process.pid,
		host: hostname(),
		started_at: new Date().toISOString(),
	};
	writeFileSync(join(dir, OWNER_FILE), `${JSON.stringify(owner)}\n`);
};

/** True when the pid answers signal 0; EPERM (another user's process) is alive. */
const pidAlive = (pid: number): boolean => {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException | null)?.code === "EPERM";
	}
};

/** True when the run folder `dir` names, in its owner.json, a live process on this
    host. A missing or unreadable marker, or another host, is not live: the age rule
    decides. Never throws. */
export const runIsLive = (dir: string): boolean => {
	try {
		const owner: unknown = JSON.parse(
			readFileSync(join(dir, OWNER_FILE), "utf-8"),
		);
		if (typeof owner !== "object" || owner === null) return false;
		const { pid, host } = owner as { pid?: unknown; host?: unknown };
		return (
			host === hostname() &&
			Number.isInteger(pid) &&
			(pid as number) > 0 &&
			pidAlive(pid as number)
		);
	} catch {
		return false;
	}
};

/** Removes run folders older than a day whose owner is not live; returns a diagnostic
    per one it could not. */
const pruneStale = (
	top: AbsPath,
	{ root, area }: { readonly root: AbsPath; readonly area: RunArea },
	now: number,
): string[] => {
	if (!existsSync(root)) return [];
	// A folder another run removed after the listing (no entry) is already gone.
	const stale = readdirSync(root).filter((name) => {
		const stat = statSync(join(root, name), { throwIfNoEntry: false });
		return (
			stat !== undefined &&
			now - stat.mtimeMs > STALE_MS &&
			!runIsLive(join(root, name))
		);
	});
	const why = removeRuns(
		top,
		stale.map((name) => join(root, name).replaceAll("\\", "/")),
	);
	return stale.flatMap((name, at) =>
		why[at] ? [`cleanup: stale ${area} run ${name} kept: ${why[at]}`] : [],
	);
};

/** Removes each run folder of `dirs` (its worktree through git first), then prunes git's
    worktree list once; per folder, why it could not be removed, or null. Never throws. */
export const removeRuns = (
	top: AbsPath,
	dirs: readonly AbsPath[],
): (string | null)[] => {
	const problems = dirs.map((dir) => removeRunDir(top, dir));
	if (dirs.length) runGit(top, ["worktree", "prune"]);
	return problems;
};

/** A new run folder of `area` with a detached worktree at `rev` (a full commit id),
    after the area's stale ones are pruned; throws when the worktree cannot be made. */
export const openRun = (
	top: AbsPath,
	rev: string,
	area: RunArea = "cross",
): { readonly run: CrossRun; readonly diagnostics: string[] } => {
	const root = areaRoot(top, area);
	const diagnostics = pruneStale(top, { root, area }, Date.now());
	const id = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
	const dir = `${root}/${id}`;
	const run = { dir, wt: `${dir}/wt`, inDir: `${dir}/in` };
	mkdirSync(run.inDir, { recursive: true });
	writeOwner(dir);
	const add = runGit(top, [
		"worktree",
		"add",
		"--detach",
		"--quiet",
		run.wt,
		rev,
	]);
	if (!add.ok) {
		rmSync(dir, { recursive: true, force: true });
		throw new Error(`git worktree add failed: ${gitProblem(add)}`);
	}
	return { run, diagnostics };
};

/** Why the worktree is no longer as it was made, or null when it is. */
export const tamperProblem = (run: CrossRun, rev: string): string | null => {
	const status = runGit(run.wt, [
		"status",
		"--porcelain",
		"--untracked-files=all",
	]);
	if (!status.ok)
		return `git status failed in the worktree: ${gitProblem(status)}`;
	if (status.stdout.trim() !== "") return "its status is not clean";
	const head = runGit(run.wt, ["rev-parse", "HEAD"]);
	if (!head.ok || head.stdout.trim() !== rev) return "its HEAD moved";
	return null;
};

/** Removes the run's worktree and folder; returns a diagnostic for what it could not. */
export const closeRun = (top: AbsPath, run: CrossRun): string[] => {
	const remove = runGit(top, ["worktree", "remove", "--force", run.wt]);
	const prune = runGit(top, ["worktree", "prune"]);
	const problems = [
		...(remove.ok
			? []
			: [`cleanup: git worktree remove failed: ${gitProblem(remove)}`]),
		...(prune.ok
			? []
			: [`cleanup: git worktree prune failed: ${gitProblem(prune)}`]),
	];
	try {
		rmSync(remove.ok ? run.dir : run.inDir, { recursive: true, force: true });
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		problems.push(`cleanup: ${run.dir} kept: ${why}`);
	}
	if (!remove.ok)
		problems.push(`cleanup: ${run.wt} kept; a run after a day removes it`);
	return problems;
};
