// tests/facts-js-decide.test.mjs: for JS/TS, ast-grep decides where a test is, whether it
// exists, its title and how it is skipped (skills/_shared/facts/js-decide.mjs, read through
// repo-view.mjs). The contract:
//
// D1 a slice with JS/TS tests and no usable ast-grep stops as a broken setup with the
//    reason and the install command: no finding, no pass. A slice without one never looks.
// D2 a file ast-grep cannot read is unchecked with the reason, never a missing test; a
//    proof in it is owed as a recorded run (tests/accept-unread.test.mjs).
// D3 a test not found in a file ast-grep read is missing or lost, also when the file has
//    computed titles: the finding then says how a contract names a test.
// D4 one start of ast-grep reads every file of a run, the shadow's too.
// D5 the ways Vitest, Jest, node:test and Playwright write a test all pass.

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
	AST_GREP_MIN_VERSION,
	astGrepInstall,
} from "../skills/_shared/ast-grep-tool.mjs";
import { jsFacts } from "../skills/_shared/facts/js-session.mjs";
import { runFactsShadow } from "../skills/_shared/facts/shadow.mjs";
import { testFacts } from "../skills/_shared/facts/test-facts.mjs";
import { alteredState, openStep } from "../skills/_shared/proof-state.mjs";
import { realPath } from "../skills/_shared/real-path.mjs";
import { locateIn, repoViews } from "../skills/_shared/repo-view.mjs";
import { runPreflight } from "../skills/_shared/slice-preflight.mjs";
import { spawnToolSync } from "../skills/_shared/spawn-tool.mjs";
import { gitPathDirs } from "./helpers/evidence.ts";
import { itReal } from "./helpers/real-ast-grep.ts";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PREFLIGHT = join(ROOT, "skills/_shared/slice-preflight.mjs");
const TIMEOUT = scaled(120_000);

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});
const tempDir = () => {
	const dir = realPath(mkdtempSync(join(tmpdir(), "odin-js-decide-")));
	dirs.push(dir);
	return dir;
};
const git = (repo, ...args) =>
	execFileSync("git", args, {
		cwd: repo,
		encoding: "utf-8",
		stdio: ["ignore", "pipe", "ignore"],
	}).trim();

const commit = (dir, files) => {
	for (const [path, text] of Object.entries(files)) {
		const file = join(dir, path);
		if (text === null) rmSync(file);
		else {
			mkdirSync(dirname(file), { recursive: true });
			writeFileSync(file, text);
		}
	}
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "--allow-empty", "-m", "x");
	return git(dir, "rev-parse", "HEAD");
};

/** A repository of two commits, the files `before` and the ones `after` puts (null for a
    deleted one): `{ dir, base, candidate }`. */
const history = (before, after) => {
	const dir = tempDir();
	git(dir, "init", "-q", "-b", "main");
	git(dir, "config", "user.email", "p@example.invalid");
	git(dir, "config", "user.name", "p");
	git(dir, "config", "core.autocrlf", "false");
	const base = commit(dir, { "readme.txt": "x\n", ...before });
	return { dir, base, candidate: commit(dir, after) };
};

const briefOf = (lines) => {
	const file = join(tempDir(), "brief.md");
	const text = ["### Test Contract: s1", "", ...lines, ""].join("\n");
	writeFileSync(file, text);
	return file;
};
const BY_ID = ["- **Behavior B1**: does a thing."];
const named = (title, path) => [
	...BY_ID,
	`  - Test: \`${title}\` in \`${path}\``,
];
const pin = (title, path) => [
	...named(title, path),
	"  - Expected red: none - refactor pin",
];

const optionsOf = ({ dir, base, candidate }, lines) => ({
	artifact: briefOf(lines),
	slice: "s1",
	base,
	candidate,
	cwd: dir,
});
/** The preflight of a slice under the contract `lines`. */
const check = (slice, lines, facts) =>
	runPreflight({ ...optionsOf(slice, lines), ...(facts ? { facts } : {}) });

const COMPUTED =
	"The file has tests with a computed title; a contract names a test by a written title or its `${...}` form";
const LIVE = 'it("B1: a", () => {});\n';
const NEW = { "a.test.ts": LIVE };

