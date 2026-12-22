// tests/odin-seam-fit.test.mjs — `odin seam-fit`, the read-only, offline spread check
// `/odin:design` runs on a predicted touch set. It measures modules, areas and (with a
// layer map) layers, and only asks "Slice 0: prep refactor?" (verdict uncertain, exit
// 0) when one of their thresholds is tripped. Co-change ripple misses ("likely also
// touched") are advisory: listed, never a trip. It never says
// changes-required. Input problems (both/neither input flag, a bad --from document, a
// path outside the repository, a bad --rev or layer map) are broken (exit 2). Real
// temporary git repositories; the command runs in-process (runCli, what bin/odin calls)
// and the schema and help go through the real bin/odin.

import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { REQUIRED_COMMANDS } from "../scripts/dev/smoke-copied-plugin.mjs";
import { realPath } from "../skills/_shared/real-path.mjs";
import { runCli } from "../src/cli.ts";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { validate } from "./helpers/json-schema.ts";
import { runOdin } from "./helpers/odin.ts";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);
const ASK = "Slice 0: prep refactor?";

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const tempDir = () => {
	const dir = realPath(mkdtempSync(join(tmpdir(), "odin-seam-fit-")));
	dirs.push(dir);
	return dir;
};

const repo = (options) => initRepo(join(tempDir(), "repo"), options);

const put = (dir, rel, text = "x\n") => {
	const path = join(dir, ...rel.split("/"));
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
	return path;
};

let serial = 0;
/** One commit changing every file in `files`. */
const commit = (dir, files) => {
	serial += 1;
	for (const file of files) put(dir, file, `v${serial}\n`);
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", `c${serial}`);
};

/** `odin seam-fit ...args` run in-process in `cwd`. */
const seamFit = (cwd, args) => {
	const { text, exitCode } = runCli(["seam-fit", ...args], { cwd });
	return { exitCode, envelope: JSON.parse(text) };
};

const expectBroken = ({ exitCode, envelope }, pattern) => {
	expect(exitCode).toBe(2);
	expect(envelope.status).toBe("broken");
	expect(envelope.verdict).toBe("broken");
	expect(envelope.data).toBeNull();
	expect(envelope.diagnostics[0]).toMatch(pattern);
};

const expectAcceptable = ({ exitCode, envelope }) => {
	expect(exitCode).toBe(0);
	expect(envelope.status).toBe("ok");
	expect(envelope.verdict).toBe("acceptable");
	expect(envelope.data.tripped).toEqual([]);
	expect(envelope.data).not.toHaveProperty("ask");
};

const expectUncertain = ({ exitCode, envelope }, tripped) => {
	expect(exitCode).toBe(0);
	expect(envelope.status).toBe("ok");
	expect(envelope.verdict).toBe("uncertain");
	expect(envelope.data.tripped).toEqual(tripped);
	expect(envelope.data.ask).toBe(ASK);
};

