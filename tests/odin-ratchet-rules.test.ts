// odin-ratchet-rules.test.ts: `odin ratchet` with rule entries (Graduate-to-Rule S1). A
// rule entry `{ id, rule, paths? }` counts the hits of one ast-grep rule file under
// `.odin/rules/`, read from git at HEAD (R1), over the blobs committed at HEAD that its
// language and paths match, exported to a temp folder with every `ast-grep-ignore`
// turned into an inert token of the same length (R2). Every rule runs in ONE ast-grep
// process, by file, never with a mutate flag. ast-grep missing is uncertain per rule,
// never 0 hits; a rule file that cannot be used is broken. The baseline, --update and
// raise-with-reason are the pattern ratchet's own. Seams: runCli in-process on fixture
// repositories, with a fake ast-grep on a test PATH (tests/helpers/fake-ast-grep.ts);
// the real ast-grep runs only in the integration tests at the end, skipped by name when
// it is not installed.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { countRuleRatchets } from "../src/ratchet-rules.ts";
import { cleanupEvidenceFixtures } from "./helpers/evidence.ts";
import { useFakeAstGrep, useNoAstGrep } from "./helpers/fake-ast-grep.ts";
import { itReal } from "./helpers/real-ast-grep.ts";
import {
	FILES,
	ratchet,
	repoWith,
	rowOf,
	ruleEntry,
	ruleText,
	SLOW_NOTE,
	slowClock,
} from "./helpers/rule-ratchet.ts";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);

afterEach(() => {
	vi.unstubAllEnvs();
	cleanupEvidenceFixtures();
});

const scans = (calls: ReturnType<ReturnType<typeof useFakeAstGrep>["calls"]>) =>
	calls.filter((call) => call.args[0] === "scan");

describe("odin ratchet rule entries: counting", () => {
	it(
		"counts each hit of the rule in the committed files of its language, with places",
		() => {
			useFakeAstGrep();
			const r = repoWith([ruleEntry("no-evil")]);
			r.baseline({ "no-evil": 4 });
			const { exitCode, env } = ratchet(r.dir);
			expect(exitCode).toBe(0);
			expect(rowOf(env, "no-evil")).toMatchObject({
				count: 4,
				state: "passed",
				where: ["lib/d.ts:1", "src/a.ts:1", "src/a.ts:1", "src/b.ts:2"],
				unsure: [],
				uncounted: null,
			});
		},
		TIMEOUT,
	);

	it(
		"scopes a rule to its paths",
		() => {
			useFakeAstGrep();
			const r = repoWith([ruleEntry("no-evil", ["src/**"])]);
			const { env } = ratchet(r.dir);
			expect(rowOf(env, "no-evil")?.count).toBe(3);
		},
		TIMEOUT,
	);

	it(
		"R1: counts HEAD's files with HEAD's rule file, never the working tree's",
		() => {
			const { calls } = useFakeAstGrep();
			const r = repoWith([ruleEntry("no-evil")]);
			r.put("src/a.ts", "clean\n");
			r.put(".odin/rules/no-evil.yml", ruleText("no-evil", "ok()"));
			const { env } = ratchet(r.dir);
			expect(rowOf(env, "no-evil")?.count).toBe(4);
			const [scan] = scans(calls());
			expect(Object.values(scan?.files ?? {})).toContain(FILES["src/a.ts"]);
		},
		TIMEOUT,
	);

	it(
		"R1: a rule file not committed at HEAD is broken",
		() => {
			useFakeAstGrep();
			const r = repoWith([ruleEntry("no-evil")], FILES, {});
			r.put(".odin/rules/no-evil.yml", ruleText("no-evil"));
			const { exitCode, env } = ratchet(r.dir);
			expect(exitCode).toBe(2);
			expect(env.summary).toContain(
				".odin/rules/no-evil.yml is not committed at HEAD",
			);
		},
		TIMEOUT,
	);

	it(
		"R3: a rule file committed as a symbolic link is broken, never followed",
		() => {
			useFakeAstGrep();
			const r = repoWith([ruleEntry("no-evil")], FILES, {
				real: ruleText("no-evil"),
			});
			const oid = execFileSync("git", ["hash-object", "-w", "--stdin"], {
				cwd: r.dir,
				input: "real.yml",
				encoding: "utf-8",
			}).trim();
			r.git(
				"update-index",
				"--add",
				"--cacheinfo",
				`120000,${oid},.odin/rules/no-evil.yml`,
			);
			r.git("commit", "-q", "-m", "link");
			const { exitCode, env } = ratchet(r.dir);
			expect(exitCode).toBe(2);
			expect(env.summary).toContain(
				".odin/rules/no-evil.yml at HEAD: not a file",
			);
		},
		TIMEOUT,
	);

	it(
		"R1: a symbolic link, a binary blob and a case-clash in the rule's files are unsure, never counted clean",
		() => {
			useFakeAstGrep();
			const r = repoWith([ruleEntry("no-evil")], {
				"src/a.ts": "evil(1)\n",
				"src/bin.ts": "evil(2)\u0000\n",
			});
			const oid = execFileSync("git", ["hash-object", "-w", "--stdin"], {
				cwd: r.dir,
				input: "a.ts",
				encoding: "utf-8",
			}).trim();
			r.git(
				"update-index",
				"--add",
				"--cacheinfo",
				`120000,${oid},src/link.ts`,
			);
			r.git("commit", "-q", "-m", "link");
			r.baseline({ "no-evil": 1 });
			const { env } = ratchet(r.dir);
			expect(rowOf(env, "no-evil")).toMatchObject({
				count: 1,
				state: "uncertain",
				unsure: ["src/bin.ts", "src/link.ts"],
			});
			expect(env.verdict).toBe("uncertain");
		},
		TIMEOUT,
	);
});