describe("D1: ast-grep is needed only where a slice has JS/TS tests", () => {
	const noTool = (root) => testFacts({ root, env: { PATH: "" } });

	it.each([
		["a test found by its id", BY_ID],
		["a named test", named("B1: a", "a.test.ts")],
		["a refactor pin", pin("B1: a", "a.test.ts")],
	])("%s stops the run with the reason and the command", (_name, lines) => {
		const slice = history({}, NEW);
		const run = () => check(slice, lines, noTool(slice.dir));
		expect(run).toThrow(
			`Odin needs ast-grep ${AST_GREP_MIN_VERSION} or newer to read JavaScript and TypeScript tests: none is on PATH. Install it outside the repository: ${astGrepInstall()}`,
		);
	});

	it(
		"the command line says it once, exits 2 and prints no result",
		() => {
			const { dir, base } = history({}, NEW);
			const PATH = gitPathDirs(
				String(process.env.PATH ?? process.env.Path),
			).join(process.platform === "win32" ? ";" : ":");
			const env = Object.fromEntries(
				Object.entries(process.env).filter(([key]) => !/^path$/i.test(key)),
			);
			const args = ["--artifact", briefOf(BY_ID), "--slice", "s1"];
			const run = spawnSync(
				process.execPath,
				[PREFLIGHT, ...args, "--base", base, "--candidate", "HEAD"],
				{ cwd: dir, encoding: "utf-8", env: { ...env, PATH } },
			);
			expect(run.status).toBe(2);
			expect(run.stdout).toBe("");
			expect(run.stderr).toMatch(
				/^slice-preflight: broken: Odin needs ast-grep [^\n]+\n$/,
			);
		},
		TIMEOUT,
	);

	it("a dev dependency of the repository is named, with why it does not count", () => {
		const slice = history({}, NEW);
		const bin = join(slice.dir, "node_modules", ".bin");
		mkdirSync(bin, { recursive: true });
		writeFileSync(join(bin, "ast-grep"), "", { mode: 0o755 });
		expect(() => check(slice, BY_ID, noTool(slice.dir))).toThrow(
			/node_modules\/\.bin\/ast-grep is inside the repository, .+ never runs it/,
		);
	});

	it("an ast-grep that is too old, or answers wrong, stops the run too", () => {
		const slice = history({}, NEW);
		const old = (version) => (_bin, args) => ({
			status: 0,
			stdout: args[0] === "--version" ? `ast-grep ${version}\n` : "[]",
			stderr: "",
		});
		const facts = jsFacts({
			root: slice.dir,
			configured: process.execPath,
			spawn: old("0.20.0"),
		});
		expect(() => check(slice, BY_ID, facts)).toThrow(
			`is 0.20.0, older than ${AST_GREP_MIN_VERSION}`,
		);
	});

	it.each([
		["crashes", { status: 101, stdout: "", stderr: "panicked\n" }, "panicked"],
		["reads the known line wrong", { stdout: "[]" }, "a known line wrong"],
		["cannot start", { status: null, error: new Error("EACCES") }, "EACCES"],
	])("a recent ast-grep that %s stops the run too", (_name, answer, why) => {
		const slice = history({}, NEW);
		const spawn = (_bin, args) =>
			args[0] === "--version"
				? { status: 0, stdout: "ast-grep 0.44.0\n", stderr: "" }
				: { status: 0, stderr: "", ...answer };
		const facts = jsFacts({
			root: slice.dir,
			configured: process.execPath,
			spawn,
		});
		expect(() => check(slice, BY_ID, facts)).toThrow(why);
		expect(() => check(slice, BY_ID, facts)).toThrow("Odin needs ast-grep");
	});

	it("a slice with no JS/TS test never looks for it and says nothing", () => {
		const text = "package a\n\nfunc TestB1(t *testing.T) {}\n";
		const slice = history({ "old.test.ts": LIVE }, { "a_test.go": text });
		const lines = [...BY_ID, "  - Test: `TestB1` in `a_test.go`"];
		const facts = noTool(slice.dir);
		const said = JSON.stringify(check(slice, lines, facts));
		expect(said).not.toMatch(/ast-grep/);
	});
});

