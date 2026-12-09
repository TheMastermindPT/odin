// odin-ratchet.test.ts: `odin ratchet [--update [--allow-increase <id>]... [--reason
// <text>]]` (W4g B): numbers that may only get better. Each `.odin/config.json`
// `ratchets` entry counts a literal or a `re:` regex in the files committed at HEAD that
// match its globs, by plain text search (nothing is run). The baseline is the tracked
// `.odin/ratchets.json`. A count above its baseline is changes-required; one below says
// it can tighten; one with no baseline is uncertain, never passed. `--update` lowers
// only, unless an increase is allowed with a reason. No output ever holds a line's text.
// Seams: runCli in-process on fixture repositories.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.ts";
import { envelopeSchema } from "../src/contract.ts";
import { ratchetCommand } from "../src/ratchet.ts";
import { cleanupEvidenceFixtures, evidenceRepo } from "./helpers/evidence.ts";
import { validate } from "./helpers/json-schema.ts";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);

afterEach(cleanupEvidenceFixtures);

const TODO = { id: "todo", pattern: "TODO", paths: ["src/**"] };
const ANY = { id: "any", pattern: "re:\\bany\\b", paths: ["src/**/*.ts"] };

const FILES = {
	"src/a.ts": "TODO one TODO two\nok\nx as any; y as any\n",
	"src/b.ts": "// TODO later\n",
	"src/c.js": "let any = 1;\n",
	"lib/c.ts": "TODO\nany\n",
};

/** A repository whose HEAD commits `files`, with `ratchets` configured. */
const repoWith = (
	ratchets: readonly object[],
	files: Record<string, string> = FILES,
) => {
	const r = evidenceRepo();
	r.commit("feat: code\n", {
		...files,
		".odin/config.json": JSON.stringify({ version: 1, ratchets }),
	});
	const baseline = (value: object) =>
		r.put(".odin/ratchets.json", `${JSON.stringify(value)}\n`);
	const readBaseline = () =>
		JSON.parse(readFileSync(join(r.dir, ".odin", "ratchets.json"), "utf-8"));
	return { ...r, baseline, readBaseline };
};

type Row = {
	readonly id: string;
	readonly baseline: number | null;
	readonly count: number;
	readonly state: string;
	readonly where: readonly string[];
};

const ratchet = (cwd: string, args: readonly string[] = []) => {
	const out = runCli(["ratchet", ...args], { cwd });
	const env = JSON.parse(out.text);
	expect(validate(env, envelopeSchema(ratchetCommand))).toEqual([]);
	return { exitCode: out.exitCode, env, text: out.text };
};

const rowOf = (env: { data: { ratchets: Row[] } }, id: string) =>
	env.data.ratchets.find((row) => row.id === id);

describe("odin ratchet: counting", () => {
	it(
		"counts every literal and regex match in the committed files its globs match",
		() => {
			const r = repoWith([TODO, ANY]);
			const { env } = ratchet(r.dir);
			expect(rowOf(env, "todo")).toMatchObject({
				count: 3,
				where: ["src/a.ts:1", "src/b.ts:1"],
			});
			expect(rowOf(env, "any")).toMatchObject({
				count: 2,
				where: ["src/a.ts:3"],
			});
		},
		TIMEOUT,
	);

	it(
		"counts what HEAD holds, never the working tree",
		() => {
			const r = repoWith([TODO]);
			r.put("src/a.ts", "clean\n");
			r.baseline({ todo: 3 });
			const { env } = ratchet(r.dir);
			expect(rowOf(env, "todo")?.count).toBe(3);
		},
		TIMEOUT,
	);
});

