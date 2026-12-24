// offer-night.mjs: UserPromptSubmit hook that lets Claude offer the night (`odin night`).
// With the developer's first message after the hour of `night.offer_from`
// (.odin/config.json), it adds one line that tells Claude to ask, before it starts on that
// message, whether to turn the night on now: the developer is there now, and may be gone
// when the turn ends. A question with nobody there would stop the window, which is what the
// night is for.
//
// One offer each evening for a repository, and one more an hour after "Later"
// (night-offer.mjs); none while the night is on or planned, here or in the repository around
// a submodule. Until this person was told what the night is, the offer carries the
// introduction (night-intro.mjs).
//
// UserPromptSubmit also fires for a background agent's report, a scheduled prompt or another
// session's message, and no field tells them from a typed one. The shapes that Claude Code
// gives such a message (NOTICE) get no offer; a scheduled prompt may look like any other,
// so the line tells Claude to ask nothing unless it is sure.
//
// It runs before every prompt, so it starts no git, and it never disturbs one: whatever
// cannot be read or written offers nothing. Always exits 0.
//
// Importable: nightOffer.

import { readFileSync } from "node:fs";
import { isMain } from "../skills/_shared/is-main.mjs";
import { repoRootOf } from "../skills/_shared/main-checkout.mjs";
import { nightAround, nightHome } from "../skills/_shared/night.mjs";
import { INTRO, isIntroduced } from "../skills/_shared/night-intro.mjs";
import { takeOffer } from "../skills/_shared/night-offer.mjs";
import {
	clockOf,
	latestEnd,
	MORNING,
	nextAt,
} from "../skills/_shared/night-times.mjs";
import { loadOdinConfig } from "../skills/_shared/odin-config.mjs";
import { realPath } from "../skills/_shared/real-path.mjs";
import { eventCwd } from "./_guidance-seen.mjs";
import { tellClaude } from "./_shared.mjs";

// How a message that nobody typed begins, as Claude Code writes them, and `/loop` and
// `/schedule`, whose prompts come back by themselves. A pasted text has a tag too, and is
// typed.
const NOTICE = new RegExp(
	`^\\s*(?:${[
		"<(?!pasted_content\\b)[a-z<]",
		"\\[(?:SYSTEM |Cross-session |Request interrupted|Usage limit |Earlier usage-limit |Your previous )",
		"Another Claude session sent",
		"The coordinator sent",
		"This session is being continued",
		"Base directory for this skill",
		"\\w+ hook feedback",
		"/(?:loop|schedule)\\b",
	].join("|")})`,
	"i",
);

const endFrom = (now) => {
	const end = nextAt(MORNING, now);
	const latest = latestEnd(now);
	return clockOf(end <= latest ? end : latest);
};

const FIRST_TIME = `This person has not been told what the night is: put this introduction inside the question itself, in their language: ${INTRO.join(" | ")} Add a fourth option, "Tell me more" (explain it from odin night --help, then ask again). Once the question was answered, whatever the answer, run odin night told first.`;

const offerText = (now, isTold) =>
	[
		"[odin] This repository is set to offer the night at this hour.",
		"Ask only if you are sure that the developer typed this message just now: a notice, a message of another session or agent, a hook's text and a scheduled or repeated prompt are not typed.",
		"In any doubt ask nothing and run odin night later.",
		"If you are sure, ask first, before you start on the message: once, with AskUserQuestion, never as plain text, in the developer's language, whether to turn the night on now.",
		"Say in the question which approved slices can go on and which open questions stop work (odin status --all).",
		'If the message itself asks for a push, a pull request or another send, say in the question that "Yes" leaves it for the morning.',
		`Options: "Yes, until ${endFrom(now)}" (run odin night on), "Later" (run odin night later), "Not today" (do nothing).`,
		...(isTold ? [] : [FIRST_TIME]),
		"Then do what the message asks.",
	].join(" ");

/** The line for Claude, or "" for none. */
const offerAt = (cwd, { now, env }) => {
	const root = repoRootOf(realPath(cwd));
	const from = root === null ? null : loadOdinConfig(root).night.offer_from;
	if (from === null) return "";
	const { common } = nightHome(root);
	const night = nightAround(common, now.getTime());
	if (night.until !== null || night.problem !== null) return "";
	if (!takeOffer(common, from, now)) return "";
	return offerText(now, isIntroduced(env, cwd));
};

/** The line that the hook event adds for Claude at `now`, or "" for none. Never throws. */
export const nightOffer = (event, { now, env }) => {
	const { prompt } = event ?? {};
	if (typeof prompt !== "string" || NOTICE.test(prompt)) return "";
	if (env.ODIN_RUN === "1") return "";
	try {
		return offerAt(eventCwd(event), { now, env });
	} catch {
		return "";
	}
};

const readEvent = () => {
	try {
		return JSON.parse(readFileSync(0, "utf-8"));
	} catch {
		return undefined;
	}
};

if (isMain(import.meta.url))
	tellClaude(
		"UserPromptSubmit",
		nightOffer(readEvent(), { now: new Date(), env: process.env }),
	);