describe("D2, D3: what cannot be told is unchecked, never missing (real ast-grep)", () => {
	const found = (after, lines, before = {}) =>
		check(history(before, after), lines);

	itReal(
		"a file with a syntax error",
		() => {
			const text = `${LIVE}const = ;\n`;
			for (const lines of [
				BY_ID,
				named("B1: a", "a.test.ts"),
				pin("B1: a", "a.test.ts"),
			]) {
				const got = found({ "a.test.ts": text }, lines);
				expect(got.findings).toEqual([]);
				expect(got.outcome).toBe("partial");
				expect(got.unchecked.join("\n")).toContain(
					"a.test.ts: ast-grep syntax error at line 2",
				);
			}
		},
		TIMEOUT,
	);

	itReal(
		"a test not found beside a computed title is a finding that tells how a contract names it",
		() => {
			const text = "for (const c of cases) it(c.name, () => {});\n";
			for (const [lines, finding] of [
				[BY_ID, "no-test-line: B1"],
				[
					named("B1: a", "a.test.ts"),
					"missing-test-title: B1 a.test.ts :: B1: a",
				],
				[
					pin("B1: a", "a.test.ts"),
					"refactor-pin-lost: B1 a.test.ts :: B1: a (title missing at candidate)",
				],
			]) {
				const got = found({ "a.test.ts": text }, lines);
				expect(got.findings).toEqual([`${finding}. ${COMPUTED}`]);
				expect(got.outcome).toBe("findings");
			}
		},
		TIMEOUT,
	);

	itReal(
		"a call with one argument is no test with a computed title",
		() => {
			const text = "const test = (v) => v;\ntest(value);\ntest(value,);\n";
			expect(found({ "a.test.ts": text }, BY_ID).findings).toEqual([
				"no-test-line: B1",
			]);
		},
		TIMEOUT,
	);

	itReal(
		"a pin of either kind in a file that cannot be read owes its green run",
		() => {
			const plain = [...named("B1: a", "a.test.ts")].concat(
				"  - Expected red: none - pin",
			);
			for (const lines of [plain, pin("B1: a", "a.test.ts")]) {
				const broken = found({ "a.test.ts": `${LIVE}const = ;\n` }, lines);
				expect(broken.reprovePin.join("\n")).toMatch(
					/^--expect green .*--test 'a\.test\.ts::B1: a'/,
				);
			}
			expect(found({ "a.test.ts": LIVE }, plain).reprovePin).toEqual([]);
		},
		TIMEOUT,
	);

	itReal(
		"with every title written out, a missing test is still a finding",
		() => {
			const text = 'it("other", () => {});\n';
			expect(found({ "a.test.ts": text }, BY_ID).findings).toEqual([
				"no-test-line: B1",
			]);
			const lines = named("B1: a", "a.test.ts");
			expect(found({ "a.test.ts": text }, lines).findings).toEqual([
				"missing-test-title: B1 a.test.ts :: B1: a",
			]);
			expect(found({ "a.test.ts": `// ${LIVE}` }, lines).findings).toEqual([
				"missing-test-title: B1 a.test.ts :: B1: a",
			]);
		},
		TIMEOUT,
	);

	/** What the slice made of the test `B1: a` of a.test.ts. */
	const altered = (before, after) => {
		const { dir, base, candidate } = history(
			{ "a.test.ts": before },
			{ "a.test.ts": after },
		);
		const views = repoViews(dir, base, candidate);
		const step = openStep({ root: dir, base, candidate, views });
		const state = alteredState(step, { file: "a.test.ts", test: "B1: a" });
		return { state, notes: views.base.facts.notes() };
	};
	const LOOP = "for (const c of cases) it(c, () => {});\n";

	itReal(
		"a deleted earlier test is lost, whatever other tests have computed titles",
		() => {
			expect(altered(LIVE, "").state).toEqual({ state: "lost" });
			expect(altered(LIVE + LOOP, LOOP).state).toEqual({ state: "lost" });
			expect(altered(LIVE, LOOP).state).toEqual({ state: "lost" });
			expect(altered(`${LIVE}const = ;\n`, LOOP).state).toEqual({
				state: "lost",
			});
			expect(altered(LIVE, `// ${LIVE}${LOOP}`).state).toEqual({
				state: "lost",
			});
		},
		TIMEOUT,
	);

	itReal(
		"one in a file that no longer parses is unread and unchecked, neither lost nor kept",
		() => {
			const { state, notes } = altered(LIVE, `${LIVE}const = ;\n`);
			expect(state).toEqual({ state: "touched", unscanned: "candidate" });
			expect(notes).toHaveLength(1);
			expect(notes[0].path).toBe("a.test.ts");
		},
		TIMEOUT,
	);

	itReal(
		"a new skip call inside an earlier test loses it",
		() => {
			const after = 'it("B1: a", () => {\n\ttest.skip();\n});\n';
			expect(altered('it("B1: a", () => {\n});\n', after).state).toEqual({
				state: "lost",
			});
		},
		TIMEOUT,
	);
});

