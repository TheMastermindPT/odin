// run-overlap-stop.ts: the stops of `odin run` that the pair check before a feature's first
// step gives (run-overlap.ts): `depends`, where nothing may start, and `overlap`, the
// question with its id as the header. Neither names a command to go on: a person decides.
// Exit 1, like every stop for a person.
//
// Importable: overlapStop.

import type { CommandResult } from "./contract.ts";
import { type Gate, START_ANYWAY } from "./run-overlap.ts";
import { worktreeFlag } from "./run-target.ts";

type Stop = Exclude<Gate, { readonly kind: "go" }>;

/** Where the stop is: the feature's name, its worktree, and how its lines are named. */
type At = {
	readonly name: string;
	readonly own: string;
	readonly named: (text: string) => string;
};

const result = (
	stopped: Stop["kind"] | "overlap",
	{
		summary,
		next,
		id,
		asked,
		text,
	}: {
		readonly summary: string;
		readonly next: string;
		readonly id: string | null;
		readonly asked: string | null;
		readonly text: string;
	},
): CommandResult => ({
	status: "ok",
	exitCode: 1,
	summary,
	data: { stopped, state: stopped, next, id, asked, steps: [] },
	text,
	next,
});

const dependsStop = (reason: string, at: At): CommandResult => {
	const summary = `${reason}; nothing was started`;
	const next = `none (start ${at.name} when the feature it needs is done, or change the map)`;
	return result("depends", {
		summary,
		next,
		id: null,
		asked: null,
		text: at.named(`STOP: ${summary}\n`),
	});
};

const askStop = (
	{ id, question, lines }: Extract<Stop, { readonly kind: "ask" }>,
	at: At,
): CommandResult => {
	const again = `odin run ${worktreeFlag(at.own)}`;
	const asked = JSON.stringify({
		questions: [
			{
				question: `${at.name}: ${question}`,
				header: id,
				multiSelect: false,
				options: [
					{
						label: "One after the other",
						description: "Start it when the other feature is done",
					},
					{
						label: START_ANYWAY,
						description: "Both run now; the second to finish combines them",
					},
				],
			},
		],
	});
	const summary = `${at.name} changes the same files as a feature at work; nothing was started`;
	const next = `none (ask the question ${id}; when the developer picks "${START_ANYWAY}", ${again} starts it)`;
	return result("overlap", {
		summary,
		next,
		id,
		asked,
		text: at.named(`STOP: ${summary}\n${lines.join("\n")}\n`),
	});
};

/** The stop for `gate`. */
export const overlapStop = (gate: Stop, at: At): CommandResult =>
	gate.kind === "depends" ? dependsStop(gate.reason, at) : askStop(gate, at);
