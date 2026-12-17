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

// The package-manager stand-in, committed as `pm.mjs`. `--swap <entry>` replaces
// `node_modules/<entry>` (through the link) with a link into the run folder, as a
// reinstall from another manifest does; `--escape <dir>` leaves a link to `dir` in the
// run folder; `--mark <file>` writes that file, so a test sees it ran. Exits 1 (red).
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
if (opt("--escape")) symlinkSync(opt("--escape"), join(process.cwd(), "out-link"), "junction");
process.exit(1);
`;

const ENTRY = "@fake/pkg";
const DEP = "export const from = 'real';\n";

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
					/^reprove-red: broken: linked folder changed by the run: node_modules \(@fake\/pkg\)/,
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
