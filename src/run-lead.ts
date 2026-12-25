// run-lead.ts: which open Claude Code session is the tech lead of this project, for the
// sessions of `odin run` (run-host.ts) to ask by name. It is the one whose name has "tech
// lead" in it, whose process runs and whose folder is in this repository, in any of its
// worktrees. Nothing is guessed: with none, with two, or with a name that another open session has too (messages
// go by name), there is no lead to ask, and the question goes to the developer.
//
// Importable: leadOf, Lead.

import { realPosix } from "../skills/_shared/real-path.mjs";
import { isPidAlive, pidOf } from "./process-alive.ts";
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
};

/** The session of the listed row `value`, or none when no process runs it: a background
    session that ended stays on the list (`blocked`, with no pid), and answers nobody. */
const rowOf = (value: unknown): Row[] => {
	const { name, cwd, pid: given } = Object(value);
	const pid = pidOf(given);
	if (pid === null || !isPidAlive(pid)) return [];
	return [{ name: String(name ?? ""), cwd: String(cwd ?? ""), pid }];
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

/** The tech lead among `sessions` (the rows of `claude agents --json`, or null when it did
    not say) for the repository with `commonDir`. */
export const leadOf = (
	sessions: readonly unknown[] | null,
	commonDir: string,
): Lead => {
	if (sessions === null)
		return {
			why: "claude agents does not say which sessions are open",
			isOdd: true,
		};
	const rows = sessions.flatMap(rowOf);
	const leads = rows
		.filter(({ name, cwd }) => LEAD.test(name) && cwd !== "")
		.filter(({ name }) => !OWN.test(name))
		.filter(isIn(commonDir));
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
	const same = rows.filter(({ name }) => name === lead.name);
	return same.length === 1
		? { name: plain(lead.name) }
		: {
				why: `${same.length} open sessions are named ${plain(lead.name)}, ${named(same)}: close one of them, or give it another name`,
				isOdd: true,
			};
};
