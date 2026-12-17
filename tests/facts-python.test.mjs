// tests/facts-python.test.mjs: the Python facts adapter (skills/_shared/facts/python.mjs).
// One interpreter call (`-I -S -B`, `ast` only, no `site`) answers for every source of a run: each
// test function and class with its lines, its skip/xfail/parametrize marks and its class
// nesting. A file Python cannot parse is `broken` with the version, never "test absent";
// a crashed interpreter or unreadable output is `broken` for the whole call. A `.venv`
// python is run only when it is a real interpreter binary of an uncommitted venv, inside
// it or its `pyvenv.cfg` home. Cases that need a real Python skip, naming why, without one.

import { execFileSync, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	findPython,
	pythonAnswer,
	runPythonFacts,
} from "../skills/_shared/facts/python.mjs";
import { bareVenv, itPython } from "./helpers/real-python.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const SKIPPED_CLASS = [
	"import pytest",
	"@pytest.mark.skip",
	"class TestA:",
	"    @pytest.mark.parametrize('n', [1, 2])",
	"    def test_a(self, n):",
	"        assert n",
	"",
	"",
	"def test_free():",
	"    pass",
	"",
].join("\n");

const BROKEN = ["def test_ok():", "    pass", "def test_bad(:", ""].join("\n");

/** A spawn that records its calls and answers with `result`. */
const fakeSpawn = (result) => {
	const calls = [];
	const spawn = (...args) => {
		calls.push(args);
		return { status: 0, stdout: "", stderr: "", ...result };
	};
	return { spawn, calls };
};

/** spawnSync, counted. */
const countingSpawn = () => {
	const calls = [];
	const spawn = (...args) => {
		calls.push(args);
		return spawnSync(...args);
	};
	return { spawn, calls };
};

describe("one interpreter call for every source (real Python)", () => {
	itPython(
		"B7: three sources are parsed by one call, each keyed as sent",
		(python) => {
			const { spawn, calls } = countingSpawn();
			const sources = ["a", "b", "c"].map((name) => ({
				key: name,
				text: `def test_${name}():\n    pass\n`,
			}));
			const facts = runPythonFacts({ python, sources, spawn });
			expect(calls).toHaveLength(1);
			expect(calls[0][1].slice(0, 3)).toEqual(["-I", "-S", "-B"]);
			expect(calls[0][2].maxBuffer).toBe(64 * 1024 * 1024);
			expect(facts.status).toBe("ok");
			expect([...facts.files.keys()]).toEqual(["a", "b", "c"]);
			expect(pythonAnswer(facts.files.get("b"), "test_b")).toEqual({
				status: "ok",
				value: { found: true, lines: [1, 2], skipped: false },
			});
		},
		TIMEOUT,
	);

	itPython(
		"B1: a test in a class marked skip spans its decorators and is unconditional",
		(python) => {
			const facts = runPythonFacts({
				python,
				sources: [{ key: "k", text: SKIPPED_CLASS }],
			});
			const file = facts.files.get("k");
			expect(pythonAnswer(file, "TestA::test_a")).toEqual({
				status: "ok",
				value: { found: true, lines: [4, 6], skipped: "unconditional" },
			});
			expect(pythonAnswer(file, "test_free")).toEqual({
				status: "ok",
				value: { found: true, lines: [9, 10], skipped: false },
			});
			expect(file.defs[0].marks).toEqual(["parametrize"]);
			expect(file.defs[0].chain).toEqual(["TestA"]);
		},
		TIMEOUT,
	);

	itPython(
		"module and class pytestmark lists are read; an aliased mark is unsure",
		(python) => {
			const text = [
				"import pytest",
				"pytestmark = [pytest.mark.skipif(True, reason='x')]",
				"skip = pytest.mark.skip",
				"class TestC:",
				"    pytestmark = pytest.mark.xfail",
				"    def test_c(self):",
				"        pass",
				"@skip",
				"def test_d():",
				"    pass",
				"",
			].join("\n");
			const facts = runPythonFacts({ python, sources: [{ key: "k", text }] });
			const file = facts.files.get("k");
			expect(file.module_marks).toEqual(["skipif"]);
			expect(file.classes[0].pytestmark).toEqual(["xfail"]);
			expect(pythonAnswer(file, "TestC::test_c").value.skipped).toBe(
				"unconditional",
			);
			expect(pythonAnswer(file, "test_d").status).toBe("unsure");
		},
		TIMEOUT,
	);

	itPython(
		"B5: a file Python cannot parse is broken with its line and version, never absent",
		(python) => {
			const facts = runPythonFacts({
				python,
				sources: [{ key: "k", text: BROKEN }],
			});
			const answer = pythonAnswer(facts.files.get("k"), "test_ok");
			expect(answer.status).toBe("broken");
			expect(answer.why).toMatch(/^SyntaxError line 3 \(Python 3\.\d+\)$/);
		},
		TIMEOUT,
	);

	itPython(
		"a venv's .pth files and sitecustomize.py never run (-S)",
		() => {
			const venv = bareVenv();
			try {
				const python = join(
					venv.dir,
					".venv",
					process.platform === "win32" ? "Scripts/python.exe" : "bin/python",
				);
				const purelib = execFileSync(
					python,
					["-c", "import sysconfig; print(sysconfig.get_paths()['purelib'])"],
					{ encoding: "utf-8" },
				).trim();
				const pth = join(venv.dir, "pth-ran");
				const custom = join(venv.dir, "sitecustomize-ran");
				const touch = (path) => `open(${JSON.stringify(path)}, 'w').close()`;
				writeFileSync(
					join(purelib, "odin_probe.pth"),
					`import os; ${touch(pth)}\n`,
				);
				writeFileSync(join(purelib, "sitecustomize.py"), `${touch(custom)}\n`);
				// The plant works: a plain start runs both.
				execFileSync(python, ["-c", "pass"]);
				expect([existsSync(pth), existsSync(custom)]).toEqual([true, true]);
				rmSync(pth);
				rmSync(custom);
				const facts = runPythonFacts({
					python,
					sources: [{ key: "k", text: "def test_x():\n    pass\n" }],
				});
				expect(facts.status).toBe("ok");
				expect([existsSync(pth), existsSync(custom)]).toEqual([false, false]);
			} finally {
				venv.remove();
			}
		},
		TIMEOUT,
	);

	itPython(
		"a file too complex for the parser is broken alone; the others in the call still answer",
		(python) => {
			const sources = [
				{ key: "deep", text: `x = ${"-".repeat(200_000)}1\n` },
				{ key: "long", text: `x = a${".b".repeat(200_000)}\n` },
				{ key: "ok", text: "def test_x():\n    pass\n" },
			];
			const facts = runPythonFacts({ python, sources });
			expect(facts.status).toBe("ok");
			for (const key of ["deep", "long"]) {
				expect(facts.files.get(key).status).toBe("broken");
				expect(facts.files.get(key).why).toMatch(
					/^(MemoryError|RecursionError|SyntaxError)\b.*\(Python 3\.\d+\)$/,
				);
			}
			expect(pythonAnswer(facts.files.get("ok"), "test_x").status).toBe("ok");
		},
		TIMEOUT,
	);

	itPython(
		"a file starting with a UTF-8 BOM is read, its lines unchanged",
		(python) => {
			const facts = runPythonFacts({
				python,
				sources: [{ key: "k", text: "\ufeffdef test_x():\n    pass\n" }],
			});
			expect(pythonAnswer(facts.files.get("k"), "test_x")).toEqual({
				status: "ok",
				value: { found: true, lines: [1, 2], skipped: false },
			});
		},
		TIMEOUT,
	);
});

