// tests/reprove-red-link-deps.test.mjs: odin#67: a `--link` folder is never changed by
// a re-proof. A run whose base holds other dependency manifests than the working tree
// (the files the linked folder was installed from) is a broken call before anything is
// built, a run that writes through a link anyway is broken, and the scratch copy's
// removal never follows a link into a real folder. The "package manager" is a node
// stand-in (PM) that writes through the link the way an install does, never a real one.

import {
	existsSync,
	lstatSync,
	readFileSync,
	readlinkSync,
	symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openReprove } from "../skills/_shared/reprove-red.mjs";
import {
	cleanup,
	commitAll,
	NODE,
	newRepo,
	put,
	runHelper,
	TEST_TIMEOUT,
	tempDir,
} from "./fixtures/reprove-red-harness.mjs";

afterEach(cleanup);

const ENTRY = "@fake/pkg";
const DEP = "export const from = 'real';\n";

// The package-manager stand-in, committed as `pm.mjs`. `--swap <entry>` replaces
// `node_modules/<entry>` (through the link) with a link into the run folder, as a
// reinstall from another manifest does; `--escape <dir>` leaves a link to `dir` in the
// run folder; `--mark <file>` writes that file, so a test sees it ran; each `--write
// <path>` rewrites that file of the run folder; `--replace <entry>` removes the folder
// `node_modules/<entry>` and makes a new one with the same `index.mjs` (a package swap
// that keeps every name and kind). Exits 1 (red).
const PM = `import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
const args = process.argv.slice(2);
const opt = (name) => {
	const at = args.indexOf(name);
	return at < 0 ? undefined : args[at + 1];
};
if (opt("--mark")) writeFileSync(opt("--mark"), "ran\\n");
const swap = opt("--swap");
if (swap) {
	const store = join(process.cwd(), ".pm-store", swap);
	mkdirSync(store, { recursive: true });
	writeFileSync(join(store, "index.mjs"), "export const from = 'scratch';\\n");
	const at = join(process.cwd(), "node_modules", swap);
	rmSync(at, { recursive: true, force: true });
	mkdirSync(dirname(at), { recursive: true });
	symlinkSync(store, at, "junction");
}
const replace = opt("--replace");
if (replace) {
	const at = join(process.cwd(), "node_modules", replace);
	rmSync(at, { recursive: true, force: true });
	mkdirSync(at, { recursive: true });
	writeFileSync(join(at, "index.mjs"), ${JSON.stringify(DEP)});
}
for (const [at, arg] of args.entries()) {
	if (arg !== "--write") continue;
	const file = join(process.cwd(), args[at + 1]);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, "rewritten\\n");
}
if (opt("--escape")) symlinkSync(opt("--escape"), join(process.cwd(), "out-link"), "junction");
process.exit(1);
`;

/** A repository whose base holds the stand-in and `files` at `pkg` (the run folder,
    "" for the top), with an installed `node_modules/@fake/pkg` there in the working
    tree (git-ignored). */
const depRepo = (pkg = "", files = {}) => {
	const repo = newRepo();
	const at = (path) => (pkg ? `${pkg}/${path}` : path);
	put(repo, ".gitignore", "node_modules/\n");
	put(repo, at("pm.mjs"), PM);
	put(repo, at("package.json"), '{"name":"t"}\n');
	for (const [path, content] of Object.entries(files)) put(repo, path, content);
	const base = commitAll(repo, "base");
	put(repo, at(`node_modules/${ENTRY}/index.mjs`), DEP);
	return { repo, base, at };
};

/** The real installed entry: its content, and whether it is still a plain folder. */
const realEntry = (repo, pkg = "") => {
	const dir = join(repo, pkg, "node_modules", ENTRY);
	const file = join(dir, "index.mjs");
	return {
		folder: existsSync(dir) && !lstatSync(dir).isSymbolicLink(),
		content: existsSync(file) ? readFileSync(file, "utf-8") : undefined,
	};
};

/** The helper on `commit` with `--link node_modules`, the stand-in swapping the entry. */
const linkedRun = (repo, commit, { pkg = "", mark, extra = [] } = {}) =>
	runHelper(
		[
			"--commit",
			commit,
			...(pkg ? ["--in", pkg] : []),
			"--link",
			"node_modules",
			"--",
			NODE,
			"pm.mjs",
			"--swap",
			ENTRY,
			...(mark ? ["--mark", mark] : []),
			...extra,
			"{tests}",
		],
		repo,
	);

