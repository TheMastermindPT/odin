// tests/reprove-red-support.test.mjs: `--support <path>` (odin#6). A re-proof runs the
// slice's new tests against the base's code, so a changed test-support file keeps its
// base version (#17). A slice whose new test imports a helper it adds to a shared support
// module cannot be re-proved that way, so the call may name that helper with
// `--support <path>` (repeatable): it is written from the commit, printed as `support:`
// and recorded in `data.support_overlaid`, and every other changed support file stays
// at its base version, named in a `diagnostic: not overlaid:` line. Only a changed,
// committed support file of the run's language is accepted; any other path is a broken
// call naming the path and the rule. When a helper inside `src` is accepted is pinned in
// tests/reprove-red-src-support.test.mjs.
// The recorder stands in for the runner, except in the issue's repro, which runs real
// pytest in the zoo's shared venv (fixtures/zoo/python.mjs): without uv and a Python it
// skips, naming why, and with ODIN_ZOO_REQUIRE_PYTHON=1 (CI) it fails instead.

import { execFileSync } from "node:child_process";
import { readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
	cleanup,
	commitAll,
	drop,
	git,
	headerBody,
	lastLine,
	NODE,
	newRepo,
	put,
	RECORDER,
	runHelper,
	TEST_TIMEOUT,
	tempDir,
} from "./fixtures/reprove-red-harness.mjs";
import {
	pythonToolchain,
	sharedPytestVenv,
	venvPython,
} from "./fixtures/zoo/python.mjs";
import { odinIn, ZOO_TIMEOUT } from "./fixtures/zoo/repo.mjs";
import { validate } from "./helpers/json-schema.ts";
import { runOdin } from "./helpers/odin.ts";

afterEach(cleanup);

const base = (path) => `b:${path}\n`;
const changed = (path) => `c:${path}\n`;
const NOT_OVERLAID = (path) =>
	`diagnostic: not overlaid: ${path} (not a test file: support code runs at its base version)`;

/** A repository whose base commit holds the recorder and `files`; the slice commit then
    writes `slice` (`{ path: content }`) and removes `dropped`. */
const sliceRepo = (files, slice, dropped = []) => {
	const repo = newRepo();
	put(repo, "rec.mjs", RECORDER);
	for (const [path, content] of Object.entries(files)) put(repo, path, content);
	commitAll(repo, "base");
	for (const [path, content] of Object.entries(slice)) put(repo, path, content);
	for (const path of dropped) drop(repo, path);
	return { repo, slice: commitAll(repo, "slice") };
};

/** Every path of `paths` at its base and changed by the slice. */
const changedFrom = (paths) => ({
	files: Object.fromEntries(paths.map((path) => [path, base(path)])),
	slice: Object.fromEntries(paths.map((path) => [path, changed(path)])),
});

/** The re-proof arguments on `slice` with `options` and the recorder as the runner. */
const recArgs = (repo, slice, options, out) => [
	"--commit",
	slice,
	...options,
	"--",
	NODE,
	join(repo, "rec.mjs"),
	"--out",
	out,
	"{tests}",
	"--code",
	"1",
];

/** The helper on `slice` with `options`, run in `cwd` (default: the repository); `files`
    is every file the runner saw, with its content. */
const recRun = ({ repo, slice }, options = [], cwd = repo) => {
	const out = join(tempDir(), "out.json");
	const run = runHelper(recArgs(repo, slice, options, out), cwd);
	let files;
	try {
		files = JSON.parse(readFileSync(out, "utf-8")).files;
	} catch {
		files = undefined;
	}
	return { ...run, files };
};

const supports = (...paths) => paths.flatMap((path) => ["--support", path]);

