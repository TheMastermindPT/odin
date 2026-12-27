// run-commits.ts: which commits a session of `odin run` made, as git itself told it: the
// first line that `git commit` prints is `[<branch> <short id>] <subject>`, and it comes back
// as the result of the session's command. The run log keeps the ids (run-log.ts). One that
// was made with --quiet, or whose output was cut, is in no such line: it then counts as one
// that nobody can tell from the developer's own (night-commits.ts commitsByHand).
//
// Importable: commitsTold.

import type { Event } from "./run-host.ts";

const MADE = /^\[[^\]\n]*?\b([0-9a-f]{7,40})\] /gm;

const textOf = (value: unknown): readonly string[] => {
	if (typeof value === "string") return [value];
	if (!Array.isArray(value)) return [];
	return value.flatMap((part) => textOf(Object(part).text));
};

/** The short ids of the commits that the result of a command in `event` tells of, of the
    session itself or of one of its agents. */
export const commitsTold = ({ type, message }: Event): readonly string[] => {
	const { content } = Object(message);
	if (type !== "user" || !Array.isArray(content)) return [];
	return content
		.map((part) => Object(part))
		.filter((part) => part.type === "tool_result")
		.flatMap((part) => textOf(part.content))
		.flatMap((text) => [...text.matchAll(MADE)].map(([, id = ""]) => id));
};
