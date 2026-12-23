// tests/facts-js.test.mjs: the JS/TS facts adapter (skills/_shared/facts/js.mjs and
// js-tests.mjs): a real parser, ast-grep, run once over the sources it is given, and what
// its tree says of a test: where it is, how it is skipped, or that it cannot tell. Which
// ast-grep runs is facts/ast-grep-find.mjs's. The cases that run the real tool skip
// without it, and fail with ODIN_REQUIRE_AST_GREP=1 (CI).

import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AST_GREP_CHECKED_VERSION } from "../skills/_shared/ast-grep-langs.mjs";
import { findAstGrep } from "../skills/_shared/facts/ast-grep-find.mjs";
import { runJsFacts } from "../skills/_shared/facts/js.mjs";
import { jsAnswer } from "../skills/_shared/facts/js-tests.mjs";
import { parseOdinConfig } from "../skills/_shared/odin-config.mjs";
import { TEMP_PREFIX } from "../skills/_shared/odin-temp.mjs";
import { realPath } from "../skills/_shared/real-path.mjs";
import { itReal } from "./helpers/real-ast-grep.ts";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});
const tempDir = (prefix = "odin-facts-js-test-") => {
	const dir = realPath(mkdtempSync(join(tmpdir(), prefix)));
	dirs.push(dir);
	return dir;
};

/** The facts of `sources` (`{ "<name>.<ext>": text }`) by name, from one real call. */
const read = (sources) => {
	const found = findAstGrep({ root: tempDir() });
	expect(found.why).toBeUndefined();
	const got = runJsFacts({
		bin: found.bin,
		sources: Object.entries(sources).map(([name, text]) => ({
			key: name,
			ext: name.split(".").at(-1),
			text,
		})),
	});
	expect(got.why).toBeUndefined();
	expect(got.calls).toBe(1);
	return got.files;
};

/** What the facts of `text` say of `title`, `text` read as a file of type `ext`. */
const answer = (text, title, ext = "ts") =>
	jsAnswer(read({ [`a.${ext}`]: text }).get(`a.${ext}`), title);
const placed = (lines, skipped = false) => ({
	status: "ok",
	value: { found: true, lines, skipped },
});
const ABSENT = { status: "ok", value: { found: false } };