describe("odin ratchet: check", () => {
	it(
		"is acceptable when every count is at its baseline",
		() => {
			const r = repoWith([TODO, ANY]);
			r.baseline({ todo: 3, any: 2 });
			const { exitCode, env } = ratchet(r.dir);
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(rowOf(env, "todo")).toMatchObject({
				baseline: 3,
				state: "passed",
			});
		},
		TIMEOUT,
	);

	it(
		"is changes-required above a baseline, naming id, baseline, count and up to 10 places",
		() => {
			const many = Array.from({ length: 12 }, () => "TODO").join("\n");
			const r = repoWith([TODO], { "src/many.ts": `${many}\n` });
			r.baseline({ todo: 2 });
			const { exitCode, env } = ratchet(r.dir);
			expect(exitCode).toBe(1);
			expect(env.verdict).toBe("changes-required");
			const row = rowOf(env, "todo");
			expect(row).toMatchObject({ baseline: 2, count: 12, state: "failed" });
			expect(row?.where).toHaveLength(10);
			expect(row?.where[0]).toBe("src/many.ts:1");
			expect(env.summary).toContain("todo 2 -> 12");
			expect(env.summary).toContain("src/many.ts:1");
			expect(env.summary).not.toContain("src/many.ts:11");
		},
		TIMEOUT,
	);

	it(
		"says a lower count can tighten, and never lowers the baseline itself",
		() => {
			const r = repoWith([TODO]);
			r.baseline({ todo: 5 });
			const { exitCode, env } = ratchet(r.dir);
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(env.diagnostics).toContain(
				"can tighten: todo 5 -> 3; run odin ratchet --update",
			);
			expect(r.readBaseline()).toEqual({ todo: 5 });
		},
		TIMEOUT,
	);

	it(
		"a ratchet with no baseline entry is uncertain, never passed",
		() => {
			const r = repoWith([TODO, ANY]);
			r.baseline({ todo: 3 });
			const { exitCode, env } = ratchet(r.dir);
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("uncertain");
			expect(rowOf(env, "any")).toMatchObject({
				baseline: null,
				state: "not baselined",
			});
			expect(env.summary).toContain("not baselined: any");
		},
		TIMEOUT,
	);

	it(
		"no baseline file at all leaves every ratchet not baselined",
		() => {
			const r = repoWith([TODO]);
			const { env } = ratchet(r.dir);
			expect(env.verdict).toBe("uncertain");
			expect(rowOf(env, "todo")?.state).toBe("not baselined");
		},
		TIMEOUT,
	);

	it(
		"a baseline file that cannot be used is broken",
		() => {
			const r = repoWith([TODO]);
			r.baseline({ todo: -1 });
			const { exitCode, env } = ratchet(r.dir);
			expect(exitCode).toBe(2);
			expect(env.summary).toContain(".odin/ratchets.json");
		},
		TIMEOUT,
	);
});

