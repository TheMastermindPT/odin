// tests/facts-decide.test.mjs: for Python, the ast facts adapter decides where a test is
// (skills/_shared/facts/python-tests.mjs, read through repo-view.mjs). The contract:
//
// B1 ast decides. Where a Python test is, whether it exists and how it is skipped come
//    from the ast facts. Example: a `def test_x` inside a triple-quoted string is no test.
// B2 no Python: the text scanner answers, marked unsure with the reason ("python
//    unavailable: <why>; text scanner used"), and the preflight is partial, never clean.
// B3 a file Python cannot parse is broken with the reason: never "test absent", never a
//    silent scanner answer; the preflight lists it as unchecked.
// B5 the shadow swaps roles: the ast answer is the verdict and the log keeps every place
//    the scanner disagrees with it.
// B6 one interpreter call per venv per run, shared by the checks and the shadow.
// B7 where both engines agree the answer is the scanner's own, byte for byte.
//
// Fake-spawn cases need no Python; real-Python cases skip, naming why, without one.

import { execFileSync, spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { pythonFacts } from "../skills/_shared/facts/python-session.mjs";
import { runFactsShadow } from "../skills/_shared/facts/shadow.mjs";
import { presence, resolveId } from "../skills/_shared/proof-state.mjs";
import { realPath } from "../skills/_shared/real-path.mjs";
import { refactorPinOutcome } from "../skills/_shared/refactor-pins.mjs";
import {
	holdsIn,
	idsIn,
	locateIn,
	repoViews,
	titlesIn,
} from "../skills/_shared/repo-view.mjs";
import { locateTest } from "../skills/_shared/test-ranges.mjs";
import { itPython, REAL_PYTHON } from "./helpers/real-python.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PREFLIGHT = join(ROOT, "skills/_shared/slice-preflight.mjs");
const TIMEOUT = scaled(120_000);
const MZ = Buffer.from([0x4d, 0x5a, 0x90, 0]);

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const git = (repo, ...args) =>
	execFileSync("git", args, {
		cwd: repo,
		encoding: "utf-8",
		stdio: ["ignore", "pipe", "ignore"],
	}).trim();

const put = (dir, path, text) => {
	mkdirSync(dirname(join(dir, path)), { recursive: true });
	writeFileSync(join(dir, path), text);
};

const repo = () => {
	const dir = realPath(mkdtempSync(join(tmpdir(), "odin-facts-decide-")));
	dirs.push(dir);
	git(dir, "init", "-q", "-b", "main");
	git(dir, "config", "user.email", "p@example.invalid");
	git(dir, "config", "user.name", "p");
	git(dir, "config", "core.autocrlf", "false");
	return dir;
};

// `test_x` is only text inside a string; `test_y` is real.
const IN_STRING = [
	"DOC = '''",
	"def test_x():",
	"    pass",
	"'''",
	"",
	"",
	"def test_y():",
	"    assert DOC",
	"",
].join("\n");

const AGREEING = [
	"def test_a():",
	"    assert 1",
	"    # a trailing comment the scanner keeps",
	"",
	"",
	"def test_b():",
	"    pass",
	"",
].join("\n");

const def = (name, start, end, over = {}) => ({
	chain: [],
	name,
	start,
	end,
	marks: [],
	aliased: false,
	...over,
});

const okFile = (defs) => ({
	status: "ok",
	defs,
	classes: [],
	module_marks: [],
});

/** A spawn that answers each source with `factsOf(text)`, counting its calls. */
const fakeSpawn = (factsOf) => {
	const calls = [];
	const spawn = (python, args, options) => {
		calls.push({ python, args });
		const { sources } = JSON.parse(options.input);
		const files = Object.fromEntries(
			sources.map(({ key, text }) => [key, factsOf(text)]),
		);
		return {
			status: 0,
			stdout: `${JSON.stringify({ status: "ok", python: "3.12.0", files })}\n`,
			stderr: "",
		};
	};
	return { spawn, calls };
};

/** A session over `dir` whose configured python is a fake binary outside it and whose
    calls `spawn` answers. */
const fakeSession = (dir, spawn) => {
	const python = join(
		realPath(mkdtempSync(join(tmpdir(), "odin-fake-python-"))),
		"python.exe",
	);
	dirs.push(dirname(python));
	writeFileSync(python, MZ);
	return pythonFacts({ root: dir, configured: python, spawn });
};

/** A view of `files` (path -> text) holding the facts session `facts`. */
const viewOf = (files, facts) => ({
	tree: new Set(Object.keys(files)),
	changed: new Set(),
	located: new Map(),
	facts,
	sourceOf: (path) => files[path] ?? null,
});

describe("B1: the ast facts decide", () => {
	it("a def the facts do not hold is no test, whatever the text says", () => {
		const dir = repo();
		const { spawn } = fakeSpawn(() => okFile([def("test_y", 7, 8)]));
		const view = viewOf(
			{ "tests/test_s.py": IN_STRING },
			fakeSession(dir, spawn),
		);
		expect(locateTest(IN_STRING, "test_x", "tests/test_s.py").found).toBe(true);
		expect(locateIn(view, "tests/test_s.py", "test_x")).toEqual({
			ok: true,
			found: false,
		});
		expect(holdsIn(view, "tests/test_s.py", "test_x")).toBe(false);
		expect(idsIn(view, "tests/test_s.py", "test_x")).toEqual(["test_x"]);
		expect(titlesIn(view, "tests/test_s.py", "x")).toEqual([]);
		expect(resolveId(view, "tests/test_s.py", "test_x")).toBeNull();
		expect(view.facts.notes()).toEqual([]);
	});

	it("a range or skip the facts give differently is the facts' one", () => {
		const dir = repo();
		const text = "def test_b():\n    s = '''\nx\n'''\n    assert s\n";
		const { spawn } = fakeSpawn(() =>
			okFile([def("test_b", 1, 5, { marks: ["skip"] })]),
		);
		const view = viewOf({ "t/test_b.py": text }, fakeSession(dir, spawn));
		expect(locateIn(view, "t/test_b.py", "test_b")).toEqual({
			ok: true,
			found: true,
			lines: [1, 5],
			text: text.trimEnd(),
			skipped: "unconditional",
		});
	});

	itPython(
		"real Python: a def inside a triple-quoted string is no test",
		(python) => {
			const dir = repo();
			const facts = pythonFacts({ root: dir, configured: python });
			const view = viewOf({ "tests/test_s.py": IN_STRING }, facts);
			expect(locateIn(view, "tests/test_s.py", "test_x")).toEqual({
				ok: true,
				found: false,
			});
			expect(locateIn(view, "tests/test_s.py", "test_y")).toMatchObject({
				found: true,
				text: "def test_y():\n    assert DOC",
			});
		},
		TIMEOUT,
	);
});

describe("B7: where both engines agree, the scanner's own answer", () => {
	it("byte for byte, its kept trailing comment lines included", () => {
		const dir = repo();
		const { spawn } = fakeSpawn(() =>
			okFile([def("test_a", 1, 2), def("test_b", 6, 7)]),
		);
		const view = viewOf({ "t/test_a.py": AGREEING }, fakeSession(dir, spawn));
		const scanner = locateTest(AGREEING, "test_a", "t/test_a.py");
		expect(scanner.lines).toEqual([1, 5]);
		expect(locateIn(view, "t/test_a.py", "test_a")).toEqual(scanner);
	});
});

describe("B2: no Python: the scanner answers, never as certain", () => {
	it("each answer is the scanner's, marked unsure with the reason, and noted", () => {
		const dir = repo();
		const facts = pythonFacts({ root: dir, configured: "no/such/python" });
		const view = viewOf({ "tests/test_s.py": IN_STRING }, facts);
		const why =
			"python unavailable: facts.python no/such/python not run: it does not exist; text scanner used";
		expect(locateIn(view, "tests/test_s.py", "test_x")).toEqual({
			...locateTest(IN_STRING, "test_x", "tests/test_s.py"),
			unsure: why,
		});
		expect(holdsIn(view, "tests/test_s.py", "test_x")).toBe(true);
		expect(facts.notes()).toEqual([{ path: "tests/test_s.py", why }]);
	});

	it("an aliased mark the facts cannot read is the scanner's answer, unsure", () => {
		const dir = repo();
		const { spawn } = fakeSpawn(() =>
			okFile([def("test_y", 7, 8, { aliased: true })]),
		);
		const view = viewOf({ "t/test_s.py": IN_STRING }, fakeSession(dir, spawn));
		expect(locateIn(view, "t/test_s.py", "test_y")).toMatchObject({
			found: true,
			unsure: "unsure: an aliased mark decorates test_y; text scanner used",
		});
		expect(view.facts.notes()).toHaveLength(1);
	});
});

describe("B3: a file Python cannot parse is broken, never absent", () => {
	it("locate, holds and ids say broken or cannot tell, and the file is noted", () => {
		const dir = repo();
		const { spawn } = fakeSpawn(() => ({
			status: "broken",
			why: "SyntaxError line 3 (Python 3.12)",
		}));
		const view = viewOf({ "t/test_b.py": IN_STRING }, fakeSession(dir, spawn));
		expect(locateIn(view, "t/test_b.py", "test_y")).toEqual({
			ok: false,
			broken: "SyntaxError line 3 (Python 3.12)",
		});
		expect(holdsIn(view, "t/test_b.py", "test_y")).toBeNull();
		expect(idsIn(view, "t/test_b.py", "test_y")).toEqual(["test_y"]);
		expect(view.facts.notes()).toEqual([
			{ path: "t/test_b.py", why: "broken: SyntaxError line 3 (Python 3.12)" },
		]);
	});

	it("an earlier proof in a broken file is unreadable, a refactor pin in one is not lost", () => {
		const dir = repo();
		const { spawn } = fakeSpawn(() => ({
			status: "broken",
			why: "SyntaxError line 3 (Python 3.12)",
		}));
		const view = viewOf({ "t/test_b.py": IN_STRING }, fakeSession(dir, spawn));
		expect(presence(view, { file: "t/test_b.py", test: "test_y" })).toBe(
			"unreadable",
		);
		expect(resolveId(view, "t/test_b.py", "test_y")).toEqual({
			id: "test_y",
			unsure: true,
		});
		const pin = refactorPinOutcome(
			view,
			{ id: "B1" },
			{ path: "t/test_b.py", title: "test_y" },
			"t/test_b.py",
		);
		expect(pin).toEqual({
			diagnostic:
				"refactor pin file is broken at candidate, its tests cannot be told: t/test_b.py: SyntaxError line 3 (Python 3.12)",
		});
	});

	it("a crashed interpreter makes every file of its call broken", () => {
		const dir = repo();
		const spawn = () => ({ status: 1, stdout: "", stderr: "Fatal\n" });
		const view = viewOf({ "t/test_b.py": IN_STRING }, fakeSession(dir, spawn));
		expect(locateIn(view, "t/test_b.py", "test_y")).toEqual({
			ok: false,
			broken: "python exited 1: Fatal",
		});
	});
});

describe("B6: one interpreter call per venv per run", () => {
	it("queued files of both sides, every later question and the shadow share one call", () => {
		const dir = repo();
		const { spawn, calls } = fakeSpawn((text) =>
			okFile(text.includes("test_b") ? [def("test_b", 1, 2)] : []),
		);
		const facts = fakeSession(dir, spawn);
		const files = {
			"t/test_a.py": "def test_a():\n    pass\n",
			"t/test_b.py": "def test_b():\n    pass\n",
			"t/test_c.py": "def test_c():\n    pass\n",
		};
		facts.queue(() =>
			Object.entries(files).map(([path, source]) => ({ path, source })),
		);
		const view = viewOf(files, facts);
		expect(locateIn(view, "t/test_b.py", "test_b").found).toBe(true);
		expect(locateIn(view, "t/test_c.py", "test_c").found).toBe(false);
		runFactsShadow(
			{ root: dir, facts },
			Object.entries(files).map(([path, source]) => ({
				path,
				source,
				title: path.slice(2, -3),
			})),
		);
		expect(calls).toHaveLength(1);
		expect(calls[0].args.slice(0, 3)).toEqual(["-I", "-S", "-B"]);
	});
});

describe("B6: every Python test file of both sides goes in the first call", () => {
	it("read in one batch per side, each text exactly as git holds it", () => {
		const dir = repo();
		const texts = {
			"tests/test_a.py": "def test_a():\r\n    assert 'é' != '日本'\r\n",
			"tests/sub dir/test_b.py": "def test_b():\n    pass\n",
			"tests/test_c.py": "def test_c():\n    pass\n",
		};
		for (const [path, text] of Object.entries(texts)) put(dir, path, text);
		git(dir, "add", "-A");
		git(dir, "commit", "-q", "-m", "base");
		const base = git(dir, "rev-parse", "HEAD");
		put(dir, "tests/test_c.py", "def test_c():\n    assert 2\n");
		git(dir, "commit", "-qam", "slice");
		const candidate = git(dir, "rev-parse", "HEAD");
		const { spawn, calls } = fakeSpawn(() => okFile([]));
		const views = repoViews(dir, base, candidate, fakeSession(dir, spawn));
		locateIn(views.candidate, "tests/test_c.py", "test_c");
		expect(calls).toHaveLength(1);
		for (const [path, text] of Object.entries(texts))
			expect(views.base.sourceOf(path)).toBe(text);
		expect(views.candidate.sourceOf("tests/test_c.py")).toBe(
			"def test_c():\n    assert 2\n",
		);
	});
});

describe("B5: the shadow logs where the scanner disagrees with ast", () => {
	it("a disagreement line names ast as the verdict; the summary names the interpreter chosen", () => {
		const dir = repo();
		const { spawn } = fakeSpawn(() => okFile([def("test_y", 7, 8)]));
		const facts = fakeSession(dir, spawn);
		runFactsShadow({ root: dir, facts }, [
			{ path: "tests/test_s.py", source: IN_STRING, title: "test_x" },
		]);
		const lines = readFileSync(
			join(dir, ".git", "odin", "facts-shadow.jsonl"),
			"utf-8",
		)
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l));
		expect(lines[0]).toMatchObject({
			kind: "disagreement",
			verdict: "ast",
			test: "test_x",
			scanner: { found: true },
			adapter: { status: "ok", value: { found: false } },
		});
		expect(lines[1]).toMatchObject({
			kind: "summary",
			verdict: "ast",
			calls: 1,
			venvs: [
				expect.objectContaining({
					how: "config",
					chosen: "facts.python in .odin/config.json",
				}),
			],
		});
	});
});

