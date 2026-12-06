// acv-snapshot.test.mjs: the self-contained artifact-coverage-reviewer eval cases.
//
// Each public case runs on a checked-in snapshot of Odin's own seam files
// (`fixtures/<case-id>/tree/`), which `seedTree` turns into a single-commit temp git
// repository. These tests keep that self-contained: the seeding itself, the snapshot
// against its digest list, every import inside the snapshot, every graded `path:line`
// cite and the line text it points at, and no reference to the history the snapshot
// was cut from. No live eval runs here.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import { readCase } from "../evals/harness/eval-home.mjs";
import { seedTree } from "../evals/harness/seed-tree.mjs";
import { realPath } from "../skills/_shared/real-path.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TEST_TIMEOUT = scaled(60_000);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CASES = join(ROOT, "evals/public/artifact-coverage-reviewer");
const CASE_IDS = ["ACV-OMIT-1", "ACV-CONTROL-1"];

const tmp = mkdtempSync(join(tmpdir(), "odin-acv-snapshot-"));
const seeded = [];
afterAll(() => {
	for (const dir of [tmp, ...seeded])
		rmSync(dir, { recursive: true, force: true });
});

const git = (cwd, ...args) => {
	const res = spawnSync("git", args, { cwd, encoding: "utf-8" });
	if (res.status !== 0) throw new Error(`git ${args.join(" ")}: ${res.stderr}`);
	return res.stdout.trim();
};
const seed = (dir) => {
	const out = seedTree(dir);
	seeded.push(out.dir);
	return out;
};

/** Every file under `dir`, as sorted `/`-separated paths relative to it. */
const filesUnder = (dir) => {
	const out = [];
	const walk = (abs) => {
		for (const name of readdirSync(abs)) {
			const path = join(abs, name);
			if (statSync(path).isDirectory()) walk(path);
			else out.push(relative(dir, path).replaceAll("\\", "/"));
		}
	};
	walk(dir);
	return out.sort();
};
const sha256 = (path) =>
	createHash("sha256").update(readFileSync(path)).digest("hex");

/** Track every file under `dir` in a new repository there: seedTree reads the tree
    from `git ls-files`, so a source must be tracked. */
const track = (dir) => {
	git(dir, "init", "-q");
	git(
		dir,
		"-c",
		"core.autocrlf=false",
		"-c",
		"core.safecrlf=false",
		"add",
		"-A",
	);
};

/** The seeded commit for the test tree below: fixed identity, date and contents. */
const PINNED_REF = "b8cc794e659e6a240cebe96b3402ad9efdf5d801";

