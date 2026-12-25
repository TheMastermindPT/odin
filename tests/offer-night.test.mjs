// tests/offer-night.test.mjs: hooks/offer-night.mjs, which lets Claude offer the night with
// the developer's own message after the hour of `night.offer_from`. The clock and the
// person's folder are given, so no test depends on the hour it runs at or on this
// computer's own folder; one test asks the real hook process.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nightOffer } from "../hooks/offer-night.mjs";
import { stateText } from "../skills/_shared/night.mjs";
import { clockOf } from "../skills/_shared/night-times.mjs";
import { runCli } from "../src/cli.ts";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { commonDirOf, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);
const HOOK = fileURLToPath(
	new URL("../hooks/offer-night.mjs", import.meta.url),
);
const { temp, clean } = temps("odin-offer-night-");
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	clean();
});

const configure = (repo, night) => {
	mkdirSync(join(repo, ".odin"), { recursive: true });
	writeFileSync(
		join(repo, ".odin", "config.json"),
		JSON.stringify({ version: 1, night }),
	);
};

/** A repository with `offer_from`, and a person's folder; `introduced` people have seen
    the introduction. */
const world = ({ from = "23:00", introduced = true } = {}) => {
	const dir = temp();
	const repo = initRepo(`${dir}/repo`);
	configure(repo, { offer_from: from });
	const person = `${dir}/person`;
	if (introduced) {
		mkdirSync(person);
		writeFileSync(join(person, "night-introduced-2"), "");
	}
	return { repo, person, env: { ODIN_QUEUE_DIR: person } };
};

const at = (day, hours, minutes = 0) => new Date(2026, 11, day, hours, minutes);

const offer = (w, now, { cwd = w.repo, prompt = "go on", env = {} } = {}) =>
	nightOffer({ cwd, prompt }, { now, env: { ...w.env, ...env } });

const offerFile = (repo) =>
	join(commonDirOf(repo), "odin", "night", "offer.json");

const later = (w, now) => {
	vi.useFakeTimers({ now, toFake: ["Date"] });
	return runCli(["night", "later"], { cwd: w.repo });
};

