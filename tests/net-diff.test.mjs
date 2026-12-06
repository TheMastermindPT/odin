// tests/net-diff.test.mjs: the net change both sizing helpers read (deep-review's
// net-diff.mjs, used by review-signal.mjs and boundary-pairs.mjs). Each fixture is a
// temporary repository reviewed through review-range.mjs, then read by both helpers:
// a commit list that skips a commit, paths git writes with a tab or a mnemonic
// prefix, and a reviewed tip below HEAD with a generated file in range.

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import {
	parsePatch,
	reviewedRevision,
	unparsedPaths,
} from "../skills/deep-review/_helpers/net-diff.mjs";
import { scaled } from "./helpers/timeout.mjs";

const HELPERS = fileURLToPath(
	new URL("../skills/deep-review/_helpers/", import.meta.url),
);
const RANGE = join(HELPERS, "review-range.mjs");
const ASSEMBLE = join(HELPERS, "assemble-review-patches.mjs");
const PAIRS = join(HELPERS, "boundary-pairs.mjs");
const SIGNAL = join(HELPERS, "review-signal.mjs");
const TIMEOUT = scaled(120_000);

/** A fresh repository: `git`, `put` and `commit` helpers and its folder. */
function makeRepo(prefix) {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	const git = (...args) =>
		execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
	const put = (path, lines) => {
		mkdirSync(join(dir, path, ".."), { recursive: true });
		writeFileSync(join(dir, path), lines.join("\n"));
	};
	const commit = (message) => {
		git("add", "-A");
		git("commit", "-q", "-m", message);
		return git("rev-parse", "HEAD");
	};
	git("init", "-q", "-b", "main");
	git("config", "user.email", "t@t.test");
	git("config", "user.name", "t");
	git("config", "core.autocrlf", "false");
	return { dir, git, put, commit };
}

/** Both helpers' output for `scope` in `repo`: `{ signal, rows, pairs }`. */
function review(repo, scope) {
	const out = execFileSync("node", [RANGE, scope], {
		cwd: repo.dir,
		encoding: "utf8",
	});
	const manifest = out.match(/^changed_files_manifest:\s+(.+)$/m)?.[1] ?? "";
	expect(manifest, out).not.toBe("");
	execFileSync("node", [ASSEMBLE, manifest], { cwd: repo.dir });
	const run = (script) =>
		spawnSync("node", [script, "--manifest", manifest], {
			cwd: repo.dir,
			encoding: "utf8",
		});
	const signal = run(SIGNAL);
	const pairs = run(PAIRS);
	expect(signal.status, signal.stdout).toBe(0);
	expect(pairs.status, pairs.stdout).toBe(0);
	const block = pairs.stdout.split("---boundary-pairs---\n")[1] ?? "";
	return {
		signal: signal.stdout,
		pairs: pairs.stdout,
		rows: block.split("\n").filter((line) => line.includes("\t")),
	};
}

/** A write-read pair: `src/my file.mjs` writes spaceKey, `src/b.mjs` reads it. */
const SPACE_BASE = {
	"src/my file.mjs": ["export const update = (f) => f;", ""],
	"src/b.mjs": ["export const finalize = (f) => f;", ""],
};
const SPACE_CHANGE = {
	"src/my file.mjs": [
		"export const update = (f) => {",
		"\tf.spaceKey = 1;",
		"\treturn f;",
		"};",
		"",
	],
	"src/b.mjs": [
		"export const finalize = (f) => {",
		"\tif (f.spaceKey) return f;",
		"\treturn f;",
		"};",
		"",
	],
};
const SPACE_PAIR = "write-read\tsrc/my file.mjs\tsrc/b.mjs\tspaceKey";

/** A repository holding SPACE_BASE, `config` set, with SPACE_CHANGE committed on
    top when `committed`, else left in the working tree. */
function spaceRepo(prefix, config, committed) {
	const repo = makeRepo(prefix);
	for (const [key, value] of config) repo.git("config", key, value);
	for (const [path, lines] of Object.entries(SPACE_BASE)) repo.put(path, lines);
	repo.commit("base");
	for (const [path, lines] of Object.entries(SPACE_CHANGE))
		repo.put(path, lines);
	if (committed) repo.commit("change");
	return repo;
}

const filler = (n, tag) =>
	Array.from({ length: n }, (_, i) => `export const ${tag}${i} = ${i};`);

