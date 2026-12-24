// night-question.mjs: PreToolUse hook for AskUserQuestion. While `odin night` is on, nobody
// can answer the panel, and it would stop the window until the morning: the hook denies
// it, puts the question with its options on the night's list, and tells the agent to go on
// with work that does not depend on it. It never answers for the developer.
//
// With the night off, or a state file that cannot be used, the question is asked as
// always; `odin night` names such a file. A session of `odin run` has no such panel
// (src/run-host.ts), so nothing is done there. Always exits 0.

import { readFileSync } from "node:fs";
import { isMain } from "../skills/_shared/is-main.mjs";
import { clockOf } from "../skills/_shared/night-times.mjs";
import { eventCwd } from "./_guidance-seen.mjs";
import { questionLine } from "./_night-line.mjs";
import {
	deny,
	listed,
	nightAround,
	nightAt,
	POLICY,
} from "./_night-lookup.mjs";

const deniedText = (event, night) =>
	[
		`The night is on until ${clockOf(night.until)}, so the developer cannot answer now.`,
		POLICY,
		listed(night, "The question waits on the developer's list", () =>
			questionLine(event),
		),
		"Do not decide it yourself, and do not ask it another way.",
		"An approval, an acceptance or a waiver is only ever the developer's.",
		"Go on with work that does not depend on it, or end the turn.",
	].join(" ");

/** The hook's answer to `event`, or null for none. */
const answerTo = (event) => {
	if (event?.tool_name !== "AskUserQuestion") return null;
	if (!Array.isArray(event.tool_input?.questions)) return null;
	const cwd = eventCwd(event);
	const night = nightAround(nightAt(cwd), cwd);
	return night.on ? deny(deniedText(event, night)) : null;
};

const readEvent = () => {
	try {
		return JSON.parse(readFileSync(0, "utf-8"));
	} catch {
		return null;
	}
};

const main = () => {
	const answer = process.env.ODIN_RUN === "1" ? null : answerTo(readEvent());
	if (answer === null) return;
	process.stdout.write(
		JSON.stringify({
			hookSpecificOutput: { hookEventName: "PreToolUse", ...answer },
		}),
	);
};

if (isMain(import.meta.url)) main();