describe("odin ratchet --update", () => {
	it(
		"writes the current counts, lowering a baseline and adding a missing one",
		() => {
			const r = repoWith([TODO, ANY]);
			r.baseline({ todo: 5 });
			const { exitCode, env } = ratchet(r.dir, ["--update"]);
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(r.readBaseline()).toEqual({ todo: 3, any: 2 });
			expect(ratchet(r.dir).env.verdict).toBe("acceptable");
		},
		TIMEOUT,
	);

	it(
		"refuses a count that rose, writing nothing",
		() => {
			const r = repoWith([TODO]);
			r.baseline({ todo: 2 });
			const { exitCode, env } = ratchet(r.dir, ["--update"]);
			expect(exitCode).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(env.summary).toContain("todo 2 -> 3");
			expect(env.summary).toContain("--allow-increase todo");
			expect(r.readBaseline()).toEqual({ todo: 2 });
		},
		TIMEOUT,
	);

	it(
		"raises a count given --allow-increase with a reason, recorded in the file",
		() => {
			const r = repoWith([TODO]);
			r.baseline({ todo: 2 });
			const { exitCode } = ratchet(r.dir, [
				"--update",
				"--allow-increase",
				"todo",
				"--reason",
				"vendored parser",
			]);
			expect(exitCode).toBe(0);
			expect(r.readBaseline()).toEqual({
				todo: { count: 3, raised_by_reason: "vendored parser", raised_from: 2 },
			});
			const check = ratchet(r.dir).env;
			expect(check.verdict).toBe("acceptable");
			expect(rowOf(check, "todo")?.baseline).toBe(3);
		},
		TIMEOUT,
	);

	it(
		"keeps a raise's reason through later updates while its count holds",
		() => {
			const r = repoWith([TODO, ANY]);
			const raised = {
				count: 3,
				raised_by_reason: "vendored parser",
				raised_from: 2,
			};
			r.baseline({ todo: 2, any: 2 });
			ratchet(r.dir, [
				"--update",
				"--allow-increase",
				"todo",
				"--reason",
				"vendored parser",
			]);
			expect(ratchet(r.dir, ["--update"]).exitCode).toBe(0);
			expect(r.readBaseline()).toEqual({ todo: raised, any: 2 });
			r.baseline({ todo: raised, any: 1 });
			const other = ratchet(r.dir, [
				"--update",
				"--allow-increase",
				"any",
				"--reason",
				"generated",
			]);
			expect(other.exitCode).toBe(0);
			expect(r.readBaseline()).toEqual({
				todo: raised,
				any: { count: 2, raised_by_reason: "generated", raised_from: 1 },
			});
		},
		TIMEOUT,
	);

	it(
		"a new raise replaces the reason; a lower count drops it",
		() => {
			const r = repoWith([TODO]);
			r.baseline({ todo: { count: 2, raised_by_reason: "old" } });
			ratchet(r.dir, [
				"--update",
				"--allow-increase",
				"todo",
				"--reason",
				"new",
			]);
			expect(r.readBaseline()).toEqual({
				todo: { count: 3, raised_by_reason: "new", raised_from: 2 },
			});
			r.commit("feat: fewer\n", { "src/b.ts": "// done\n" });
			expect(ratchet(r.dir, ["--update"]).exitCode).toBe(0);
			expect(r.readBaseline()).toEqual({ todo: 2 });
		},
		TIMEOUT,
	);

	it(
		"a raise keeps where it rose from: a partial lowering keeps the reason, at or below it drops it",
		() => {
			const todos = (n: number) => ({ "src/a.ts": "TODO\n".repeat(n) });
			const raise = (reason: string) =>
				ratchet(r.dir, [
					"--update",
					"--allow-increase",
					"todo",
					"--reason",
					reason,
				]);
			const r = repoWith([TODO], todos(15));
			r.baseline({ todo: 10 });
			expect(raise("vendored").exitCode).toBe(0);
			expect(r.readBaseline()).toEqual({
				todo: { count: 15, raised_by_reason: "vendored", raised_from: 10 },
			});
			r.commit("feat: more\n", todos(18));
			expect(raise("generated").exitCode).toBe(0);
			expect(r.readBaseline()).toEqual({
				todo: { count: 18, raised_by_reason: "generated", raised_from: 10 },
			});
			r.commit("feat: fewer\n", todos(12));
			expect(ratchet(r.dir, ["--update"]).exitCode).toBe(0);
			expect(r.readBaseline()).toEqual({
				todo: { count: 12, raised_by_reason: "generated", raised_from: 10 },
			});
			r.commit("feat: fewer\n", todos(10));
			expect(ratchet(r.dir, ["--update"]).exitCode).toBe(0);
			expect(r.readBaseline()).toEqual({ todo: 10 });
		},
		TIMEOUT,
	);

	it.each([
		[{ count: 3, raised_by_reason: "r", raised_from: 3 }],
		[{ count: 3, raised_by_reason: "r", raised_from: -1 }],
		[{ count: 3, raised_by_reason: "r", raised_from: 1.5 }],
		[{ count: 3, raised_from: 1 }],
		[{ count: 3, raised_by_reason: "r", raised_from: 1, x: 1 }],
		[{ count: 3, raised_by_reason: "line one\nline two" }],
		[{ count: 3, raised_by_reason: "tab\there", raised_from: 1 }],
		[{ count: 3, raised_by_reason: "line one\u2028line two" }],
		[{ count: 3, raised_by_reason: "para one\u2029para two", raised_from: 1 }],
	])(
		"a baseline entry %j is broken",
		(entry) => {
			const r = repoWith([TODO]);
			r.baseline({ todo: entry });
			const { exitCode, env } = ratchet(r.dir);
			expect(exitCode).toBe(2);
			expect(env.summary).toContain(".odin/ratchets.json");
		},
		TIMEOUT,
	);

	it(
		"a legacy two-key raise at its count comes back unchanged after --update",
		() => {
			const r = repoWith([TODO, ANY]);
			const legacy = { todo: { count: 3, raised_by_reason: "old" }, any: 2 };
			r.baseline(legacy);
			expect(ratchet(r.dir, ["--update"]).exitCode).toBe(0);
			expect(r.readBaseline()).toEqual(legacy);
		},
		TIMEOUT,
	);

	it(
		"a raised entry with where it rose from is read as its count",
		() => {
			const r = repoWith([TODO]);
			r.baseline({ todo: { count: 3, raised_by_reason: "r", raised_from: 1 } });
			const { env } = ratchet(r.dir);
			expect(env.verdict).toBe("acceptable");
			expect(rowOf(env, "todo")?.baseline).toBe(3);
		},
		TIMEOUT,
	);

	it(
		"says so when git ignores the baseline it wrote, which must be tracked",
		() => {
			const r = repoWith([TODO]);
			r.put(".gitignore", ".odin/*\n!.odin/config.json\n");
			const { exitCode, env } = ratchet(r.dir, ["--update"]);
			expect(exitCode).toBe(0);
			expect(env.diagnostics).toContain(
				"git ignores .odin/ratchets.json, which must be tracked: add !.odin/ratchets.json to .gitignore, or commit it with git add -f",
			);
			r.put(".gitignore", "");
			expect(ratchet(r.dir, ["--update"]).env.diagnostics).toEqual([]);
		},
		TIMEOUT,
	);

	it.each([
		[["--update", "--allow-increase", "todo"], "--reason"],
		[["--update", "--reason", "x"], "--allow-increase"],
		[["--update", "--allow-increase", "nope", "--reason", "x"], "nope"],
		[["--allow-increase", "todo", "--reason", "x"], "--update"],
		[
			["--update", "--allow-increase", "todo", "--reason", "a\nb"],
			"--reason must not hold a newline or other control character",
		],
		[
			["--update", "--allow-increase", "todo", "--reason", "a\u0007b"],
			"--reason must not hold a newline or other control character",
		],
		[
			["--update", "--allow-increase", "todo", "--reason", "a\u2028b"],
			"--reason must not hold a newline or other control character",
		],
		[
			["--update", "--allow-increase", "todo", "--reason", "a\u2029b"],
			"--reason must not hold a newline or other control character",
		],
	])(
		"%j is a broken call",
		(args, named) => {
			const r = repoWith([TODO]);
			const { exitCode, env } = ratchet(r.dir, args);
			expect(exitCode).toBe(2);
			expect(env.summary).toContain(named);
			expect(existsSync(join(r.dir, ".odin", "ratchets.json"))).toBe(false);
		},
		TIMEOUT,
	);
});