describe("where a test is and how it is skipped (real ast-grep)", () => {
	itReal(
		"the installed ast-grep is the version the rules were checked against",
		() => {
			expect(findAstGrep({ root: tempDir() }).version).toBe(
				AST_GREP_CHECKED_VERSION,
			);
		},
		TIMEOUT,
	);

	itReal(
		"B10: every grammar places a test from its name to its last parenthesis",
		() => {
			const text = 'const a = 1;\nit("B1: y", () => {\n  a;\n});\n';
			const names = ["ts", "mts", "cts", "tsx", "js", "mjs", "cjs", "jsx"];
			const files = read(
				Object.fromEntries(names.map((ext) => [`a.${ext}`, text])),
			);
			for (const ext of names)
				expect(jsAnswer(files.get(`a.${ext}`), "B1: y"), ext).toEqual(
					placed([2, 4]),
				);
			expect(jsAnswer(files.get("a.ts"), "B2: other")).toEqual(ABSENT);
		},
		TIMEOUT,
	);

	itReal(
		"B11, B12: a test.skip or test.fixme call skips the scope it stands in",
		() => {
			const files = read({
				"own.ts":
					'test("B3: w", async ({ page }) => {\n  test.skip(isCI, "slow");\n  await page.goto("/");\n});\ntest("B3: free", () => {});\n',
				"group.ts":
					'test.describe("g", () => {\n  test.skip();\n  test("B4: a", () => {});\n});\ntest("B4: out", () => {});\n',
				"file.ts":
					'test.fixme(({ browserName }) => browserName === "webkit");\ntest("B4: b", () => {});\n',
				"guard.ts":
					'test("B4: c", () => {\n  if (isCI) test.skip();\n});\ntest("B4: d", () => {\n  test.slow();\n  test.fail();\n});\n',
			});
			const of = (name, title) => jsAnswer(files.get(name), title);
			expect(of("own.ts", "B3: w")).toEqual(placed([1, 4], "conditional"));
			expect(of("own.ts", "B3: free")).toEqual(placed([5, 5]));
			expect(of("group.ts", "B4: a")).toEqual(placed([3, 3], "unconditional"));
			expect(of("group.ts", "B4: out")).toEqual(placed([5, 5]));
			expect(of("file.ts", "B4: b")).toEqual(placed([2, 2], "conditional"));
			expect(of("guard.ts", "B4: c")).toEqual(placed([1, 3], "conditional"));
			expect(of("guard.ts", "B4: d")).toEqual(placed([4, 7]));
		},
		TIMEOUT,
	);

	itReal(
		"a skip call in a named function makes the scope around it unsure, never skipped",
		() => {
			const text =
				'const offline = () => {\n  test.skip();\n};\ntest("B4: a", () => {});\n';
			expect(answer(text, "B4: a")).toEqual({
				status: "unsure",
				why: "a skip in a named function at line 2 may skip it",
			});
		},
		TIMEOUT,
	);

	itReal(
		"B13, B14: tables, modifiers and the skips of enclosing describes",
		() => {
			const files = read({
				"a.ts": [
					'it.each([1, 2])("B5: adds %i", (n) => {',
					"  n;",
					"});",
					'it.each<number>([1])("B5: typed", () => {});',
					'it.each`a|b\n${1}|${2}`("B5: tagged", () => {});',
					'it.concurrent.skip("B6: c", () => {});',
					'it.skipIf(a).each([1])("B6: d", () => {});',
					'xdescribe("g", () => {',
					'  it("B6: e", () => {});',
					"});",
					'describe.skipIf(a)("g", () => {',
					'  it("B6: f", () => {});',
					"});",
					'test.fail("B6: g", () => {});',
				].join("\n"),
			});
			const of = (title) => jsAnswer(files.get("a.ts"), title);
			expect(of("B5: adds %i")).toEqual(placed([1, 3]));
			expect(of("B5: typed")).toEqual(placed([4, 4]));
			expect(of("B5: tagged")).toEqual(placed([5, 6]));
			expect(of("B6: c")).toEqual(placed([7, 7], "unconditional"));
			expect(of("B6: d")).toEqual(placed([8, 8], "conditional"));
			expect(of("B6: e")).toEqual(placed([10, 10], "unconditional"));
			expect(of("B6: f")).toEqual(placed([13, 13], "conditional"));
			expect(of("B6: g")).toEqual(placed([15, 15]));
		},
		TIMEOUT,
	);

	itReal(
		"a describe, a step, a hook, a comment and a string hold no test; a live copy wins over a skipped one",
		() => {
			const text = [
				'describe("B1: g", () => {});',
				'test.step("B1: s", () => {});',
				'// it("B1: c", () => {});',
				"const s = 'it(\"B1: q\", () => {})';",
				'it.skip("B1: twice", () => {});',
				'it("B1: twice", () => {});',
				"it('B1: it\\'s', () => {});",
			].join("\n");
			const file = read({ "a.ts": text }).get("a.ts");
			for (const title of ["B1: g", "B1: s", "B1: c", "B1: q"])
				expect(jsAnswer(file, title), title).toEqual(ABSENT);
			expect(jsAnswer(file, "B1: twice")).toEqual(placed([6, 6]));
			expect(jsAnswer(file, "B1: it's")).toEqual(placed([7, 7]));
			expect(jsAnswer(file, "B1: it\\'s")).toEqual(placed([7, 7]));
		},
		TIMEOUT,
	);

	itReal(
		"a template title is the text between its backticks, whatever its ${} parts hold",
		() => {
			// biome-ignore-start lint/suspicious/noTemplateCurlyInString: source text
			const nested = "B1: a ${n > 1 ? `${n} big` : `one`} box";
			const brace = 'B2: a ${open ? "{" : "}"} brace';
			// biome-ignore-end lint/suspicious/noTemplateCurlyInString: source text
			const text = `it(\`${nested}\`, () => {});\nit(\`${brace}\`, () => {});\n`;
			const file = read({ "a.ts": text }).get("a.ts");
			expect(jsAnswer(file, nested)).toEqual(placed([1, 1]));
			expect(jsAnswer(file, brace)).toEqual(placed([2, 2]));
			expect(file.tests.map((t) => t.filled)).toEqual([
				"B1: a ${x} box",
				"B2: a ${x} brace",
			]);
		},
		TIMEOUT,
	);

	itReal(
		"text before the test in other alphabets, a byte order mark and CRLF move no line",
		() => {
			const text =
				'\uFEFFconst a = "é ç 漢字 😀";\r\nit("B1: é", () => {\r\n});\r\n';
			expect(answer(text, "B1: é")).toEqual(placed([2, 3]));
		},
		TIMEOUT,
	);
});

