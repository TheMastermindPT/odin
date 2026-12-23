// tests/odin-next-python.test.mjs: a red a Python slice owes is the `odin reprove-red` call
// of preflight's plan, in `odin next`, in `odin accept --check` and in what `odin run`
// starts itself. A Python test is named by its function (`test_b17_...`), never by a
// `B17: ` title, and B1's test is never taken for B17's. A method named on a Test line
// without its class counts when it is the only one. The venv's python is an empty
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
	perform,
	preflightAt,
	redAt,
	S1,
	world,
	writtenWorld,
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

/** s1 whose contract has the lines `written` (next-fixtures.mjs writtenSlice), its tests
    in `source`, built, with a passed preflight on record. */
const methodsSlice = (written, source) => {
	const w = writtenWorld(temp(), written);
	const Y = commit(w.dir, "tests/test_x.py", source, "s1");
	preflightAt(w.dir, Y, "acceptable", { base: w.X });
	return { ...w, Y };
};

const accepts = (w) => odin(w.dir, ["accept", "--check", S1, "--commit", w.Y]);

describe("a Python method named on a Test line without its class", () => {
	const BARE = "Test: `test_empty` in `tests/test_x.py`";
	const PIN = "Test: `test_total` in `tests/test_x.py`";
	const method = (cls, name) =>
		`class ${cls}:\n    def ${name}(self):\n        assert True\n\n\n`;

	it(
		"counts, red and refactor pin, when the file has one test of that name",
		() => {
			const w = methodsSlice(
				[[BARE], [PIN, "Expected red: none - refactor pin"]],
				method("TestText", "test_empty") + method("TestCart", "test_total"),
			);
			const { owed } = accepts(w).envelope.data;
			expect(owed.map((o) => o.what)).toEqual([
				expect.stringContaining("B1: no red"),
				expect.stringContaining("B2: no pin"),
			]);
			const on = { base: w.X };
			redAt(w.dir, w.Y, "unmapped", {
				...on,
				test: "tests/test_x.py::TestText::test_empty",
			});
			redAt(w.dir, w.Y, "unmapped", {
				...on,
				kind: "pin",
				bucket: "passed",
				test: "tests/test_x.py::TestCart::test_total",
			});
			expect(next(w.dir).envelope.data.state).toBe("review-or-accept");
			expect(accepts(w).envelope.data.decision).toBe("ready");
		},
		TIMEOUT,
	);

	it(
		"with two of that name one proven run is not enough: the classes to choose from are named, and both proven pass",
		() => {
			const w = methodsSlice(
				[[BARE]],
				method("TestText", "test_empty") + method("TestList", "test_empty"),
			);
			const ran = (cls, fields = {}) =>
				redAt(w.dir, w.Y, "unmapped", {
					base: w.X,
					test: `tests/test_x.py::${cls}::test_empty`,
					...fields,
				});
			ran("TestText");
			ran("TestList", { bucket: "passed" });
			const said =
				"`TestText::test_empty` or `TestList::test_empty` on the Test line of B1";
			const { exitCode, envelope } = next(w.dir);
			expect(exitCode).toBe(1);
			expect(envelope.data).toMatchObject({ state: "red-owed", who: "human" });
			expect(envelope.next).toContain(said);

			const refused = accepts(w);
			expect(refused.exitCode).toBe(1);
			expect(refused.envelope.data.owed).toHaveLength(1);
			expect(refused.envelope.data.owed[0].run).toContain(said);

			const preflight = perform(
				w.dir,
				`odin preflight --slice-file ${S1} --base ${w.X} --candidate ${w.Y}`,
			);
			expect(preflight.envelope.diagnostics.join("\n")).toContain(said);

			ran("TestList");
			expect(next(w.dir).envelope.data.state).toBe("review-or-accept");
			expect(accepts(w).envelope.data.decision).toBe("ready");
		},
		TIMEOUT,
	);

	it(
		"a function outside a class is what its bare name says, whatever methods share it",
		() => {
			const w = methodsSlice(
				[[BARE]],
				`def test_empty():\n    assert True\n\n\n${method("TestList", "test_empty")}`,
			);
			const test = "tests/test_x.py::test_empty";
			expect(accepts(w).envelope.data.owed).toHaveLength(1);
			expect(testOf(next(w.dir).envelope.next)).toBe(test);
			redAt(w.dir, w.Y, "unmapped", { base: w.X, test });
			expect(next(w.dir).envelope.data.state).toBe("review-or-accept");
		},
		TIMEOUT,
	);

	it(
		"two methods named for the behaviour both stand for it: each owes its red",
		() => {
			const w = methodsSlice(
				[["Test: `test_b1_x` in `tests/test_x.py`"]],
				method("TestText", "test_b1_x") + method("TestList", "test_b1_x"),
			);
			const at = (cls) => ({
				base: w.X,
				test: `tests/test_x.py::${cls}::test_b1_x`,
			});
			redAt(w.dir, w.Y, "B1", at("TestText"));
			expect(testOf(next(w.dir).envelope.next)).toBe(at("TestList").test);
			redAt(w.dir, w.Y, "B1", at("TestList"));
			expect(next(w.dir).envelope.data.state).toBe("review-or-accept");
		},
		TIMEOUT,
	);
});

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