describe("D4: one start for a whole run (real ast-grep)", () => {
	itReal(
		"both sides, the contract's files and the shadow share one scan and no version check",
		() => {
			const before = { "old.test.ts": LIVE, "a.test.ts": LIVE };
			const slice = history(before, {
				"a.test.ts": `${LIVE}it("B1: b", () => {});\n`,
				"b.spec.tsx": 'it("B2: c", () => {});\n',
			});
			const starts = [];
			const spawn = (bin, args, options) => {
				starts.push(args[0]);
				return spawnToolSync(bin, args, options);
			};
			const facts = jsFacts({ root: slice.dir, spawn });
			const lines = [
				...BY_ID,
				"- **Behavior B2**: is found by its id.",
				"- **Behavior B3**: pins.",
				"  - Test: `B1: a` in `old.test.ts`",
				"  - Expected red: none - refactor pin",
			];
			expect(check(slice, lines, facts).findings).toEqual([]);
			expect(starts).toEqual(["scan"]);
			runFactsShadow({ root: slice.dir, facts }, [
				{ path: "a.test.ts", title: "B1: a", source: LIVE },
			]);
			expect(starts).toEqual(["scan"]);
		},
		TIMEOUT,
	);
});

describe("D5: a correct test passes, however its runner writes it (real ast-grep)", () => {
	itReal(
		"by its id and as a named test",
		() => {
			// biome-ignore-start lint/suspicious/noTemplateCurlyInString: source text
			const forms = {
				vitest: 'it.concurrent("B1: a", { timeout: 9 }, async () => {});',
				each: 'it.each([[1], [2]])("B1: %i", (n) => {});',
				tagged: "it.each`n\n${1}`('B1: $n', ({ n }) => {});",
				if: 'it.runIf(isCI)("B1: a", () => {});',
				jest: 'describe("g", () => { test.failing("B1: a", () => {}); });',
				node: 'test("g", async (t) => { await t.test("B1: a", () => {}); });',
				nodeRequire: 'require("node:test").test("B1: a", () => {});',
				playwright:
					'test("B1: a", { tag: "@x" }, async ({ page }) => { test.skip(isCI, "slow"); });',
				describe:
					'test.describe("g", () => { test.use({}); test("B1: a", async () => {}); });',
				nested: "it(`B1: a ${n > 1 ? `${n} big` : `one`} box`, () => {});",
				wrapper: 'itSlow("B1: a", () => {}, 5);',
				fixture: 'adminTest("B1: a", async ({ admin }) => {});',
				quotes: "it('B1: it\\'s a', () => {});",
				jsx: 'it("B1: a", () => { render(<div>{"x"}</div>); });',
			};
			// biome-ignore-end lint/suspicious/noTemplateCurlyInString: source text
			const files = Object.fromEntries(
				Object.entries(forms).map(([name, text]) => [
					`${name}.test.tsx`,
					`${text}\n`,
				]),
			);
			const got = check(history({}, files), BY_ID);
			expect(got.findings).toEqual([]);
			expect(got.unchecked).toEqual([]);
			expect(got.outcome).toBe("clean");
			for (const name of Object.keys(forms))
				expect(got.reprove.join("\n"), name).toContain(
					`${name}.test.tsx::B1: `,
				);
			expect(got.reprove.join("\n")).toContain("`one`} box");
		},
		TIMEOUT,
	);

	itReal(
		"a pin that a condition inside it skips is told, not lost; one always skipped is lost",
		() => {
			const body = (skip) =>
				`test("B1: a", async ({ page }) => {\n\ttest.skip(${skip});\n});\n`;
			const run = (skip) =>
				check(
					history({}, { "a.test.ts": body(skip) }),
					pin("B1: a", "a.test.ts"),
				);
			const gated = run("isWebkit");
			expect(gated.findings).toEqual([]);
			expect(gated.diagnostics.join("\n")).toContain(
				"refactor pin B1 is skipped under a condition: a.test.ts :: B1: a",
			);
			expect(run("").findings).toEqual([
				"refactor-pin-lost: B1 a.test.ts :: B1: a (skipped at candidate)",
			]);
		},
		TIMEOUT,
	);

	itReal(
		"text the scanner takes for a test is none: ast-grep decides",
		() => {
			const { dir, base, candidate } = history({}, NEW);
			const { candidate: view } = repoViews(dir, base, candidate);
			expect(locateIn(view, "a.test.ts", "B1: a")).toEqual({
				ok: true,
				found: true,
				lines: [1, 1],
				text: 'it("B1: a", () => {})',
				skipped: false,
			});
			expect(locateIn(view, "a.test.ts", "B1: b")).toEqual({
				ok: true,
				found: false,
				commented: false,
			});
		},
		TIMEOUT,
	);
});