// ---- the slice preflight ----

const briefOf = (red) =>
	[
		"## Next Slice",
		"",
		"### Test Contract: s1",
		"",
		"- **Behavior B1**: b does a thing.",
		"  - Test: `test_x` in `tests/test_s.py`",
		`  - Expected red: ${red}`,
		"",
	].join("\n");

/** The preflight CLI over a slice that adds `tests/test_s.py` as `text`, with `facts`
    as the `.odin/config.json` facts section. */
const preflight = (text, facts) => {
	const dir = repo();
	put(dir, ".gitignore", ".odin/\n");
	put(dir, "README.md", "base\n");
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", "base");
	const base = git(dir, "rev-parse", "HEAD");
	put(dir, "tests/test_s.py", text);
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", "slice");
	const candidate = git(dir, "rev-parse", "HEAD");
	put(dir, ".odin/config.json", JSON.stringify({ version: 1, facts }));
	const brief = join(
		realPath(mkdtempSync(join(tmpdir(), "odin-brief-"))),
		"b.md",
	);
	dirs.push(dirname(brief));
	writeFileSync(brief, briefOf(base));
	const res = spawnSync(
		process.execPath,
		[
			PREFLIGHT,
			"--artifact",
			brief,
			"--slice",
			"s1",
			"--base",
			base,
			"--candidate",
			candidate,
		],
		{ cwd: dir, encoding: "utf-8" },
	);
	return {
		status: res.status,
		lines: res.stdout.split("\n"),
		stderr: res.stderr,
	};
};