describe("odin ratchet: no line text in any output", () => {
	it(
		"never prints the text of a counted line, nor the pattern",
		() => {
			const secret = { id: "live-key", pattern: "sk_live_", paths: ["**"] };
			const r = repoWith([secret], {
				"src/keys.ts": 'const token = "sk_live_ABCDEF123456";\n',
			});
			const outputs = [ratchet(r.dir).text];
			r.baseline({ "live-key": 0 });
			outputs.push(ratchet(r.dir).text);
			outputs.push(ratchet(r.dir, ["--update"]).text);
			outputs.push(
				ratchet(r.dir, [
					"--update",
					"--allow-increase",
					"live-key",
					"--reason",
					"test key",
				]).text,
			);
			outputs.push(ratchet(r.dir).text);
			for (const text of outputs) {
				expect(text).not.toContain("sk_live");
				expect(text).not.toContain("const token");
				expect(text).not.toContain("ABCDEF");
			}
			expect(outputs[1]).toContain("src/keys.ts:1");
		},
		TIMEOUT,
	);
});

describe("odin ratchet: the command", () => {
	it("is listed by --help", () => {
		const help = JSON.parse(runCli(["--help"], { cwd: process.cwd() }).text);
		expect(help.data.commands.map((c: { name: string }) => c.name)).toContain(
			"ratchet",
		);
	});

	it(
		"with no ratchets configured, it is acceptable and says so",
		() => {
			const r = repoWith([]);
			const { exitCode, env } = ratchet(r.dir);
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(env.data.ratchets).toEqual([]);
			expect(env.summary).toContain("no ratchets configured");
		},
		TIMEOUT,
	);
});