describe("unsure is never a guess (real ast-grep)", () => {
	itReal(
		"B15: a chain it does not know, a title not written out",
		() => {
			const files = read({
				"chain.ts": 'it.retry(3)("B7: r", () => {});\n',
				"group.ts": 'describe.foo("g", () => { it("B7: in", () => {}); });\n',
				"name.ts":
					'const t = "B7: n";\nit(t, () => {});\nit("B7: " + x, () => {});\n',
			});
			expect(jsAnswer(files.get("chain.ts"), "B7: r")).toEqual({
				status: "unsure",
				why: "unknown chain it.retry",
			});
			expect(jsAnswer(files.get("group.ts"), "B7: in")).toEqual({
				status: "unsure",
				why: "unknown chain describe.foo",
			});
			expect(jsAnswer(files.get("name.ts"), "B7: n")).toEqual({
				status: "unsure",
				why: "the title of the test at line 2 is not written out",
				value: { found: false },
			});
		},
		TIMEOUT,
	);

	itReal(
		"a test named through a computed part is unsure, never absent",
		() => {
			const text = 'it["each"]([1])("B7: c", () => {});\n';
			expect(answer(text, "B7: c")).toEqual({
				status: "unsure",
				why: "unknown chain it.[…]",
			});
			// A long name before a part that is no name is read at once.
			const long = `it.${"a".repeat(60)}!("B7: l", () => {});\n`;
			expect(answer(long, "B7: l").status).toBe("unsure");
		},
		TIMEOUT,
	);

	itReal(
		"other calls on a test name are no unknown chain",
		() => {
			const text = [
				'test.info().annotations.push("x");',
				'context.route("**", () => {});',
				'test.use("x");',
				"const each = it.each([1]);",
				'it("B7: a", () => {});',
			].join("\n");
			const file = read({ "a.ts": text }).get("a.ts");
			expect(file.tests).toHaveLength(1);
			expect(jsAnswer(file, "B7: b")).toEqual(ABSENT);
		},
		TIMEOUT,
	);

	itReal(
		"B16, B17: code the grammar cannot read and a file it does not finish are unsure as a whole",
		() => {
			const files = read({
				"error.tsx": 'it("B8: broken", () => {\n  render(<div>);\n});\n',
				"open.ts": 'it("B8: open", () => {});\nif (a) {\n',
				"comment.ts": 'it("B8: note", () => {});\n/* never closed\n',
			});
			expect(jsAnswer(files.get("comment.ts"), "B8: note")).toEqual({
				status: "unsure",
				why: "ast-grep syntax error at line 2",
			});
			expect(jsAnswer(files.get("error.tsx"), "B8: broken")).toEqual({
				status: "unsure",
				why: "ast-grep syntax error at line 2",
			});
			expect(jsAnswer(files.get("open.ts"), "B8: open")).toEqual({
				status: "unsure",
				why: "ast-grep did not reach the end",
			});
		},
		TIMEOUT,
	);

	itReal(
		"an ast-grep-ignore comment hides nothing, and a title that holds the word keeps it",
		() => {
			const text = '// ast-grep-ignore\nit("B8: ast-grep-ignore", () => {});\n';
			expect(answer(text, "B8: ast-grep-ignore")).toEqual(placed([2, 2]));
		},
		TIMEOUT,
	);
});