describe("a commit list that skips a commit sums the named commits (K4)", () => {
	const repo = makeRepo("net-diff-list-");
	let scope = "";

	beforeAll(() => {
		repo.put("src/store.mjs", ["export const update = (f) => f;", ""]);
		repo.put("src/finalize.mjs", ["export const finalize = (f) => f;", ""]);
		repo.commit("base");
		repo.put("src/store.mjs", [
			"export const update = (f) => {",
			"\tf.aOneKey = 1;",
			"\treturn f;",
			"};",
			"",
		]);
		const a1 = repo.commit("a1");
		repo.put("src/store.mjs", [
			"export const update = (f) => {",
			"\tf.aOneKey = 1;",
			"\tf.bTwoKey = 1;",
			"\treturn f;",
			"};",
			...filler(7000, "bulk"),
			"",
		]);
		repo.put("src/finalize.mjs", [
			"export const finalize = (f) => {",
			"\tif (f.bTwoKey) return null;",
			"\treturn f;",
			"};",
			"",
		]);
		repo.commit("b2");
		repo.put("src/finalize.mjs", [
			"export const finalize = (f) => {",
			"\tif (f.bTwoKey) return null;",
			"\tif (f.aOneKey) return f;",
			"\treturn f;",
			"};",
			"",
		]);
		const c3 = repo.commit("c3");
		scope = `${a1},${c3}`;
	}, TIMEOUT);

	it(
		"counts a1 and c3 only: normal, with no pair from the unnamed b2",
		() => {
			const { signal, rows } = review(repo, scope);
			expect(signal).toMatch(
				// a1: 1 line out, 4 in; c3: 1 in. The unnamed b2's 7000 lines never count.
				/^signal: normal\nreason: 2 reviewable file\(s\), 6 changed line\(s\)/,
			);
			expect(rows).toContain(
				"write-read\tsrc/store.mjs\tsrc/finalize.mjs\taOneKey",
			);
			expect(rows.filter((row) => row.includes("bTwoKey"))).toEqual([]);
		},
		TIMEOUT,
	);
});

describe("a contiguous commit list reads its net change (K4, L8)", () => {
	const repo = makeRepo("net-diff-contiguous-");
	let scope = "";
	const store = (keys, tail = []) => [
		"export const update = (f) => {",
		...keys.map((key) => `\tf.${key} = 1;`),
		"\treturn f;",
		"};",
		...tail,
		"",
	];
	const finalize = (keys) => [
		"export const finalize = (f) => {",
		...keys.map((key) => `\tif (f.${key}) return f;`),
		"\treturn f;",
		"};",
		"",
	];

	beforeAll(() => {
		repo.put("src/store.mjs", ["export const update = (f) => f;", ""]);
		repo.put("src/finalize.mjs", ["export const finalize = (f) => f;", ""]);
		repo.commit("base");
		repo.put("src/store.mjs", store(["aOneKey"]));
		const a1 = repo.commit("a1");
		repo.put(
			"src/store.mjs",
			store(["aOneKey", "bTwoKey"], filler(7000, "bulk")),
		);
		repo.put("src/finalize.mjs", finalize(["bTwoKey"]));
		const b2 = repo.commit("b2");
		repo.put("src/store.mjs", store(["aOneKey"]));
		repo.put("src/finalize.mjs", finalize(["aOneKey"]));
		const c3 = repo.commit("c3");
		scope = `${a1},${b2},${c3}`;
	}, TIMEOUT);

	it(
		"b2's 7000 lines, taken back by c3, never count and never pair",
		() => {
			const { signal, rows } = review(repo, scope);
			expect(signal).toMatch(
				// Net: store 1 out, 4 in; finalize 1 out, 4 in.
				/^signal: normal\nreason: 2 reviewable file\(s\), 10 changed line\(s\)/,
			);
			expect(rows).toContain(
				"write-read\tsrc/store.mjs\tsrc/finalize.mjs\taOneKey",
			);
			expect(rows.filter((row) => row.includes("bTwoKey"))).toEqual([]);
		},
		TIMEOUT,
	);
});

describe("net-diff path headers (K5)", () => {
	it(
		"pairs a file whose name has a space (git ends its header with a tab)",
		() => {
			const repo = spaceRepo("net-diff-space-", [], true);
			expect(review(repo, "HEAD~1..HEAD").rows).toContain(SPACE_PAIR);
		},
		TIMEOUT,
	);

	it.each([
		["a committed range", true, "HEAD~1..HEAD"],
		["the working tree", false, "working"],
		["the working tree against HEAD", false, "modified"],
	])(
		"gives the same pair with diff.mnemonicPrefix=true, on %s",
		(_, committed, scope) => {
			const repo = spaceRepo(
				"net-diff-mnemonic-",
				[
					["diff.mnemonicPrefix", "true"],
					["diff.noprefix", "false"],
				],
				committed,
			);
			expect(review(repo, scope).rows).toContain(SPACE_PAIR);
		},
		TIMEOUT,
	);
});