describe("a failed call is broken, never an answer", () => {
	it("B4: an interpreter that crashes is broken with its last stderr line", () => {
		const { spawn } = fakeSpawn({
			status: 1,
			stderr: "Traceback (most recent call last):\n  ...\nMemoryError\n",
		});
		expect(runPythonFacts({ python: "py", sources: [], spawn })).toEqual({
			status: "broken",
			why: "python exited 1: MemoryError",
		});
	});

	it("B4: output that is not the JSON answer is broken", () => {
		const { spawn } = fakeSpawn({ stdout: "hello\n" });
		expect(runPythonFacts({ python: "py", sources: [], spawn })).toEqual({
			status: "broken",
			why: "python printed no readable JSON",
		});
	});

	it("B4: JSON without a files map is broken", () => {
		const { spawn } = fakeSpawn({ stdout: '{"status":"ok"}\n' });
		expect(runPythonFacts({ python: "py", sources: [], spawn }).status).toBe(
			"broken",
		);
	});

	it("B4: output past the buffer is broken: output too large", () => {
		const error = Object.assign(new Error("spawnSync py ENOBUFS"), {
			code: "ENOBUFS",
		});
		const { spawn } = fakeSpawn({ status: null, error });
		expect(runPythonFacts({ python: "py", sources: [], spawn })).toEqual({
			status: "broken",
			why: "output too large",
		});
	});

	it("B4: an interpreter that cannot start is broken with the reason", () => {
		const { spawn } = fakeSpawn({
			status: null,
			error: new Error("spawn py ENOENT"),
		});
		expect(runPythonFacts({ python: "py", sources: [], spawn })).toEqual({
			status: "broken",
			why: "spawn py ENOENT",
		});
	});
});

