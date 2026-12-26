// run-lead.ts: which open Claude Code session is the tech lead of this project, for the
// sessions of `odin run` (run-host.ts) to ask by name. It is the one whose name has "tech
// lead" in it, whose process runs and whose folder is in this repository, in any of its
// worktrees. Nothing is guessed: with none, with two, or with a name that another open
// session has too (messages go by name), there is no lead to ask, and the question goes
// to the developer.
//
// The same list says whether a worktree is somebody's now (whyTaken, for run-other.ts).
//
// Importable: leadOf, whyTaken, Lead.

import { realPosix } from "../skills/_shared/real-path.mjs";
import { isPidAlive, pidOf, startOf } from "./process-alive.ts";
import { plain } from "./run-show.ts";
import { readGit } from "./status-git.ts";

/** Its name, or why no session can be asked; `isOdd` when the developer can mend that. */
export type Lead =
	| { readonly name: string }
	| { readonly why: string; readonly isOdd: boolean };

const LEAD = /\btech[\s_-]?lead\b/i;
/** The name of a session of `odin run` (run.ts): `odin <feature> <slice> <stage>`. */
const OWN = /^odin .+ (?:design|research|implement|deep-review|validate)$/;

type Row = {
	readonly name: string;
	readonly cwd: string;
	readonly pid: number;
	/** When the session started (ms since 1970); NaN when the row does not say. */
	readonly startedAt: number;
};

/** How much later than its row says a process may have begun and still be the session's. */
const START_SLACK_MS = 60_000;

/** The session of the listed row `value`, or none when no process runs it: a background
    session that ended stays on the list (`blocked`, with no pid), and answers nobody. */
const rowOf = (value: unknown): Row[] => {
	const { name, cwd, pid: given, startedAt } = Object(value);
	const pid = pidOf(given);
	if (pid === null || !isPidAlive(pid)) return [];
	return [
		{
			name: String(name ?? ""),
			cwd: String(cwd ?? ""),
			pid,
			startedAt: Number(startedAt ?? Number.NaN),
		},
	];
};

/** Those of `leads` whose pid now belongs to a process that began clearly later than the
    session: the system gave it out again. Asked only when there are two or more, since
    it starts a program for each; none when that would leave no lead. */
const reusedOf = (
	leads: readonly Row[],
	startOfPid: typeof startOf,
): readonly Row[] => {
	if (leads.length < 2) return [];
	const reused = leads.filter(({ pid, startedAt }) => {
		const start = startOfPid(pid);
		return start !== null && start > startedAt + START_SLACK_MS;
	});
	return reused.length < leads.length ? reused : [];
};

/** `rows` one by one, for the developer to tell them apart. */
const named = (rows: readonly Row[]): string =>
	rows
		.map(
			({ name, pid, cwd }) => `"${plain(name)}" (pid ${pid}, in ${plain(cwd)})`,
		)
		.join(" and ");

const isIn =
	(commonDir: string) =>
	({ cwd }: Row): boolean => {
		const args = ["rev-parse", "--path-format=absolute", "--git-common-dir"];
		const { status, stdout } = readGit(cwd, args);
		return status === 0 && realPosix(stdout.trim()) === realPosix(commonDir);
	};

/** Why a run that the developer did not start in the worktree at `root` (a real path) leaves
    it alone: one of `sessions` other than those of `odin run` is open there, or that
    cannot be told. Null when nobody is. */
export const whyTaken = (
	sessions: readonly unknown[] | null,
	root: string,
): string | null => {
	const running = sessions
		?.flatMap(rowOf)
		.filter(({ name }) => !OWN.test(name));
	if (running === undefined || running.some(({ cwd }) => cwd === ""))
		return "claude agents does not say which sessions are open there";
	const isThere = ({ cwd }: Row): boolean => {
		const top = readGit(cwd, ["rev-parse", "--show-toplevel"]);
		return top.ok && realPosix(top.stdout.trim()) === root;
	};
	return running.some(isThere) ? "a Claude session is open there" : null;
};

/** The tech lead among `sessions` (the rows of `claude agents --json`, or null when it did
    not say) for the repository with `commonDir`. `startOfPid` is a seam for tests. */
export const leadOf = (
	sessions: readonly unknown[] | null,
	commonDir: string,
	startOfPid = startOf,
): Lead => {
	if (sessions === null)
		return {
			why: "claude agents does not say which sessions are open",
			isOdd: true,
		};
	const running = sessions.flatMap(rowOf);
	const found = running
		.filter(({ name, cwd }) => LEAD.test(name) && cwd !== "")
		.filter(({ name }) => !OWN.test(name))
		.filter(isIn(commonDir));
	const reused = reusedOf(found, startOfPid);
	const leads = found.filter((row) => !reused.includes(row));
	const [lead] = leads;
	if (lead === undefined)
		return {
			why: 'no open session of this project has "tech lead" in its name',
			isOdd: false,
		};
	if (leads.length > 1)
		return {
			why: `${leads.length} open sessions of this project have "tech lead" in their name, ${named(leads)}: close one of them, or give it a name without "tech lead"`,
			isOdd: true,
		};
	const same = running.filter(
		(row) => row.name === lead.name && !reused.includes(row),
	);
	return same.length === 1
		? { name: plain(lead.name) }
		: {
				why: `${same.length} open sessions are named ${plain(lead.name)}, ${named(same)}: close one of them, or give it another name`,
				isOdd: true,
			};
};