describe("a reviewed tip below HEAD, with a generated file in range (K6)", () => {
	const repo = makeRepo("net-diff-real-");
	let scope = "";
	const keyed = (key, tail) => ({
		"src/store.mjs": [
			"export const update = (f) => {",
			`\tf.${key} = 1;`,
			"\treturn f;",
			"};",
			...tail,
			"",
		],
		"src/finalize.mjs": [
			"export const finalize = (f) => {",
			`\tif (f.${key}) return f;`,
			"\treturn f;",
			"};",
			"",
		],
	});

	beforeAll(() => {
		repo.put("src/store.mjs", ["export const update = (f) => f;", ""]);
		repo.put("src/finalize.mjs", ["export const finalize = (f) => f;", ""]);
		const base = repo.commit("base");
		for (const [path, lines] of Object.entries(keyed("realKey", [])))
			repo.put(path, lines);
		// A minified bundle over HIGH_SIGNAL_LINES that shares the key: excluded from
		// review, so it never counts and is never a pair member.
		repo.put("dist/app.min.js", [
			"f.realKey = 1;",
			"if (f.realKey) f.done = 1;",
			...filler(6500, "min"),
			"",
		]);
		repo.commit("reviewed tip");
		for (const [path, lines] of Object.entries(
			keyed("lateKey", filler(7000, "late")),
		))
			repo.put(path, lines);
		repo.commit("a later commit");
		scope = `${base}..HEAD~1`;
	}, TIMEOUT);

	it(
		"review-signal counts only the reviewable net lines up to the tip",
		() => {
			expect(review(repo, scope).signal).toBe(
				"signal: normal\nreason: 2 reviewable file(s), 10 changed line(s): at or under both limits\n",
			);
		},
		TIMEOUT,
	);

	it(
		"boundary-pairs pairs the source files only, as of the tip",
		() => {
			const { rows } = review(repo, scope);
			expect(rows).toContain(
				"write-read\tsrc/store.mjs\tsrc/finalize.mjs\trealKey",
			);
			expect(rows.filter((row) => row.includes("dist/"))).toEqual([]);
			expect(rows.filter((row) => row.includes("lateKey"))).toEqual([]);
		},
		TIMEOUT,
	);
});

describe("parsePatch reads every header git writes (K5)", () => {
	const patch = (header) =>
		[
			"diff --git a/x b/x",
			"--- a/x",
			header,
			"@@ -0,0 +1 @@ top",
			"+line",
			"",
		].join("\n");
	const pathsOf = (header) => [...parsePatch(patch(header)).keys()];

	it.each([
		["a plain path", "+++ b/src/a.mjs", "src/a.mjs"],
		["a trailing tab", "+++ b/src/my file.mjs\t", "src/my file.mjs"],
		["a quoted path with a quote", '+++ "b/src/a\\"b.mjs"', 'src/a"b.mjs'],
		["a C escape", '+++ "b/src/a\\tb.mjs"', "src/a\tb.mjs"],
		["octal UTF-8 bytes", '+++ "b/src/caf\\303\\251.mjs"', "src/café.mjs"],
		["a backslash", '+++ "b/src/a\\\\b.mjs"', "src/a\\b.mjs"],
	])("reads %s", (_, header, path) => {
		expect(pathsOf(header)).toEqual([path]);
	});

	it("reads no file for a deleted one", () => {
		expect(pathsOf("+++ /dev/null")).toEqual([]);
	});
});

describe("unparsedPaths: a numstat record the patch lost is never dropped (K5)", () => {
	it("names a changed text file with no parsed entry, never a binary one", () => {
		const files = new Map([["src/a.mjs", {}]]);
		expect(
			unparsedPaths(
				[
					{ path: "src/a.mjs", added: 1, deleted: 0 },
					{ path: "src/lost.mjs", added: 2, deleted: 1 },
					{ path: "img/logo.png", added: 0, deleted: 0 },
				],
				files,
			),
		).toEqual(["src/lost.mjs"]);
	});

	it("never names a deleted file: it has no new side to parse (L1)", () => {
		expect(
			unparsedPaths([{ path: "src/old.mjs", added: 0, deleted: 3 }], new Map()),
		).toEqual([]);
	});

	it(
		"a commit that deletes a file and edits another gives no unread line (L1)",
		() => {
			const repo = makeRepo("net-diff-delete-");
			repo.put("src/old.mjs", ["export const old = 1;", ""]);
			repo.put("src/a.mjs", ["export const a = 1;", ""]);
			repo.commit("base");
			repo.git("rm", "-q", "src/old.mjs");
			repo.put("src/a.mjs", ["export const a = 2;", ""]);
			repo.commit("delete and edit");
			expect(review(repo, "HEAD~1..HEAD").pairs).not.toMatch(/^unread:/m);
		},
		TIMEOUT,
	);
});

describe("reviewedRevision: one range reader for both helpers (K13, R2)", () => {
	it.each([
		[{ strategy: "explicit-range", range: "aaa..bbb" }, "bbb"],
		[{ strategy: "first-parent", range: "aaa..bbb" }, "bbb"],
		[{ strategy: "explicit-range", range: "ccc" }, "ccc"],
		[{ strategy: "working-tree", mode: "working" }, null],
	])("reads %j as %j", (manifest, want) => {
		expect(reviewedRevision(manifest)).toBe(want);
	});

	it.each(["", "(n/a)"])("throws on a committed range %j", (range) => {
		expect(() =>
			reviewedRevision({ strategy: "explicit-range", range }),
		).toThrow(/names no revision/);
	});

	it("boundary-pairs reads the range through it, with no copy of its own", () => {
		const text = readFileSync(PAIRS, "utf8");
		expect(text).toMatch(
			/import \{[^}]*\breviewedRevision\b[^}]*\} from "\.\/net-diff\.mjs"/,
		);
		expect(text).not.toMatch(/NO_RANGE|const reviewedRevision/);
	});
});
