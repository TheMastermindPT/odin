// tests/lane-cli.test.mjs — contract tests for the lane CLI in
// skills/_shared/lane.mjs (slice S5-lane-cli, D17, of
// .odin/artifacts/designs/2026-10-04_19-05-47_risk-lanes-short-cycles.md).
// The CLI is spawned in throwaway git repositories under the OS temp folder.

import { execFileSync, spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { shortAliasOf } from "./helpers/short-alias.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LANE = join(ROOT, "skills/_shared/lane.mjs");
const TEST_TIMEOUT = scaled(120_000);

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const tempDir = () => {
	const dir = mkdtempSync(join(tmpdir(), "odin-lane-cli-"));
	dirs.push(dir);
	return dir;
};

const git = (repo, ...args) =>
	execFileSync("git", args, {
		cwd: repo,
		encoding: "utf-8",
		stdio: ["ignore", "pipe", "ignore"],
	}).trim();

/** `repo`, an existing empty folder, made a fresh repository with no commit. */
const initRepo = (repo) => {
	git(repo, "init", "-q", "-b", "main");
	git(repo, "config", "user.email", "s5@example.invalid");
	git(repo, "config", "user.name", "s5");
	git(repo, "config", "core.autocrlf", "false");
	return repo;
};

/** A fresh repository with no commit. */
const newRepo = () => initRepo(tempDir());

/** Writes `content` to `repo/path`, creating parent directories. */
const put = (repo, path, content) => {
	mkdirSync(dirname(join(repo, path)), { recursive: true });
	writeFileSync(join(repo, path), content);
};

/** `count` distinct lines, each ending in a newline. */
const lines = (count, tag = "l") =>
	Array.from({ length: count }, (_, i) => `${tag}${i + 1}\n`).join("");

/** Exit code, stdout and stderr of the lane CLI run in `cwd`. */
const runLane = (args, { cwd, env } = {}) => {
	const result = spawnSync(process.execPath, [LANE, ...args], {
		cwd,
		encoding: "utf-8",
		env: { ...process.env, ...env },
	});
	return {
		status: result.status,
		stdout: result.stdout,
		stderr: result.stderr,
	};
};

/** A successful run printing exactly `outputLines`. */
const printed = (...outputLines) => ({
	status: 0,
	stdout: outputLines.map((line) => `${line}\n`).join(""),
	stderr: "",
});

const dep = (resolved, extra = {}) => ({ resolved, ...extra });

/** The valid B39 graphs under `repo/graphs/`. `dc.json` (dependency-cruiser):
    `src/core.ts` imported by a (twice), b, c; `src/two.ts` by a (twice) and b;
    `src/self.ts` by a, b and itself; `src/gone.ts` unresolved, `fs` a core
    module and `node_modules/x/index.js`, each imported by a, b, c. */
const putGraphs = (repo) => {
	// dependency-cruiser: each importer lists what it imports.
	const importer = (source) => ({
		source,
		dependencies: [
			dep("src/core.ts"),
			dep("src/gone.ts", { couldNotResolve: true }),
			dep("node_modules/x/index.js"),
			dep("fs", { coreModule: true }),
		],
	});
	const a = importer("src/a.ts");
	// `src/two.ts` imported twice by `src/a.ts`: importers are distinct (S5 rev. 1 pin).
	a.dependencies.push(
		dep("src/core.ts"),
		dep("src/two.ts"),
		dep("src/two.ts"),
		dep("src/self.ts"),
	);
	const b = importer("src/b.ts");
	b.dependencies.push(dep("src/two.ts"), dep("src/self.ts"));
	const dc = {
		modules: [
			a,
			b,
			importer("src/c.ts"),
			{ source: "src/self.ts", dependencies: [dep("src/self.ts")] },
			{ source: "src/core.ts", dependencies: [] },
		],
	};
	put(repo, "graphs/dc.json", JSON.stringify(dc));
	put(
		repo,
		"graphs/sub.json",
		JSON.stringify({
			modules: ["x", "y", "z"].map((name) => ({
				source: `skills/${name}.mjs`,
				dependencies: [dep("skills/core.mjs")],
			})),
		}),
	);
	const madge = {
		"src/a.ts": ["src/core.ts"],
		"src/b.ts": ["src/core.ts"],
		"src/c.ts": ["src/core.ts", "src/core.ts"],
		"src/core.ts": [],
	};
	put(repo, "graphs/madge.json", JSON.stringify(madge));
	const { "src/c.ts": _c, ...madgeTwo } = madge;
	put(repo, "graphs/madge-two.json", JSON.stringify(madgeTwo));
	put(
		repo,
		"graphs/madge-spelling.json",
		JSON.stringify({
			"./src/a.ts": ["./src/core.ts"],
			"src\\b.ts": ["src\\core.ts"],
			"src/c.ts": ["src/core.ts"],
		}),
	);
	// Review-2 pin: one importer in two spellings is one importer.
	put(
		repo,
		"graphs/madge-importer-spelling.json",
		JSON.stringify({
			"./src/a.ts": ["src/x.ts"],
			"src/a.ts": ["src/x.ts"],
			"src/b.ts": ["src/x.ts"],
		}),
	);
};

describe("lane CLI (S5)", () => {
	it(
		"classifies a planned path list",
		() => {
			const repo = newRepo();
			const cases = [
				[
					["--paths", "src/a.ts", "--slices", "1"],
					[
						"lane: fast",
						"reason: within fast limits",
						"diagnostic: lines unknown",
						"diagnostic: hub signal unavailable",
					],
				],
				[
					["--slices", "1", "--paths", "src/a.ts"],
					[
						"lane: fast",
						"reason: within fast limits",
						"diagnostic: lines unknown",
						"diagnostic: hub signal unavailable",
					],
				],
				[
					["--paths", "./db/migrations/x.sql", "--slices", "1"],
					[
						"lane: normal",
						"reason: migration: db/migrations/x.sql",
						"diagnostic: lines unknown",
						"diagnostic: hub signal unavailable",
					],
				],
				[
					// Only a leading `./` is removed (mutation hardening).
					["--paths", "migrations/./x.sql", "--slices", "1"],
					[
						"lane: normal",
						"reason: migration: migrations/./x.sql",
						"diagnostic: lines unknown",
						"diagnostic: hub signal unavailable",
					],
				],
				[
					["--paths", "src/a.ts"],
					[
						"lane: fast",
						"reason: within fast limits",
						"diagnostic: slices unknown",
						"diagnostic: lines unknown",
						"diagnostic: hub signal unavailable",
					],
				],
				[
					["--paths", "src/a.ts", "dist/a.js", "img/logo.png", "--slices", "1"],
					[
						"lane: fast",
						"reason: within fast limits",
						"diagnostic: lines unknown",
						"diagnostic: hub signal unavailable",
						"diagnostic: excluded generated/media files: 2",
					],
				],
				[
					["--paths", "dist/a.js", "--slices", "1"],
					[
						"lane: normal",
						"reason: no changed files",
						"diagnostic: no changed files",
						"diagnostic: excluded generated/media files: 1",
					],
				],
				// The tool's own folder is committed evidence, not slice source: six
				// evidence files never push a one-file change past the file limit.
				[
					[
						"--paths",
						"src/a.ts",
						...[1, 2, 3, 4, 5, 6].map((n) => `.odin/evidence/r${n}.md`),
						"--slices",
						"1",
					],
					[
						"lane: fast",
						"reason: within fast limits",
						"diagnostic: lines unknown",
						"diagnostic: hub signal unavailable",
						"diagnostic: excluded tool-folder files: 6",
					],
				],
			];
			for (const [args, want] of cases) {
				expect
					.soft(runLane(args, { cwd: repo }), args.join(" "))
					.toEqual(printed(...want));
			}
			// Thresholds come from the repository root, also from a sub-directory.
			put(repo, ".odin-lanes.json", '{"fast":{"maxFiles":1}}');
			mkdirSync(join(repo, "src"), { recursive: true });
			expect
				.soft(
					runLane(["--paths", "src/a.ts", "src/b.ts", "--slices", "1"], {
						cwd: join(repo, "src"),
					}),
				)
				.toEqual(
					printed(
						"lane: normal",
						"reason: files: 2 changed outside tests and fixtures > 1",
						"diagnostic: lines unknown",
						"diagnostic: hub signal unavailable",
					),
				);
		},
		TEST_TIMEOUT,
	);

	it(
		"keeps every migration out of fast, whatever it adds",
		() => {
			const repo = newRepo();
			const commit = (message) => {
				git(repo, "add", "-A");
				git(repo, "commit", "-q", "-m", message);
				return git(repo, "rev-parse", "HEAD");
			};
			put(repo, "src/a.ts", "a\n");
			const c0 = commit("c0");
			put(repo, "db/migrations/0002_idx.sql", "CREATE INDEX idx_a ON a (b);\n");
			const c1 = commit("c1");
			put(repo, "db/migrations/0003_drop.sql", "DROP TABLE a;\n");
			const c2 = commit("c2");
			const range = (from, to) =>
				runLane(["--range", `${from}..${to}`, "--slices", "1"], { cwd: repo });
			expect
				.soft(range(c0, c1), "additive range")
				.toEqual(
					printed(
						"lane: normal",
						"reason: migration: db/migrations/0002_idx.sql",
						"diagnostic: hub signal unavailable",
					),
				);
			expect
				.soft(range(c1, c2).stdout, "risky range")
				.toMatch(
					/^lane: normal\nreason: migration: db\/migrations\/0003_drop\.sql\n/,
				);
			put(repo, "db/migrations/0004_idx.sql", "UPDATE a SET c = 1;\n");
			expect
				.soft(
					runLane(["--working", "--slices", "1"], { cwd: repo }).stdout,
					"untracked",
				)
				.toMatch(
					/^lane: normal\nreason: migration: db\/migrations\/0004_idx\.sql\n/,
				);
		},
		TEST_TIMEOUT,
	);

	it(
		"classifies a commit range from numstat",
		() => {
			const repo = newRepo();
			const commit = (message) => {
				git(repo, "add", "-A");
				git(repo, "commit", "-q", "-m", message);
				return git(repo, "rev-parse", "HEAD");
			};
			put(repo, "src/a.ts", lines(50, "old"));
			put(repo, "db/migrations/x.sql", lines(2));
			const c0 = commit("c0");
			put(repo, "src/a.ts", lines(100, "new"));
			const c1 = commit("c1");
			put(repo, "src/a.ts", `${lines(100, "new")}one more\n`);
			const c2 = commit("c2");
			put(repo, "data/blob.bin", Buffer.from([0, 1, 2, 0, 3]));
			put(repo, "img/x.png", Buffer.from([137, 80, 78, 71, 0, 0]));
			const c3 = commit("c3");
			mkdirSync(join(repo, "src/core"));
			git(repo, "mv", "db/migrations/x.sql", "src/core/x.txt");
			const c4 = commit("c4");
			put(repo, "db/migrations/ação 1.sql", "one\n");
			const c5 = commit("c5");
			const range = (from, to) =>
				runLane(["--range", `${from}..${to}`, "--slices", "1"], { cwd: repo });
			expect
				.soft(range(c0, c1), "C0..C1")
				.toEqual(
					printed(
						"lane: fast",
						"reason: within fast limits",
						"diagnostic: hub signal unavailable",
					),
				);
			expect
				.soft(range(c0, c2), "C0..C2")
				.toEqual(
					printed(
						"lane: normal",
						"reason: lines: 151 > 150",
						"diagnostic: hub signal unavailable",
					),
				);
			expect
				.soft(range(c2, c3), "C2..C3")
				.toEqual(
					printed(
						"lane: fast",
						"reason: within fast limits",
						"diagnostic: lines unknown",
						"diagnostic: hub signal unavailable",
						"diagnostic: excluded generated/media files: 1",
					),
				);
			expect
				.soft(range(c3, c4), "C3..C4")
				.toEqual(
					printed(
						"lane: normal",
						"reason: migration: db/migrations/x.sql",
						"diagnostic: hub signal unavailable",
					),
				);
			expect
				.soft(range(c4, c5), "C4..C5")
				.toEqual(
					printed(
						"lane: normal",
						"reason: migration: db/migrations/ação 1.sql",
						"diagnostic: hub signal unavailable",
					),
				);
			const bad = runLane(["--range", "nope..HEAD"], { cwd: repo });
			expect.soft(bad.status).toBe(2);
			expect.soft(bad.stdout).toBe("");
			expect.soft(bad.stderr).toMatch(/^lane: broken: [^\n]*git[^\n]*\n$/);
			// git's own reason, not only the failed command line (mutation hardening).
			expect.soft(bad.stderr).toContain("fatal:");
		},
		TEST_TIMEOUT,
	);

	it(
		"classifies the working tree",
		() => {
			const working = (repo) =>
				runLane(["--working", "--slices", "1"], { cwd: repo });
			const repo = newRepo();
			put(repo, "src/a.ts", lines(10));
			put(repo, ".gitignore", "ignored.txt\n");
			put(repo, ".odin-lanes.json", '{"fast":{"maxLines":0}}');
			git(repo, "add", "-A");
			git(repo, "commit", "-q", "-m", "c0");
			expect
				.soft(working(repo), "clean")
				.toEqual(
					printed(
						"lane: normal",
						"reason: no changed files",
						"diagnostic: no changed files",
					),
				);
			// An empty untracked file counts 0 lines on its own (mutation hardening).
			put(repo, "src/e.ts", "");
			expect
				.soft(working(repo), "empty untracked")
				.toEqual(
					printed(
						"lane: fast",
						"reason: within fast limits",
						"diagnostic: hub signal unavailable",
					),
				);
			// S5 rev. 1 pin: an untracked file ending in a newline gets no extra line.
			put(repo, "src/d.ts", lines(2));
			expect
				.soft(working(repo), "untracked with final newline")
				.toEqual(
					printed(
						"lane: normal",
						"reason: lines: 2 > 0",
						"diagnostic: hub signal unavailable",
					),
				);
			rmSync(join(repo, "src/d.ts"));
			put(repo, "src/a.ts", `${lines(10)}${lines(5, "more")}`);
			put(repo, "src/b.ts", lines(3));
			git(repo, "add", "src/b.ts");
			put(repo, "src/c.ts", "x\ny\nz\nw");
			put(repo, "ignored.txt", lines(50));
			const twelve = printed(
				"lane: normal",
				"reason: lines: 12 > 0",
				"diagnostic: hub signal unavailable",
			);
			expect.soft(working(repo), "tracked + untracked").toEqual(twelve);
			// S5 rev. 1 pin: git runs at the root, also from a sub-directory.
			expect.soft(working(join(repo, "src")), "from src/").toEqual(twelve);
			put(repo, "data/x.bin", Buffer.from([1, 0, 2]));
			const withBinary = printed(
				"lane: fast",
				"reason: within fast limits",
				"diagnostic: lines unknown",
				"diagnostic: hub signal unavailable",
			);
			expect.soft(working(repo), "untracked binary").toEqual(withBinary);
			// Review-2 pin: `data/x.bin` lies outside `src/`, so this fails if git ran in the cwd.
			expect
				.soft(working(join(repo, "src")), "untracked binary from src/")
				.toEqual(withBinary);
			const unborn = newRepo();
			put(unborn, "src/a.ts", lines(151));
			git(unborn, "add", "src/a.ts");
			expect
				.soft(working(unborn), "no commit yet")
				.toEqual(
					printed(
						"lane: normal",
						"reason: lines: 151 > 150",
						"diagnostic: hub signal unavailable",
					),
				);
			/** A repo whose only commit holds `a.ts` and the `maxLines: 0` config. */
			const committed = () => {
				const r = newRepo();
				put(r, "a.ts", "a\n");
				put(r, ".odin-lanes.json", '{"fast":{"maxLines":0}}');
				git(r, "add", "-A");
				git(r, "commit", "-q", "-m", "c0");
				return r;
			};
			const oneLine = printed(
				"lane: normal",
				"reason: lines: 1 > 0",
				"diagnostic: hub signal unavailable",
			);
			// S5 rev. 1 pin: a NUL after the first 8000 bytes does not make a file binary.
			const big = committed();
			put(
				big,
				"big.bin",
				Buffer.concat([Buffer.alloc(8000, 97), Buffer.from([0, 10])]),
			);
			expect.soft(working(big), "NUL after 8000 bytes").toEqual(oneLine);
			// Review-2 pin: the other edge — a NUL at index 7999 makes it binary.
			const edge = committed();
			put(
				edge,
				"edge.bin",
				Buffer.concat([Buffer.alloc(7999, 97), Buffer.from([0, 10])]),
			);
			expect
				.soft(working(edge), "NUL at index 7999")
				.toEqual(
					printed(
						"lane: fast",
						"reason: within fast limits",
						"diagnostic: lines unknown",
						"diagnostic: hub signal unavailable",
					),
				);
			// S5 rev. 1 pin: a detached HEAD at a healthy commit.
			const detached = committed();
			git(detached, "checkout", "-q", "--detach");
			put(detached, "a.ts", "a\nb\n");
			expect.soft(working(detached), "detached HEAD").toEqual(oneLine);
			// S5 rev. 1: an untracked nested repository has no counts (not a broken call).
			const nested = committed();
			mkdirSync(join(nested, "sub"));
			git(join(nested, "sub"), "init", "-q");
			put(nested, "sub/x.ts", "x\n");
			expect
				.soft(working(nested), "untracked nested repository")
				.toEqual(
					printed(
						"lane: fast",
						"reason: within fast limits",
						"diagnostic: lines unknown",
						"diagnostic: hub signal unavailable",
					),
				);
		},
		TEST_TIMEOUT,
	);

	it(
		"reads hubs from an import graph",
		() => {
			const repo = newRepo();
			putGraphs(repo);
			const withGraph = (path, graph) =>
				runLane(["--paths", path, "--slices", "1", "--graph", graph], {
					cwd: repo,
				});
			const hub = (path) =>
				printed(
					"lane: normal",
					`reason: hub: ${path}`,
					"diagnostic: lines unknown",
				);
			const fast = printed(
				"lane: fast",
				"reason: within fast limits",
				"diagnostic: lines unknown",
			);
			for (const [path, graph, want] of [
				["src/core.ts", "graphs/dc.json", hub("src/core.ts")],
				["src\\core.ts", "graphs/dc.json", hub("src\\core.ts")],
				["src/two.ts", "graphs/dc.json", fast],
				["src/self.ts", "graphs/dc.json", fast],
				["src/gone.ts", "graphs/dc.json", fast],
				["src/core.ts", "graphs/madge.json", hub("src/core.ts")],
				["src/core.ts", "graphs/madge-two.json", fast],
				[
					"odin/skills/core.mjs",
					"graphs/sub.json",
					hub("odin/skills/core.mjs"),
				],
				["odin/xskills/core.mjs", "graphs/sub.json", fast],
				// S5 rev. 1 pins: coreModule does not count; mixed spellings in the graph.
				["fs", "graphs/dc.json", fast],
				["src/core.ts", "graphs/madge-spelling.json", hub("src/core.ts")],
				["src/x.ts", "graphs/madge-importer-spelling.json", fast],
			]) {
				expect
					.soft(withGraph(path, graph), `${path} with ${graph}`)
					.toEqual(want);
			}
			// S5 rev. 1 pin: the graph path is relative to the current directory.
			mkdirSync(join(repo, "src"), { recursive: true });
			expect
				.soft(
					runLane(
						[
							"--paths",
							"src/core.ts",
							"--slices",
							"1",
							"--graph",
							"../graphs/dc.json",
						],
						{
							cwd: join(repo, "src"),
						},
					),
					"graph from src/",
				)
				.toEqual(hub("src/core.ts"));
			// A broken graph is not "unavailable": it says so and raises fast one step.
			put(repo, "graphs/invalid.json", "{not json");
			put(repo, "graphs/array.json", "[]");
			put(repo, "graphs/modules5.json", '{"modules":5}');
			put(repo, "graphs/madge-string.json", '{"src/a.ts":"src/core.ts"}');
			// Malformed dependency-cruiser modules (mutation hardening).
			const badModules = {
				"graphs/module-number.json": [5],
				"graphs/module-no-deps.json": [{ source: "a" }],
				"graphs/module-source-number.json": [{ source: 1, dependencies: [] }],
				"graphs/dep-number.json": [{ source: "a", dependencies: [5] }],
				"graphs/dep-no-resolved.json": [{ source: "a", dependencies: [{}] }],
				"graphs/second-module.json": [{ source: "a", dependencies: [] }, 5],
			};
			for (const [graph, modules] of Object.entries(badModules))
				put(repo, graph, JSON.stringify({ modules }));
			const brokenLine = (graph) =>
				new RegExp(`^diagnostic: hub signal broken: ${graph}: .+$`);
			const noShape = "has no string source and dependencies array";
			const noResolved = "has a dependency without a string resolved";
			for (const [graph, detail] of [
				["graphs/missing.json", "cannot read (ENOENT)"],
				["graphs/invalid.json", /^invalid JSON \(.+\)$/],
				["graphs/array.json", "the top level is not an object"],
				["graphs/modules5.json", "modules is not an array"],
				[
					"graphs/madge-string.json",
					"src/a.ts does not map to an array of strings",
				],
				["graphs/module-number.json", `modules[0] ${noShape}`],
				["graphs/module-no-deps.json", `modules[0] ${noShape}`],
				["graphs/module-source-number.json", `modules[0] ${noShape}`],
				["graphs/dep-number.json", `modules[0] ${noResolved}`],
				["graphs/dep-no-resolved.json", `modules[0] ${noResolved}`],
				["graphs/second-module.json", `modules[1] ${noShape}`],
			]) {
				const result = withGraph("src/a.ts", graph);
				const out = result.stdout.trimEnd().split("\n");
				expect.soft(result.status, graph).toBe(0);
				expect.soft(result.stderr, graph).toBe("");
				expect
					.soft(out.slice(0, 4), graph)
					.toEqual([
						"lane: normal",
						"reason: within fast limits",
						"reason: hub signal broken: raised to normal",
						"diagnostic: lines unknown",
					]);
				const prefix = `diagnostic: hub signal broken: ${graph}: `;
				expect.soft(out[4]?.startsWith(prefix), graph).toBe(true);
				const got = out[4]?.slice(prefix.length);
				if (typeof detail === "string") expect.soft(got, graph).toBe(detail);
				else expect.soft(got, graph).toMatch(detail);
				expect.soft(out, graph).toHaveLength(5);
			}
			const sensitive = withGraph("db/migrations/x.sql", "graphs/array.json");
			const out = sensitive.stdout.trimEnd().split("\n");
			expect
				.soft(out.slice(0, 3))
				.toEqual([
					"lane: normal",
					"reason: migration: db/migrations/x.sql",
					"diagnostic: lines unknown",
				]);
			expect.soft(out[3]).toMatch(brokenLine("graphs/array.json"));
			expect.soft(out).toHaveLength(4);
			// S5 rev. 1 pin: a broken graph leaves a normal change normal (no raise reason).
			expect
				.soft(
					withGraph("package.json", "graphs/array.json"),
					"normal + broken graph",
				)
				.toEqual(
					printed(
						"lane: normal",
						"reason: manifest: package.json",
						"diagnostic: lines unknown",
						"diagnostic: hub signal broken: graphs/array.json: the top level is not an object",
					),
				);
		},
		TEST_TIMEOUT,
	);

	it(
		"rejects a broken call without a lane",
		() => {
			const repo = newRepo();
			put(repo, "src/a.ts", lines(2));
			git(repo, "add", "-A");
			git(repo, "commit", "-q", "-m", "c0");
			put(repo, "src/a.ts", lines(3));
			git(repo, "commit", "-q", "-am", "c1");
			// The detail starts by naming what broke (the usage text names every option,
			// so a bare "contains the token" check is not enough — mutation hardening).
			const isBroken = (result, start, label) => {
				expect.soft(result.status, label).toBe(2);
				expect.soft(result.stdout, label).toBe("");
				expect.soft(result.stderr, label).toMatch(/^lane: broken: [^\n]+\n$/);
				expect
					.soft(
						result.stderr.startsWith(`lane: broken: ${start}`),
						`${label}: ${result.stderr}`,
					)
					.toBe(true);
			};
			const oneMode = "exactly one mode is needed";
			for (const [args, start] of [
				[[], `${oneMode} (got 0)`],
				[["--range", "HEAD~1..HEAD", "--working"], `${oneMode} (got 2)`],
				[["--working", "--working"], `${oneMode} (got 2)`],
				[["--working", "--frob"], "unknown option --frob; usage: lane.mjs"],
				[["--range"], "--range needs a value"],
				[["--range", "--working"], "--range needs a value"],
				[["--paths"], "--paths needs at least one path"],
				[["--paths", "--slices", "1"], "--paths needs at least one path"],
				[
					["--paths", "a", "--slices", "0"],
					"--slices must be a positive integer",
				],
				[
					["--paths", "a", "--slices", "1.5"],
					"--slices must be a positive integer",
				],
				[
					["--paths", "a", "--slices", "x"],
					"--slices must be a positive integer",
				],
				[["--paths", "a", "--slices"], "--slices needs a value"],
				[["--paths", "a", "--graph"], "--graph needs a value"],
			]) {
				isBroken(
					runLane(args, { cwd: repo }),
					start,
					args.join(" ") || "(none)",
				);
			}
			const parent = tempDir();
			const outside = join(parent, "not-a-repo");
			mkdirSync(outside);
			isBroken(
				runLane(["--paths", "a"], {
					cwd: outside,
					env: { GIT_CEILING_DIRECTORIES: parent },
				}),
				"git rev-parse failed: fatal:",
				"outside a repository",
			);
			// S5 rev. 1: a HEAD that exists but does not resolve is broken, not unborn.
			for (const [label, ref] of [
				["corrupt ref", "garbage\n"],
				[
					"ref to a missing object",
					"0000000000000000000000000000000000000001\n",
				],
			]) {
				const broken = newRepo();
				put(broken, "a.ts", "a\n");
				git(broken, "add", "-A");
				git(broken, "commit", "-q", "-m", "c0");
				writeFileSync(join(broken, ".git/refs/heads/main"), ref);
				isBroken(
					runLane(["--working", "--slices", "1"], { cwd: broken }),
					"git ",
					label,
				);
			}
			// Review-2 pin: a broken detached HEAD (HEAD itself names a missing object).
			const detachedBroken = newRepo();
			put(detachedBroken, "a.ts", "a\n");
			git(detachedBroken, "add", "-A");
			git(detachedBroken, "commit", "-q", "-m", "c0");
			writeFileSync(
				join(detachedBroken, ".git/HEAD"),
				"0000000000000000000000000000000000000001\n",
			);
			isBroken(
				runLane(["--working", "--slices", "1"], { cwd: detachedBroken }),
				"git ",
				"broken detached HEAD",
			);
			// Review-2 pin: a `-`-leading range is a revision for git, never a git option.
			isBroken(
				runLane(["--range", "-R"], { cwd: repo }),
				"git diff failed:",
				"--range -R",
			);
			// Importing the module never runs the CLI (D17: entry point only).
			const imported = spawnSync(
				process.execPath,
				[
					"--input-type=module",
					"-e",
					`await import(${JSON.stringify(pathToFileURL(LANE).href)});`,
					"--",
					"--working",
				],
				{ cwd: repo, encoding: "utf-8" },
			);
			// (is-main may note on stderr that `-e` has no script path to resolve.)
			expect.soft(imported.status, "import only").toBe(0);
			expect.soft(imported.stdout, "import only").toBe("");
			expect.soft(imported.stderr, "import only").not.toContain("lane:");
			// Pin: a broken .odin-lanes.json still classifies (D16).
			put(repo, ".odin-lanes.json", "{not json");
			const broken = runLane(["--paths", "src/a.ts", "--slices", "1"], {
				cwd: repo,
			});
			const out = broken.stdout.trimEnd().split("\n");
			expect.soft(broken.status).toBe(0);
			expect.soft(broken.stderr).toBe("");
			expect
				.soft(out.slice(0, 3))
				.toEqual([
					"lane: normal",
					"reason: within fast limits",
					"reason: broken config: raised to normal",
				]);
			expect
				.soft(out[3])
				.toMatch(
					/^diagnostic: broken config: \.odin-lanes\.json: invalid JSON \(.+\)$/,
				);
			expect
				.soft(out.slice(4))
				.toEqual([
					"diagnostic: lines unknown",
					"diagnostic: hub signal unavailable",
				]);
		},
		TEST_TIMEOUT,
	);
});

describe("lane config changes (S22)", () => {
	const CONFIG = ".odin-lanes.json";
	/** Stages everything and commits; returns the new commit's hash. */
	const commit = (repo, message) => {
		git(repo, "add", "-A");
		git(repo, "commit", "-q", "-m", message);
		return git(repo, "rev-parse", "HEAD");
	};

	it(
		"--paths over .odin-lanes.json is normal",
		() => {
			const repo = newRepo();
			expect(
				runLane(["--paths", ".odin-lanes.json", "--slices", "1"], {
					cwd: repo,
				}),
			).toEqual(
				printed(
					"lane: normal",
					"reason: lane config: .odin-lanes.json",
					"diagnostic: lines unknown",
					"diagnostic: hub signal unavailable",
				),
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"--range uses the stricter of the base and disk lane config",
		() => {
			const repo = newRepo();
			put(
				repo,
				CONFIG,
				'{"fast":{"maxLines":10,"maxFiles":50},"rigorous":{"minFiles":61}}',
			);
			const a = commit(repo, "A");
			put(repo, "src/a.js", lines(20));
			const b = commit(repo, "B");
			put(
				repo,
				CONFIG,
				'{"fast":{"maxLines":500,"maxFiles":0},"rigorous":{"minFiles":1}}',
			);
			const strict = printed(
				"lane: normal",
				"reason: lines: 20 > 10",
				"reason: files: 1 changed outside tests and fixtures > 0",
				"diagnostic: hub signal unavailable",
			);
			expect
				.soft(
					runLane(["--range", `${a}..${b}`, "--slices", "1"], { cwd: repo }),
				)
				.toEqual(strict);
			expect
				.soft(
					runLane(["--range", `${a}...${b}`, "--slices", "1"], { cwd: repo }),
				)
				.toEqual(strict);
			rmSync(join(repo, CONFIG));
			expect
				.soft(
					runLane(["--range", `${a}..${b}`, "--slices", "1"], { cwd: repo }),
				)
				.toEqual(
					printed(
						"lane: normal",
						"reason: lines: 20 > 10",
						"diagnostic: hub signal unavailable",
					),
				);

			// A base revision without the file contributes the defaults; the disk
			// file's maxLines 10 is the stricter (S22 revision 1).
			const bare = newRepo();
			put(bare, "README.md", "x\n");
			const c = commit(bare, "C");
			put(bare, "src/a.js", lines(20));
			const d = commit(bare, "D");
			put(bare, CONFIG, '{"fast":{"maxLines":10}}');
			expect
				.soft(
					runLane(["--range", `${c}..${d}`, "--slices", "1"], { cwd: bare }),
				)
				.toEqual(
					printed(
						"lane: normal",
						"reason: lines: 20 > 10",
						"diagnostic: hub signal unavailable",
					),
				);
		},
		TEST_TIMEOUT,
	);

	it(
		"--working and --paths use HEAD's lane config as the base",
		() => {
			const repo = newRepo();
			put(repo, CONFIG, '{"fast":{"maxFiles":1}}');
			commit(repo, "A");
			put(repo, CONFIG, '{"fast":{"maxFiles":50}}');
			put(repo, "a.js", "a\n");
			put(repo, "b.js", "b\n");
			expect
				.soft(
					runLane(["--paths", "a.js", "b.js", "--slices", "1"], { cwd: repo }),
				)
				.toEqual(
					printed(
						"lane: normal",
						"reason: files: 2 changed outside tests and fixtures > 1",
						"diagnostic: lines unknown",
						"diagnostic: hub signal unavailable",
					),
				);
			const working = runLane(["--working", "--slices", "1"], { cwd: repo });
			expect.soft(working.status).toBe(0);
			expect.soft(working.stdout.split("\n")[0]).toBe("lane: normal");
			expect
				.soft(working.stdout)
				.toContain("reason: files: 3 changed outside tests and fixtures > 1\n");
			expect
				.soft(working.stdout)
				.toContain("reason: lane config: .odin-lanes.json\n");

			// An unborn HEAD has no base: the disk file alone decides (B124).
			const unborn = newRepo();
			put(unborn, CONFIG, '{"fast":{"maxFiles":1}}');
			expect
				.soft(
					runLane(["--paths", "a.js", "b.js", "--slices", "1"], {
						cwd: unborn,
					}),
				)
				.toEqual(
					printed(
						"lane: normal",
						"reason: files: 2 changed outside tests and fixtures > 1",
						"diagnostic: lines unknown",
						"diagnostic: hub signal unavailable",
					),
				);
		},
		TEST_TIMEOUT,
	);

	it(
		"a broken lane config at the base revision is reported",
		() => {
			const parseError = (() => {
				try {
					JSON.parse("{oops");
				} catch (error) {
					return error.message;
				}
			})();
			const repo = newRepo();
			put(repo, CONFIG, "{oops");
			const a = commit(repo, "A");
			put(repo, "src/a.js", "a\n");
			const b = commit(repo, "B");
			rmSync(join(repo, CONFIG));
			expect
				.soft(
					runLane(["--range", `${a}..${b}`, "--slices", "1"], { cwd: repo }),
				)
				.toEqual(
					printed(
						"lane: normal",
						"reason: within fast limits",
						"reason: broken config: raised to normal",
						`diagnostic: broken config: .odin-lanes.json at ${a}: invalid JSON (${parseError})`,
						"diagnostic: hub signal unavailable",
					),
				);

			// Both broken: the disk diagnostic first, then the base one; one raise.
			put(repo, CONFIG, "{oops");
			const both = runLane(["--range", `${a}..${b}`, "--slices", "1"], {
				cwd: repo,
			});
			expect.soft(both.status).toBe(0);
			expect.soft(both.stderr).toBe("");
			expect
				.soft(both.stdout)
				.toBe(
					[
						"lane: normal",
						"reason: within fast limits",
						"reason: broken config: raised to normal",
						`diagnostic: broken config: .odin-lanes.json: invalid JSON (${parseError})`,
						`diagnostic: broken config: .odin-lanes.json at ${a}: invalid JSON (${parseError})`,
						"diagnostic: hub signal unavailable",
						"",
					].join("\n"),
				);

			const shaped = newRepo();
			put(shaped, CONFIG, '{"fast":{"maxLines":-1}}');
			const c = commit(shaped, "C");
			put(shaped, "src/a.js", "a\n");
			const d = commit(shaped, "D");
			rmSync(join(shaped, CONFIG));
			const out = runLane(["--range", `${c}..${d}`, "--slices", "1"], {
				cwd: shaped,
			});
			expect
				.soft(out.stdout)
				.toContain(
					`diagnostic: broken config: .odin-lanes.json at ${c}: fast.maxLines is not a non-negative integer\n`,
				);

			// Pin: a base that does not resolve is a broken call.
			const missing = runLane(["--range", "nosuch..HEAD", "--slices", "1"], {
				cwd: shaped,
			});
			expect.soft(missing.status).toBe(2);
			expect.soft(missing.stdout).toBe("");
			expect.soft(missing.stderr).toMatch(/^lane: broken: /);
		},
		TEST_TIMEOUT,
	);

	it(
		"--paths with a HEAD that does not resolve is a broken call",
		() => {
			const repo = newRepo();
			put(repo, "a.js", "a\n");
			commit(repo, "c0");
			writeFileSync(
				join(repo, ".git/refs/heads/main"),
				"0000000000000000000000000000000000000001\n",
			);
			expect(
				runLane(["--paths", "a.js", "--slices", "1"], { cwd: repo }),
			).toEqual({
				status: 2,
				stdout: "",
				stderr:
					"lane: broken: git rev-parse failed: HEAD does not name a commit\n",
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"--range reads the excluded commit's lane config, not the tip's",
		() => {
			const repo = newRepo();
			put(repo, CONFIG, '{"fast":{"maxLines":10}}\n');
			const a = commit(repo, "A");
			put(repo, CONFIG, '{"fast":{"maxLines":500}}\n');
			put(repo, "src/a.js", lines(20));
			const b = commit(repo, "B");
			const out = runLane(["--range", `${a}..${b}`, "--slices", "1"], {
				cwd: repo,
			});
			expect.soft(out.status).toBe(0);
			expect.soft(out.stdout).toContain("reason: lines: 22 > 10\n");
			expect
				.soft(out.stdout)
				.toContain("reason: lane config: .odin-lanes.json\n");
		},
		TEST_TIMEOUT,
	);

	it(
		"a base without the lane config contributes the defaults",
		() => {
			const repo = newRepo();
			put(repo, "README.md", "x\n");
			commit(repo, "c0");
			put(repo, CONFIG, '{"fast":{"maxFiles":50}}');
			const paths = ["p1.js", "p2.js", "p3.js", "p4.js", "p5.js", "p6.js"];
			expect(
				runLane(["--paths", ...paths, "--slices", "1"], { cwd: repo }),
			).toEqual(
				printed(
					"lane: normal",
					"reason: files: 6 changed outside tests and fixtures > 5",
					"diagnostic: lines unknown",
					"diagnostic: hub signal unavailable",
				),
			);
		},
		TEST_TIMEOUT,
	);

	/** The message JSON.parse gives for `text`. */
	const parseErrorOf = (text) => {
		try {
			JSON.parse(text);
		} catch (error) {
			return error.message;
		}
	};

	it(
		"a broken base lane config contributes the defaults",
		() => {
			const repo = newRepo();
			put(repo, CONFIG, "{oops");
			commit(repo, "c0");
			put(repo, CONFIG, '{"rigorous":{"minFiles":1000}}');
			const paths = Array.from({ length: 61 }, (_, i) => `p${i + 1}.js`);
			expect(
				runLane(["--paths", ...paths, "--slices", "1"], { cwd: repo }),
			).toEqual(
				printed(
					"lane: normal",
					"reason: files: 61 changed outside tests and fixtures > 5",
					`diagnostic: broken config: .odin-lanes.json at HEAD: invalid JSON (${parseErrorOf("{oops")})`,
					"diagnostic: lines unknown",
					"diagnostic: hub signal unavailable",
				),
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"pins: single-revision ranges, the HEAD label and a lone base diagnostic",
		() => {
			// (a) A single revision is its own base.
			const single = newRepo();
			put(single, CONFIG, '{"fast":{"maxLines":10}}\n');
			const a = commit(single, "A");
			put(single, CONFIG, '{"fast":{"maxLines":500}}\n');
			put(single, "src/a.js", lines(20));
			git(single, "add", "src/a.js"); // `git diff <rev>` sees tracked files only
			const one = runLane(["--range", a, "--slices", "1"], { cwd: single });
			expect.soft(one.status).toBe(0);
			expect.soft(one.stdout).toContain("reason: lines: 22 > 10\n");

			// (b) An empty left side reads as HEAD.
			const repo = newRepo();
			put(repo, CONFIG, "{oops");
			const c = commit(repo, "C");
			put(repo, "src/a.js", "a\n");
			const d = commit(repo, "D");
			git(repo, "checkout", "-q", "--detach", c);
			const left = runLane(["--range", `..${d}`, "--slices", "1"], {
				cwd: repo,
			});
			expect.soft(left.status).toBe(0);
			expect
				.soft(left.stdout)
				.toContain(
					`diagnostic: broken config: .odin-lanes.json at HEAD: invalid JSON (${parseErrorOf("{oops")})\n`,
				);

			// (c) A broken base diagnostic with no other diagnostic before it.
			git(repo, "checkout", "-q", "main");
			rmSync(join(repo, CONFIG));
			const graph = join(tempDir(), "graph.json");
			writeFileSync(graph, JSON.stringify({ modules: [] }));
			const lone = runLane(
				["--range", `${c}..${d}`, "--slices", "1", "--graph", graph],
				{ cwd: repo },
			);
			expect.soft(lone.status).toBe(0);
			expect
				.soft(
					lone.stdout
						.split("\n")
						.filter((line) => line.startsWith("diagnostic: ")),
				)
				.toEqual([
					`diagnostic: broken config: .odin-lanes.json at ${c}: invalid JSON (${parseErrorOf("{oops")})`,
				]);
		},
		TEST_TIMEOUT,
	);
});

describe("the rpiv-named lane config fallback", () => {
	// The file a repository set up for rpiv holds: read only where CONFIG is absent.
	const CONFIG = ".odin-lanes.json";
	const RPIV_CONFIG = ".rpiv-lanes.json";
	const commit = (repo, message) => {
		git(repo, "add", "-A");
		git(repo, "commit", "-q", "-m", message);
		return git(repo, "rev-parse", "HEAD");
	};
	/** A repository whose base commit holds `files`, then a tip adding 20 lines
	    to src/a.js; the config files are gone from disk afterwards. */
	const rangeRepo = (files) => {
		const repo = newRepo();
		put(repo, "README.md", "x\n");
		for (const [name, text] of Object.entries(files)) put(repo, name, text);
		const a = commit(repo, "A");
		put(repo, "src/a.js", lines(20));
		const b = commit(repo, "B");
		for (const name of Object.keys(files)) rmSync(join(repo, name));
		return { repo, range: `${a}..${b}`, a };
	};
	const runRange = ({ repo, range }) =>
		runLane(["--range", range, "--slices", "1"], { cwd: repo });
	const tight = '{"fast":{"maxLines":10}}';
	const loose = '{"fast":{"maxLines":500}}';
	const tightLane = printed(
		"lane: normal",
		"reason: lines: 20 > 10",
		"diagnostic: hub signal unavailable",
	);
	const fastLane = printed(
		"lane: fast",
		"reason: within fast limits",
		"diagnostic: hub signal unavailable",
	);

	it(
		"reads a base revision's .rpiv-lanes.json where it has no .odin-lanes.json",
		() => {
			expect
				.soft(runRange(rangeRepo({ [CONFIG]: tight })), "odin only")
				.toEqual(tightLane);
			expect
				.soft(runRange(rangeRepo({ [RPIV_CONFIG]: tight })), "rpiv only")
				.toEqual(tightLane);
		},
		TEST_TIMEOUT,
	);

	it(
		"prefers a base revision's .odin-lanes.json over its .rpiv-lanes.json",
		() => {
			expect
				.soft(
					runRange(rangeRepo({ [CONFIG]: loose, [RPIV_CONFIG]: tight })),
					"odin loose",
				)
				.toEqual(fastLane);
			expect
				.soft(
					runRange(rangeRepo({ [CONFIG]: tight, [RPIV_CONFIG]: loose })),
					"odin tight",
				)
				.toEqual(tightLane);
		},
		TEST_TIMEOUT,
	);

	it(
		"reads the disk .rpiv-lanes.json where .odin-lanes.json is absent, odin winning",
		() => {
			const { repo, range } = rangeRepo({});
			put(repo, RPIV_CONFIG, tight);
			expect.soft(runRange({ repo, range }), "odin only").toEqual(tightLane);
			put(repo, CONFIG, loose);
			expect.soft(runRange({ repo, range }), "both").toEqual(fastLane);
		},
		TEST_TIMEOUT,
	);

	it(
		"reports a broken .rpiv-lanes.json, on disk or at the base, by its name",
		() => {
			const parseError = (() => {
				try {
					JSON.parse("{oops");
				} catch (error) {
					return error.message;
				}
			})();
			const base = rangeRepo({ [RPIV_CONFIG]: "{oops" });
			expect
				.soft(runRange(base), "base")
				.toEqual(
					printed(
						"lane: normal",
						"reason: within fast limits",
						"reason: broken config: raised to normal",
						`diagnostic: broken config: .rpiv-lanes.json at ${base.a}: invalid JSON (${parseError})`,
						"diagnostic: hub signal unavailable",
					),
				);
			const disk = rangeRepo({});
			put(disk.repo, RPIV_CONFIG, "{oops");
			expect
				.soft(runRange(disk), "disk")
				.toEqual(
					printed(
						"lane: normal",
						"reason: within fast limits",
						"reason: broken config: raised to normal",
						`diagnostic: broken config: .rpiv-lanes.json: invalid JSON (${parseError})`,
						"diagnostic: hub signal unavailable",
					),
				);
		},
		TEST_TIMEOUT,
	);
});

// W2a S5b: an absolute `--paths` value is read from the repository root, so the
// folders above the repository never count (a repository kept under `build/` was
// "no changed files"), and a path outside the repository is a broken call.
describe("--paths read from the repository root (W2a S5b)", () => {
	/** A fresh repository at `<temp>/build/repo`: `build` is a generated-folder name. */
	const repoUnderBuild = () => {
		const repo = join(tempDir(), "build", "repo");
		mkdirSync(repo, { recursive: true });
		return initRepo(repo);
	};
	const migration = printed(
		"lane: normal",
		"reason: migration: db/migrations/x.sql",
		"diagnostic: lines unknown",
		"diagnostic: hub signal unavailable",
	);
	const outsideBroken = (path) => ({
		status: 2,
		stdout: "",
		stderr: `lane: broken: --paths names a path outside the repository: ${path}\n`,
	});

	it(
		"grades an absolute path inside a repository kept under build/",
		() => {
			const repo = repoUnderBuild();
			expect
				.soft(
					runLane(["--paths", join(repo, "src", "auth.ts"), "--slices", "1"], {
						cwd: repo,
					}),
					"source file",
				)
				.toEqual(
					printed(
						"lane: fast",
						"reason: within fast limits",
						"diagnostic: lines unknown",
						"diagnostic: hub signal unavailable",
					),
				);
			expect
				.soft(
					runLane(
						[
							"--paths",
							join(repo, "db", "migrations", "x.sql"),
							"--slices",
							"1",
						],
						{ cwd: repo },
					),
					"migration",
				)
				.toEqual(migration);
			// A generated folder INSIDE the repository is still dropped.
			expect
				.soft(
					runLane(["--paths", join(repo, "dist", "a.js"), "--slices", "1"], {
						cwd: repo,
					}),
					"generated inside",
				)
				.toEqual(
					printed(
						"lane: normal",
						"reason: no changed files",
						"diagnostic: no changed files",
						"diagnostic: excluded generated/media files: 1",
					),
				);
			// Graph hub keys are repository paths, so an absolute path matches them.
			putGraphs(repo);
			expect
				.soft(
					runLane(
						[
							"--paths",
							join(repo, "src", "core.ts"),
							"--slices",
							"1",
							"--graph",
							"graphs/dc.json",
						],
						{ cwd: repo },
					),
					"hub",
				)
				.toEqual(
					printed(
						"lane: normal",
						"reason: hub: src/core.ts",
						"diagnostic: lines unknown",
					),
				);
		},
		TEST_TIMEOUT,
	);

	it(
		"refuses a path outside the repository as a broken call",
		() => {
			const repo = newRepo();
			const elsewhere = join(tempDir(), "x.ts");
			for (const [args, path, label] of [
				[["--paths", elsewhere], elsewhere, "absolute outside"],
				[["--paths", "src/a.ts", elsewhere], elsewhere, "with an inside path"],
				[["--paths", "../x.ts"], "../x.ts", "relative outside"],
				[["--paths", "src/../../x.ts"], "src/../../x.ts", "relative escape"],
			]) {
				expect
					.soft(runLane([...args, "--slices", "1"], { cwd: repo }), label)
					.toEqual(outsideBroken(path));
			}
			for (const root of [repo, ".", "./", "src/.."]) {
				expect
					.soft(
						runLane(["--paths", root, "--slices", "1"], { cwd: repo }),
						root,
					)
					.toEqual({
						status: 2,
						stdout: "",
						stderr: `lane: broken: --paths names the repository root, not a file: ${root}\n`,
					});
			}
		},
		TEST_TIMEOUT,
	);

	it.skipIf(process.platform !== "win32")(
		"matches a repository named by its 8.3 short alias",
		(ctx) => {
			const repo = repoUnderBuild();
			const short = shortAliasOf(repo);
			if (short.toLowerCase() === repo.toLowerCase())
				ctx.skip("this volume makes no 8.3 short names");
			const path = (root) => join(root, "db", "migrations", "x.sql");
			expect
				.soft(
					runLane(["--paths", path(short), "--slices", "1"], { cwd: repo }),
					"short path, long cwd",
				)
				.toEqual(migration);
			expect
				.soft(
					runLane(["--paths", path(repo), "--slices", "1"], { cwd: short }),
					"long path, short cwd",
				)
				.toEqual(migration);
		},
		TEST_TIMEOUT,
	);

	it(
		"matches a repository reached through a link",
		() => {
			const repo = repoUnderBuild();
			const link = join(tempDir(), "link");
			// A junction on Windows needs no admin rights; elsewhere the type is ignored.
			symlinkSync(repo, link, "junction");
			const path = (root) => join(root, "db", "migrations", "x.sql");
			expect
				.soft(
					runLane(["--paths", path(link), "--slices", "1"], { cwd: repo }),
					"linked path, real cwd",
				)
				.toEqual(migration);
			expect
				.soft(
					runLane(["--paths", path(repo), "--slices", "1"], { cwd: link }),
					"real path, linked cwd",
				)
				.toEqual(migration);
		},
		TEST_TIMEOUT,
	);

	it(
		"reports a schema file and drops one in a generated folder",
		() => {
			const repo = newRepo();
			expect
				.soft(
					runLane(
						["--paths", "openapi.yaml", "dist/openapi.json", "--slices", "1"],
						{ cwd: repo },
					),
				)
				.toEqual(
					printed(
						"lane: normal",
						"reason: openapi spec: openapi.yaml",
						"diagnostic: lines unknown",
						"diagnostic: hub signal unavailable",
						"diagnostic: excluded generated/media files: 1",
					),
				);
			expect
				.soft(
					runLane(["--paths", "build/schema.graphql", "--slices", "1"], {
						cwd: repo,
					}),
				)
				.toEqual(
					printed(
						"lane: normal",
						"reason: no changed files",
						"diagnostic: no changed files",
						"diagnostic: excluded generated/media files: 1",
					),
				);
		},
		TEST_TIMEOUT,
	);
});
