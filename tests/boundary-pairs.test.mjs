// tests/boundary-pairs.test.mjs — slice W4b item A: the deep-review helper that lists the
// cross-file boundary pairs a change touches (call, shared-key, write-read), ranked and
// capped, with test files never a pair member and a broken read never an empty block.

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { pairsReport } from "../skills/deep-review/_helpers/boundary-pairs.mjs";
import { scaled } from "./helpers/timeout.mjs";

const HELPERS = fileURLToPath(
	new URL("../skills/deep-review/_helpers/", import.meta.url),
);
const RANGE = join(HELPERS, "review-range.mjs");
const ASSEMBLE = join(HELPERS, "assemble-review-patches.mjs");
const PAIRS = join(HELPERS, "boundary-pairs.mjs");

const BASE = {
	"src/log.mjs": [
		"export function writeLog(entry) {",
		"\treturn entry;",
		"}",
		"",
	],
	"src/cli.mjs": [
		'import { writeLog } from "./log.mjs";',
		"",
		"export const run = () => writeLog(1);",
		"",
	],
	"src/report.mjs": [
		'import { writeLog } from "./log.mjs";',
		"",
		"export const report = () => writeLog(1);",
		"",
	],
	"src/decide.mjs": ["export const decide = () => 1;", ""],
	"src/status.mjs": ["export const status = () => 1;", ""],
	"src/store.mjs": ["export const update = (f) => f;", ""],
	"src/finalize.mjs": ["export const finalize = (f) => f;", ""],
	"src/log.test.mjs": ['import { writeLog } from "./log.mjs";', ""],
};

const CHANGE = {
	"src/log.mjs": [
		"export function writeLog(entry) {",
		"\tconst stamped = { ...entry, at: 0 };",
		"\treturn stamped;",
		"}",
		"",
	],
	"src/cli.mjs": [
		'import { writeLog } from "./log.mjs";',
		"",
		"export const run = () => writeLog(2);",
		"",
	],
	"src/report.mjs": [
		'import { writeLog } from "./log.mjs";',
		"",
		"export const report = () => writeLog(2);",
		"",
	],
	"src/decide.mjs": [
		'const LOG = ".odin/decisions/log";',
		"export const decide = () => LOG;",
		"",
	],
	"src/status.mjs": [
		'import { join } from "node:path";',
		'import { decide } from "./decide.mjs";',
		"export const decided = () => decide();",
		'export const status = (root) => join(root, ".odin/decisions/log");',
		"",
	],
	"src/store.mjs": [
		"export const update = (f) => {",
		'\tf.crossVerify = "disputed";',
		"\tf.cross_verify = 1;",
		"\tf.marker = 1;",
		"\treturn f;",
		"};",
		"",
	],
	"src/finalize.mjs": [
		"export const finalize = (f) => {",
		'\tif (f.crossVerify === "disputed") return null;',
		"\tif (f.cross_verify) return f;",
		"\tif (f.marker) return f;",
		"\treturn f;",
		"};",
		"",
	],
	"src/log.test.mjs": [
		'import { writeLog } from "./log.mjs";',
		'writeLog(".odin/decisions/log");',
		"if (f.crossVerify) writeLog(1);",
		"",
	],
	"tests/helpers/setup.mjs": [
		'import { writeLog } from "../../src/log.mjs";',
		'export const seed = () => writeLog(".odin/decisions/log");',
		"export const check = (f) => (f.crossVerify ? 1 : 0);",
		"if (seed()) seed.crossVerify = 1;",
		"",
	],
};

// A general helper: one changed export imported by more changed files than the
// fan-out ceiling (6).
const HELPER_USERS = Array.from({ length: 7 }, (_, i) => `src/use-${i}.mjs`);
BASE["src/fmt.mjs"] = ["export const fmt = (x) => x;", ""];
CHANGE["src/fmt.mjs"] = ["export const fmt = (x) => `${x}`;", ""];
for (const [i, path] of HELPER_USERS.entries()) {
	const use = (n) => [
		'import { fmt } from "./fmt.mjs";',
		`export const use${i} = () => fmt(${n});`,
		"",
	];
	BASE[path] = use(1);
	CHANGE[path] = use(2);
}