const INTACT = { folder: true, content: DEP };

describe("--link and changed dependencies (odin#67)", () => {
	it(
		"a slice that changes the linked folder's package.json is broken before the command runs, and the real folder is unchanged",
		() => {
			const { repo, at } = depRepo("web");
			put(repo, at("package.json"), '{"name":"t","scripts":{"x":"y"}}\n');
			put(repo, at("tests/a.test.mjs"), "export {};\n");
			const slice = commitAll(repo, "slice");
			const mark = join(tempDir(), "ran");
			const run = linkedRun(repo, slice, { pkg: "web", mark });
			expect.soft(run.status).toBe(2);
			expect.soft(run.stdout).toBe("");
			expect
				.soft(run.stderr)
				.toMatch(
					/^reprove-red: broken: dependencies changed: web\/package\.json; --link node_modules is unsafe at this base/,
				);
			expect.soft(existsSync(mark), "the command never ran").toBe(false);
			expect(realEntry(repo, "web")).toEqual(INTACT);
		},
		TEST_TIMEOUT,
	);

	it(
		"a changed lockfile in a folder above the linked folder's package is broken; a sibling package's manifest is not",
		() => {
			const { repo, at } = depRepo("web", {
				"pnpm-lock.yaml": "lockfileVersion: 9\n",
				"api/package.json": '{"name":"api"}\n',
			});
			put(repo, "pnpm-lock.yaml", "lockfileVersion: 9\n# changed\n");
			put(repo, at("tests/a.test.mjs"), "export {};\n");
			const locked = commitAll(repo, "lockfile");
			const run = linkedRun(repo, locked, { pkg: "web" });
			expect.soft(run.status).toBe(2);
			expect
				.soft(run.stderr)
				.toMatch(
					/^reprove-red: broken: dependencies changed: pnpm-lock\.yaml; --link node_modules is unsafe/,
				);
			expect.soft(realEntry(repo, "web")).toEqual(INTACT);

			put(repo, "api/package.json", '{"name":"api","version":"2.0.0"}\n');
			put(repo, at("tests/b.test.mjs"), "export {};\n");
			const sibling = commitAll(repo, "sibling");
			const plain = runHelper(
				[
					"--commit",
					sibling,
					"--in",
					"web",
					"--link",
					"node_modules",
					"--",
					NODE,
					"pm.mjs",
					"{tests}",
				],
				repo,
			);
			expect.soft(plain.stderr).toBe("");
			expect
				.soft(plain.lines)
				.toContain("diagnostic: dependencies changed: api/package.json");
			expect(plain.lines.at(-1)).toBe("result: red");
		},
		TEST_TIMEOUT,
	);

	it(
		"a working tree whose manifest differs from the base is broken even when the slice left it alone",
		() => {
			const { repo } = depRepo();
			put(repo, "tests/a.test.mjs", "export {};\n");
			const slice = commitAll(repo, "slice");
			put(repo, "package.json", '{"name":"t","version":"3.0.0"}\n');
			const run = linkedRun(repo, slice);
			expect.soft(run.status).toBe(2);
			expect
				.soft(run.stderr)
				.toMatch(
					/^reprove-red: broken: dependencies changed: package\.json; --link node_modules is unsafe/,
				);
			expect(realEntry(repo)).toEqual(INTACT);
		},
		TEST_TIMEOUT,
	);

	it(
		"a run that writes through the link with unchanged dependencies is broken and names the changed entry",
		() => {
			const { repo } = depRepo();
			put(repo, "tests/a.test.mjs", "export {};\n");
			const slice = commitAll(repo, "slice");
			const run = linkedRun(repo, slice);
			expect.soft(run.status).toBe(2);
			expect.soft(run.stdout).toBe("");
			expect
				.soft(run.stderr)
				.toMatch(
					/^reprove-red: broken: linked folder changed by the run: node_modules \(@fake \(modified\), @fake\/pkg\)/,
				);
		},
		TEST_TIMEOUT,
	);
});