describe("odin seam-fit: spread metrics and the verdict", () => {
	it(
		"3 files in one folder with no co-change misses is acceptable",
		() => {
			const dir = repo();
			commit(dir, ["src/a/x.ts", "src/a/y.ts", "src/a/z.ts"]);
			const run = seamFit(dir, [
				"--paths",
				"src/a/x.ts",
				"src/a/y.ts",
				"src/a/z.ts",
			]);
			expectAcceptable(run);
			expect(run.envelope.data).toMatchObject({
				paths: ["src/a/x.ts", "src/a/y.ts", "src/a/z.ts"],
				new_paths: [],
				modules: ["src/a"],
				areas: ["src/a"],
				ripple: { status: "ok", misses: [] },
				layers: { status: "unknown", why: "no layer map" },
			});
			expect(run.envelope.data.summary_line).toBe(
				"seam-fit: 1 areas, 1 modules, likely also touched: none, layers: unknown",
			);
		},
		TIMEOUT,
	);

	it(
		"3 files directly in src/ are 1 area and 1 module; a root file is area and module .",
		() => {
			const dir = repo();
			commit(dir, ["src/cli.ts", "src/a.ts", "src/b.ts"]);
			const run = seamFit(dir, [
				"--paths",
				"src/cli.ts",
				"src/a.ts",
				"src/b.ts",
			]);
			expectAcceptable(run);
			expect(run.envelope.data.areas).toEqual(["src"]);
			expect(run.envelope.data.modules).toEqual(["src"]);
			const root = seamFit(dir, ["--paths", "f.txt"]).envelope.data;
			expect(root.modules).toEqual(["."]);
			expect(root.areas).toEqual(["."]);
		},
		TIMEOUT,
	);

	it(
		"areas keep the first 2 folders of the module, so areas never outnumber modules",
		() => {
			const dir = repo();
			const paths = ["src/a/x.ts", "src/a/b/y.ts", "src/a/b/c/z.ts", "w.ts"];
			const { data } = seamFit(dir, ["--paths", ...paths]).envelope;
			expect(data.modules).toEqual([".", "src/a", "src/a/b", "src/a/b/c"]);
			expect(data.areas).toEqual([".", "src/a"]);
			expect(data.areas.length).toBeLessThanOrEqual(data.modules.length);
		},
		TIMEOUT,
	);

	it(
		"4 areas trip max_areas (3): uncertain with the ask; 4 modules do not trip max_modules (6)",
		() => {
			const dir = repo();
			const run = seamFit(dir, [
				"--paths",
				"a/x.ts",
				"b/x.ts",
				"c/x.ts",
				"d/x.ts",
			]);
			expectUncertain(run, [{ metric: "areas", count: 4, max: 3 }]);
		},
		TIMEOUT,
	);

	it(
		"3 co-change misses from built history are listed with their confidence but never trip; thin history is a diagnostic",
		() => {
			const dir = repo();
			for (let i = 0; i < 2; i++) {
				commit(dir, ["src/a.ts", "lib/x.ts"]);
				commit(dir, ["src/a.ts", "lib/y.ts"]);
				commit(dir, ["src/a.ts", "lib/z.ts"]);
				commit(dir, ["src/a.ts", `lib/once${i}.ts`]);
			}
			const plain = seamFit(dir, ["--paths", "src/a.ts"]);
			expectAcceptable(plain);
			const miss = (file) => ({
				file,
				support: 2,
				confidence: 25,
				with: "src/a.ts",
			});
			expect(plain.envelope.data.ripple).toEqual({
				status: "ok",
				misses: [miss("lib/x.ts"), miss("lib/y.ts"), miss("lib/z.ts")],
			});
			expect(plain.envelope.data.summary_line).toBe(
				"seam-fit: 1 areas, 1 modules, likely also touched: lib/x.ts, lib/y.ts, lib/z.ts, layers: unknown",
			);
			expect(plain.envelope.diagnostics.join("\n")).toMatch(/thin history/);
		},
		TIMEOUT,
	);

	it(
		"tool-home neighbours (.odin/, .claude/, at any depth) are never ripple misses",
		() => {
			const dir = repo();
			for (let i = 0; i < 2; i++)
				commit(dir, [
					"src/a.ts",
					".odin/x.md",
					"pkg/.odin/y.md",
					".claude/settings.json",
					"lib/z.ts",
				]);
			const { data } = seamFit(dir, ["--paths", "src/a.ts"]).envelope;
			expect(data.ripple.misses.map((m) => m.file)).toEqual(["lib/z.ts"]);
		},
		TIMEOUT,
	);

	it(
		"a neighbour inside a predicted folder or glob is not a miss",
		() => {
			const dir = repo();
			for (let i = 0; i < 2; i++)
				commit(dir, ["src/a.ts", "lib/x.ts", "web/y.ts", "out/z.ts"]);
			const { data } = seamFit(dir, [
				"--paths",
				"src/a.ts",
				"lib/",
				"web/*.ts",
			]).envelope;
			expect(data.ripple.misses.map((m) => m.file)).toEqual(["out/z.ts"]);
		},
		TIMEOUT,
	);

	it(
		"a companion test of a predicted path is not a miss",
		() => {
			const dir = repo();
			for (let i = 0; i < 2; i++)
				commit(dir, ["src/cart.ts", "tests/cart.test.ts", "lib/x.ts"]);
			const { data } = seamFit(dir, ["--paths", "src/cart.ts"]).envelope;
			expect(data.ripple.misses.map((m) => m.file)).toEqual(["lib/x.ts"]);
		},
		TIMEOUT,
	);

	it(
		"a same-stem declaration file beside a predicted path is not a miss; one in another folder is",
		() => {
			const dir = repo();
			for (let i = 0; i < 2; i++)
				commit(dir, [
					"skills/_shared/lane.mjs",
					"skills/_shared/lane.d.mts",
					"src/a.ts",
					"src/a.d.ts",
					"src/b.d.cts",
					"types/lane.d.mts",
				]);
			const { data } = seamFit(dir, [
				"--paths",
				"skills/_shared/lane.mjs",
				"src/a.ts",
			]).envelope;
			expect(data.ripple.misses.map((m) => m.file)).toEqual([
				"src/b.d.cts",
				"types/lane.d.mts",
			]);
		},
		TIMEOUT,
	);

	it.runIf(process.platform === "win32")(
		"on Windows, a predicted glob covers a neighbour whatever the case",
		() => {
			const dir = repo();
			for (let i = 0; i < 2; i++)
				commit(dir, ["src/a.ts", "web/y.ts", "out/z.ts"]);
			const { data } = seamFit(dir, [
				"--paths",
				"src/a.ts",
				"WEB/*.TS",
			]).envelope;
			expect(data.ripple.misses.map((m) => m.file)).toEqual(["out/z.ts"]);
		},
		TIMEOUT,
	);

	it(
		"an unborn HEAD or no git at all leaves ripple unknown with a diagnostic; the verdict comes from the rest",
		() => {
			for (const dir of [repo({ unborn: true }), tempDir()]) {
				const run = seamFit(dir, ["--paths", "src/a/x.ts", "src/a/y.ts"]);
				expectAcceptable(run);
				expect(run.envelope.data.ripple.status).toBe("unknown");
				expect(run.envelope.data.ripple.why).toEqual(expect.any(String));
				expect(run.envelope.data.new_paths).toEqual([
					"src/a/x.ts",
					"src/a/y.ts",
				]);
				expect(run.envelope.data.summary_line).toBe(
					"seam-fit: 1 areas, 1 modules, likely also touched: unknown, layers: unknown",
				);
				expect(run.envelope.diagnostics.join("\n")).toMatch(/ripple unknown/);
			}
			const wide = seamFit(tempDir(), ["--paths", "a/x", "b/x", "c/x", "d/x"]);
			expectUncertain(wide, [{ metric: "areas", count: 4, max: 3 }]);
		},
		TIMEOUT,
	);

	it(
		"the unborn and non-git messages stay those two cases' own",
		() => {
			const unborn = seamFit(repo({ unborn: true }), ["--paths", "a.ts"]);
			expect(unborn.envelope.data.ripple.why).toBe("HEAD names no commit yet");
			const plain = seamFit(tempDir(), ["--paths", "a.ts"]);
			expect(plain.envelope.data.ripple.why).toBe("not a git repository");
		},
		TIMEOUT,
	);

	it(
		"git that cannot run (no git on PATH) is broken, never a folder outside git",
		() => {
			const dir = repo();
			commit(dir, ["src/a.ts"]);
			const saved = process.env.PATH;
			process.env.PATH = tempDir();
			try {
				expectBroken(
					seamFit(dir, ["--paths", "src/a.ts"]),
					/^broken: git cannot run: /,
				);
			} finally {
				process.env.PATH = saved;
			}
		},
		TIMEOUT,
	);

	it.each([
		["a corrupted HEAD file", (dir) => put(dir, ".git/HEAD", "garbage\n")],
		[
			"a branch ref holding no commit id",
			(dir) =>
				put(
					dir,
					`.git/refs/heads/${git(dir, "branch", "--show-current").trim()}`,
					"zzz\n",
				),
		],
	])(
		"%s is broken, never not-a-repository or unborn",
		(_name, corrupt) => {
			const dir = repo();
			commit(dir, ["src/a.ts"]);
			corrupt(dir);
			expectBroken(
				seamFit(dir, ["--paths", "src/a.ts"]),
				/^broken: git cannot read /,
			);
		},
		TIMEOUT,
	);

	it(
		"paths untracked at the revision are new_paths, counted but with no history",
		() => {
			const dir = repo();
			for (let i = 0; i < 2; i++) commit(dir, ["src/old.ts", "lib/x.ts"]);
			const run = seamFit(dir, ["--paths", "src/new1.ts", "src/new2.ts"]);
			expectAcceptable(run);
			expect(run.envelope.data.new_paths).toEqual([
				"src/new1.ts",
				"src/new2.ts",
			]);
			expect(run.envelope.data.modules).toEqual(["src"]);
			expect(run.envelope.data.ripple).toEqual({
				status: "unknown",
				why: "no tracked files with history",
			});
		},
		TIMEOUT,
	);

	it(
		"--rev reads tracked files and history at that revision",
		() => {
			const dir = repo();
			for (let i = 0; i < 2; i++) commit(dir, ["src/a.ts", "lib/x.ts"]);
			const before = git(dir, "rev-parse", "HEAD");
			commit(dir, ["src/b.ts"]);
			const { data } = seamFit(dir, [
				"--paths",
				"src/a.ts",
				"src/b.ts",
				"--rev",
				before,
			]).envelope;
			expect(data.rev).toBe(before);
			expect(data.new_paths).toEqual(["src/b.ts"]);
			expect(data.ripple.misses.map((m) => m.file)).toEqual(["lib/x.ts"]);
		},
		TIMEOUT,
	);

	it(
		"a folder or glob entry counts for modules and areas, has no history and gets a diagnostic",
		() => {
			const dir = repo();
			const run = seamFit(dir, ["--paths", "src/a/", "lib/b/*.ts"]);
			expectAcceptable(run);
			expect(run.envelope.data.paths).toEqual(["src/a/", "lib/b/*.ts"]);
			expect(run.envelope.data.modules).toEqual(["lib/b", "src/a"]);
			expect(run.envelope.data.ripple).toEqual({
				status: "unknown",
				why: "no tracked files with history",
			});
			const notes = run.envelope.diagnostics;
			const folderNote = (path) =>
				`${path}: a folder or glob: counted for modules, and for areas unless it is a test path, with no co-change history`;
			expect(notes).toContain(folderNote("src/a/"));
			expect(notes).toContain(folderNote("lib/b/*.ts"));
		},
		TIMEOUT,
	);
});