describe("a named support file is overlaid; every other one keeps its base version", () => {
	it(
		"a JS run overlays a named page object and a named tests/ helper, and lists neither as not overlaid",
		() => {
			const PAGE = "e2e/pages/cart.page.ts";
			const HELPER = "tests/helpers.ts";
			const { files, slice } = changedFrom([PAGE, HELPER]);
			const s = sliceRepo(files, {
				...slice,
				"e2e/cart.spec.ts": changed("e2e/cart.spec.ts"),
			});

			const without = recRun(s);
			expect.soft(without.stderr).toBe("");
			expect
				.soft(headerBody(without.lines))
				.toEqual([
					"test: e2e/cart.spec.ts",
					NOT_OVERLAID(PAGE),
					NOT_OVERLAID(HELPER),
				]);
			expect.soft(without.files?.[PAGE]).toBe(base(PAGE));

			const run = recRun(s, supports(PAGE, HELPER));
			expect.soft(run.stderr).toBe("");
			expect
				.soft(headerBody(run.lines))
				.toEqual([
					"test: e2e/cart.spec.ts",
					`support: ${PAGE}`,
					`support: ${HELPER}`,
				]);
			expect.soft(run.files?.[PAGE]).toBe(changed(PAGE));
			expect.soft(run.files?.[HELPER]).toBe(changed(HELPER));
			expect.soft(lastLine(run.lines)).toBe("result: red");
		},
		TEST_TIMEOUT,
	);

	it(
		"with two changed support files and one named, the other runs at its base version and stays listed; a repeated path is one",
		() => {
			const { files, slice } = changedFrom([
				"tests/helpers.py",
				"tests/other_support.py",
			]);
			const s = sliceRepo(files, {
				...slice,
				"tests/test_mod.py": changed("tests/test_mod.py"),
			});
			const run = recRun(
				s,
				supports("tests/helpers.py", "tests\\helpers.py", "tests/helpers.py"),
			);
			expect.soft(run.stderr).toBe("");
			expect
				.soft(headerBody(run.lines))
				.toEqual([
					"test: tests/test_mod.py",
					"support: tests/helpers.py",
					NOT_OVERLAID("tests/other_support.py"),
				]);
			expect
				.soft(run.files?.["tests/helpers.py"])
				.toBe(changed("tests/helpers.py"));
			expect
				.soft(run.files?.["tests/other_support.py"])
				.toBe(base("tests/other_support.py"));
		},
		TEST_TIMEOUT,
	);

	it(
		"with --in, a path is from the run folder, or from the top folder when it starts with the run folder",
		() => {
			const { files, slice } = changedFrom(["sub/tests/helpers.py"]);
			const s = sliceRepo(files, {
				...slice,
				"sub/tests/test_mod.py": changed("sub/tests/test_mod.py"),
			});
			for (const path of ["tests/helpers.py", "sub/tests/helpers.py"]) {
				const run = recRun(s, ["--in", "sub", ...supports(path)]);
				expect.soft(run.stderr, path).toBe("");
				expect
					.soft(headerBody(run.lines), path)
					.toEqual([
						"test: sub/tests/test_mod.py",
						"support: sub/tests/helpers.py",
					]);
				expect
					.soft(run.files?.["tests/helpers.py"], path)
					.toBe(changed("sub/tests/helpers.py"));
			}
		},
		TEST_TIMEOUT,
	);
});

/** Support-shaped files inside a `src` folder, production code and a JS helper, each
    changed by the refusal slice. */
const SLICE_EXTRAS = [
	"src/demo/testing/utils.py",
	"src/demo/fixtures/store.py",
	"src/mocks/server.ts",
	"src/testing/clock.ts",
	"packages/app/src/testing/clock.ts",
	"src/cart.ts",
	"src/demo/tests/helpers.ts",
	"tests/helpers.ts",
];

/** A slice changing a Python test, its code under test, a helper, SLICE_EXTRAS and the
    entries `extra` stages (`(repo) => void`, run once the rest is staged). */
const refusalRepo = (extra = () => {}) => {
	const repo = newRepo();
	put(repo, "rec.mjs", RECORDER);
	for (const path of [
		"tests/helpers.py",
		"tests/untouched.py",
		"tests/old.py",
		"src/pkg/mod.py",
		"src/demo/test/utils.py",
	]) {
		put(repo, path, base(path));
	}
	commitAll(repo, "base");
	for (const path of [
		"tests/helpers.py",
		"tests/test_mod.py",
		"src/pkg/mod.py",
		"src/demo/test/utils.py",
		...SLICE_EXTRAS,
	]) {
		put(repo, path, changed(path));
	}
	drop(repo, "tests/old.py");
	git(repo, "add", "-A");
	extra(repo);
	git(repo, "commit", "-q", "-m", "slice");
	return { repo, slice: git(repo, "rev-parse", "HEAD") };
};