describe("scratch removal and links (odin#67)", () => {
	it(
		"removing the scratch copy never follows the placed link or a link the run left into a real folder",
		() => {
			const { repo } = depRepo();
			put(repo, "tests/a.test.mjs", "export {};\n");
			const slice = commitAll(repo, "slice");
			const outside = tempDir();
			put(outside, "keep/keep.txt", "keep\n");
			const run = runHelper(
				[
					"--commit",
					slice,
					"--link",
					"node_modules",
					"--",
					NODE,
					"pm.mjs",
					"--escape",
					outside,
					"{tests}",
				],
				repo,
			);
			expect.soft(run.stderr).toBe("");
			expect.soft(run.lines.at(-1)).toBe("result: red");
			expect
				.soft(readFileSync(join(outside, "keep/keep.txt"), "utf-8"))
				.toBe("keep\n");
			expect(realEntry(repo)).toEqual(INTACT);
		},
		TEST_TIMEOUT,
	);

	it(
		"a link the real folder already holds (a package manager's own layout) is kept as it was",
		() => {
			const { repo } = depRepo();
			const store = join(repo, "node_modules", ".store", "other");
			put(repo, "node_modules/.store/other/index.mjs", "export {};\n");
			symlinkSync(store, join(repo, "node_modules", "other"), "junction");
			put(repo, "tests/a.test.mjs", "export {};\n");
			const slice = commitAll(repo, "slice");
			const run = runHelper(
				["--commit", slice, "--link", "node_modules", "--", NODE, "pm.mjs"],
				repo,
			);
			expect.soft(run.stderr).toBe("");
			// Unchanged dependencies: the output is what it was before odin#67.
			expect
				.soft(run.lines.map((line) => line.split(" ")[0]))
				.toEqual([
					"reprove-red:",
					"base:",
					"test:",
					"exit:",
					"log:",
					"result:",
				]);
			expect
				.soft(run.lines.slice(2, 4))
				.toEqual(["test: tests/a.test.mjs", "exit: 1"]);
			expect.soft(run.lines.at(-1)).toBe("result: red");
			expect
				.soft(readlinkSync(join(repo, "node_modules", "other")))
				.toContain(".store");
			expect(realEntry(repo)).toEqual(INTACT);
		},
		TEST_TIMEOUT,
	);
});

/** A call on `commit` with `--link node_modules`, the stand-in given `pm` as its arguments. */
const pmArgs = (commit, { pm = [] } = {}) => [
	"--commit",
	commit,
	"--link",
	"node_modules",
	"--",
	NODE,
	"pm.mjs",
	...pm,
	"{tests}",
];

/** The helper on that call. */
const pmRun = (repo, commit, options) =>
	runHelper(pmArgs(commit, options), repo);

const UNSAFE =
	/^reprove-red: broken: dependencies changed: (.+); --link node_modules is unsafe at this base/;

describe("install inputs beyond manifests (odin#67 review)", () => {
	it.each([
		".npmrc",
		"pnpm-workspace.yaml",
		".yarnrc.yml",
		".yarnrc",
		".pnp.cjs",
		".pnp.loader.mjs",
		".pnpmfile.cjs",
		"bunfig.toml",
		"patches/dep@1.0.0.patch",
		".python-version",
	])(
		"a slice that changes %s is broken before the command runs",
		(input) => {
			const { repo } = depRepo("", { [input]: "a\n" });
			put(repo, input, "b\n");
			put(repo, "tests/a.test.mjs", "export {};\n");
			const slice = commitAll(repo, "slice");
			const mark = join(tempDir(), "ran");
			const run = pmRun(repo, slice, { pm: ["--mark", mark] });
			expect.soft(run.status).toBe(2);
			expect.soft(run.stderr.match(UNSAFE)?.[1]).toBe(input);
			expect(existsSync(mark), "the command never ran").toBe(false);
		},
		TEST_TIMEOUT,
	);

	it(
		"a lockfile git ignores is never a reason to refuse",
		() => {
			const { repo } = depRepo("", {
				".gitignore": "node_modules/\npackage-lock.json\n",
			});
			put(repo, "package-lock.json", '{"lockfileVersion":3}\n');
			put(repo, "tests/a.test.mjs", "export {};\n");
			const slice = commitAll(repo, "slice");
			const run = pmRun(repo, slice);
			expect.soft(run.stderr).toBe("");
			expect(run.lines.at(-1)).toBe("result: red");
		},
		TEST_TIMEOUT,
	);

	it(
		"a commit whose manifest differs from the working tree is refused at the commit, before its run",
		() => {
			const { repo } = depRepo();
			put(repo, "package.json", '{"name":"t","version":"2.0.0"}\n');
			put(repo, "tests/a.test.mjs", "export {};\n");
			const slice = commitAll(repo, "slice");
			// The working tree is back at the base's manifest: only the commit side differs.
			put(repo, "package.json", '{"name":"t"}\n');
			const mark = join(tempDir(), "ran");
			const { green } = openReprove({
				args: pmArgs(slice, { pm: ["--mark", mark] }),
				cwd: repo,
			});
			expect(green).toThrow(
				/^dependencies changed: package\.json; --link node_modules is unsafe at the commit/,
			);
			expect.soft(existsSync(mark), "the command never ran").toBe(false);
			const plain = pmRun(repo, slice);
			expect(plain.lines.at(-1)).toBe("result: red");
		},
		TEST_TIMEOUT,
	);
});

