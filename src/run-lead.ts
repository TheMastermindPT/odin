// run-lead.ts: which open Claude Code session is the tech lead of this project, for the
// sessions of `odin run` (run-host.ts) to ask by name. It is the one whose name has "tech
// lead" in it and whose folder is in this repository, in any of its worktrees. Nothing is
// guessed: with none, with two, or with a name that another open session has too (messages
// go by name), there is no lead to ask, and the question goes to the developer.
//
// Importable: leadOf, Lead.

import { realPosix } from "../skills/_shared/real-path.mjs";
import { plain } from "./run-show.ts";
import { readGit } from "./status-git.ts";

/** Its name, or why no session can be asked; `isOdd` when the developer can mend that. */
export type Lead =
	| { readonly name: string }
	| { readonly why: string; readonly isOdd: boolean };

const LEAD = /\btech[\s_-]?lead\b/i;
/** The name of a session of `odin run` (run.ts): `odin <feature> <slice> <stage>`. */
const OWN = /^odin .+ (?:design|research|implement|deep-review|validate)$/;

type Row = { readonly name: string; readonly cwd: string };

const rowOf = (value: unknown): Row => {
	const { name, cwd } = Object(value);
	return { name: String(name ?? ""), cwd: String(cwd ?? "") };
};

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
	const rows = sessions.map(rowOf);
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
			why: `${leads.length} open sessions of this project have "tech lead" in their name`,
			isOdd: true,
		};
	const same = rows.filter(({ name }) => name === lead.name).length;
	return same === 1
		? { name: plain(lead.name) }
		: {
				why: `${same} open sessions are named ${plain(lead.name)}`,
				isOdd: true,
			};
};
