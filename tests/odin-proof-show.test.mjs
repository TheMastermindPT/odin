// tests/odin-proof-show.test.mjs: proof-log-v1, the reader. `odin proof show [--feature
// <name>] [--slice <id>]` reads every shard of `<git-common-dir>/odin/proof/` and prints
// one row per (feature, slice, behaviour): the newest red or pin line naming it wins,
// line order inside a shard, `at` across shards. Records outlive `git worktree remove`
// (B4); a torn or newer line is unsure and broken (B5); green comes only from the
// commit side (B6); shards merge (B7); the newest line wins per test (B8); records that
// cannot be read are broken, records that do not exist yet are `none recorded` (B9).

import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { showProof } from "../src/proof-show.ts";
import {
	idOf,
	odin,
	proofDir,
	records,
	redRuns,
	reprove,
	shards,
	sliceRepo,
} from "./helpers/proof-fixtures.mjs";
import { git, initRepo, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-proof-show-");
afterEach(clean);

const C = "c".repeat(40);
const C12 = C.slice(0, 12);

/** A schema-1 line for alpha s1, one test per `[title, bucket]`, with `fields` over it. */
const line = (tests, fields = {}) => ({
	schema: 1,
	odin: "0.3.0",
	at: "2026-12-17T10:00:00.000Z",
	kind: "red",
	verdict: "acceptable",
	summary: "reprove-red red",
	worktree: "/w",
	branch: "feat/s1",
	feature: "alpha",
	slice: "s1",
	base: "b".repeat(40),
	commit: C,
	outcome: "red",
	tests: tests.map(([title, bucket, behaviour = title.split(":")[0]]) => ({
		id: idOf(title),
		behaviour,
		bucket,
		reason: null,
		two_sided: null,
		two_sided_why: null,
	})),
	preflight: null,
	...fields,
});

/** A repository whose shard `name` holds `text`; its folder and the shard's path. */
const withShard = (text, name = "wt-00000000.jsonl") => {
	const dir = initRepo(`${temp()}/repo`);
	const shard = join(proofDir(dir), name);
	mkdirSync(dirname(shard), { recursive: true });
	writeFileSync(shard, text);
	return { dir, shard };
};

const jsonl = (lines) => lines.map((l) => `${JSON.stringify(l)}\n`).join("");

const show = (cwd, args = []) => {
	const { exitCode, envelope } = odin(cwd, ["proof", "show", ...args]);
	return {
		exitCode,
		envelope,
		lines: envelope.data?.lines ?? envelope.diagnostics,
	};
};

describe("B1: a version-unknown line", () => {
	it("reads unsure (odin version unknown), exit 1", () => {
		const { dir } = withShard(
			jsonl([line([["B1: adds", "failed"]], { odin: "unknown" })]),
		);
		const run = show(dir);
		expect(run.exitCode).toBe(1);
		expect(run.lines).toEqual(["alpha s1 B1: unsure (odin version unknown)"]);
	});
});

describe("B4: records survive git worktree remove", () => {
	it(
		"a red recorded in wt-s1 still shows from the main checkout after the worktree is removed",
		() => {
			const root = temp();
			const r = sliceRepo(root, { ...redRuns(["B1: adds"]), leave: "main" });
			const wt = join(root, "wt-s1");
			git(r.dir, "worktree", "add", "-q", wt, "feat/s1");
			expect(reprove(wt, r, ["B1: adds"]).envelope.verdict).toBe("acceptable");
			git(r.dir, "worktree", "remove", wt);
			const run = show(r.dir, ["--slice", "s1"]);
			expect(run.lines).toEqual([
				`alpha s1 B1: red proven at ${r.Y.slice(0, 12)}; green owed`,
			]);
			expect(run.exitCode).toBe(1);
		},
		TIMEOUT,
	);
});

describe("B5: a torn or newer line reads unsure and exits 2", () => {
	it(
		"line 7 torn: every row of its shard is unsure, and the next record is line 8, whole",
		() => {
			const r = sliceRepo(temp(), redRuns(["B1: adds"]));
			const name = `${cycleShardId(r.dir)}.jsonl`;
			const shard = join(proofDir(r.dir), name);
			mkdirSync(dirname(shard), { recursive: true });
			const good = line([["B1: adds", "failed"]]);
			writeFileSync(
				shard,
				`${jsonl(Array(6).fill(good))}{"schema":1,"kind":"red","sli`,
			);
			const run = show(r.dir);
			expect(run.exitCode).toBe(2);
			expect(run.envelope.data).toBeNull();
			expect(run.envelope.diagnostics).toContain(
				`alpha s1 B1: unsure (unreadable line 7 of ${shard})`,
			);
			reprove(r.dir, r, ["B1: adds"]);
			const lines = readFileSync(shard, "utf-8").split("\n");
			expect(lines).toHaveLength(9);
			expect(JSON.parse(lines[7])).toMatchObject({ schema: 1, commit: r.Y });
			expect(show(r.dir).exitCode).toBe(2);
		},
		TIMEOUT,
	);

	it("a schema 2 line is unsure (schema 2 is newer than this odin), exit 2", () => {
		const { dir } = withShard(
			jsonl([line([["B1: adds", "failed"]]), { schema: 2 }]),
		);
		const run = show(dir);
		expect(run.exitCode).toBe(2);
		expect(run.envelope.diagnostics).toContain(
			"alpha s1 B1: unsure (schema 2 is newer than this odin)",
		);
	});
});

describe("B6: green comes only from the commit side", () => {
	it(
		"no shadow is green owed (exit 1); a commit side passing under --shadow two-sided is green (exit 0)",
		() => {
			const owed = sliceRepo(temp(), redRuns(["B1: adds"]));
			reprove(owed.dir, owed, ["B1: adds"]);
			expect(show(owed.dir)).toMatchObject({
				exitCode: 1,
				lines: [
					`alpha s1 B1: red proven at ${owed.Y.slice(0, 12)}; green owed`,
				],
			});
			const green = sliceRepo(temp(), redRuns(["B1: adds"]));
			reprove(green.dir, green, ["B1: adds"], ["--shadow", "two-sided"]);
			expect(show(green.dir)).toMatchObject({
				exitCode: 0,
				lines: [
					`alpha s1 B1: red proven at ${green.Y.slice(0, 12)}; green green`,
				],
			});
		},
		TIMEOUT,
	);

	it(
		"a commit side that times out is green unsure (two-sided broken: commit side: timed out ...)",
		() => {
			const runs = redRuns(["B1: adds"]);
			const r = sliceRepo(temp(), {
				baseRun: runs.baseRun,
				commitRun: { ...runs.commitRun, sleep: 30 },
			});
			reprove(
				r.dir,
				r,
				["B1: adds"],
				["--shadow", "two-sided", "--timeout", "5"],
			);
			const [record] = records(r.dir);
			expect(record.tests[0]).toMatchObject({ two_sided: "broken" });
			const run = show(r.dir);
			expect(run.exitCode).toBe(1);
			expect(run.lines[0]).toMatch(
				/^alpha s1 B1: red proven at [0-9a-f]{12}; green unsure \(two-sided broken: commit side: timed out/,
			);
		},
		TIMEOUT,
	);

	it.each([
		["first", [2]],
		["second", [4]],
	])(
		"--repeat 2 with only the %s run's shadow broken is green unsure (two-sided broken: ...)",
		(_, breakOn) => {
			const runs = redRuns(["B1: adds"]);
			// Runs 1 and 3 are the base sides, 2 and 4 the commit sides: `breakOn` breaks.
			const counter = join(temp(), "count.txt");
			const r = sliceRepo(temp(), {
				baseRun: { ...runs.baseRun, counter, breakOn: [] },
				commitRun: { ...runs.commitRun, counter, breakOn },
			});
			reprove(
				r.dir,
				r,
				["B1: adds"],
				["--shadow", "two-sided", "--repeat", "2"],
			);
			const [record] = records(r.dir);
			expect(record.verdict).toBe("acceptable");
			const run = show(r.dir);
			expect(run.exitCode).toBe(1);
			expect(run.lines[0]).toMatch(
				/^alpha s1 B1: red proven at [0-9a-f]{12}; green unsure \(two-sided broken: /,
			);
		},
		TIMEOUT,
	);
});

describe("B7: two worktrees write separate shards; show merges them", () => {
	it(
		"worktree A's B1 and worktree B's B2 both show from either, data.files naming both",
		() => {
			const root = temp();
			const r = sliceRepo(root, {
				...redRuns(["B1: adds", "B2: subtracts"]),
				leave: "main",
			});
			const [a, b] = ["wt-a", "wt-b"].map((name) => join(root, name));
			git(r.dir, "worktree", "add", "-q", "--detach", a, r.Y);
			git(r.dir, "worktree", "add", "-q", "--detach", b, r.Y);
			reprove(a, r, ["B1: adds"]);
			reprove(b, r, ["B2: subtracts"]);
			expect(shards(r.dir)).toEqual(
				[cycleShardId(a), cycleShardId(b)].map((id) => `${id}.jsonl`).sort(),
			);
			for (const cwd of [a, b]) {
				const run = show(cwd, ["--slice", "s1"]);
				expect(run.lines).toEqual([
					`alpha s1 B1: red proven at ${r.Y.slice(0, 12)}; green owed`,
					`alpha s1 B2: red proven at ${r.Y.slice(0, 12)}; green owed`,
				]);
				expect(run.envelope.data.files).toEqual(
					shards(r.dir).map((name) => join(proofDir(r.dir), name)),
				);
			}
		},
		TIMEOUT,
	);
});

describe("B8: the newest line wins per test, rows distinct per feature", () => {
	it("line order decides inside a shard, never at", () => {
		const { dir } = withShard(
			jsonl([
				line([["B1: adds", "failed"]]),
				line([["B1: adds", "passed"]], {
					verdict: "changes-required",
					at: "2026-12-17T09:00:00.000Z",
				}),
			]),
		);
		expect(show(dir).lines).toEqual(["alpha s1 B1: not-red (passed)"]);
	});

	it("each test from its own bucket; a pin; the worst of two tests of one behaviour", () => {
		const { dir } = withShard(
			jsonl([
				line(
					[
						["B1: adds", "failed"],
						["B2: subtracts", "passed"],
					],
					{ verdict: "changes-required" },
				),
				line([["B3: sum holds", "passed"]], { kind: "pin" }),
			]),
		);
		expect(show(dir).lines).toEqual([
			`alpha s1 B1: red proven at ${C12}; green owed`,
			"alpha s1 B2: not-red (passed)",
			`alpha s1 B3: pin proven at ${C12}`,
		]);
		const worst = withShard(
			jsonl([
				line(
					[
						["B1: adds", "failed"],
						["B1: adds again", "passed", "B1"],
					],
					{ verdict: "changes-required" },
				),
			]),
		);
		expect(show(worst.dir).lines).toEqual(["alpha s1 B1: not-red (passed)"]);
	});

	it("features alpha and beta each get a row; --feature beta shows only beta", () => {
		const { dir } = withShard(
			jsonl([
				line([["B1: adds", "failed"]]),
				line([["B1: adds", "failed"]], { feature: "beta" }),
			]),
		);
		expect(show(dir).lines).toEqual([
			`alpha s1 B1: red proven at ${C12}; green owed`,
			`beta s1 B1: red proven at ${C12}; green owed`,
		]);
		expect(show(dir, ["--feature", "beta"]).lines).toEqual([
			`beta s1 B1: red proven at ${C12}; green owed`,
		]);
	});
});

/** A link at `path` to `target`, or the test skipped when links cannot be made here. */
const link = (ctx, target, path, type) => {
	try {
		symlinkSync(target, path, type);
	} catch (error) {
		if (error.code === "EPERM" || error.code === "EACCES")
			ctx.skip(`cannot create a link here (${error.code})`);
		throw error;
	}
};

/** A reader seam whose shard reads throw `code`. */
const failing = (code) => ({
	readFile: () => {
		throw Object.assign(new Error(`${code}: failed`), { code });
	},
});

describe("B9: unreadable records are broken; absent records are none recorded", () => {
	it("no proof folder is proof: none recorded, exit 1; a filter matching nothing says so", () => {
		const dir = initRepo(`${temp()}/repo`);
		const none = show(dir);
		expect(none.exitCode).toBe(1);
		expect(none.envelope.summary).toBe("proof: none recorded");
		const { dir: other } = withShard(jsonl([line([["B1: adds", "failed"]])]));
		const filtered = show(other, ["--slice", "s9"]);
		expect(filtered.exitCode).toBe(1);
		expect(filtered.envelope.summary).toBe(
			"proof: none recorded for --slice s9",
		);
	});

	it("a shard read failing with EACCES or EBUSY is cannot read <shard> (<code>), exit 2", () => {
		const { dir, shard } = withShard(jsonl([line([["B1: adds", "failed"]])]));
		for (const code of ["EACCES", "EBUSY"]) {
			const result = showProof(dir, ["show"], failing(code));
			expect(result.status).toBe("broken");
			expect(result.diagnostics).toContain(`cannot read ${shard} (${code})`);
		}
	});

	it("<git-common-dir>/odin as a file is cannot read <path> (ENOTDIR), exit 2, never none recorded", () => {
		const dir = initRepo(`${temp()}/repo`);
		writeFileSync(dirname(proofDir(dir)), "");
		const run = show(dir);
		expect(run.exitCode).toBe(2);
		expect(run.envelope.diagnostics).toContain(
			`cannot read ${proofDir(dir)} (ENOTDIR)`,
		);
	});

	it("proof as a file is cannot read <path> (ENOTDIR), exit 2", () => {
		const dir = initRepo(`${temp()}/repo`);
		mkdirSync(dirname(proofDir(dir)), { recursive: true });
		writeFileSync(proofDir(dir), "");
		const run = show(dir);
		expect(run.exitCode).toBe(2);
		expect(run.envelope.diagnostics).toContain(
			`cannot read ${proofDir(dir)} (ENOTDIR)`,
		);
	});

	it("proof as a junction is <path> is a link, exit 2", (ctx) => {
		const dir = initRepo(`${temp()}/repo`);
		const elsewhere = join(temp(), "elsewhere");
		mkdirSync(elsewhere);
		mkdirSync(dirname(proofDir(dir)), { recursive: true });
		link(ctx, elsewhere, proofDir(dir), "junction");
		const folder = show(dir);
		expect(folder.exitCode).toBe(2);
		expect(folder.envelope.diagnostics).toContain(`${proofDir(dir)} is a link`);
	});

	it("a shard as a symlink is <shard> is a link, exit 2", (ctx) => {
		const { dir: other } = withShard(jsonl([line([["B1: adds", "failed"]])]));
		const target = join(temp(), "real.jsonl");
		writeFileSync(target, jsonl([line([["B2: subtracts", "failed"]])]));
		const shard = join(proofDir(other), "linked.jsonl");
		link(ctx, target, shard, "file");
		const file = show(other);
		expect(file.exitCode).toBe(2);
		expect(file.envelope.diagnostics).toContain(`${shard} is a link`);
	});
});

describe("odin proof --help", () => {
	it("says a torn line stays unsure until a person repairs the shard file", () => {
		const help = odin(".", ["proof", "--help"]);
		expect(help.envelope.summary).toContain(
			"A torn line stays unsure until a person repairs the shard file.",
		);
	});
});