describe("a pyproject.toml counts by the parts an install or test run reads", () => {
	const BASE = `[project]
name = "demo"
dependencies = ["dep==1"]

[tool.pytest.ini_options]
addopts = "-q"

[tool.mutmut]
paths = "src"
`;
	/** The re-proof of a slice that changes pyproject.toml from `before` to `after`. */
	const pyprojectRun = (before, after) => {
		const { repo } = depRepo("", { "pyproject.toml": before });
		put(repo, "pyproject.toml", after);
		put(repo, "tests/a.test.mjs", "export {};\n");
		return pmRun(repo, commitAll(repo, "slice"));
	};

	it.each([
		["a mutation tool's table", BASE.replace('"src"', '"lib"')],
		["a new linter table", `${BASE}\n[tool.ruff.lint]\nselect = ["E"]\n`],
		["a comment", `# why\n${BASE}`],
	])(
		"a change of only %s keeps the link",
		(_name, after) => {
			const run = pyprojectRun(BASE, after);
			expect.soft(run.stderr).toBe("");
			expect(run.lines.at(-1)).toBe("result: red");
		},
		TEST_TIMEOUT,
	);

	it.each([
		["a dependency", BASE, BASE.replace("dep==1", "dep==2")],
		["a pytest option", BASE, BASE.replace('"-q"', '"-x"')],
		["an installer's table", BASE, `${BASE}\n[tool.uv]\nmanaged = true\n`],
		["a table nobody knows", BASE, `${BASE}\n[tool.other]\na = 1\n`],
		["a value's type", `${BASE}[x]\na = 1\n`, `${BASE}[x]\na = "1"\n`],
		[
			"a linter's table in a file that does not parse",
			`${BASE}[tool.ruff]\nx = 1\n[broken\n`,
			`${BASE}[tool.ruff]\nx = 2\n[broken\n`,
		],
	])(
		"a change of %s is still broken",
		(_name, before, after) => {
			const run = pyprojectRun(before, after);
			expect.soft(run.status).toBe(2);
			expect(run.stderr.match(UNSAFE)?.[1]).toBe("pyproject.toml");
		},
		TEST_TIMEOUT,
	);
});