const TIMEOUT = scaled(120_000);
let repo = "";
let manifest = "";

const git = (...args) =>
	execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
const writeTree = (files) => {
	for (const [path, lines] of Object.entries(files)) {
		mkdirSync(join(repo, path, ".."), { recursive: true });
		writeFileSync(join(repo, path), lines.join("\n"));
	}
};
const pairs = (args, cwd = repo) =>
	spawnSync("node", [PAIRS, ...args], { cwd, encoding: "utf8" });
const rowsOf = (stdout) => {
	const block = stdout.split("---boundary-pairs---\n")[1] ?? "";
	return block.split("\n").filter((line) => line.includes("\t"));
};

beforeAll(() => {
	repo = mkdtempSync(join(tmpdir(), "boundary-pairs-"));
	git("init", "-q", "-b", "main");
	git("config", "user.email", "t@t.test");
	git("config", "user.name", "t");
	git("config", "core.autocrlf", "false");
	writeTree(BASE);
	git("add", ".");
	git("commit", "-q", "-m", "base");
	writeTree(CHANGE);
	git("add", ".");
	git("commit", "-q", "-m", "change");
	const range = execFileSync("node", [RANGE, "HEAD~1..HEAD"], {
		cwd: repo,
		encoding: "utf8",
	});
	manifest = range.match(/^changed_files_manifest:\s+(.+)$/m)?.[1] ?? "";
	execFileSync("node", [ASSEMBLE, manifest], { cwd: repo, encoding: "utf8" });
}, TIMEOUT);

