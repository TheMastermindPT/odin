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
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { spawnToolSync } from "../skills/_shared/spawn-tool.mjs";
import { runCli } from "../src/cli.ts";
import { envelopeSchema } from "../src/contract.ts";
import { ratchetCommand } from "../src/ratchet.ts";
import { countRuleRatchets } from "../src/ratchet-rules.ts";
import { cleanupEvidenceFixtures, evidenceRepo } from "./helpers/evidence.ts";
import { useFakeAstGrep, useNoAstGrep } from "./helpers/fake-ast-grep.ts";
import { validate } from "./helpers/json-schema.ts";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);

afterEach(() => {
	vi.unstubAllEnvs();
	cleanupEvidenceFixtures();
});

const HEADER = {
	why: "eval runs text",
	source: "4f2a9c1",
	created: "2026-12-06",
};

/** The text of a rule file `id` matching `pattern` in `language`. */
const ruleText = (
	id: string,
	pattern = "evil($A)",
	extra: Record<string, unknown> = {},
	odin: Record<string, unknown> = {},
) =>
	`${JSON.stringify(
		{
			id,
			language: "TypeScript",
			rule: { pattern },
			metadata: { odin: { ...HEADER, ...odin } },
			...extra,
		},
		null,
		2,
	)}\n`;

const ruleEntry = (id: string, paths?: readonly string[]) => ({
	id,
	rule: `.odin/rules/${id}.yml`,
	...(paths === undefined ? {} : { paths }),
});

const FILES = {
	"src/a.ts": "evil(1); evil(2)\nok()\n",
	"src/b.ts": "// note\nevil(3)\n",
	"src/c.js": "evil(4)\n",
	"lib/d.ts": "evil(5)\n",
};

/** A repository whose HEAD commits `files`, the rule entries and their rule files. */
const repoWith = (
	ratchets: readonly object[],
	files: Record<string, string> = FILES,
	rules: Record<string, string> = { "no-evil": ruleText("no-evil") },
) => {
	const r = evidenceRepo();
	const ruleFiles = Object.fromEntries(
		Object.entries(rules).map(([id, text]) => [`.odin/rules/${id}.yml`, text]),
	);
	r.commit("feat: code\n", {
		...files,
		...ruleFiles,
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
	readonly unsure: readonly string[];
	readonly uncounted: string | null;
};

const ratchet = (cwd: string, args: readonly string[] = []) => {
	const out = runCli(["ratchet", ...args], { cwd });
	const env = JSON.parse(out.text);
	expect(validate(env, envelopeSchema(ratchetCommand))).toEqual([]);
	return { exitCode: out.exitCode, env };
};

const rowOf = (env: { data: { ratchets: Row[] } }, id: string) =>
	env.data.ratchets.find((row) => row.id === id);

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
			expect(scan?.files["src/a.ts"]).toBe(FILES["src/a.ts"]);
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
			const exported = calls()[0]?.files["src/a.ts"] ?? "";
			expect(exported).toBe("// odin-no-ignore!\nevil(1)\n");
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
			expect(calls()[0]?.rules[0]).toMatchObject({ ignores: ["lib/d.ts"] });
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
			expect(rowOf(env, "no-evil")?.state).toBe("uncertain");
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

// The real ast-grep, when it is installed: what the fake stands in for.
const realAstGrep = (() => {
	const run = spawnToolSync("ast-grep", ["--version"], { encoding: "utf-8" });
	return run.status === 0 && /ast-grep/i.test(run.stdout);
})();

describe("odin ratchet rule entries: the real ast-grep", () => {
	it.skipIf(!realAstGrep)(
		"counts with the real ast-grep, an ast-grep-ignore comment included and an allowed path left out (skipped: ast-grep not installed)",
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

	it.skipIf(!realAstGrep)(
		"a glob star stays inside one folder, as Odin reads it, never ast-grep's wider star (skipped: ast-grep not installed)",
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