describe("a reinstall below the top level is caught (odin#67 review)", () => {
	/** A pnpm-like installed folder: state file, store and bin entries. */
	const pnpmRepo = () => {
		const made = depRepo();
		put(made.repo, "node_modules/.modules.yaml", "layoutVersion: 5\n");
		put(made.repo, "node_modules/.pnpm/lock.yaml", "lockfileVersion: 9\n");
		put(made.repo, "node_modules/.pnpm/dep@1/node_modules/dep/i.js", "real\n");
		put(made.repo, "node_modules/.bin/dep", "real\n");
		put(made.repo, "tests/a.test.mjs", "export {};\n");
		return { ...made, slice: commitAll(made.repo, "slice") };
	};

	it.each([
		["node_modules/.modules.yaml", ".modules.yaml"],
		["node_modules/.pnpm/lock.yaml", ".pnpm/lock.yaml"],
		["node_modules/.pnpm/dep@2/node_modules/dep/i.js", ".pnpm"],
		["node_modules/.bin/other", ".bin"],
		["node_modules/.package-lock.json", ".package-lock.json"],
	])(
		"a run that writes %s is broken",
		(path, named) => {
			const { repo, slice } = pnpmRepo();
			const run = pmRun(repo, slice, { pm: ["--write", path] });
			expect.soft(run.status).toBe(2);
			expect.soft(run.stdout).toBe("");
			expect(run.stderr).toMatch(
				/^reprove-red: broken: linked folder changed by the run: node_modules \(/,
			);
			expect(run.stderr).toContain(named);
		},
		TEST_TIMEOUT,
	);

	it.each([
		"node_modules/.vite/vitest/results.json",
		"node_modules/.cache/tool/state.json",
		"node_modules/.vite-temp/vite.config.ts.timestamp-1.mjs",
		"node_modules/.vitest-cache/results.json",
		"node_modules/.any-tool/state.json",
	])(
		"a tool cache the run creates (%s) is not a change",
		(path) => {
			const { repo, slice } = pnpmRepo();
			const run = pmRun(repo, slice, { pm: ["--write", path] });
			expect.soft(run.stderr).toBe("");
			expect(run.lines.at(-1)).toBe("result: red");
		},
		TEST_TIMEOUT,
	);

	it(
		"a tool cache that was there and gets one more file is not a change",
		() => {
			const { repo, slice } = pnpmRepo();
			put(repo, "node_modules/.vitest-cache/old.json", "{}\n");
			const run = pmRun(repo, slice, {
				pm: ["--write", "node_modules/.vitest-cache/new.json"],
			});
			expect.soft(run.stderr).toBe("");
			expect(run.lines.at(-1)).toBe("result: red");
		},
		TEST_TIMEOUT,
	);

	it(
		"a package manager's own folder (.store) is a change",
		() => {
			const { repo, slice } = pnpmRepo();
			const run = pmRun(repo, slice, {
				pm: ["--write", "node_modules/.store/dep@1/i.js"],
			});
			expect.soft(run.status).toBe(2);
			expect(run.stderr).toContain(".store");
		},
		TEST_TIMEOUT,
	);

	it(
		"a tool cache beside a reinstall still leaves the run broken",
		() => {
			const { repo, slice } = pnpmRepo();
			const run = pmRun(repo, slice, {
				pm: [
					"--write",
					"node_modules/.vite/vitest/results.json",
					"--write",
					"node_modules/.modules.yaml",
				],
			});
			expect.soft(run.status).toBe(2);
			expect(run.stderr).toMatch(
				/^reprove-red: broken: linked folder changed by the run: node_modules \(\.modules\.yaml \(content\)\)/,
			);
		},
		TEST_TIMEOUT,
	);

	it.each([ENTRY, "plain"])(
		"a package swap (%s) beside a new tool cache still leaves the run broken",
		(entry) => {
			const { repo } = depRepo();
			put(repo, `node_modules/plain/index.mjs`, DEP);
			put(repo, "tests/a.test.mjs", "export {};\n");
			const slice = commitAll(repo, "slice");
			const run = pmRun(repo, slice, {
				pm: [
					"--replace",
					entry,
					"--write",
					"node_modules/.cache/tool/state.json",
				],
			});
			expect.soft(run.status).toBe(2);
			expect(run.stderr).toMatch(
				/^reprove-red: broken: linked folder changed by the run: node_modules \(/,
			);
			expect(run.stderr).toContain(`${entry} (modified)`);
		},
		TEST_TIMEOUT,
	);

	it(
		"a new tool cache beside installed packages the run leaves alone is not a change",
		() => {
			const { repo } = depRepo();
			put(repo, `node_modules/plain/index.mjs`, DEP);
			put(repo, "tests/a.test.mjs", "export {};\n");
			const slice = commitAll(repo, "slice");
			const run = pmRun(repo, slice, {
				pm: ["--write", "node_modules/.cache/tool/state.json"],
			});
			expect.soft(run.stderr).toBe("");
			expect(run.lines.at(-1)).toBe("result: red");
		},
		TEST_TIMEOUT,
	);

	it(
		"a run that reads the installed folder only keeps its output",
		() => {
			const { repo, slice } = pnpmRepo();
			const run = pmRun(repo, slice);
			expect.soft(run.stderr).toBe("");
			expect(run.lines.at(-1)).toBe("result: red");
		},
		TEST_TIMEOUT,
	);
});