describe("the preflight under the facts", () => {
	it("B2: with no Python the scanner's answer makes it partial, never clean", () => {
		const r = preflight(IN_STRING, { python: "no/such/python" });
		expect(r.stderr).toBe("");
		expect(r.lines[0]).toBe("preflight: partial");
		expect(r.lines).toContain(
			"unchecked: tests/test_s.py: python unavailable: facts.python no/such/python not run: it does not exist; text scanner used",
		);
	});

	itPython(
		"B1: a test only written inside a string is a missing title",
		() => {
			const r = preflight(IN_STRING, { python: REAL_PYTHON });
			expect(r.lines[0]).toBe("preflight: findings");
			expect(r.lines).toContain(
				"finding: missing-test-title: B1 tests/test_s.py :: test_x",
			);
		},
		TIMEOUT,
	);

	itPython(
		"B3: a file Python cannot parse is unchecked as broken, never a missing title",
		() => {
			const r = preflight("def test_x():\n    pass\ndef test_bad(:\n", {
				python: REAL_PYTHON,
			});
			expect(r.lines[0]).toBe("preflight: partial");
			expect(r.lines).toContainEqual(
				expect.stringMatching(
					/^unchecked: tests\/test_s\.py: broken: SyntaxError line 3 \(Python 3\.\d+\)$/,
				),
			);
			expect(r.lines.join("\n")).not.toMatch(/missing-test-title/);
		},
		TIMEOUT,
	);
});
