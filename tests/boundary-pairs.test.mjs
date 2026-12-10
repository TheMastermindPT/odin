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
				"write-read\tsrc/store.mjs\tsrc/finalize.mjs\tcross_verify, crossVerify",
			);
			expect(
				rows.filter((row) =>
					row.startsWith("write-read\tsrc/store.mjs\tsrc/finalize.mjs\t"),
				),
			).toHaveLength(1);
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
			const writeReadRows = rows.filter((row) =>
				row.startsWith("write-read\tsrc/store.mjs\tsrc/finalize.mjs\t"),
			);
			expect(writeReadRows).toEqual([
				"write-read\tsrc/store.mjs\tsrc/finalize.mjs\tcross_verify, crossVerify",
			]);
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

	it(
		"groups multiple anchors for the same (kind, a, b) before applying --max",
		() => {
			const groupRepo = mkdtempSync(join(tmpdir(), "boundary-pairs-group-"));
			try {
				const gitG = (...args) =>
					execFileSync("git", args, { cwd: groupRepo, encoding: "utf8" });
				const put = (path, lines) => {
					mkdirSync(join(groupRepo, path, ".."), { recursive: true });
					writeFileSync(join(groupRepo, path), lines.join("\n"));
				};
				gitG("init", "-q", "-b", "main");
				gitG("config", "user.email", "t@t.test");
				gitG("config", "user.name", "t");
				gitG("config", "core.autocrlf", "false");
				put("src/a.mjs", ["export const a = 0;", ""]);
				put("src/b.mjs", ["export const b = 0;", ""]);
				put("src/c.mjs", ["export const c = 0;", ""]);
				put("src/d.mjs", ["export const d = 0;", ""]);
				gitG("add", ".");
				gitG("commit", "-q", "-m", "base");
				put("src/a.mjs", [
					'export const a = ["alpha_one", "alpha_two", "alpha_three", "alpha_four", "alpha_five"];',
					"export const extraA = 1;",
					"export const extraA2 = 2;",
					"",
				]);
				put("src/b.mjs", [
					'export const b = ["alpha_one", "alpha_two", "alpha_three", "alpha_four", "alpha_five"];',
					"export const extraB = 1;",
					"export const extraB2 = 2;",
					"",
				]);
				put("src/c.mjs", ['export const c = "gamma_only";', ""]);
				put("src/d.mjs", ['export const d = "gamma_only";', ""]);
				gitG("add", ".");
				gitG("commit", "-q", "-m", "add shared keys");
				const out = execFileSync("node", [RANGE, "HEAD~1..HEAD"], {
					cwd: groupRepo,
					encoding: "utf8",
				});
				const mf = out.match(/^changed_files_manifest:\s+(.+)$/m)?.[1] ?? "";
				execFileSync("node", [ASSEMBLE, mf], {
					cwd: groupRepo,
					encoding: "utf8",
				});
				const run = pairs(["--manifest", mf, "--max", "2"], groupRepo);
				expect(run.status, run.stdout).toBe(0);
				expect(run.stdout).toMatch(/^boundary_pairs: 2$/m);
				expect(run.stdout).toMatch(/^dropped: 0 pair\(s\) over the cap$/m);
				expect(rowsOf(run.stdout)).toEqual([
					"shared-key\tsrc/a.mjs\tsrc/b.mjs\talpha_five, alpha_four, alpha_one, alpha_three, alpha_two",
					"shared-key\tsrc/c.mjs\tsrc/d.mjs\tgamma_only",
				]);
			} finally {
				rmSync(groupRepo, { recursive: true, force: true });
			}
		},
		TIMEOUT,
	);
});

