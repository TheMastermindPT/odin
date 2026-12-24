// offer-night.mjs: UserPromptSubmit hook that lets Claude offer the night (`odin night`).
// With the developer's first message after the hour of `night.offer_from`
// (.odin/config.json), it adds one line that tells Claude to ask, at the end of that turn,
// whether to turn the night on now. Only with a message, never by a timer: a question with
// nobody there would stop the window, which is what the night is for.
//
// One offer each evening for a repository, and one more an hour after "Later"
// (night-offer.mjs); none while the night is on or planned. The first one this person sees
// carries the introduction (night-intro.mjs).
//
// UserPromptSubmit also fires for a background agent's report, a scheduled task or another
// session's message, and no field tells them from a typed prompt. The known shapes of a
// notice are left out here; for the rest the line tells Claude not to ask.
//
// It runs before every prompt, so it starts no git, and it never disturbs one: whatever
// cannot be read or written offers nothing. Always exits 0.
//
// Importable: nightOffer.

import { readFileSync } from "node:fs";
import { isMain } from "../skills/_shared/is-main.mjs";
import { repoRootOf } from "../skills/_shared/main-checkout.mjs";
import { nightHome, readNight } from "../skills/_shared/night.mjs";
import { introduceOnce } from "../skills/_shared/night-intro.mjs";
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

// `<task-notification>`, `<agent-message ...>`, `[SYSTEM NOTIFICATION ...]`.
const NOTICE = /^\s*(?:<[a-z]|\[SYSTEM )/i;

const endFrom = (now) => {
	const end = nextAt(MORNING, now);
	const latest = latestEnd(now);
	return clockOf(end <= latest ? end : latest);
};

const firstTime = (intro) =>
	`This person has not met the night before: put this introduction inside the question itself, in their language: ${intro.join(" | ")} Add a fourth option, "Tell me more" (explain it from odin night --help, then ask again).`;

const offerText = (now, intro) =>
	[
		"[odin] The developer wants to be offered the night at this hour.",
		"If this message is not the developer's own (a notice, a scheduled task, another session), do not ask: run odin night later.",
		"Else do what it asks first; then, at the end of this turn, ask once with AskUserQuestion, never as plain text, in the developer's language, whether to turn the night on now.",
		"Say in the question which approved slices can go on and which open questions stop work (odin status --all).",
		`Options: "Yes, until ${endFrom(now)}" (run odin night on), "Later" (run odin night later), "Not today" (do nothing).`,
		...(intro.length === 0 ? [] : [firstTime(intro)]),
	].join(" ");

/** The line for Claude, or "" for none. */
const offerAt = (cwd, { now, env }) => {
	const root = repoRootOf(realPath(cwd));
	const from = root === null ? null : loadOdinConfig(root).night.offer_from;
	if (from === null) return "";
	const { common } = nightHome(root);
	const night = readNight(common, now.getTime());
	if (night.until !== null || night.problem !== null) return "";
	if (!takeOffer(common, from, now)) return "";
	return offerText(now, introduceOnce(env, cwd));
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