describe("findPython: the project's own .venv python, run only when it is real", () => {
	const ELF = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 0, 0, 0]);
	const MZ = Buffer.from([0x4d, 0x5a, 0x90, 0, 0, 0, 0, 0]);
	const put = (dir, path, body) => {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), body);
	};
	/** A git repository with a `.venv` whose pythons hold `body`; `cfg` is its pyvenv.cfg
	    text, none when null. */
	const venvRepo = ({ body = null, cfg = "home = /nowhere\n" } = {}) => {
		const dir = mkdtempSync(join(tmpdir(), "odin-facts-venv-"));
		dirs.push(dir);
		execFileSync("git", ["init", "-q"], { cwd: dir });
		put(dir, ".venv/Scripts/python.exe", body ?? MZ);
		put(dir, ".venv/bin/python", body ?? ELF);
		if (cfg !== null) put(dir, ".venv/pyvenv.cfg", cfg);
		return dir;
	};

	it("B3: a folder with no .venv has no interpreter, with the reason", () => {
		const dir = mkdtempSync(join(tmpdir(), "odin-facts-none-"));
		dirs.push(dir);
		const found = findPython(dir, "tests");
		expect(found.python).toBeUndefined();
		expect(found.why).toMatch(/^no Python interpreter: no \.venv/);
	});

	it("an interpreter binary inside an uncommitted venv is run", () => {
		const dir = venvRepo();
		expect(findPython(dir, "tests")).toEqual({
			python: expect.stringContaining(".venv"),
			venv: ".venv",
		});
	});

	it("a script in place of the python is not run", () => {
		const dir = venvRepo({ body: "#!/bin/sh\necho pwned\n" });
		expect(findPython(dir, "tests").why).toMatch(
			/^python not run: \.venv\/.*python(\.exe)? is not an interpreter binary$/,
		);
	});

	it("a venv without pyvenv.cfg is not run", () => {
		const dir = venvRepo({ cfg: null });
		expect(findPython(dir, "tests").why).toBe(
			"python not run: no pyvenv.cfg in .venv",
		);
	});

	it("a venv committed to the repository is not run", () => {
		const dir = venvRepo();
		execFileSync("git", ["add", "-f", ".venv"], { cwd: dir });
		expect(findPython(dir, "tests").why).toBe(
			"python not run: .venv is committed to the repository",
		);
	});

	itPython(
		"a real venv's python, maybe a link to its base interpreter, is run",
		() => {
			const venv = bareVenv();
			try {
				execFileSync("git", ["init", "-q"], { cwd: venv.dir });
				expect(findPython(venv.dir, "").python).toBeDefined();
			} finally {
				venv.remove();
			}
		},
		TIMEOUT,
	);
});

describe("pythonAnswer reads the facts of one file", () => {
	const def = (over) => ({
		chain: [],
		name: "test_x",
		start: 1,
		end: 2,
		marks: [],
		aliased: false,
		...over,
	});
	const file = (over) => ({
		status: "ok",
		defs: [],
		classes: [],
		module_marks: [],
		...over,
	});

	it("a name no def has is found false", () => {
		expect(pythonAnswer(file({ defs: [def()] }), "test_y")).toEqual({
			status: "ok",
			value: { found: false },
		});
	});

	it("a case id is dropped and a module pytestmark skipif makes it conditional", () => {
		expect(
			pythonAnswer(
				file({ defs: [def()], module_marks: ["skipif"] }),
				"test_x[1-2]",
			).value,
		).toEqual({ found: true, lines: [1, 2], skipped: "conditional" });
	});

	it("a class pytestmark reaches its methods; xfail is unconditional", () => {
		const answer = pythonAnswer(
			file({
				defs: [def({ chain: ["TestC"], marks: ["xfail"] })],
				classes: [
					{ ...def({ name: "TestC" }), pytestmark: ["skipif"], end: 9 },
				],
			}),
			"TestC::test_x",
		);
		expect(answer.value.skipped).toBe("unconditional");
	});

	it("an aliased mark on the def or its class is unsure", () => {
		expect(
			pythonAnswer(file({ defs: [def({ aliased: true })] }), "test_x"),
		).toEqual({ status: "unsure", why: "an aliased mark decorates test_x" });
		const inClass = file({
			defs: [def({ chain: ["TestC"] })],
			classes: [{ ...def({ name: "TestC", aliased: true }), pytestmark: [] }],
		});
		expect(pythonAnswer(inClass, "TestC::test_x").status).toBe("unsure");
	});

	it("a name defined twice is unsure: pytest runs the last, a scanner may read the first", () => {
		expect(
			pythonAnswer(
				file({ defs: [def(), def({ start: 5, end: 6 })] }),
				"test_x",
			),
		).toEqual({ status: "unsure", why: "test_x is defined 2 times" });
	});

	it("a broken file answers broken", () => {
		expect(
			pythonAnswer({ status: "broken", why: "SyntaxError line 1" }, "t"),
		).toEqual({ status: "broken", why: "SyntaxError line 1" });
	});
});