describe("boundary-pairs: one pair of each kind", () => {
	it(
		"finds the write-read, shared-key and call pairs, ranked by kind",
		() => {
			const run = pairs(["--manifest", manifest]);
			expect(run.status).toBe(0);
			expect(run.stdout).toMatch(/^---boundary-pairs-status--- ok$/m);
			expect(run.stdout).toMatch(/^heuristic: .*regex/m);
			const rows = rowsOf(run.stdout);
			expect(rows).toContain(
				"write-read\tsrc/store.mjs\tsrc/finalize.mjs\tcrossVerify",
			);
			expect(rows).toContain(
				"shared-key\tsrc/decide.mjs\tsrc/status.mjs\t.odin/decisions/log",
			);
			expect(rows).toContain("call\tsrc/decide.mjs\tsrc/status.mjs\tdecide");
		},
		TIMEOUT,
	);

	it(
		"ranks a call fan-out first, then write-read, shared-key and single-caller calls",
		() => {
			const rows = rowsOf(pairs(["--manifest", manifest]).stdout);
			expect(rows.slice(0, 2)).toEqual([
				"call\tsrc/log.mjs\tsrc/cli.mjs\twriteLog",
				"call\tsrc/log.mjs\tsrc/report.mjs\twriteLog",
			]);
			expect(rows.at(-1)).toBe("call\tsrc/decide.mjs\tsrc/status.mjs\tdecide");
			const middle = rows.slice(2, -1).map((row) => row.split("\t")[0]);
			expect(middle).toContain("write-read");
			expect(middle).toContain("shared-key");
			expect(middle).toEqual(
				[...middle].sort(
					(a, b) =>
						["write-read", "shared-key"].indexOf(a) -
						["write-read", "shared-key"].indexOf(b),
				),
			);
		},
		TIMEOUT,
	);

	it(
		"an export over the fan-out ceiling is a general helper: counted, never listed",
		() => {
			const run = pairs(["--manifest", manifest]);
			expect(run.stdout).toMatch(
				/^helpers: 1 export\(s\) over the fan-out ceiling$/m,
			);
			const rows = rowsOf(run.stdout);
			expect(rows.filter((row) => row.endsWith("\tfmt"))).toEqual([]);
			expect(rows[0]).toBe("call\tsrc/log.mjs\tsrc/cli.mjs\twriteLog");
		},
		TIMEOUT,
	);

	it(
		"a bare name is a key only with two or more parts; a quoted literal may be one word",
		() => {
			const rows = rowsOf(pairs(["--manifest", manifest]).stdout);
			expect(rows).toContain(
				"write-read\tsrc/store.mjs\tsrc/finalize.mjs\tcross_verify",
			);
			expect(rows).toContain(
				"shared-key\tsrc/finalize.mjs\tsrc/store.mjs\tdisputed",
			);
			expect(rows.filter((row) => row.endsWith("\tmarker"))).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"never makes a test file or test support file a pair member",
		() => {
			const rows = rowsOf(pairs(["--manifest", manifest]).stdout);
			expect(rows.length).toBeGreaterThan(0);
			for (const row of rows) {
				expect(row).not.toContain("log.test.mjs");
				expect(row).not.toContain("tests/helpers/");
			}
		},
		TIMEOUT,
	);
});

describe("boundary-pairs: the cap", () => {
	it(
		"keeps the top --max rows and says how many it dropped",
		() => {
			const all = rowsOf(pairs(["--manifest", manifest]).stdout);
			const run = pairs(["--manifest", manifest, "--max", "1"]);
			expect(rowsOf(run.stdout)).toEqual(all.slice(0, 1));
			expect(run.stdout).toMatch(
				new RegExp(
					`^dropped: ${all.length - 1} pair\\(s\\) over the cap$`,
					"m",
				),
			);
		},
		TIMEOUT,
	);
});

describe("boundary-pairs reads the net diff (I7, Q15)", () => {
	let netRepo = "";
	const gitNet = (...args) =>
		execFileSync("git", args, { cwd: netRepo, encoding: "utf8" }).trim();
	const put = (path, lines) => {
		mkdirSync(join(netRepo, path, ".."), { recursive: true });
		writeFileSync(join(netRepo, path), lines.join("\n"));
	};
	const rowsAt = (scope) => {
		const out = execFileSync("node", [RANGE, scope], {
			cwd: netRepo,
			encoding: "utf8",
		});
		const path = out.match(/^changed_files_manifest:\s+(.+)$/m)?.[1] ?? "";
		execFileSync("node", [ASSEMBLE, path], { cwd: netRepo, encoding: "utf8" });
		const run = pairs(["--manifest", path], netRepo);
		expect(run.status, run.stdout).toBe(0);
		return rowsOf(run.stdout);
	};

	beforeAll(() => {
		netRepo = mkdtempSync(join(tmpdir(), "boundary-pairs-net-"));
		gitNet("init", "-q", "-b", "main");
		gitNet("config", "user.email", "t@t.test");
		gitNet("config", "user.name", "t");
		gitNet("config", "core.autocrlf", "false");
		put("src/store.mjs", ["export const update = (f) => f;", ""]);
		put("src/finalize.mjs", ["export const finalize = (f) => f;", ""]);
		gitNet("add", ".");
		gitNet("commit", "-q", "-m", "base");
		put("src/store.mjs", [
			"export const update = (f) => {",
			"\tf.staleKey = 1;",
			"\tf.liveKey = 1;",
			"\treturn f;",
			"};",
			"",
		]);
		put("src/finalize.mjs", [
			"export const finalize = (f) => {",
			"\tif (f.staleKey) return null;",
			"\tif (f.liveKey) return f;",
			"\treturn f;",
			"};",
			"",
		]);
		gitNet("add", ".");
		gitNet("commit", "-q", "-m", "add keys");
		put("src/store.mjs", [
			"export const update = (f) => {",
			"\tf.liveKey = 1;",
			"\treturn f;",
			"};",
			"",
		]);
		gitNet("commit", "-q", "-am", "drop the stale write");
	}, TIMEOUT);

	it(
		"never anchors a pair on a line a later commit deleted",
		() => {
			const rows = rowsAt("HEAD~2..HEAD");
			expect(rows).toContain(
				"write-read\tsrc/store.mjs\tsrc/finalize.mjs\tliveKey",
			);
			expect(rows.filter((row) => row.endsWith("\tstaleKey"))).toEqual([]);
		},
		TIMEOUT,
	);
});

describe("boundary-pairs: an unread changed file reaches the output (L2)", () => {
	const UNREAD = /^unread: 1 changed file\(s\) not readable/m;

	it("names a numstat record with no parsed entry", () => {
		const files = new Map([
			[
				"src/a.mjs",
				{ path: "src/a.mjs", added: ["x"], removed: 0, headers: [] },
			],
		]);
		const lines = pairsReport(
			{ files, unparsed: ["src/lost.mjs"] },
			() => "export const x = 1;\n",
			40,
		);
		expect(lines.join("\n")).toMatch(UNREAD);
	});

	it("prints no unread line when every changed file was read", () => {
		const lines = pairsReport({ files: new Map(), unparsed: [] }, () => "", 40);
		expect(lines.join("\n")).not.toMatch(/^unread:/m);
	});

	it(
		"names a changed file missing at the reviewed revision (the working tree)",
		() => {
			const dir = mkdtempSync(join(tmpdir(), "boundary-pairs-unread-"));
			const run = (...args) =>
				execFileSync("git", args, { cwd: dir, encoding: "utf8" });
			run("init", "-q", "-b", "main");
			run("config", "user.email", "t@t.test");
			run("config", "user.name", "t");
			run("config", "core.autocrlf", "false");
			mkdirSync(join(dir, "src"));
			writeFileSync(join(dir, "src/a.mjs"), "export const a = 1;\n");
			run("add", ".");
			run("commit", "-q", "-m", "base");
			writeFileSync(join(dir, "src/a.mjs"), "export const a = 2;\n");
			run("add", ".");
			// Staged, then gone from disk: the staged diff names it, the reader cannot.
			rmSync(join(dir, "src/a.mjs"));
			const out = execFileSync("node", [RANGE, "staged"], {
				cwd: dir,
				encoding: "utf8",
			});
			const path = out.match(/^changed_files_manifest:\s+(.+)$/m)?.[1] ?? "";
			expect(path, out).not.toBe("");
			const result = pairs(["--manifest", path], dir);
			expect(result.status, result.stdout).toBe(0);
			expect(result.stdout).toMatch(UNREAD);
		},
		TIMEOUT,
	);
});

describe("boundary-pairs: a broken read is never an empty block", () => {
	const expectBroken = (run) => {
		expect(run.status).not.toBe(0);
		expect(run.stdout).toMatch(/^---boundary-pairs-status--- broken: \S/m);
		expect(run.stdout).not.toContain("---boundary-pairs---\n");
	};

	it(
		"reports a manifest it cannot read",
		() => expectBroken(pairs(["--manifest", join(repo, "missing.json")])),
		TIMEOUT,
	);

	it(
		"reports a manifest that names no reviewed change",
		() => {
			const bare = join(repo, "bare.json");
			writeFileSync(bare, JSON.stringify({ version: 1, changedFiles: [] }));
			expectBroken(pairs(["--manifest", bare]));
		},
		TIMEOUT,
	);

	it(
		"reports a run outside a git repository",
		() => {
			const outside = mkdtempSync(join(tmpdir(), "boundary-pairs-nogit-"));
			expectBroken(pairs(["--manifest", manifest], outside));
		},
		TIMEOUT,
	);

	it(
		"reports a --max that is not a positive integer",
		() => expectBroken(pairs(["--manifest", manifest, "--max", "0"])),
		TIMEOUT,
	);
});
