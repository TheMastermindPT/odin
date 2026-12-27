// tests/night-unused.test.mjs: somebody who never turns the night on (`odin night`) and
// sets no `night.offer_from` notices nothing of it. The hooks that know the night print
// what they print without it, byte for byte, and write no file of it; the two that run after
// or before most calls load none of its code unless there is a question. `odin status` has
// no line about it. The same holds once a night is over. Each test has its own repository,
// home and person's folder, and runs the real hook processes.

import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { stateText } from "../skills/_shared/night.mjs";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { decideHere } from "./helpers/outward-hook.mjs";
import { commonDirOf, status, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const HOUR = 60 * 60 * 1000;
const { temp, clean } = temps("odin-night-unused-");
afterEach(clean);

const nightDir = (repo) => join(commonDirOf(repo), "odin", "night");

/** A repository on `main`, which nobody approved, with an `.odin/` folder; `setup` adds
    what a kind of person has. */
const world = (setup) => {
	const dir = temp();
	for (const name of ["home", "loaded"]) mkdirSync(`${dir}/${name}`);
	const repo = initRepo(`${dir}/repo`, { odin: true });
	setup(repo);
	return { dir, repo };
};

/** Those who do not use the night: with no config, with one that does not name it, and
    with a night that is over. */
const PEOPLE = [
	["never heard of it", () => {}],
	[
		"has a config without it",
		(repo) =>
			writeFileSync(join(repo, ".odin", "config.json"), '{"version":1}'),
	],
	[
		"had a night that is over",
		(repo) => {
			mkdirSync(nightDir(repo), { recursive: true });
			const at = (hours) => new Date(Date.now() + hours * HOUR);
			writeFileSync(
				join(nightDir(repo), "state.json"),
				stateText(at(-9), at(-1)),
			);
		},
	],
];

/** Every file under `dir` with its size and time, the coverage files aside. */
const treeOf = (dir) =>
	readdirSync(dir, { recursive: true })
		.map((name) => name.replaceAll("\\", "/"))
		.filter((name) => !name.startsWith("loaded"))
		.map((name) => {
			const { size, mtimeMs } = statSync(join(dir, name));
			return `${name} ${size} ${mtimeMs}`;
		})
		.sort();

/** Runs the hook `name` on `event` in `w`: what it printed, and the odin files of the
    night that it loaded, as V8 counts them. */
const run = (w, name, event) => {
	const { ODIN_RUN: _, ...own } = process.env;
	const loaded = join(w.dir, "loaded", String(Math.random()).slice(2));
	const { status, stdout, stderr } = spawnSync(
		process.execPath,
		[fileURLToPath(new URL(`../hooks/${name}.mjs`, import.meta.url))],
		{
			input: JSON.stringify({ cwd: w.repo, ...event }),
			encoding: "utf-8",
			env: {
				...own,
				HOME: `${w.dir}/home`,
				USERPROFILE: `${w.dir}/home`,
				ODIN_QUEUE_DIR: `${w.dir}/person`,
				NODE_V8_COVERAGE: loaded,
			},
		},
	);
	const urls = readdirSync(loaded).flatMap((file) =>
		JSON.parse(readFileSync(join(loaded, file), "utf-8")).result.map(
			({ url }) => url,
		),
	);
	// The counting works: the hook itself is always there.
	expect(urls.some((url) => url.endsWith(`/hooks/${name}.mjs`))).toBe(true);
	const night = urls.filter(
		(url) =>
			/\/_?night-[\w-]+\.mjs$|\/night\.mjs$/.test(url) &&
			!url.endsWith(`/hooks/${name}.mjs`),
	);
	return { status, stdout, stderr, night };
};

const NOTHING = { status: 0, stdout: "", stderr: "" };

const bash = (command) => ({
	hook_event_name: "PreToolUse",
	tool_name: "Bash",
	tool_input: { command },
});

const PANEL = {
	hook_event_name: "PreToolUse",
	tool_name: "AskUserQuestion",
	tool_use_id: "ask-1",
	session_id: "s1",
	tool_input: { questions: [{ question: "Q?", header: "H", options: [] }] },
};

describe.each(PEOPLE)("somebody who %s", (_who, setup) => {
	it(
		"gets the same answers of the approval hook, which writes nothing",
		() => {
			const w = world(setup);
			const before = treeOf(w.dir);
			for (const command of [
				"git status",
				"pnpm test && echo ok",
				"git push origin main",
				// With a clean text: the note on any other is no part of the decision.
				"git push; gh pr create -t t -b fine",
				"git commit -m x",
				"git branch -D other && git push",
				"gh pr checkout 5",
				"git $CMD",
				"echo x > .git/hooks/pre-push",
			]) {
				const { status, stdout, stderr, night } = run(
					w,
					"approve-outward-actions",
					bash(command),
				);
				// The decision function knows nothing of the night.
				const day = decideHere(
					JSON.stringify({ cwd: w.repo, ...bash(command) }),
				);
				expect.soft({ status, stdout }, command).toEqual(day);
				expect.soft(stderr, command).toBe("");
				if (day.stdout === "") expect.soft(night, command).toEqual([]);
			}
			expect(treeOf(w.dir)).toEqual(before);
		},
		TIMEOUT,
	);

	it(
		"is asked as always, and gets no line with a message",
		() => {
			const w = world(setup);
			const before = treeOf(w.dir);
			expect(run(w, "night-question", PANEL)).toMatchObject(NOTHING);
			const message = { hook_event_name: "UserPromptSubmit", prompt: "hello" };
			expect(run(w, "offer-night", message)).toMatchObject(NOTHING);
			expect(treeOf(w.dir)).toEqual(before);
		},
		TIMEOUT,
	);

	it(
		"has the same records, and no line in odin status",
		() => {
			const w = world(setup);
			const { lines } = status(w.repo).envelope.data;
			expect(lines.filter((line) => line.startsWith("night: "))).toEqual([]);
			expect(run(w, "record-cycle-event", PANEL)).toMatchObject(NOTHING);
			const asks = join(commonDirOf(w.repo), "odin", "asks");
			expect(readdirSync(asks)).toEqual(["ask-1.json"]);
			git(w.repo, "status");
			const edit = {
				hook_event_name: "PostToolUse",
				tool_name: "Edit",
				tool_input: { file_path: `${w.repo}/f.txt` },
			};
			expect(run(w, "record-cycle-event", edit)).toEqual({
				...NOTHING,
				night: [],
			});
		},
		TIMEOUT,
	);
});
