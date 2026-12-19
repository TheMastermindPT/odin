// tests/odin-next-python.test.mjs: a red a Python slice owes is the `odin reprove-red` call
// of preflight's plan, in `odin next`, in `odin accept --check` and in what `odin run`
// starts itself. A Python test is named by its function (`test_b17_...`), never by a
// `B17: ` title, and B1's test is never taken for B17's. The venv's python is an empty
// file: enough for the plan to name it, and nothing here needs a test to run.

import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { shellWords } from "../skills/_shared/shell-word.mjs";
import { runFeature } from "../src/run.ts";
import { planOf } from "../src/run-step.ts";
import { fakeClaude } from "./helpers/fake-claude.mjs";
import {
	commit,
	next,
	odin,
	preflightAt,
	redAt,
	S1,
	world,
} from "./helpers/next-fixtures.mjs";
import { put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-next-python-");
afterEach(clean);

const TESTS = {
	B1: "tests/test_x.py::test_b1_adds",
	B17: "tests/test_x.py::test_b17_rejects",
};

/** s1 with B1 and B17, their pytest tests built and preflight passed, and the red of
    `proven` on record. */
const pythonSlice = (proven) => {
	const root = temp();
	const w = world(root, { build: false, slice: { ids: ["B1", "B17"] } });
	put(w.dir, ".venv/Scripts/python.exe", "");
	appendFileSync(join(w.dir, ".git", "info", "exclude"), ".venv/\n");
	const Y = commit(
		w.dir,
		"tests/test_x.py",
		"def test_b1_adds():\n    assert True\n\n\ndef test_b17_rejects():\n    assert True\n",
		"s1",
	);
	preflightAt(w.dir, Y, "acceptable", { base: w.X });
	redAt(w.dir, Y, proven, { base: w.X, test: TESTS[proven] });
	return { ...w, root, Y };
};

/** The one test an `odin reprove-red` line names, its runner after it. */
const testOf = (line) => {
	const words = shellWords(line);
	expect(words.slice(0, 2)).toEqual(["odin", "reprove-red"]);
	expect(words.indexOf("--")).toBeGreaterThan(0);
	expect(words.filter((word) => word === "--test")).toHaveLength(1);
	return words[words.indexOf("--test") + 1];
};

describe("a red owed by a Python slice", () => {
	it.each([
		["B17", "B1"],
		["B1", "B17"],
	])(
		"%s owed beside a proven %s is its own call, in next, accept and run",
		(owed, proven) => {
			const w = pythonSlice(proven);
			const answer = next(w.dir);
			expect(answer.envelope.data).toMatchObject({
				state: "red-owed",
				who: "command",
			});
			expect(answer.envelope.data.reason).toMatch(
				new RegExp(`^${owed} owes its red`),
			);
			const line = answer.envelope.next;
			expect(testOf(line)).toBe(TESTS[owed]);

			const check = odin(w.dir, ["accept", "--check", S1, "--commit", w.Y]);
			expect(check.exitCode).toBe(1);
			expect(check.envelope.data.owed.map((o) => o.run)).toEqual([line]);

			expect(planOf(answer)).toMatchObject({
				kind: "command",
				name: "reprove-red",
				args: shellWords(line).slice(2),
			});
		},
		TIMEOUT,
	);

	it(
		"odin run starts the call itself, and no session",
		() => {
			const w = pythonSlice("B1");
			const claude = fakeClaude(`${w.root}/bin`);
			const said = [];
			runFeature([], {
				cwd: w.dir,
				env: claude.env,
				say: (line) => said.push(line),
				now: Date.now,
				sleep: () => {
					throw new Error(
						`the test: a session was started\n${said.join("\n")}`,
					);
				},
			});
			expect(said.join("\n")).toContain("alpha s1: reprove-red  running");
		},
		TIMEOUT,
	);
});
