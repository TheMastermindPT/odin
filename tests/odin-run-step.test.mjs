// tests/odin-run-step.test.mjs: what `odin run` may start for an answer of `odin next`
// (src/run-step.ts planOf), R10: over every state `odin next` can give, only `odin
// preflight`, `odin reprove-red` or one of the five skills, and never an approval, an
// acceptance, a push, a merge or a pull request. Anything it does not know is refused.

import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { planOf, STATES } from "../src/run-step.ts";

const SRC = new URL("../src/", import.meta.url);

const DATA = {
	scope: "feature",
	feature: "alpha",
	slice: "s1",
	contract: "parse-v1",
	slice_file: "s1.md",
	lane: "normal",
	lane_from: [],
	stage: "implement",
	state: "build-owed",
	who: "agent",
	reason: "r",
	gate: null,
	decision_notes: [],
};

/** An answer of `odin next`, `fields` over its data. */
const answer = (fields, next) => {
	const data = { ...DATA, ...fields };
	const envelope = {
		contract: 1,
		command: "next",
		status: "ok",
		summary: "s",
		data,
		diagnostics: [],
		next,
	};
	return { envelope, exitCode: data.who === "human" ? 1 : 0 };
};
const plan = (fields, next) => planOf(answer(fields, next));

const GOOD = {
	command: ["odin preflight", "odin reprove-red --commit abc -- x"],
	agent: [
		"/odin:implement a.md",
		"/odin:design a",
		"/odin:research a.md",
		"/odin:deep-review",
		"/odin:validate a.md",
	],
};

const NEVER = [
	["command", "odin approve record a.md"],
	["command", "odin accept a.md"],
	["command", "odin evidence --post"],
	["command", "odin run"],
	["command", "odin"],
	["command", "git push"],
	["command", "git merge x"],
	["command", "gh pr create"],
	["command", "/odin:implement a.md"],
	["agent", "/odin:pr a.md"],
	["agent", "/odin:commit"],
	["agent", "/odin:implementer a.md"],
	["agent", "do /odin:implement a.md"],
	["agent", "/odin:implement a.md\n/odin:pr"],
	["agent", "odin preflight"],
	["agent", ""],
];

describe("R10 every state odin next can give", () => {
	it("is in the list, and the list has no other", () => {
		const given = new Set(["approve", "re-approve", "draft", "slice-owed"]);
		for (const name of readdirSync(SRC).filter((n) => /^next.*\.ts$/.test(n)))
			for (const [, state] of readFileSync(
				new URL(name, SRC),
				"utf-8",
			).matchAll(/state: "([a-z-]+)",\s*stage:/g))
				given.add(state);
		expect(Object.keys(STATES).sort()).toEqual([...given].sort());
	});

	it.each(Object.entries(STATES))(
		"%s starts only an allowed step, and only for who it is for",
		(state, starts) => {
			for (const who of ["command", "agent"]) {
				for (const next of GOOD[who]) {
					const given = () => plan({ state, who }, next);
					if (starts.includes(who)) expect(given().kind).toBe(who);
					else expect(given).toThrow(/odin next says/);
				}
			}
			for (const [who, next] of NEVER)
				expect(() => plan({ state, who }, next), `${who} ${next}`).toThrow();
			const stop = plan(
				{ state, who: "human" },
				"none (the developer decides)",
			);
			// The reason of an open question holds the way out when its window is gone.
			const why = state === "question-open" ? ": r" : "";
			expect(stop).toMatchObject({
				kind: "person",
				decision: `the developer decides${why}`,
			});
		},
	);

	it.each([
		["/odin:design /r/a b/intent.md s3", "alpha s3"],
		["/odin:design '/r/a b/intent.md' s3", "alpha s3"],
		["/odin:design /r/alpha", "alpha"],
	])("%s is labelled %s", (next, label) => {
		const fields = {
			state: "slice-owed",
			who: "agent",
			feature: "alpha",
			slice: null,
		};
		expect(plan(fields, next).label).toBe(label);
	});

	it("a command is its arguments as a list: quotes are read, nothing is expanded", () => {
		const next =
			"odin reprove-red --test 'a b; rm -rf $HOME && x' --commit abc";
		expect(plan({ state: "red-owed", who: "command" }, next)).toMatchObject({
			name: "reprove-red",
			args: ["--test", "a b; rm -rf $HOME && x", "--commit", "abc"],
		});
	});
});

describe("what it does not know is refused, never started", () => {
	it.each([
		["an unknown state", { state: "nap-owed" }],
		["an unknown who", { who: "robot" }],
		["an unknown field", { extra: 1 }],
		["a missing field", { reason: undefined }],
		["an unknown stage", { stage: "deploy" }],
	])("%s", (_, fields) => {
		expect(() => plan(fields, "/odin:implement a.md")).toThrow(
			/does not know this answer of odin next/,
		);
	});

	it("an exit code that does not fit who", () => {
		const { envelope } = answer({}, "/odin:implement a.md");
		expect(() => planOf({ envelope, exitCode: 1 })).toThrow(/exit 1/);
		const human = answer({ who: "human" }, "none (x)");
		expect(() => planOf({ ...human, exitCode: 0 })).toThrow(/exit 0/);
	});

	it("a person's step whose next is a command or a skill", () => {
		expect(() => plan({ who: "human" }, "odin preflight")).toThrow();
		expect(() => plan({ who: "human" }, undefined)).toThrow();
	});
});