describe("odin seam-fit: test paths leave the area count", () => {
	it(
		"backend, frontend and an e2e spec are 2 areas, not 3: no trip, the spec in test_paths",
		() => {
			const dir = repo();
			const run = seamFit(dir, [
				"--paths",
				"backend/api/x.ts",
				"frontend/src/y.tsx",
				"tests/e2e/z.spec.ts",
			]);
			expectAcceptable(run);
			expect(run.envelope.data.areas).toEqual(["backend/api", "frontend/src"]);
			expect(run.envelope.data.test_paths).toEqual(["tests/e2e/z.spec.ts"]);
			expect(run.envelope.diagnostics).toContain(
				"test paths not counted as areas: tests/e2e/z.spec.ts",
			);
			expect(run.envelope.data.modules).toEqual([
				"backend/api",
				"frontend/src",
				"tests/e2e",
			]);
		},
		TIMEOUT,
	);

	it(
		"a flat src/ plus tests/ counts 1 area and reports tests/ in test_paths",
		() => {
			const run = seamFit(repo(), ["--paths", "src/", "tests/"]);
			expectAcceptable(run);
			expect(run.envelope.data.areas).toEqual(["src"]);
			expect(run.envelope.data.test_paths).toEqual(["tests/"]);
			expect(run.envelope.data.modules).toEqual(["src", "tests"]);
			expect(run.envelope.data.summary_line).toMatch(
				/^seam-fit: 1 areas, 2 modules,/,
			);
		},
		TIMEOUT,
	);

	it(
		"test folders, globs and files are each classified as tests; tests still count as modules",
		() => {
			const dir = repo();
			const tests = [
				"tests/e2e/",
				"tests/e2e/**",
				"tests/e2e/login.spec.ts",
				"src/foo.test.ts",
			];
			const run = seamFit(dir, ["--paths", "lib/a.ts", ...tests]);
			expect(run.envelope.data.areas).toEqual(["lib"]);
			expect(run.envelope.data.test_paths).toEqual([
				"src/foo.test.ts",
				"tests/e2e/",
				"tests/e2e/**",
				"tests/e2e/login.spec.ts",
			]);
			expect(run.envelope.diagnostics).toContain(
				"test paths not counted as areas: src/foo.test.ts, tests/e2e/, tests/e2e/**, tests/e2e/login.spec.ts",
			);
			expect(run.envelope.data.modules).toEqual(["lib", "src", "tests/e2e"]);
			const six = ["a/x.ts", "b/x.ts", "c/x.ts", "d/x.ts", "e/x.ts", "f/x.ts"];
			const wide = seamFit(dir, ["--paths", ...six, ...tests.slice(2)]);
			expect(wide.envelope.data.test_paths).toEqual([
				"src/foo.test.ts",
				"tests/e2e/login.spec.ts",
			]);
			expectUncertain(wide, [
				{ metric: "areas", count: 6, max: 3 },
				{ metric: "modules", count: 8, max: 6 },
			]);
		},
		TIMEOUT,
	);

	it(
		"a test beside its source leaves the source's area counted",
		() => {
			const run = seamFit(repo(), [
				"--paths",
				"src/cart.ts",
				"src/cart.test.ts",
				"lib/a.ts",
			]);
			expectAcceptable(run);
			expect(run.envelope.data.areas).toEqual(["lib", "src"]);
			expect(run.envelope.data.test_paths).toEqual(["src/cart.test.ts"]);
			expect(run.envelope.data.modules).toEqual(["lib", "src"]);
		},
		TIMEOUT,
	);

	// One row per isTestTree branch (source-vocab.mjs): [test path, its module].
	it.each([
		["src/foo.test.ts", "src"], // a .test. or .spec. file
		["web/__tests__/a.ts", "web/__tests__"], // a __tests__ tree
		["pkg/store_test.go", "pkg"], // a _test file (Go, Python, Ruby, Elixir)
		["app/test_models.py", "app"], // a Python test_ file
		["svc/UserTest.java", "svc"], // a JVM, C#, Swift or PHP Test file
		["models/user_spec.rb", "models"], // a Ruby _spec file
		["src/test/java/A.java", "src/test/java"], // the Maven/Gradle test tree
		["fixtures/y.json", "fixtures"], // a fixtures folder
		["__mocks__/m.ts", "__mocks__"], // a mocks folder
		["e2e/x.ts", "e2e"], // an e2e folder
		["testing/helpers.ts", "testing"], // a testing folder
		["tests/helpers.ts", "tests"], // a tests folder, no test name
		["spec/z.rb", "spec"], // a spec folder
		["test/", "test"], // a test folder entry
		["data/user.fixture.ts", "data"], // a fixture-named file
	])(
		"%s is a test path: out of the areas, in test_paths, still a module",
		(path, module) => {
			const dir = repo();
			const run = seamFit(dir, ["--paths", "lib/a.ts", path]);
			expectAcceptable(run);
			expect(run.envelope.data.areas).toEqual(["lib"]);
			expect(run.envelope.data.test_paths).toEqual([path]);
			expect(run.envelope.data.modules).toEqual(["lib", module].sort());
			const schema = runOdin(["seam-fit", "--schema"], dir).json();
			expect(validate(run.envelope, schema)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a set with no test path reports test_paths empty, with no test-paths diagnostic",
		() => {
			const run = seamFit(repo(), ["--paths", "src/a.ts", "lib/b.ts"]);
			expect(run.envelope.data.test_paths).toEqual([]);
			expect(run.envelope.diagnostics.join("\n")).not.toMatch(
				/test paths not counted as areas/,
			);
			expect(run.envelope.data.areas).toEqual(["lib", "src"]);
		},
		TIMEOUT,
	);
});

describe("odin seam-fit: thresholds from .odin/config.json", () => {
	it(
		"a .odin/config.json override trips as before, at the configured max",
		() => {
			const dir = repo();
			put(
				dir,
				".odin/config.json",
				JSON.stringify({
					version: 1,
					seam_fit: { max_areas: 2, max_modules: 4 },
				}),
			);
			const run = seamFit(dir, ["--paths", "a/x.ts", "b/x.ts", "c/x.ts"]);
			expectUncertain(run, [{ metric: "areas", count: 3, max: 2 }]);
			expect(run.envelope.data.thresholds).toEqual({
				max_areas: 2,
				max_modules: 4,
				max_layers: 2,
			});
			const five = ["a/", "b/", "c/x.ts", "d/x.ts", "tests/e2e/x.spec.ts"];
			expectUncertain(seamFit(dir, ["--paths", ...five]), [
				{ metric: "areas", count: 4, max: 2 },
				{ metric: "modules", count: 5, max: 4 },
			]);
		},
		TIMEOUT,
	);

	it(
		"a threshold of 0 trips on any count above 0; every check is count > max",
		() => {
			const dir = repo();
			put(
				dir,
				".odin/config.json",
				JSON.stringify({
					version: 1,
					seam_fit: { max_areas: 1, max_modules: 0 },
				}),
			);
			const run = seamFit(dir, ["--paths", "src/a.ts"]);
			expectUncertain(run, [{ metric: "modules", count: 1, max: 0 }]);
		},
		TIMEOUT,
	);

	it(
		"a bad seam_fit config is broken, never the defaults",
		() => {
			const dir = repo();
			put(
				dir,
				".odin/config.json",
				JSON.stringify({ version: 1, seam_fit: { max_areas: -1 } }),
			);
			expectBroken(
				seamFit(dir, ["--paths", "src/a.ts"]),
				/seam_fit\.max_areas must be a non-negative integer/,
			);
		},
		TIMEOUT,
	);
});

describe("odin seam-fit: layers", () => {
	it(
		"the longest matching prefix wins; unmatched paths are unlayered and add exactly 1 bucket",
		() => {
			const dir = repo();
			const map = put(
				tempDir(),
				"layers.json",
				JSON.stringify([
					{ name: "core", paths: ["src"] },
					{ name: "cli", paths: ["src/cli/"] },
				]),
			);
			const run = seamFit(dir, [
				"--paths",
				"src/cli/a.ts",
				"src/x.ts",
				"docs/r.md",
				"notes/s.md",
				"--layers",
				map,
			]);
			expect(run.envelope.data.layers).toEqual({
				status: "ok",
				count: 3,
				buckets: [
					{ name: "core", paths: ["src/x.ts"] },
					{ name: "cli", paths: ["src/cli/a.ts"] },
				],
				unlayered: ["docs/r.md", "notes/s.md"],
			});
			expectUncertain(run, [
				{ metric: "areas", count: 4, max: 3 },
				{ metric: "layers", count: 3, max: 2 },
			]);
			expect(run.envelope.data.summary_line).toMatch(/, layers: 3$/);
		},
		TIMEOUT,
	);

	it(
		"a missing, unreadable, non-JSON or malformed layer map is broken",
		() => {
			const dir = repo();
			const tmp = tempDir();
			const bad = (text) => put(tmp, `l${(serial += 1)}.json`, text);
			for (const [map, pattern] of [
				[join(tmp, "absent.json"), /cannot read --layers/],
				[tmp, /cannot read --layers/],
				[bad("{ nope"), /not valid JSON/],
				[bad(JSON.stringify({ name: "x" })), /must be a list/],
				[bad(JSON.stringify([{ name: "x", paths: [] }])), /layer 0 malformed/],
				[
					bad(JSON.stringify([{ name: "", paths: ["a"] }])),
					/layer 0 malformed/,
				],
				[
					bad(JSON.stringify([{ name: "x", paths: [" "] }])),
					/layer 0 malformed/,
				],
			])
				expectBroken(
					seamFit(dir, ["--paths", "src/a.ts", "--layers", map]),
					pattern,
				);
		},
		TIMEOUT,
	);
});

describe("odin seam-fit: the --from document", () => {
	const DOC = [
		"# Design",
		"",
		"- `src/not-this.ts` (before the heading)",
		"",
		"## Predicted Touch Set",
		"",
		"- `src/a.ts` — calls `helper()` in `src/other.ts`",
		"* `src/b.ts`",
		"- plain prose with no leading token `src/skip.ts`",
		"",
		"```md",
		"## Predicted Touch Set",
		"- `src/fenced.ts`",
		"```",
		"",
		"### Sub heading stays in the section",
		"",
		"- `src/c.ts`",
		"",
		"## Next",
		"",
		"- `src/after.ts`",
	].join("\n");

	it(
		"takes only the first backticked token of each item under the heading, outside fences",
		() => {
			const dir = repo();
			const doc = put(tempDir(), "brief.md", DOC);
			const run = seamFit(dir, ["--from", doc]);
			expect(run.envelope.status).toBe("ok");
			expect(run.envelope.data.paths).toEqual([
				"src/a.ts",
				"src/b.ts",
				"src/c.ts",
			]);
		},
		TIMEOUT,
	);

	it(
		"a level-3 heading works, and its section ends at the next heading of level 3 or less",
		() => {
			const dir = repo();
			const doc = put(
				tempDir(),
				"brief.md",
				"### Predicted Touch Set  \n- `a/x.ts`\n#### deeper\n- `a/y.ts`\n### Other\n- `b/z.ts`\n",
			);
			expect(seamFit(dir, ["--from", doc]).envelope.data.paths).toEqual([
				"a/x.ts",
				"a/y.ts",
			]);
		},
		TIMEOUT,
	);

	it(
		"no heading, a heading only inside a fence, no items, or a missing file is broken",
		() => {
			const dir = repo();
			const tmp = tempDir();
			expectBroken(
				seamFit(dir, ["--from", put(tmp, "a.md", "# x\n- `src/a.ts`\n")]),
				/no "Predicted Touch Set" heading/,
			);
			expectBroken(
				seamFit(dir, [
					"--from",
					put(tmp, "b.md", "```\n## Predicted Touch Set\n- `src/a.ts`\n```\n"),
				]),
				/no "Predicted Touch Set" heading/,
			);
			expectBroken(
				seamFit(dir, [
					"--from",
					put(tmp, "c.md", "## Predicted Touch Set\n\nnone yet\n"),
				]),
				/no predicted paths/,
			);
			expectBroken(
				seamFit(dir, ["--from", join(tmp, "absent.md")]),
				/cannot read --from/,
			);
		},
		TIMEOUT,
	);
});

describe("odin seam-fit: path input", () => {
	it(
		"both or neither input flag is broken",
		() => {
			const dir = repo();
			const doc = put(tempDir(), "d.md", "## Predicted Touch Set\n- `a.ts`\n");
			expectBroken(seamFit(dir, []), /exactly one of --paths or --from/);
			expectBroken(
				seamFit(dir, ["--paths", "a.ts", "--from", doc]),
				/exactly one of --paths or --from/,
			);
			expectBroken(seamFit(dir, ["a.ts"]), /exactly one of --paths or --from/);
		},
		TIMEOUT,
	);

	it(
		"a path outside the repository, absolute or climbing with .., is broken",
		() => {
			const dir = repo();
			const outside = put(tempDir(), "x.ts");
			expectBroken(
				seamFit(dir, ["--paths", outside]),
				/outside the repository/,
			);
			expectBroken(
				seamFit(dir, ["--paths", "src/../../x.ts"]),
				/outside the repository/,
			);
			const inside = seamFit(dir, ["--paths", join(dir, "src", "a.ts")]);
			expect(inside.envelope.data.paths).toEqual(["src/a.ts"]);
		},
		TIMEOUT,
	);

	it(
		"backslashes become slashes, a leading ./ is dropped and duplicates collapse",
		() => {
			const dir = repo();
			const { data } = seamFit(dir, [
				"--paths",
				"src\\a\\x.ts",
				"./src/b.ts",
				"src/a/x.ts",
			]).envelope;
			expect(data.paths).toEqual(["src/a/x.ts", "src/b.ts"]);
		},
		TIMEOUT,
	);

	it.runIf(process.platform === "win32")(
		"on Windows, duplicates collapse case-insensitively onto the tracked casing",
		() => {
			const dir = repo();
			commit(dir, ["src/Cart.ts"]);
			const { data } = seamFit(dir, [
				"--paths",
				"SRC/cart.ts",
				"src/Cart.ts",
				"src/CART.TS",
			]).envelope;
			expect(data.paths).toEqual(["src/Cart.ts"]);
			expect(data.new_paths).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"an explicit --rev that names no commit is broken",
		() => {
			expectBroken(
				seamFit(repo(), ["--paths", "a.ts", "--rev", "no-such-rev"]),
				/--rev no-such-rev does not name a commit/,
			);
			expectBroken(
				seamFit(repo({ unborn: true }), ["--paths", "a.ts", "--rev", "HEAD"]),
				/--rev HEAD does not name a commit/,
			);
		},
		TIMEOUT,
	);
});

describe("odin seam-fit: schema, help and design prose", () => {
	it(
		"--schema validates acceptable, uncertain, ripple-unknown, layered and broken envelopes",
		() => {
			const schemaRun = runOdin(["seam-fit", "--schema"]);
			expect(schemaRun.status).toBe(0);
			const schema = schemaRun.json();
			const dir = repo();
			for (let i = 0; i < 2; i++) commit(dir, ["src/a.ts", "lib/x.ts"]);
			const map = put(
				tempDir(),
				"l.json",
				JSON.stringify([{ name: "core", paths: ["src"] }]),
			);
			const envelopes = [
				seamFit(dir, ["--paths", "src/a.ts"]).envelope,
				seamFit(dir, ["--paths", "a/x", "b/x", "c/x"]).envelope,
				seamFit(dir, ["--paths", "src/a.ts", "docs/", "--layers", map])
					.envelope,
				seamFit(repo({ unborn: true }), ["--paths", "a.ts"]).envelope,
				seamFit(dir, []).envelope,
			];
			for (const envelope of envelopes)
				expect(validate(envelope, schema), envelope.summary).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"odin --help and the copied-plugin smoke list seam-fit",
		() => {
			const help = runOdin(["--help"]).json();
			expect(help.data.commands.map((c) => c.name)).toContain("seam-fit");
			expect(REQUIRED_COMMANDS).toContain("seam-fit");
		},
		TIMEOUT,
	);

	const TRIP_ONLY_ASKS =
		"A seam-fit trip only asks whether a prep refactor slice is worth doing; it never requires splitting a cohesive slice.";

	it("design SKILL.md carries the seam-fit steps verbatim, in place", () => {
		const skill = readFileSync(
			new URL("../skills/design/SKILL.md", import.meta.url),
			"utf-8",
		);
		const step1 =
			"6. List the predicted touch set (affected source and test paths) and run `odin seam-fit --paths <paths...>` (or `odin seam-fit --from <doc>` against a `## Predicted Touch Set` bullet list of backticked paths; pass `--layers <layers.json>` when an approved layer map exists). If `ripple` lists likely-also-touched files that belong in this change, add them to the predicted set and rerun `odin seam-fit` once before moving on. Keep its one-line summary for step 2 and any mechanism-scout brief.";
		const step2 =
			'- When `odin seam-fit` returns `uncertain`, decide whether a prep refactor should come first. Ask the developer "Slice 0: prep refactor?" only when you recommend yes, before confirming the approach, and show the tripped spread metrics (areas, modules, or layers), any remaining likely-also-touched files and your reason. Otherwise ask nothing: record the `seam-fit:` line and your reason in Developer Context as your own choice, show both in the summary that confirms the approach, and go on. When you asked, record the answer in Developer Context and Decisions; if the developer declines, do not re-ask for the same predicted touch set. Pass the `seam-fit:` summary line into the mechanism-scout brief when the scout runs.';
		const lines = skill.split("\n");
		const five = lines.findIndex((line) =>
			line.startsWith("5. Reuse valid upstream findings."),
		);
		expect(lines.indexOf("## 1. Ground The Request")).toBeLessThan(five);
		expect(lines.slice(five + 1, five + 4)).toEqual([
			step1,
			"",
			expect.stringMatching(/^Done when the next architectural choice/),
		]);
		expect(skill).toContain(
			// The pin-first sentence (tests/refactor-pin-prose.test.mjs), then the
			// trip-only-asks sentence, close the bullet.
			`\n${step2} If the developer chooses yes, author Slice 0 as a pin-first prep refactor whose behaviors use \`Expected red: none — refactor pin\`. ${TRIP_ONLY_ASKS}\n- In the normal lane (**Lanes**), when the next slice adds or changes a load-bearing mechanism`,
		);
	});
});