describe("the offer of the night", () => {
	it(
		"comes once with the first message after the hour, as one line that says how to ask",
		() => {
			const w = world();
			expect(offer(w, at(23, 22, 59))).toBe("");
			const text = offer(w, at(23, 23, 5));
			expect(text).toMatch(/^\[odin\] /);
			expect(text).not.toContain("\n");
			for (const part of [
				"AskUserQuestion",
				"never as plain text",
				"in the developer's language",
				'"Yes, until 08:00" (run odin night on)',
				'"Later" (run odin night later)',
				'"Not today" (do nothing)',
				"approved slices",
				"open questions",
				"Ask only if you are sure that the developer typed this message just now",
				"In any doubt ask nothing and run odin night later.",
				"ask first, before you start on the message",
				"This repository is set to offer the night at this hour.",
				'If the message itself asks for a push, a pull request or another send, say in the question that "Yes" leaves it for the morning.',
			])
				expect(text).toContain(part);
			expect(text).not.toContain("end of this turn");
			expect(text).not.toContain("Tell me more");
			expect(offer(w, at(23, 23, 6))).toBe("");
			expect(offer(w, at(24, 7, 59))).toBe("");
			expect(offer(w, at(24, 23, 0))).not.toBe("");
		},
		TIMEOUT,
	);

	it.each([
		// [offer_from, no offer yet, the first offer, no offer any more]
		["23:00", at(23, 22), at(24, 1), at(24, 8)],
		["00:00", at(23, 23, 59), at(24, 0, 0), at(24, 8)],
		["01:30", at(24, 1, 29), at(24, 1, 30), at(24, 12)],
	])(
		"with %s it is offered until the morning, past midnight too",
		(from, before, first, after) => {
			expect(offer(world({ from }), before)).toBe("");
			expect(offer(world({ from }), after)).toBe("");
			expect(offer(world({ from }), first)).toContain("until 08:00");
		},
		TIMEOUT,
	);

	it(
		"says the real end when 12 hours cut the night",
		() => {
			expect(offer(world({ from: "18:00" }), at(23, 18))).toContain(
				'"Yes, until 06:00"',
			);
		},
		TIMEOUT,
	);

	it(
		"after Later it comes again with the first message an hour later",
		() => {
			const w = world();
			offer(w, at(23, 23));
			expect(later(w, at(23, 23, 10)).exitCode).toBe(0);
			expect(offer(w, at(24, 0, 9))).toBe("");
			expect(offer(w, at(24, 0, 10))).not.toBe("");
			expect(offer(w, at(24, 1, 30))).toBe("");
		},
		TIMEOUT,
	);

	it(
		"a Later whose hour outlives the evening says so",
		() => {
			const w = world();
			offer(w, at(24, 7, 20));
			const { text, exitCode } = later(w, at(24, 7, 30));
			expect(exitCode).toBe(0);
			expect(text).toMatch(/ends at 08:00, before/);
			expect(text).toContain("the next evening");
			expect(later(w, at(24, 6, 30)).text).toContain("after 07:30");
		},
		TIMEOUT,
	);

	it(
		"Later without an offer is an error, and writes nothing",
		() => {
			const w = world();
			expect(later(w, at(23, 23)).exitCode).toBe(2);
			expect(existsSync(offerFile(w.repo))).toBe(false);
		},
		TIMEOUT,
	);

	it(
		"is made once for all worktrees of the repository",
		() => {
			const w = world();
			const wt = `${dirname(w.repo)}/wt`;
			git(w.repo, "worktree", "add", "-q", "-b", "feat/wt", wt);
			expect(offer(w, at(23, 23), { cwd: wt })).not.toBe("");
			expect(offer(w, at(23, 23, 1))).toBe("");
		},
		TIMEOUT,
	);

	it(
		"does not come while the night is on or planned, or its state cannot be read",
		() => {
			for (const state of [
				stateText(at(23, 22), at(24, 6)),
				stateText(at(24, 0), at(24, 8)),
				"{",
			]) {
				const w = world();
				mkdirSync(dirname(offerFile(w.repo)), { recursive: true });
				writeFileSync(join(dirname(offerFile(w.repo)), "state.json"), state);
				expect.soft(offer(w, at(23, 23)), state).toBe("");
				expect(existsSync(offerFile(w.repo))).toBe(false);
			}
		},
		TIMEOUT,
	);

	it(
		"does not come in a submodule while the night around it is on or planned",
		() => {
			for (const [from, until] of [
				[at(23, 22), at(24, 6)],
				[at(24, 0), at(24, 8)],
			]) {
				const w = world();
				const outer = initRepo(`${dirname(w.repo)}/outer`);
				git(
					outer,
					...["-c", "protocol.file.allow=always", "submodule", "add", "-q"],
					...[w.repo, "sub"],
				);
				const sub = `${outer}/sub`;
				configure(sub, { offer_from: "23:00" });
				const state = join(dirname(offerFile(outer)), "state.json");
				mkdirSync(dirname(state), { recursive: true });
				writeFileSync(state, stateText(from, until));
				expect(offer(w, at(23, 23), { cwd: sub })).toBe("");
				expect(existsSync(offerFile(sub))).toBe(false);
				writeFileSync(state, stateText(at(20, 22), at(21, 6)));
				expect(offer(w, at(23, 23), { cwd: sub })).not.toBe("");
			}
		},
		TIMEOUT,
	);

	it(
		"offers nothing where the setting, the config or the offer's file cannot be used",
		() => {
			const now = at(23, 23);
			const none = world();
			configure(none.repo, {});
			expect(offer(none, now)).toBe("");
			const bad = world();
			writeFileSync(join(bad.repo, ".odin", "config.json"), "{");
			expect(offer(bad, now)).toBe("");
			const named = runCli(["night"], { cwd: bad.repo });
			expect(named.exitCode).toBe(1);
			expect(named.text).toMatch(/^The night is off\.\n/);
			expect(named.text).toContain(
				"The night is not offered: .odin/config.json",
			);
			const damaged = world();
			mkdirSync(dirname(offerFile(damaged.repo)), { recursive: true });
			writeFileSync(offerFile(damaged.repo), "{");
			expect(offer(damaged, now)).toBe("");
			const { text, exitCode } = runCli(["night"], { cwd: damaged.repo });
			expect(exitCode).toBe(1);
			expect(text).toMatch(/offer\.json/);
			const blocked = world();
			mkdirSync(offerFile(blocked.repo), { recursive: true });
			expect(offer(blocked, now)).toBe("");
			expect(offer(none, now, { cwd: temp() })).toBe("");
			expect(nightOffer(undefined, { now, env: {} })).toBe("");
		},
		TIMEOUT,
	);

	it(
		"answers only the developer's own message, and never a session of odin run",
		() => {
			const w = world();
			const now = at(23, 23);
			for (const prompt of [
				"<task-notification>\n<task-id>x</task-id>",
				"\n<task-notification>",
				"[SYSTEM NOTIFICATION - NOT USER INPUT]",
				"<agent-message from='x'>done",
				"<cross-session-message from='x'>done",
				"<system-reminder>x",
				"Another Claude session sent a message:\nx",
				"The coordinator sent a message while you were working:\nx",
				"[Cross-session idle notice] x",
				"[Request interrupted by user]",
				"[Usage limit reached] x",
				"Stop hook feedback:\nx",
				"This session is being continued from a previous conversation",
				"/loop 5m check the build",
				"/schedule list",
				"<<autonomous-loop>>",
				null,
			])
				expect.soft(offer(w, now, { prompt }), prompt).toBe("");
			expect(offer(w, now, { env: { ODIN_RUN: "1" } })).toBe("");
			// Nothing of these took the offer from the developer's own message.
			for (const prompt of [
				"/odin:implement s1",
				"[Image #1] make it blue",
				"<pasted_content id='1'>",
				"The coordinator module has a bug",
			])
				expect.soft(offer(world(), now, { prompt }), prompt).not.toBe("");
			expect(offer(w, now)).not.toBe("");
		},
		TIMEOUT,
	);

	it(
		"until this person was told, it carries the introduction and a fourth answer",
		() => {
			const w = world({ introduced: false });
			offer(w, at(22, 23));
			// Never shown, or put off in doubt: it still counts as not told.
			later(w, at(22, 23));
			expect(offer(w, at(23, 0))).toContain("Tell me more");
			const text = offer(w, at(23, 23));
			for (const part of [
				'"Tell me more"',
				"inside the question itself",
				"Goes on alone: code, tests, reviews",
				"Waits for the morning: pushes",
				"Never: accepts a slice",
				"it is no lock",
				"odin night off ends it at once",
				"Claude Code's own permission prompts can still stop a window",
				"whatever the answer, run odin night told first",
			])
				expect(text).toContain(part);
			vi.stubEnv("ODIN_QUEUE_DIR", w.person);
			expect(runCli(["night", "told"], { cwd: w.repo }).exitCode).toBe(0);
			expect(runCli(["night", "on"], { cwd: w.repo }).text).not.toContain(
				"Goes on alone",
			);
			// Once for the person, not for each repository.
			const other = world({ introduced: false });
			expect(offer({ ...other, env: w.env }, at(23, 23))).not.toContain(
				"Tell me more",
			);
		},
		TIMEOUT,
	);

	it(
		"told says Noted only when the note is kept, else why it is not",
		() => {
			const w = world({ introduced: false });
			const told = () => runCli(["night", "told"], { cwd: w.repo });
			vi.stubEnv("ODIN_QUEUE_DIR", w.person);
			for (let i = 0; i < 2; i++)
				expect(told()).toMatchObject({
					exitCode: 0,
					text: expect.stringMatching(/^Noted: /),
				});
			const blocked = `${dirname(w.repo)}/blocked`;
			writeFileSync(blocked, "in the way");
			vi.stubEnv("ODIN_QUEUE_DIR", blocked);
			const { text, exitCode } = told();
			expect(exitCode).toBe(1);
			expect(text).toMatch(/^Not noted: .*\(E[A-Z]+\)/);
			expect(text).toContain("comes again");
		},
		TIMEOUT,
	);

	it(
		"the hook process prints the line for UserPromptSubmit, or nothing",
		() => {
			const w = world({ from: clockOf(new Date()) });
			const run = (input) => {
				const { ODIN_RUN: _, ...own } = process.env;
				return spawnSync(process.execPath, [HOOK], {
					input,
					encoding: "utf-8",
					env: { ...own, ...w.env },
				});
			};
			const event = JSON.stringify({
				hook_event_name: "UserPromptSubmit",
				cwd: w.repo,
				prompt: "hello",
			});
			const { status, stdout } = run(event);
			expect(status).toBe(0);
			expect(JSON.parse(stdout).hookSpecificOutput).toEqual({
				hookEventName: "UserPromptSubmit",
				additionalContext: expect.stringMatching(/^\[odin\] /),
			});
			for (const input of [event, "{oops"])
				expect(run(input)).toMatchObject({ status: 0, stdout: "", stderr: "" });
			expect(readFileSync(offerFile(w.repo), "utf-8")).not.toContain("hello");
		},
		TIMEOUT,
	);
});