describe("one call, and a call that fails", () => {
	const source = { key: "k", ext: "ts", text: 'it("a", () => {});\n' };
	const ran = (result) => ({
		status: 0,
		stdout: "[]",
		stderr: "",
		...result,
	});

	it("sources over the batch size go in more calls, and none is left out", () => {
		const seen = [];
		const spawn = (_bin, _args, { cwd }) => {
			seen.push(readdirSync(cwd).length);
			return ran();
		};
		const sources = ["a", "b", "c"].map((key) => ({ ...source, key }));
		const size = Buffer.byteLength(source.text);
		const got = runJsFacts({ bin: "x", sources, spawn, batchBytes: 2 * size });
		expect(seen).toEqual([2, 1]);
		expect(got.calls).toBe(2);
		expect([...got.files.keys()]).toEqual(["a", "b", "c"]);
	});

	it("the scan is read-only, by a rule file, in a temp folder that is removed", () => {
		let call;
		runJsFacts({
			bin: "x",
			sources: [source],
			spawn: (bin, args, { cwd }) => {
				call = {
					bin,
					args,
					cwd,
					text: readFileSync(join(cwd, "f0.ts"), "utf-8"),
				};
				return ran();
			},
		});
		expect(call.args[0]).toBe("scan");
		expect(call.args).not.toContain("--inline-rules");
		expect(call.cwd).toContain(TEMP_PREFIX.facts);
		expect(call.text.startsWith(source.text)).toBe(true);
		expect(existsSync(call.cwd)).toBe(false);
	});

	it.each([
		["a crash", { status: 2, stderr: "boom\nmore" }, "ast-grep exited 2: boom"],
		["no JSON", { stdout: "{not" }, "ast-grep printed no readable JSON"],
		["no list", { stdout: "{}" }, "ast-grep printed no readable JSON"],
		[
			"a hit with no place",
			{ stdout: '[{"ruleId":"call-TypeScript"}]' },
			"ast-grep printed no readable JSON",
		],
		[
			"a timeout",
			{ status: null, error: new Error("spawnSync x ETIMEDOUT") },
			"spawnSync x ETIMEDOUT",
		],
	])(
		"%s is broken for each file, never a file with no tests",
		(_name, result, why) => {
			const got = runJsFacts({
				bin: "x",
				sources: [source],
				spawn: () => ran(result),
			});
			expect(got.why).toBe(why);
			expect(jsAnswer(got.files.get("k"), "a")).toEqual({
				status: "broken",
				why,
			});
		},
	);
});

describe("which ast-grep runs", () => {
	const EXE = process.platform === "win32" ? ".exe" : "";
	const tool = (dir, name = "ast-grep") => {
		mkdirSync(dir, { recursive: true });
		const file = join(dir, `${name}${EXE}`);
		writeFileSync(file, "", { mode: 0o755 });
		return file;
	};
	const says = (stdout) => () => ({ status: 0, stdout, stderr: "" });
	const AST_GREP = says("ast-grep 0.44.0\n");
	const on = (...folders) => ({ PATH: folders.join(delimiter) });

	it("facts.astGrep in the config is a path, left out when not given", () => {
		const read = (facts) =>
			parseOdinConfig(JSON.stringify({ version: 1, facts })).facts;
		expect(read({ astGrep: "../tools/ast-grep" })).toEqual({
			shadow: false,
			astGrep: "../tools/ast-grep",
		});
		expect(read({})).not.toHaveProperty("astGrep");
		for (const value of ["", " ", 1, null])
			expect(() => read({ astGrep: value })).toThrow(
				`facts.astGrep must be a path to an ast-grep binary, got ${JSON.stringify(value)}`,
			);
	});

	it("B19: facts.astGrep outside the repository is used, before PATH", () => {
		const root = tempDir();
		const bin = tool(tempDir());
		const found = findAstGrep({
			root,
			configured: bin,
			env: on(join(tool(tempDir()), "..")),
			spawn: AST_GREP,
		});
		expect(found).toEqual({ bin, version: "0.44.0", how: "configured" });
	});

	it("B19: one inside the repository is refused, configured, on PATH or behind a link", () => {
		const root = tempDir();
		tool(join(root, "tools"));
		const outside = tempDir();
		symlinkSync(join(root, "tools"), join(outside, "bin"), "junction");
		const refused = (options) =>
			findAstGrep({
				root,
				env: on(),
				spawn: () => {
					throw new Error("run");
				},
				...options,
			});
		const configured = `tools/ast-grep${EXE}`;
		expect(refused({ configured })).toEqual({
			why: `ast-grep resolves inside the repository: ${configured}`,
		});
		expect(refused({ env: on(join(root, "tools")) }).why).toMatch(
			/^ast-grep resolves inside the repository: /,
		);
		expect(refused({ env: on(join(outside, "bin")) }).why).toMatch(
			/^ast-grep resolves inside the repository: /,
		);
	});

	it("sg is used only when it says it is ast-grep; a missing tool is named", () => {
		const root = tempDir();
		const folder = tempDir();
		const bin = tool(folder, "sg");
		const env = on(folder);
		expect(findAstGrep({ root, env, spawn: AST_GREP })).toEqual({
			bin,
			version: "0.44.0",
			how: "PATH",
		});
		expect(
			findAstGrep({ root, env, spawn: says("Usage: sg group\n") }),
		).toEqual({ why: "sg on PATH is not ast-grep" });
		expect(findAstGrep({ root, env: on(), spawn: AST_GREP })).toEqual({
			why: "no ast-grep or sg on PATH",
		});
		expect(
			findAstGrep({ root, configured: "../no/such", env, spawn: AST_GREP }),
		).toEqual({ why: "facts.astGrep ../no/such does not exist" });
	});
});