describe("odin ratchet rule entries: one ast-grep process, by file, read-only", () => {
	it(
		"case 6: fifteen rules run in one ast-grep process",
		() => {
			const { calls } = useFakeAstGrep();
			const ids = Array.from({ length: 15 }, (_, i) => `r${i}`);
			const r = repoWith(
				ids.map((id) => ruleEntry(id)),
				FILES,
				Object.fromEntries(ids.map((id) => [id, ruleText(id)])),
			);
			const { env } = ratchet(r.dir);
			expect(env.data.ratchets).toHaveLength(15);
			expect(calls()).toHaveLength(1);
			expect(scans(calls())).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"case 12 and R3: rules go by file through an sgconfig, no argument holds a newline, no mutate flag",
		() => {
			const { calls } = useFakeAstGrep();
			const r = repoWith([ruleEntry("no-evil")], FILES, {
				"no-evil": ruleText("no-evil", "evil(\n  $A\n)"),
			});
			ratchet(r.dir);
			const [scan] = calls();
			const args = scan?.args ?? [];
			expect(args[0]).toBe("scan");
			const config = args[args.indexOf("-c") + 1] ?? "";
			expect(config).toMatch(/sgconfig\.yml$/);
			expect(args.some((arg) => arg.includes("\n"))).toBe(false);
			for (const flag of [
				"-p",
				"--pattern",
				"--inline-rules",
				"-U",
				"--update-all",
				"-i",
				"--interactive",
				"-r",
				"--rewrite",
			])
				expect(args).not.toContain(flag);
			expect(args).toContain("--json=compact");
			const joined = args.join(" ");
			for (const kind of [
				"hidden",
				"dot",
				"exclude",
				"global",
				"parent",
				"vcs",
			])
				expect(joined).toContain(`--no-ignore ${kind}`);
		},
		TIMEOUT,
	);

	it(
		"the temp folder is gone after the run",
		() => {
			const { calls } = useFakeAstGrep();
			const r = repoWith([ruleEntry("no-evil")]);
			ratchet(r.dir);
			expect(calls()).toHaveLength(1);
			expect(existsSync(calls()[0]?.cwd ?? "")).toBe(false);
		},
		TIMEOUT,
	);
});

describe("odin ratchet rule entries: suppressions (case 5, R2)", () => {
	it(
		"case 5: an ast-grep-ignore comment still counts: the export turns it into a same-length inert token",
		() => {
			const { calls } = useFakeAstGrep();
			const source = "// ast-grep-ignore\nevil(1)\n";
			const r = repoWith([ruleEntry("no-evil")], { "src/a.ts": source });
			const { env } = ratchet(r.dir);
			expect(rowOf(env, "no-evil")?.count).toBe(1);
			const exported = calls()[0]?.files["f0.ts"] ?? "";
			expect(exported).toBe("// odin-no-ignore!\nevil(1)\n");
			expect(exported).toHaveLength(source.length);
		},
		TIMEOUT,
	);

	it(
		"F10: two ast-grep-ignore comments in one file are both neutralized, the length kept",
		() => {
			const { calls } = useFakeAstGrep();
			const source =
				"// ast-grep-ignore\nevil(1)\nok()\n/* ast-grep-ignore */ x\nevil(2)\n";
			const r = repoWith([ruleEntry("no-evil")], { "src/a.ts": source });
			const { env } = ratchet(r.dir);
			expect(rowOf(env, "no-evil")).toMatchObject({
				count: 2,
				where: ["src/a.ts:2", "src/a.ts:5"],
			});
			const exported = calls()[0]?.files["f0.ts"] ?? "";
			expect(exported).toBe(
				"// odin-no-ignore!\nevil(1)\nok()\n/* odin-no-ignore! */ x\nevil(2)\n",
			);
			expect(exported).toHaveLength(source.length);
		},
		TIMEOUT,
	);

	it(
		"an allow entry with a reason is compiled into the copy's ignores, and its file is not counted",
		() => {
			const { calls } = useFakeAstGrep();
			const r = repoWith([ruleEntry("no-evil")], FILES, {
				"no-evil": ruleText(
					"no-evil",
					"evil($A)",
					{},
					{
						allow: [{ path: "lib/**", reason: "vendored" }],
					},
				),
			});
			const { env } = ratchet(r.dir);
			expect(rowOf(env, "no-evil")?.count).toBe(3);
			// git lists lib/d.ts first, so it is exported as f0.ts
			expect(calls()[0]?.rules[0]).toMatchObject({ ignores: ["f0.ts"] });
		},
		TIMEOUT,
	);

	it(
		"case 5: an allow entry without a reason is broken",
		() => {
			useFakeAstGrep();
			const r = repoWith([ruleEntry("no-evil")], FILES, {
				"no-evil": ruleText(
					"no-evil",
					"evil($A)",
					{},
					{ allow: [{ path: "lib/**" }] },
				),
			});
			const { exitCode, env } = ratchet(r.dir);
			expect(exitCode).toBe(2);
			expect(env.summary).toContain(
				"metadata.odin.allow[0].reason must be a non-empty text",
			);
		},
		TIMEOUT,
	);
});

describe("odin ratchet rule entries: what cannot be counted", () => {
	it(
		"case 3: with ast-grep missing every rule is uncertain, never 0 hits, never acceptable",
		() => {
			const r = repoWith([ruleEntry("no-evil"), ruleEntry("other")], FILES, {
				"no-evil": ruleText("no-evil"),
				other: ruleText("other"),
			});
			r.baseline({ "no-evil": 4, other: 4 });
			useNoAstGrep();
			const { exitCode, env } = ratchet(r.dir);
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("uncertain");
			for (const id of ["no-evil", "other"]) {
				expect(rowOf(env, id)).toMatchObject({
					count: null,
					state: "uncertain",
					uncounted: "unavailable: ast-grep",
				});
				expect(env.diagnostics).toContain(
					`ratchet ${id}: unavailable: ast-grep`,
				);
			}
		},
		TIMEOUT,
	);

	it(
		"case 3: with ast-grep missing --update writes nothing",
		() => {
			const r = repoWith([ruleEntry("no-evil")]);
			r.baseline({ "no-evil": 4 });
			useNoAstGrep();
			const { env } = ratchet(r.dir, ["--update"]);
			expect(env.verdict).toBe("uncertain");
			expect(env.data.updated).toBe(false);
			expect(r.readBaseline()).toEqual({ "no-evil": 4 });
		},
		TIMEOUT,
	);

	it(
		"case 3: a rule file that is not JSON is broken, not uncertain, even with ast-grep missing",
		() => {
			const r = repoWith([ruleEntry("no-evil")], FILES, {
				"no-evil": "id: no-evil\nlanguage: TypeScript\n",
			});
			useNoAstGrep();
			const { exitCode, env } = ratchet(r.dir);
			expect(exitCode).toBe(2);
			expect(env.summary).toContain(
				".odin/rules/no-evil.yml: rule files must be JSON-formatted YAML",
			);
		},
		TIMEOUT,
	);

	it(
		"case 1: a rule file with regex anywhere is broken",
		() => {
			useFakeAstGrep();
			const r = repoWith([ruleEntry("no-evil")], FILES, {
				"no-evil": ruleText("no-evil", "evil($A)", {
					constraints: { A: { regex: "^1" } },
				}),
			});
			const { exitCode, env } = ratchet(r.dir);
			expect(exitCode).toBe(2);
			expect(env.summary).toContain(
				"regex rules are not allowed: use a pattern or kind",
			);
		},
		TIMEOUT,
	);

	it(
		"case 2: an unsupported language is uncertain with the contributions-welcome note, and nothing is run",
		() => {
			const { calls } = useFakeAstGrep();
			const go = JSON.parse(ruleText("no-evil"));
			const r = repoWith([ruleEntry("no-evil")], FILES, {
				"no-evil": JSON.stringify({ ...go, language: "Go" }),
			});
			r.baseline({ "no-evil": 0 });
			const { env } = ratchet(r.dir);
			expect(env.verdict).toBe("uncertain");
			expect(rowOf(env, "no-evil")).toMatchObject({
				count: null,
				state: "uncertain",
			});
			expect(env.diagnostics).toContain(
				"ratchet no-evil: unsupported language Go: no mechanical rule possible (contributions welcome)",
			);
			expect(calls()).toHaveLength(0);
		},
		TIMEOUT,
	);

	it(
		"an ast-grep that fails is broken, never 0 hits",
		() => {
			useFakeAstGrep({ FAKE_SG_STDOUT: "", FAKE_SG_EXIT: "2" });
			const r = repoWith([ruleEntry("no-evil")]);
			const { exitCode, env } = ratchet(r.dir);
			expect(exitCode).toBe(2);
			expect(env.summary).toContain("ast-grep scan failed: exit 2");
		},
		TIMEOUT,
	);

	it(
		"an ast-grep whose output is not its JSON is broken",
		() => {
			useFakeAstGrep({ FAKE_SG_STDOUT: "not json", FAKE_SG_EXIT: "0" });
			const r = repoWith([ruleEntry("no-evil")]);
			const { exitCode, env } = ratchet(r.dir);
			expect(exitCode).toBe(2);
			expect(env.summary).toContain("ast-grep printed output Odin cannot read");
		},
		TIMEOUT,
	);
});

describe("odin ratchet rule entries: case 7, the baseline only goes down", () => {
	it(
		"a count above the baseline is changes-required, exit 1",
		() => {
			useFakeAstGrep();
			const r = repoWith([ruleEntry("no-evil")]);
			r.baseline({ "no-evil": 2 });
			const { exitCode, env } = ratchet(r.dir);
			expect(exitCode).toBe(1);
			expect(env.summary).toContain("no-evil 2 -> 4");
		},
		TIMEOUT,
	);

	it(
		"--update refuses a rise without --allow-increase and --reason, and records one with them",
		() => {
			useFakeAstGrep();
			const r = repoWith([ruleEntry("no-evil")]);
			r.baseline({ "no-evil": 2 });
			const refused = ratchet(r.dir, ["--update"]);
			expect(refused.exitCode).toBe(1);
			expect(r.readBaseline()).toEqual({ "no-evil": 2 });
			const raised = ratchet(r.dir, [
				"--update",
				"--allow-increase",
				"no-evil",
				"--reason",
				"new rule on old code",
			]);
			expect(raised.exitCode).toBe(0);
			expect(r.readBaseline()).toEqual({
				"no-evil": {
					count: 4,
					raised_by_reason: "new rule on old code",
					raised_from: 2,
				},
			});
		},
		TIMEOUT,
	);

	it(
		"--update writes a new rule's current count as its baseline",
		() => {
			useFakeAstGrep();
			const r = repoWith([ruleEntry("no-evil")]);
			const { env } = ratchet(r.dir, ["--update"]);
			expect(env.verdict).toBe("acceptable");
			expect(r.readBaseline()).toEqual({ "no-evil": 4 });
		},
		TIMEOUT,
	);

	it(
		"a pattern ratchet and a rule ratchet are counted side by side",
		() => {
			useFakeAstGrep();
			const r = repoWith([
				{ id: "notes", pattern: "note", paths: ["src/**"] },
				ruleEntry("no-evil"),
			]);
			const { env } = ratchet(r.dir);
			expect(rowOf(env, "notes")).toMatchObject({ count: 1, uncounted: null });
			expect(rowOf(env, "no-evil")?.count).toBe(4);
		},
		TIMEOUT,
	);
});

describe("odin ratchet: D4, the slow note reaches every outcome (F12)", () => {
	it(
		"the check names it among its diagnostics",
		() => {
			useFakeAstGrep();
			const r = repoWith([ruleEntry("no-evil")]);
			r.baseline({ "no-evil": 4 });
			const { exitCode, env } = ratchet(r.dir, [], slowClock());
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(env.diagnostics).toContain(SLOW_NOTE);
		},
		TIMEOUT,
	);

	it.each([
		{ name: "written", baseline: 4, verdict: "acceptable" },
		{ name: "refused for a rise", baseline: 3, verdict: "changes-required" },
	])(
		"--update names it too, $name",
		({ baseline, verdict }) => {
			useFakeAstGrep();
			const r = repoWith([ruleEntry("no-evil")]);
			r.baseline({ "no-evil": baseline });
			const { env } = ratchet(r.dir, ["--update"], slowClock());
			expect(env.verdict).toBe(verdict);
			expect(env.diagnostics).toContain(SLOW_NOTE);
		},
		TIMEOUT,
	);

	it(
		"--update names it when it cannot write, too",
		() => {
			useFakeAstGrep();
			const r = repoWith([ruleEntry("no-evil")], {
				...FILES,
				"src/bin.ts": "evil(9)\u0000\n",
			});
			r.baseline({ "no-evil": 4 });
			const { env } = ratchet(r.dir, ["--update"], slowClock());
			expect(env.verdict).toBe("uncertain");
			expect(env.diagnostics).toContain(SLOW_NOTE);
		},
		TIMEOUT,
	);
});

describe("countRuleRatchets: D4, slow is a diagnostic, never a failure", () => {
	const job = (r: ReturnType<typeof repoWith>) => ({
		repo: { top: r.dir },
		rev: "HEAD",
		jobs: [
			{
				entry: {
					id: "no-evil",
					rule: ".odin/rules/no-evil.yml",
					paths: ["**"],
					direction: "down" as const,
				},
				ruleRev: "HEAD",
			},
		],
	});

	it(
		"over 5 s names the elapsed ms and the rule count",
		() => {
			useFakeAstGrep();
			const r = repoWith([ruleEntry("no-evil")]);
			const ticks = [1000, 7250];
			const out = countRuleRatchets(job(r), { now: () => ticks.shift() ?? 0 });
			expect(out.counts[0]?.count).toBe(4);
			expect(out.notes).toEqual(["slow: ast-grep took 6250 ms for 1 rule(s)"]);
		},
		TIMEOUT,
	);

	it(
		"at 5 s or under says nothing",
		() => {
			useFakeAstGrep();
			const r = repoWith([ruleEntry("no-evil")]);
			const ticks = [1000, 6000];
			const out = countRuleRatchets(job(r), { now: () => ticks.shift() ?? 0 });
			expect(out.notes).toEqual([]);
		},
		TIMEOUT,
	);
});

// The real ast-grep (a devDependency): what the fake stands in for.

describe("odin ratchet rule entries: the real ast-grep", () => {
	itReal(
		"counts with the real ast-grep, an ast-grep-ignore comment included and an allowed path left out",
		() => {
			const r = repoWith(
				[ruleEntry("no-evil")],
				{
					"src/a.ts": "evil(1)\n// ast-grep-ignore\nevil(2)\n",
					"src/b.tsx": "evil(3)\n",
					"lib/c.ts": "evil(4)\n",
				},
				{
					"no-evil": ruleText(
						"no-evil",
						"evil($A)",
						{},
						{
							allow: [{ path: "lib/*.ts", reason: "vendored" }],
						},
					),
				},
			);
			const { env } = ratchet(r.dir);
			expect(rowOf(env, "no-evil")).toMatchObject({
				count: 2,
				where: ["src/a.ts:1", "src/a.ts:3"],
				uncounted: null,
			});
		},
		TIMEOUT,
	);

	itReal(
		"a glob star stays inside one folder, as Odin reads it, never ast-grep's wider star",
		() => {
			const r = repoWith([ruleEntry("no-evil", ["src/*.ts"])], {
				"src/a.ts": "evil(1)\n",
				"src/deep/b.ts": "evil(2)\n",
			});
			const { env } = ratchet(r.dir);
			expect(rowOf(env, "no-evil")).toMatchObject({
				count: 1,
				where: ["src/a.ts:1"],
			});
		},
		TIMEOUT,
	);
});