/** Stages `tests/link.py` as a symlink to `helpers.py`. */
const symlinkHelper = (repo) => {
	const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], {
		cwd: repo,
		input: "helpers.py",
		encoding: "utf-8",
	}).trim();
	git(
		repo,
		"update-index",
		"--add",
		"--cacheinfo",
		`120000,${blob},tests/link.py`,
	);
};

/** Stages `tests/vendored` as a submodule entry. */
const submoduleHelper = (repo) => {
	git(
		repo,
		"update-index",
		"--add",
		"--cacheinfo",
		`160000,${"1".repeat(40)},tests/vendored`,
	);
};

/** Makes the slice a JS run: it changes a `.test.ts` file, and no Python test. */
const jsOnly = (repo) => {
	drop(repo, "tests/test_mod.py");
	put(repo, "tests/a.test.ts", changed("tests/a.test.ts"));
	git(repo, "add", "-A");
};

/** The refusal of a file inside a `src` folder (reprove-red-src-support.test.mjs). */
const unnamed = (path, ...mentions) =>
	`--support ${path}: a file inside src is overlaid only when the slice's own approved contract names it (no slice file tells which contract: name it with --slice-file). If the application does not use it, add "  - Test support: \`${path}\`" under the behavior whose test needs it, and have the contract approved again. ${mentions.length ? `Mentioned in: ${mentions.join(", ")}` : "No other file mentions its name; Odin cannot rule out a use."}`;

const HELPER_IN_SRC = [
	"a JS helper in a test folder under src/, in a JS run",
	"src/demo/tests/helpers.ts",
	jsOnly,
	unnamed("src/demo/tests/helpers.ts", "tests/helpers.py", "tests/helpers.ts"),
];