describe("boundary-pairs: grouping many shared keys", () => {
	it("groups tens of thousands of shared anchors in linear time, in ranked order", () => {
		const count = 40_000;
		const keys = Array.from(
			{ length: count },
			(_, i) => `"shared_key_${i}"`,
		).join(", ");
		const files = new Map(
			["src/a.mjs", "src/b.mjs"].map((path) => [
				path,
				{
					path,
					added: [`export const table = [${keys}];`],
					removed: 0,
					headers: [],
				},
			]),
		);

		const start = performance.now();
		const rows = rowsOf(
			`${pairsReport({ files, unparsed: [] }, () => null, 40).join("\n")}\n`,
		);
		const elapsedMs = performance.now() - start;

		expect(rows).toHaveLength(1);
		const anchors = rows[0].split("\t")[3].split(", ");
		expect(anchors).toHaveLength(count);
		expect(new Set(anchors).size).toBe(count);
		expect(anchors.slice(0, 3)).toEqual([
			"shared_key_0",
			"shared_key_1",
			"shared_key_10",
		]);
		expect(
			elapsedMs,
			`expected linear anchor grouping under ${scaled(1500)}ms, got ${elapsedMs.toFixed(1)}ms`,
		).toBeLessThan(scaled(1500));
	});
});

describe("boundary-pairs: Python call pairs", () => {
	it("links relative, parenthesized dotted, and module Python imports with __all__ and fan-out ranking", () => {
		const pyFiles = {
			"src/pkg/db.py": [
				"MAX_ROWS: int = 200",
				"_INTERNAL_LIMIT = 5",
				"",
				"async def query(sql):",
				"    return sql.strip()",
				"",
				"def _secret():",
				"    return 1",
				"",
				"class Session:",
				"    def close(self):",
				"        return True",
				"",
			],
			"src/pkg/public_api.py": [
				'__all__ = ["exported_fn", "PUBLIC_TOKEN"]',
				"",
				'PUBLIC_TOKEN = "tok_v2"',
				"",
				"def exported_fn():",
				"    return 2",
				"",
				"def hidden_fn():",
				"    return 3",
				"",
			],
			"src/pkg/rel_caller.py": [
				"from .db import query as run_query, Session, _secret",
				"from .public_api import exported_fn, hidden_fn",
				"",
				"def handle():",
				"    return (run_query, Session, _secret, exported_fn, hidden_fn)",
				"",
			],
			"src/pkg/sub/parent_caller.py": [
				"from ..db import (",
				"    query,  # primary query entry",
				"    MAX_ROWS,",
				")",
				"",
				"def fetch():",
				"    return (query, MAX_ROWS)",
				"",
			],
			"src/app/dotted_caller.py": [
				"from pkg.db import (",
				"    query,  # resolved under src/pkg/db.py",
				")",
				"import pkg.public_api as pub",
				"",
				"def run_app():",
				"    return (query, pub.PUBLIC_TOKEN, pub.hidden_fn)",
				"",
			],
			"src/pkg/mod_caller.py": [
				"from . import db as database",
				"from pkg import public_api",
				"",
				"def use_mod():",
				"    return (database.Session(), public_api.exported_fn())",
				"",
			],
			"src/pkg/shared_a.py": ['KEY = "shared_py_anchor"', ""],
			"src/pkg/shared_b.py": ['KEY = "shared_py_anchor"', ""],
		};

		const files = new Map(
			Object.entries(pyFiles).map(([path, lines]) => [
				path,
				{ path, added: lines, removed: 0, headers: [] },
			]),
		);
		const read = (path) =>
			pyFiles[path] ? `${pyFiles[path].join("\n")}\n` : null;

		const reportLines = pairsReport({ files, unparsed: [] }, read, 40);
		const stdout = `${reportLines.join("\n")}\n`;

		expect(stdout).toMatch(
			/^heuristic: regex over the net diff's added lines; call pairs read JS\/TS and Python import statements$/m,
		);

		const rows = rowsOf(stdout);

		// Fan-out on src/pkg/db.py::query (3 callers: rel_caller, parent_caller, dotted_caller)
		// and Session (2 callers: rel_caller, mod_caller) and exported_fn (2 callers: rel_caller, mod_caller)
		// rank ahead of shared-key pairs.
		const sharedIdx = rows.findIndex((r) => r.startsWith("shared-key\t"));
		expect(sharedIdx).toBeGreaterThan(0);

		const dbQueryCallers = [
			"src/app/dotted_caller.py",
			"src/pkg/rel_caller.py",
			"src/pkg/sub/parent_caller.py",
		];
		for (const caller of dbQueryCallers) {
			const idx = rows.findIndex(
				(r) =>
					r.startsWith(`call\tsrc/pkg/db.py\t${caller}\t`) &&
					r.split("\t")[3].split(", ").includes("query"),
			);
			expect(
				idx,
				`expected query fan-out row for ${caller}`,
			).toBeGreaterThanOrEqual(0);
			expect(
				idx,
				`expected query fan-out before shared-key for ${caller}`,
			).toBeLessThan(sharedIdx);
		}

		// Relative import groups query and Session for rel_caller, never _secret.
		const relDbRow = rows.find((r) =>
			r.startsWith("call\tsrc/pkg/db.py\tsrc/pkg/rel_caller.py\t"),
		);
		expect(relDbRow).toBeDefined();
		expect(relDbRow.split("\t")[3].split(", ").sort()).toEqual([
			"Session",
			"query",
		]);

		// Multi-line parenthesized ..db import links query (fan-out) before MAX_ROWS (single caller).
		const parentDbRow = rows.find((r) =>
			r.startsWith("call\tsrc/pkg/db.py\tsrc/pkg/sub/parent_caller.py\t"),
		);
		expect(parentDbRow).toBe(
			"call\tsrc/pkg/db.py\tsrc/pkg/sub/parent_caller.py\tquery, MAX_ROWS",
		);

		// Module import `from . import db as database` links Session via database.Session().
		expect(rows).toContain(
			"call\tsrc/pkg/db.py\tsrc/pkg/mod_caller.py\tSession",
		);

		// Module import `import pkg.public_api as pub` links PUBLIC_TOKEN (in __all__),
		// and excludes hidden_fn (not in __all__).
		expect(rows).toContain(
			"call\tsrc/pkg/public_api.py\tsrc/app/dotted_caller.py\tPUBLIC_TOKEN",
		);
		expect(rows).toContain(
			"call\tsrc/pkg/public_api.py\tsrc/pkg/rel_caller.py\texported_fn",
		);
		expect(rows).toContain(
			"call\tsrc/pkg/public_api.py\tsrc/pkg/mod_caller.py\texported_fn",
		);
		for (const row of rows) {
			expect(row).not.toContain("_secret");
			expect(row).not.toContain("_INTERNAL_LIMIT");
			expect(row).not.toContain("hidden_fn");
		}
	});

	it("handles body-only enclosing defs, bare module imports, __init__.py exports, and ambiguous suffixes", () => {
		const contents = {
			"pkg/__init__.py": ["def init_service():", "    return 'ready'", ""],
			"pkg/core.py": [
				"class Runner:",
				"    def execute(self):",
				"        return 42",
				"",
			],
			"pkg/consumer.py": [
				"from . import init_service",
				"import pkg.core",
				"",
				"def main():",
				"    return (init_service(), pkg.core.Runner())",
				"",
			],
			"svc_a/shared/mod.py": ["def ambig():", "    return 1", ""],
			"svc_b/shared/mod.py": ["def ambig():", "    return 2", ""],
			"caller/use_ambig.py": [
				"from shared.mod import ambig",
				"",
				"def go():",
				"    return ambig()",
				"",
			],
		};
		const files = new Map([
			[
				"pkg/__init__.py",
				{
					path: "pkg/__init__.py",
					added: ["    return 'ready'"],
					removed: 0,
					headers: [],
				},
			],
			[
				"pkg/core.py",
				{
					path: "pkg/core.py",
					added: ["        return 42"],
					removed: 0,
					headers: ["    def execute(self):"],
				},
			],
			[
				"pkg/consumer.py",
				{
					path: "pkg/consumer.py",
					added: ["    return (init_service(), pkg.core.Runner())"],
					removed: 0,
					headers: [],
				},
			],
			[
				"svc_a/shared/mod.py",
				{
					path: "svc_a/shared/mod.py",
					added: contents["svc_a/shared/mod.py"],
					removed: 0,
					headers: [],
				},
			],
			[
				"svc_b/shared/mod.py",
				{
					path: "svc_b/shared/mod.py",
					added: contents["svc_b/shared/mod.py"],
					removed: 0,
					headers: [],
				},
			],
			[
				"caller/use_ambig.py",
				{
					path: "caller/use_ambig.py",
					added: contents["caller/use_ambig.py"],
					removed: 0,
					headers: [],
				},
			],
		]);
		const read = (path) =>
			contents[path] ? `${contents[path].join("\n")}\n` : null;

		const rows = rowsOf(
			`${pairsReport({ files, unparsed: [] }, read, 40).join("\n")}\n`,
		);
		expect(rows).toContain(
			"call\tpkg/__init__.py\tpkg/consumer.py\tinit_service",
		);
		expect(rows).toContain("call\tpkg/core.py\tpkg/consumer.py\tRunner");
		expect(rows.filter((r) => r.includes("ambig"))).toEqual([]);
	});

	it("falls back to public symbols when __all__ is reassigned or mutated", () => {
		const contents = {
			"pkg/reassigned.py": [
				'__all__ = ["old"]',
				'__all__ = ["new"]',
				"",
				"def old():",
				"    return 1",
				"",
				"def new():",
				"    return 2",
				"",
			],
			"pkg/dynamic_second.py": [
				'__all__ = ["first"]',
				"__all__ = build_all()",
				"",
				"def first():",
				"    return 1",
				"",
				"def extra():",
				"    return 2",
				"",
			],
			"pkg/deleted_all.py": [
				'__all__ = ["only"]',
				"del __all__",
				"",
				"def other():",
				"    return 3",
				"",
			],
			"pkg/mutated_all.py": [
				'__all__ = ["kept", "drop_me"]',
				'__all__.remove("drop_me")',
				"",
				"def dynamic_pub():",
				"    return 4",
				"",
			],
			"pkg/caller.py": [
				"from .reassigned import new",
				"from .dynamic_second import extra",
				"from .deleted_all import other",
				"from .mutated_all import dynamic_pub",
				"",
				"def run():",
				"    return (new(), extra(), other(), dynamic_pub())",
				"",
			],
		};
		const files = new Map(
			Object.entries(contents).map(([path, lines]) => [
				path,
				{ path, added: lines, removed: 0, headers: [] },
			]),
		);
		const read = (path) =>
			contents[path] ? `${contents[path].join("\n")}\n` : null;

		const rows = rowsOf(
			`${pairsReport({ files, unparsed: [] }, read, 40).join("\n")}\n`,
		);
		expect(rows).toContain("call\tpkg/reassigned.py\tpkg/caller.py\tnew");
		expect(rows).toContain("call\tpkg/dynamic_second.py\tpkg/caller.py\textra");
		expect(rows).toContain("call\tpkg/deleted_all.py\tpkg/caller.py\tother");
		expect(rows).toContain(
			"call\tpkg/mutated_all.py\tpkg/caller.py\tdynamic_pub",
		);
	});

	it("reads triple-quoted __all__ names and keeps a real empty __all__ empty", () => {
		const contents = {
			"pkg/triple.py": [
				"__all__ = [\"\"\"entry\"\"\", '''other''']",
				"",
				"def entry():",
				"    return 1",
				"",
				"def hidden():",
				"    return 2",
				"",
			],
			"pkg/multiline.py": [
				'__all__ = ["""multi',
				'line"""]',
				"",
				"def fallback():",
				"    return 3",
				"",
			],
			"pkg/empty.py": ["__all__ = []", "", "def sealed():", "    return 4", ""],
			"pkg/caller.py": [
				"from .triple import entry, hidden",
				"from .multiline import fallback",
				"from .empty import sealed",
				"",
				"def run():",
				"    return (entry(), hidden(), fallback(), sealed())",
				"",
			],
		};
		const files = new Map(
			Object.entries(contents).map(([path, lines]) => [
				path,
				{ path, added: lines, removed: 0, headers: [] },
			]),
		);
		const read = (path) =>
			contents[path] ? `${contents[path].join("\n")}\n` : null;

		const rows = rowsOf(
			`${pairsReport({ files, unparsed: [] }, read, 40).join("\n")}\n`,
		);
		expect(rows).toContain("call\tpkg/triple.py\tpkg/caller.py\tentry");
		expect(rows.filter((r) => r.includes("hidden"))).toEqual([]);
		expect(rows).toContain("call\tpkg/multiline.py\tpkg/caller.py\tfallback");
		expect(rows.filter((r) => r.includes("sealed"))).toEqual([]);
	});

	it("resolves enclosing Python declarations across duplicate added lines", () => {
		const contents = {
			"pkg/constants.py": [
				"FIRST = [",
				'    "shared_item",',
				"]",
				"SECOND = [",
				'    "shared_item",',
				"]",
				"",
			],
			"pkg/use_second.py": [
				"from .constants import SECOND",
				"",
				"def read():",
				"    return SECOND",
				"",
			],
		};
		const files = new Map([
			[
				"pkg/constants.py",
				{
					path: "pkg/constants.py",
					added: ['    "shared_item",'],
					removed: 0,
					headers: [],
				},
			],
			[
				"pkg/use_second.py",
				{
					path: "pkg/use_second.py",
					added: ["    return SECOND"],
					removed: 0,
					headers: [],
				},
			],
		]);
		const read = (path) =>
			contents[path] ? `${contents[path].join("\n")}\n` : null;

		const rows = rowsOf(
			`${pairsReport({ files, unparsed: [] }, read, 40).join("\n")}\n`,
		);
		expect(rows).toContain("call\tpkg/constants.py\tpkg/use_second.py\tSECOND");
	});

	it("scales linearly on Python files with thousands of repeated added lines", () => {
		const repeated = Array.from({ length: 3_000 }, () => "    0,");
		const contents = {
			"pkg/generated.py": ["TABLE = [", ...repeated, "]", ""],
			"pkg/reader.py": [
				"from .generated import TABLE",
				"",
				"def total():",
				"    return len(TABLE)",
				"",
			],
		};
		const files = new Map([
			[
				"pkg/generated.py",
				{
					path: "pkg/generated.py",
					added: repeated,
					removed: 0,
					headers: [],
				},
			],
			[
				"pkg/reader.py",
				{
					path: "pkg/reader.py",
					added: ["    return len(TABLE)"],
					removed: 0,
					headers: [],
				},
			],
		]);
		const read = (path) =>
			contents[path] ? `${contents[path].join("\n")}\n` : null;

		const start = performance.now();
		const rows = rowsOf(
			`${pairsReport({ files, unparsed: [] }, read, 40).join("\n")}\n`,
		);
		const elapsedMs = performance.now() - start;

		expect(rows).toContain("call\tpkg/generated.py\tpkg/reader.py\tTABLE");
		expect(
			elapsedMs,
			`expected O(N) enclosing scan under ${scaled(500)}ms, got ${elapsedMs.toFixed(1)}ms`,
		).toBeLessThan(scaled(500));
	});

	it("ignores __all__ examples inside Python docstrings while respecting real __all__", () => {
		const contents = {
			"pkg/documented.py": [
				'"""Module example:',
				'__all__ = ["_entry"]',
				'"""',
				"",
				'__all__ = ["_entry"]',
				"",
				"def _entry():",
				"    return 2",
				"",
				"def _hidden():",
				"    return 3",
				"",
			],
			"pkg/use_doc.py": [
				"from .documented import _entry, _hidden",
				"",
				"def invoke():",
				"    return (_entry(), _hidden())",
				"",
			],
		};
		const files = new Map([
			[
				"pkg/documented.py",
				{
					path: "pkg/documented.py",
					added: ["    return 2", "    return 3"],
					removed: 0,
					headers: [],
				},
			],
			[
				"pkg/use_doc.py",
				{
					path: "pkg/use_doc.py",
					added: ["    return (_entry(), _hidden())"],
					removed: 0,
					headers: [],
				},
			],
		]);
		const read = (path) =>
			contents[path] ? `${contents[path].join("\n")}\n` : null;

		const rows = rowsOf(
			`${pairsReport({ files, unparsed: [] }, read, 40).join("\n")}\n`,
		);
		expect(rows).toContain("call\tpkg/documented.py\tpkg/use_doc.py\t_entry");
		expect(rows.filter((r) => r.includes("_hidden"))).toEqual([]);
	});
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