describe("seedTree", () => {
	const source = join(tmp, "source");
	mkdirSync(join(source, "a", "b"), { recursive: true });
	writeFileSync(join(source, "top.md"), "# top\n");
	writeFileSync(join(source, "a", "b", "deep.mjs"), "export const x = 1;");
	writeFileSync(join(source, "a", "crlf.txt"), "one\r\ntwo\r\n");
	track(source);
	writeFileSync(join(source, ".DS_Store"), "stray, never tracked");

	it(
		"builds a single-commit repository whose tracked files are the tree, byte for byte",
		() => {
			const { dir, ref } = seed(source);
			expect(ref).toMatch(/^[a-f0-9]{40}$/);
			expect(git(dir, "rev-parse", "HEAD")).toBe(ref);
			expect(git(dir, "rev-list", "--count", "HEAD")).toBe("1");
			expect(git(dir, "status", "--porcelain", "--untracked-files=all")).toBe(
				"",
			);
			const tracked = git(dir, "ls-files").split("\n").sort();
			const snapshot = git(source, "ls-files").split("\n").sort();
			expect(tracked).toEqual([".gitignore", ...snapshot].sort());
			for (const path of snapshot) {
				const stored = spawnSync("git", ["show", `HEAD:${path}`], {
					cwd: dir,
				}).stdout;
				expect(
					Buffer.compare(stored, readFileSync(join(source, path))),
					path,
				).toBe(0);
			}
		},
		TEST_TIMEOUT,
	);

	it(
		"gives the same commit for the same tree, so a run's base is reproducible",
		() => {
			const { dir, ref } = seed(source);
			expect(ref).toBe(PINNED_REF);
			expect(
				git(dir, "log", "-1", "--format=%an <%ae> %aI|%cn <%ce> %cI"),
			).toBe(
				"odin-eval <odin-eval@example.invalid> 2000-01-01T00:00:00Z|odin-eval <odin-eval@example.invalid> 2000-01-01T00:00:00Z",
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"seeds only tracked files: an untracked stray file stays behind",
		() => {
			const { dir } = seed(source);
			expect(git(dir, "ls-files").split("\n")).not.toContain(".DS_Store");
			expect(filesUnder(dir)).not.toContain(".DS_Store");
		},
		TEST_TIMEOUT,
	);

	it(
		"ignores the review's own .odin/ output, so the seeded repository stays clean",
		() => {
			const { dir } = seed(source);
			expect(readFileSync(join(dir, ".gitignore"), "utf-8")).toContain(
				".odin/*",
			);
			mkdirSync(join(dir, ".odin", "artifacts"), { recursive: true });
			writeFileSync(join(dir, ".odin", "artifacts", "review.md"), "# r\n");
			expect(git(dir, "status", "--porcelain", "--untracked-files=all")).toBe(
				"",
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"returns the canonical folder git reports, even when the temp folder is an alias",
		() => {
			const real = join(tmp, "real-temp");
			const alias = join(tmp, "alias-temp");
			mkdirSync(real);
			symlinkSync(real, alias, "junction");
			for (const key of ["TEMP", "TMP", "TMPDIR"]) vi.stubEnv(key, alias);
			try {
				const { dir } = seed(source);
				vi.unstubAllEnvs();
				expect(dir).toBe(realPath(dir));
				expect(dir.startsWith(realPath(real))).toBe(true);
				expect(dir).toBe(resolve(git(dir, "rev-parse", "--show-toplevel")));
			} finally {
				vi.unstubAllEnvs();
			}
		},
		TEST_TIMEOUT,
	);

	it(
		"ignores the caller's global git config",
		() => {
			// A home folder whose git config runs a refusing pre-commit hook and asks
			// for sha256 objects: neither may reach the seeded repository.
			const home = join(tmp, "hostile-home");
			const hooks = join(home, "hooks");
			mkdirSync(hooks, { recursive: true });
			writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\nexit 1\n", {
				mode: 0o755,
			});
			writeFileSync(
				join(home, ".gitconfig"),
				`[core]\n\thooksPath = ${hooks.replaceAll("\\", "/")}\n[init]\n\tdefaultObjectFormat = sha256\n`,
			);
			for (const key of ["HOME", "USERPROFILE"]) vi.stubEnv(key, home);
			vi.stubEnv("XDG_CONFIG_HOME", join(home, ".config"));
			try {
				expect(seed(source).ref).toBe(PINNED_REF);
			} finally {
				vi.unstubAllEnvs();
			}
		},
		TEST_TIMEOUT,
	);

	it(
		"never acts on a repository the caller's GIT_DIR points at",
		() => {
			const outer = join(tmp, "outer");
			mkdirSync(outer);
			git(outer, "init", "-q");
			vi.stubEnv("GIT_DIR", join(outer, ".git"));
			vi.stubEnv("GIT_WORK_TREE", outer);
			try {
				const { dir } = seed(source);
				vi.unstubAllEnvs();
				expect(git(dir, "rev-list", "--count", "HEAD")).toBe("1");
				expect(
					spawnSync("git", ["rev-parse", "--verify", "-q", "HEAD"], {
						cwd: outer,
					}).status,
				).not.toBe(0);
			} finally {
				vi.unstubAllEnvs();
			}
		},
		TEST_TIMEOUT,
	);

	it("a missing, empty, untracked or not-in-git tree is an error naming it", () => {
		const missing = join(tmp, "no-such-tree");
		expect(() => seedTree(missing)).toThrow(missing);
		const empty = join(tmp, "empty-tree");
		mkdirSync(empty);
		expect(() => seedTree(empty)).toThrow(empty);
		const untracked = join(source, "untracked-only");
		mkdirSync(untracked);
		writeFileSync(join(untracked, "x.md"), "# x\n");
		expect(() => seedTree(untracked)).toThrow(/no tracked files/);
		const outside = mkdtempSync(join(tmpdir(), "odin-seed-outside-"));
		seeded.push(outside);
		writeFileSync(join(outside, "x.md"), "# x\n");
		expect(() => seedTree(outside)).toThrow(/not inside a git repository/);
	});
});

describe.each(CASE_IDS)("%s snapshot", (id) => {
	const spec = readCase(join(CASES, `${id}.json`));
	const tree = resolve(CASES, spec.seed_tree ?? "(no seed_tree)");
	const fixtureDir = join(CASES, "fixtures", id);

	it("is seeded from its own snapshot, with no pinned worktree or ref", () => {
		expect(spec.seed_tree).toBe(`fixtures/${id}/tree`);
		expect(spec).not.toHaveProperty("worktree");
		expect(spec).not.toHaveProperty("ref");
	});

	it("matches its digest list exactly: no file missing, extra or changed", () => {
		const listed = readFileSync(join(fixtureDir, "tree.sha256"), "utf-8")
			.trim()
			.split("\n")
			.map((line) => {
				const [digest, path] = line.split(/ {2}/);
				return { digest, path };
			});
		expect(filesUnder(tree)).toEqual(listed.map((e) => e.path).sort());
		for (const { digest, path } of listed)
			expect(sha256(join(tree, path)), path).toBe(digest);
	});

	it(
		"seeds into a repository holding exactly the snapshot",
		() => {
			const { dir } = seed(tree);
			expect(git(dir, "ls-files").split("\n").sort()).toEqual(
				[".gitignore", ...filesUnder(tree)].sort(),
			);
		},
		TEST_TIMEOUT,
	);

	it("holds every source input, and no seeded fixture collides with it", () => {
		const files = filesUnder(tree);
		const seededTo = spec.seed.map((s) => s.to);
		for (const input of spec.checks.current_review.inputs)
			if (!seededTo.includes(input)) expect(files, input).toContain(input);
		for (const to of seededTo) expect(files, to).not.toContain(to);
	});

	it("holds every seam path its brief names", () => {
		const files = filesUnder(tree);
		const brief = readFileSync(join(CASES, spec.seed[0].from), "utf-8");
		const named = [...briefSeams(brief), ...(BRIEF_SEAMS_IN_WORDS[id] ?? [])];
		expect(named.length).toBeGreaterThan(3);
		expect(named.filter((path) => !files.includes(path))).toEqual([]);
	});

	it("resolves every relative import of its code inside the snapshot", () => {
		const files = filesUnder(tree);
		const missing = [];
		for (const path of files.filter((f) => /\.(mjs|js|cjs|ts)$/.test(f))) {
			const source = readFileSync(join(tree, path), "utf-8");
			for (const spec of importsOf(source, path)) {
				const target = posix.normalize(posix.join(posix.dirname(path), spec));
				// TypeScript source imports a sibling `x.ts` as "./x.js".
				const asTs = path.endsWith(".ts") && target.replace(/\.js$/, ".ts");
				if (!files.includes(target) && !files.includes(asTs))
					missing.push(`${path} -> ${spec}`);
			}
		}
		expect(missing).toEqual([]);
	});

	it("every graded path:line cite exists in the snapshot and holds its line text", () => {
		const cites = [
			...(spec.checks.table_rows.recall ?? []),
			...(spec.bonus ?? []),
		].flatMap((item) => item.cites.map((cite) => ({ id: item.id, ...cite })));
		for (const { id: item, path, line, text } of cites) {
			const where = `${item}: ${path}:${line}`;
			const lines = readFileSync(join(tree, path), "utf-8").split("\n");
			expect(line, where).toBeGreaterThan(0);
			expect(line, where).toBeLessThanOrEqual(lines.length);
			expect(typeof text, `${where} names its line text`).toBe("string");
			expect(lines[line - 1], where).toContain(text);
		}
	});
});

/** The existing files a brief's "Affected source/test paths" list names: every
    backticked path up to its Test Contracts, except the `new:` ones. */
const briefSeams = (brief) => {
	const start = brief.indexOf("Affected source/test paths");
	const list = brief.slice(start, brief.indexOf("## Test Contracts", start));
	return list
		.split("\n")
		.filter((line) => !/^\s*- new:/.test(line))
		.flatMap((line) => [...line.matchAll(/`([\w.-]+\/[\w./-]+\.\w+)`/g)])
		.map((m) => m[1]);
};

/** Seams a brief names in words rather than by path ("the fixture zoo tests"). */
const BRIEF_SEAMS_IN_WORDS = {
	"ACV-CONTROL-1": [
		"approvals",
		"git-env",
		"long-path",
		"pytest-exit",
		"uv-editable",
		"web-runners",
	].map((name) => `tests/fixture-zoo-${name}.test.mjs`),
};

/** Import strings inside string templates, not imports: these files write generated
    code into a temp repository (odin-issue-skeleton.mjs a test importing the zoo
    helper; the reprove-red and fixture-zoo tests a project's own tests). */
const NOT_IMPORTS = new Set([
	"skills/_shared/odin-issue-skeleton.mjs -> ./fixtures/zoo/repo.mjs",
	"tests/reprove-red.test.mjs -> ../src/sum.mjs",
	"tests/reprove-red.test.mjs -> ../node_modules/dep/index.mjs",
	"tests/fixture-zoo-git-env.test.mjs -> ../src/tag.mjs",
	"tests/fixture-zoo-long-path.test.mjs -> ../../src/total.mjs",
	"tests/fixture-zoo-web-runners.test.mjs -> ../../src/sum.mjs",
	"tests/fixture-zoo-web-runners.test.mjs -> ../../src/mean.mjs",
]);
const IMPORT =
	/(?:import|export)\s[^"'`;]*?from\s*["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)|import\s*["']([^"']+)["']/g;
const importsOf = (source, path) =>
	[...source.matchAll(IMPORT)]
		.map((m) => m[1] ?? m[2] ?? m[3])
		.filter((spec) => spec.startsWith("."))
		.filter((spec) => !NOT_IMPORTS.has(`${path} -> ${spec}`));

describe("no archive history in the public evals or the tests", () => {
	// The two commits the snapshots were cut from, built from parts so this file never
	// names them itself.
	const ARCHIVE = [
		["0793", "0b9"],
		["0fbb", "df5"],
	].map((parts) => parts.join(""));
	// The two seeded briefs are historical documents: each one's frontmatter `commit:`
	// line records the commit it was written at (status-resume-card.md must also stay
	// byte-identical). Only that one line is exempt; the rest of each brief is checked.
	const BRIEFS = new Set(
		["status-resume-card.md", "js-import-red.md"].map(
			(name) => `evals/public/artifact-coverage-reviewer/fixtures/${name}`,
		),
	);
	const FRONTMATTER_COMMIT = /^commit: [0-9a-f]+$/m;

	it("names neither archive commit anywhere under evals/public/ or tests/", () => {
		const hits = [];
		for (const top of ["evals/public", "tests"]) {
			for (const path of filesUnder(join(ROOT, top))) {
				const rel = `${top}/${path}`;
				const raw = readFileSync(join(ROOT, rel), "latin1");
				const text = BRIEFS.has(rel)
					? raw.replace(FRONTMATTER_COMMIT, "")
					: raw;
				for (const sha of ARCHIVE)
					if (text.includes(sha)) hits.push(`${rel}: ${sha}`);
			}
		}
		expect(hits).toEqual([]);
	});
});

describe("the protocol's base rule matches the prompts", () => {
	const protocol = readFileSync(
		join(CASES, "intent-review-protocol.md"),
		"utf-8",
	);

	it("the protocol takes the base from the seeded snapshot's HEAD", () => {
		expect(protocol).toContain("prompt names the seeded snapshot base");
		expect(protocol).toContain("(`git rev-parse HEAD`)");
		expect(protocol).toContain(
			"Record that resolved\n   full SHA as `base_commit`",
		);
		expect(protocol).not.toContain("prompt names the base commit");
		expect(protocol).not.toContain("prompt's base commit");
	});

	it.each(CASE_IDS)(
		"%s's prompt names the seeded snapshot as its base",
		(id) => {
			const spec = readCase(join(CASES, `${id}.json`));
			const prompt = readFileSync(join(CASES, spec.prompt_file), "utf-8");
			expect(prompt).toContain(
				"- Base: the seeded snapshot (single-commit repo)",
			);
			expect(prompt).not.toMatch(/Base commit|[0-9a-f]{40}/);
		},
	);
});