describe("a --support path that is not a changed support file of the run is a broken call", () => {
	it.each([
		[
			"a path the commit did not touch",
			"tests/untouched.py",
			undefined,
			"--support tests/untouched.py: not changed by the commit",
		],
		[
			"production code under src/",
			"src/pkg/mod.py",
			undefined,
			unnamed("src/pkg/mod.py"),
		],
		[
			"a production file in a test folder under src/",
			"src/demo/test/utils.py",
			undefined,
			unnamed("src/demo/test/utils.py", "src/demo/testing/utils.py"),
		],
		[
			"a test file",
			"tests/test_mod.py",
			undefined,
			"--support tests/test_mod.py: not support code for this run (only changed test-support files can be overlaid)",
		],
		[
			"a deleted helper",
			"tests/old.py",
			undefined,
			"--support tests/old.py: cannot overlay a deleted entry",
		],
		[
			"a symlinked helper",
			"tests/link.py",
			symlinkHelper,
			"--support tests/link.py: cannot overlay a symlink entry",
		],
		[
			"a submodule entry",
			"tests/vendored",
			submoduleHelper,
			"--support tests/vendored: cannot overlay a submodule entry",
		],
		[
			"a path that leaves the repository",
			"../outside.py",
			undefined,
			"--support ../outside.py: path leaves the repository",
		],
		[
			"a Python support file in a JS run",
			"tests/helpers.py",
			jsOnly,
			"--support tests/helpers.py: not support code for this run (only changed test-support files can be overlaid)",
		],
		[
			"support code in a src testing folder, in a Python run",
			"src/demo/testing/utils.py",
			undefined,
			unnamed("src/demo/testing/utils.py", "src/demo/test/utils.py"),
		],
		[
			"support code in a src fixtures folder, in a Python run",
			"src/demo/fixtures/store.py",
			undefined,
			unnamed("src/demo/fixtures/store.py"),
		],
		[
			"a JS helper in a src mocks folder, in a JS run",
			"src/mocks/server.ts",
			jsOnly,
			unnamed("src/mocks/server.ts"),
		],
		[
			"a JS helper in a src testing folder, in a JS run",
			"src/testing/clock.ts",
			jsOnly,
			unnamed("src/testing/clock.ts", "packages/app/src/testing/clock.ts"),
		],
		[
			"a JS helper in a nested src testing folder, in a JS run",
			"packages/app/src/testing/clock.ts",
			jsOnly,
			unnamed("packages/app/src/testing/clock.ts", "src/testing/clock.ts"),
		],
		[
			"production code under src/, in a JS run",
			"src/cart.ts",
			jsOnly,
			unnamed("src/cart.ts"),
		],
		[
			"a test file, in a JS run",
			"tests/a.test.ts",
			jsOnly,
			"--support tests/a.test.ts: not support code for this run (only changed test-support files can be overlaid)",
		],
		HELPER_IN_SRC,
		[
			"a JS helper in a Python run",
			"tests/helpers.ts",
			undefined,
			"--support tests/helpers.ts: not support code for this run (only changed test-support files can be overlaid)",
		],
	])(
		"%s",
		(_, path, extra, message) => {
			const s = refusalRepo(extra);
			const run = recRun(s, supports(path));
			expect.soft(run.status).toBe(2);
			expect.soft(run.stdout).toBe("");
			expect.soft(run.stderr).toBe(`reprove-red: broken: ${message}\n`);
		},
		TEST_TIMEOUT,
	);

	it(
		"an absolute path inside the repository is taken from the top folder",
		() => {
			const s = refusalRepo();
			const run = recRun(s, supports(join(s.repo, "tests/helpers.py")));
			expect.soft(run.stderr).toBe("");
			expect.soft(run.lines).toContain("support: tests/helpers.py");
		},
		TEST_TIMEOUT,
	);

	it(
		"an absolute path through an aliased repository root resolves from the top folder without following in-repo links",
		() => {
			const s = refusalRepo();
			const via = join(tempDir(), "via");
			symlinkSync(s.repo, via, "junction");
			const run = recRun(s, supports(join(via, "tests/helpers.py")));
			expect.soft(run.stderr).toBe("");
			expect.soft(run.lines).toContain("support: tests/helpers.py");
			expect
				.soft(run.files?.["tests/helpers.py"])
				.toBe(changed("tests/helpers.py"));

			const deleted = join(via, "tests/old.py").replaceAll("\\", "/");
			const gone = recRun(s, supports(deleted));
			expect.soft(gone.status).toBe(2);
			expect
				.soft(gone.stderr)
				.toBe(
					`reprove-red: broken: --support ${deleted}: cannot overlay a deleted entry\n`,
				);

			symlinkSync(
				join(s.repo, "tests"),
				join(s.repo, "alias_tests"),
				"junction",
			);
			const aliased = join(via, "alias_tests/helpers.py").replaceAll("\\", "/");
			const inRepoLink = recRun(s, supports(aliased));
			expect.soft(inRepoLink.status).toBe(2);
			expect
				.soft(inRepoLink.stderr)
				.toBe(
					`reprove-red: broken: --support ${aliased}: not changed by the commit\n`,
				);
		},
		TEST_TIMEOUT,
	);

	it(
		"an absolute path outside the repository leaves it too, and a valid path does not save a bad one",
		() => {
			const s = refusalRepo();
			// The parser reads `\` as `/`, so the message names the path that way.
			const outside = join(tempDir(), "outside.py").replaceAll("\\", "/");
			const run = recRun(s, supports("tests/helpers.py", outside));
			expect.soft(run.status).toBe(2);
			expect
				.soft(run.stderr)
				.toBe(
					`reprove-red: broken: --support ${outside}: path leaves the repository\n`,
				);
		},
		TEST_TIMEOUT,
	);

	it(
		"odin reprove-red reads a refused path as broken, exit 2",
		() => {
			const s = refusalRepo();
			const res = runOdin(
				[
					"reprove-red",
					...recArgs(
						s.repo,
						s.slice,
						supports("tests/untouched.py"),
						join(tempDir(), "out.json"),
					),
				],
				s.repo,
			);
			expect.soft(res.status).toBe(2);
			expect
				.soft(res.json().summary)
				.toBe("--support tests/untouched.py: not changed by the commit");
		},
		TEST_TIMEOUT,
	);

	it(
		"rejects --link when it overlaps an overlaid --support path on a historical slice",
		() => {
			const s = sliceRepo(
				{},
				{
					"tests/a.test.mjs": changed("tests/a.test.mjs"),
					"tests/support_dir/helper.mjs": changed(
						"tests/support_dir/helper.mjs",
					),
				},
			);
			// Delete the support file in a later HEAD commit so tests/support_dir is
			// untracked at HEAD, then create an untracked file there in the checkout.
			drop(s.repo, "tests/support_dir/helper.mjs");
			commitAll(s.repo, "remove support_dir from HEAD");
			put(s.repo, "tests/support_dir/local.txt", "local\n");

			const run = recRun(s, [
				...supports("tests/support_dir/helper.mjs"),
				"--link",
				"tests/support_dir",
			]);
			expect.soft(run.status).toBe(2);
			expect.soft(run.stdout).toBe("");
			expect
				.soft(run.stderr)
				.toBe(
					"reprove-red: broken: link target overlaps overlaid path tests/support_dir/helper.mjs: tests/support_dir\n",
				);
		},
		TEST_TIMEOUT,
	);

	it.runIf(process.platform === "win32" || process.platform === "darwin")(
		"rejects a mixed-case --link when it overlaps an overlaid --support path on case-insensitive filesystems",
		() => {
			const s = sliceRepo(
				{},
				{
					"tests/a.test.mjs": changed("tests/a.test.mjs"),
					"tests/support_dir/helper.mjs": changed(
						"tests/support_dir/helper.mjs",
					),
				},
			);
			drop(s.repo, "tests/support_dir/helper.mjs");
			commitAll(s.repo, "remove support_dir from HEAD");
			put(s.repo, "tests/support_dir/local.txt", "local\n");

			const run = recRun(s, [
				...supports("tests/support_dir/helper.mjs"),
				"--link",
				"TESTS/support_dir",
			]);
			expect.soft(run.status).toBe(2);
			expect.soft(run.stdout).toBe("");
			expect
				.soft(run.stderr)
				.toBe(
					"reprove-red: broken: link target overlaps overlaid path tests/support_dir/helper.mjs: TESTS/support_dir\n",
				);
		},
		TEST_TIMEOUT,
	);
});

describe("odin reprove-red records the overlay in data.support_overlaid", () => {
	const schema = () => runOdin(["reprove-red", "--schema"]).json();

	it(
		"sorted, validated by the schema, and [] when nothing is overlaid",
		() => {
			const { files, slice } = changedFrom([
				"e2e/pages/cart.page.ts",
				"tests/helpers.ts",
			]);
			const s = sliceRepo(files, {
				...slice,
				"e2e/cart.spec.ts": changed("e2e/cart.spec.ts"),
			});
			const out = join(tempDir(), "out.json");
			const overlaid = runOdin(
				[
					"reprove-red",
					...recArgs(
						s.repo,
						s.slice,
						supports("tests/helpers.ts", "e2e/pages/cart.page.ts"),
						out,
					),
				],
				s.repo,
			).json();
			expect.soft(validate(overlaid, schema())).toEqual([]);
			expect
				.soft(overlaid.data?.support_overlaid)
				.toEqual(["e2e/pages/cart.page.ts", "tests/helpers.ts"]);
			expect
				.soft(overlaid.data?.copied)
				.toEqual([
					"test: e2e/cart.spec.ts",
					"support: e2e/pages/cart.page.ts",
					"support: tests/helpers.ts",
				]);

			const none = runOdin(
				["reprove-red", ...recArgs(s.repo, s.slice, [], out)],
				s.repo,
			).json();
			expect.soft(validate(none, schema())).toEqual([]);
			expect.soft(none.data?.support_overlaid).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a --repeat run and an --expect green run carry it too",
		() => {
			const { files, slice } = changedFrom(["tests/helpers.ts"]);
			const s = sliceRepo(files, {
				...slice,
				"tests/cart.test.ts": changed("tests/cart.test.ts"),
			});
			const out = join(tempDir(), "out.json");
			for (const options of [
				["--repeat", "2"],
				["--expect", "green"],
			]) {
				const env = runOdin(
					[
						"reprove-red",
						...recArgs(
							s.repo,
							s.slice,
							[...options, ...supports("tests/helpers.ts")],
							out,
						),
					],
					s.repo,
				).json();
				expect.soft(validate(env, schema()), options[0]).toEqual([]);
				expect
					.soft(env.data?.support_overlaid, options[0])
					.toEqual(["tests/helpers.ts"]);
			}
		},
		TEST_TIMEOUT,
	);

	it("odin reprove-red --help shows the repeatable option", () => {
		const help = runOdin(["reprove-red", "--help"]).json();
		expect(help.data.commands[0].usage).toContain("[--support <path>]...");
	});

	it("the schema requires support_overlaid as a list of paths", () => {
		const data = schema().oneOf.find(
			(branch) => branch.properties?.status?.const === "ok",
		)?.properties?.data;
		expect.soft(data?.required).toContain("support_overlaid");
		expect
			.soft(data?.properties?.support_overlaid)
			.toEqual({ type: "array", items: { type: "string" } });
	});
});

// ---- real pytest: the issue's repro ----

const TOOLCHAIN = pythonToolchain();
let venv;
beforeAll(() => {
	if (!TOOLCHAIN.unavailable) venv = sharedPytestVenv();
}, ZOO_TIMEOUT);
afterAll(() => venv?.remove());

/** The issue's slice: it adds `new_stub` to the shared `tests/helpers.py`, a test that
    imports it, and the code under test. */
const issueRepo = () => {
	const repo = newRepo();
	put(repo, "README.md", "base\n");
	put(repo, "tests/__init__.py", "");
	put(repo, "tests/helpers.py", "def old():\n    return 0\n");
	put(repo, "src/pkg/__init__.py", "");
	put(repo, "src/pkg/mod.py", "def value():\n    return 1\n");
	commitAll(repo, "base");
	put(
		repo,
		"tests/helpers.py",
		"def old():\n    return 0\n\n\ndef new_stub():\n    return 2\n",
	);
	put(repo, "src/pkg/mod.py", "def value():\n    return 2\n");
	put(
		repo,
		"tests/test_mod.py",
		"from pkg.mod import value\nfrom tests.helpers import new_stub\n\n\ndef test_x():\n    assert value() == new_stub()\n",
	);
	return { repo, slice: commitAll(repo, "slice") };
};

const ID = "tests/test_mod.py::test_x";

describe("real pytest: the issue's repro", () => {
	it(
		"without --support the helper is at its base version; with it the test fails on the behavior",
		(ctx) => {
			if (TOOLCHAIN.unavailable) ctx.skip(TOOLCHAIN.unavailable);
			const python = venvPython(venv.dir);
			const s = issueRepo();
			const call = (options) => [
				"--commit",
				s.slice,
				"--test",
				ID,
				...options,
				"--",
				python,
				"-m",
				"pytest",
				"-p",
				"no:cacheprovider",
				"--junitxml={report}",
				"{tests}",
			];

			const without = runHelper(call([]), s.repo);
			expect.soft(without.stderr).toBe("");
			expect.soft(without.lines).toContain(NOT_OVERLAID("tests/helpers.py"));
			expect.soft(without.lines).toContain(`test-result: failed-to-load ${ID}`);
			expect
				.soft(without.lines)
				.toContain(
					"load-error: ImportError: cannot import name 'new_stub' from 'tests.helpers' (un-overlaid test-support file tests/helpers.py: re-run with --support tests/helpers.py)",
				);
			expect
				.soft(lastLine(without.lines))
				.toBe(
					`result: broken: exit 4 (pytest: a file did not load): ERROR: found no collectors for ${ID.replaceAll("/", sep)}; ImportError: cannot import name 'new_stub' from 'tests.helpers' (un-overlaid test-support file tests/helpers.py: re-run with --support tests/helpers.py)`,
				);

			const run = runHelper(call(supports("tests/helpers.py")), s.repo);
			expect.soft(run.stderr).toBe("");
			expect.soft(run.lines).toContain("support: tests/helpers.py");
			expect
				.soft(run.lines.filter((line) => line.includes("not overlaid")))
				.toEqual([]);
			expect.soft(run.lines).toContain(`test-result: failed ${ID}`);
			expect.soft(lastLine(run.lines)).toBe("result: red");

			const cli = odinIn(s.repo, [
				"reprove-red",
				...call(supports("tests/helpers.py")),
			]);
			const envelope = cli.envelope();
			expect.soft(cli.status).toBe(0);
			expect.soft(envelope.verdict).toBe("acceptable");
			expect
				.soft(envelope.data?.support_overlaid)
				.toEqual(["tests/helpers.py"]);
			expect
				.soft(validate(envelope, runOdin(["reprove-red", "--schema"]).json()))
				.toEqual([]);
		},
		TEST_TIMEOUT,
	);
});

describe("issue #11: JS/TS un-overlaid support export cannot masquerade as red (import)", () => {
	it(
		"fails to load without --support and turns green against base once --support overlays the helper",
		() => {
			const s = sliceRepo(
				{
					"src/mod.mjs": "export const value = () => 2;\n",
					"tests/helpers.mjs": "export const old = () => 0;\n",
				},
				{
					"tests/helpers.mjs":
						"export const old = () => 0;\nexport const newStub = () => 2;\n",
					"tests/mod.test.mjs": [
						'import { value } from "../src/mod.mjs";',
						'import { newStub } from "./helpers.mjs";',
						"if (value() !== newStub()) process.exit(1);",
						"",
					].join("\n"),
				},
			);
			const missingExport =
				"SyntaxError: The requested module './helpers.mjs' does not provide an export named 'newStub'";
			const reportFile = join(tempDir(), "report.xml");
			writeFileSync(
				reportFile,
				`<?xml version="1.0" encoding="utf-8"?><testsuites><testsuite name="vitest"><testcase classname="tests/mod.test.mjs" name="tests/mod.test.mjs"><failure message="${missingExport}"/></testcase></testsuite></testsuites>`,
			);
			const withoutArgs = [
				"--commit",
				s.slice,
				"--",
				NODE,
				join(s.repo, "rec.mjs"),
				"--junitxml={report}",
				"--copy",
				reportFile,
				"{tests}",
				"--code",
				"1",
			];
			const expectedLoadLine = `tests/mod.test.mjs: ${missingExport} (un-overlaid test-support file tests/helpers.mjs: re-run with --support tests/helpers.mjs)`;

			const without = runHelper(withoutArgs, s.repo);
			expect.soft(without.stderr).toBe("");
			expect.soft(without.lines).toContain(NOT_OVERLAID("tests/helpers.mjs"));
			expect.soft(without.lines).toContain(`load-error: ${expectedLoadLine}`);
			expect.soft(lastLine(without.lines)).not.toBe("result: red (import)");
			expect.soft(lastLine(without.lines)).toBe("result: failed-to-load");

			const cliWithout = runOdin(["reprove-red", ...withoutArgs], s.repo);
			const envWithout = cliWithout.json();
			expect.soft(cliWithout.status).toBe(1);
			expect.soft(envWithout.verdict).toBe("changes-required");
			expect.soft(envWithout.data?.outcome).toBe("failed-to-load");
			expect.soft(envWithout.data?.load_errors).toEqual([expectedLoadLine]);

			const withSupport = runHelper(
				[
					"--commit",
					s.slice,
					...supports("tests/helpers.mjs"),
					"--",
					NODE,
					"{tests}",
				],
				s.repo,
			);
			expect.soft(withSupport.stderr).toBe("");
			expect.soft(withSupport.lines).toContain("support: tests/helpers.mjs");
			expect.soft(lastLine(withSupport.lines)).toBe("result: green");
		},
		TEST_TIMEOUT,
	);
});
