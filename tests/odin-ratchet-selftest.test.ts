// odin-ratchet-selftest.test.ts: `odin ratchet --selftest` (Graduate-to-Rule S1, D5,
// R3-J). It runs each rule ratchet's planted-violation test,
// `.odin/rules/tests/<id>-test.yml` (plain YAML Odin never parses), with `ast-grep test`
// over the WORKING TREE's rule and test files, copied into a temp folder. Only
// --selftest runs them, never the plain check. Each rule must show `PASS <id>`: a failing
// test is changes-required, a malformed one or one ast-grep never ran is broken, zero
// tests run is uncertain and never acceptable, a rule with no test file is a `no
// selftest` diagnostic. Links on the way to a rule or test file are refused. Seams: runCli
// in-process on fixture repositories with a fake ast-grep on a test PATH; the real
// ast-grep only in the integration tests at the end, skipped by name when absent.

import { mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli.ts";
import { envelopeSchema } from "../src/contract.ts";
import { ratchetCommand } from "../src/ratchet.ts";
import { cleanupEvidenceFixtures, evidenceRepo } from "./helpers/evidence.ts";
import { useFakeAstGrep, useNoAstGrep } from "./helpers/fake-ast-grep.ts";
import { validate } from "./helpers/json-schema.ts";
import { itReal } from "./helpers/real-ast-grep.ts";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);

afterEach(() => {
	vi.unstubAllEnvs();
	cleanupEvidenceFixtures();
});

const ruleText = (id: string, pattern = "evil($A)") =>
	`${JSON.stringify({
		id,
		language: "TypeScript",
		rule: { pattern },
		metadata: {
			odin: { why: "evil runs text", source: "4f2a9c1", created: "2026-12-06" },
		},
	})}\n`;
const testText = (id: string, invalid = "evil(1)") =>
	`id: ${id}\nvalid:\n  - "ok(1)"\ninvalid:\n  - "${invalid}"\n`;
const entry = (id: string) => ({ id, rule: `.odin/rules/${id}.yml` });

/** A repository whose working tree holds the rule entries `ids`, each rule file, and a
    selftest for each id in `tested`. Nothing about rules is committed. */
const repoWith = (ids: readonly string[], tested: readonly string[] = ids) => {
	const r = evidenceRepo();
	r.put(
		".odin/config.json",
		JSON.stringify({ version: 1, ratchets: ids.map(entry) }),
	);
	for (const id of ids) r.put(`.odin/rules/${id}.yml`, ruleText(id));
	for (const id of tested)
		r.put(`.odin/rules/tests/${id}-test.yml`, testText(id));
	return r;
};

/** Makes `path` a link to the file `target`: a file symlink where this system allows
    one, else a junction to its folder (lstat reports either as a link). */
const linkTo = ({ target, path }: { target: string; path: string }): void => {
	try {
		symlinkSync(target, path, "file");
	} catch {
		symlinkSync(dirname(target), path, "junction");
	}
};

const selftest = (cwd: string, args: readonly string[] = ["--selftest"]) => {
	const out = runCli(["ratchet", ...args], { cwd });
	const env = JSON.parse(out.text);
	expect(validate(env, envelopeSchema(ratchetCommand))).toEqual([]);
	return { exitCode: out.exitCode, env };
};

const PASS = (id: string) =>
	`Running 1 tests\nPASS ${id}  ..\ntest result: ok. 1 passed; 0 failed;\n`;
const FAIL = (id: string) =>
	`Running 1 tests\n[Missing] Expect rule ${id} to report issues\nFAIL ${id}  .M\n`;

describe("odin ratchet --selftest: results", () => {
	it(
		"a passing selftest is acceptable; ast-grep test runs on copies, by config, read-only",
		() => {
			const { calls } = useFakeAstGrep({
				FAKE_SG_TEST_STDOUT: PASS("no-evil"),
			});
			const r = repoWith(["no-evil"]);
			const { exitCode, env } = selftest(r.dir);
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(env.data.selftests).toEqual([{ id: "no-evil", result: "passed" }]);
			const [call] = calls();
			expect(call?.args[0]).toBe("test");
			expect(call?.args).toContain("--skip-snapshot-tests");
			for (const flag of ["-U", "--update-all", "-i", "--interactive"])
				expect(call?.args).not.toContain(flag);
			const files = Object.entries(call?.files ?? {});
			expect(
				files.filter(([, text]) => text === testText("no-evil")),
			).toHaveLength(1);
			const configs = files.filter(([path]) => path.endsWith("sgconfig.yml"));
			expect(configs).toHaveLength(1);
			expect(configs[0]?.[1]).toMatch(/testConfigs:\n {2}- testDir: \S+/);
			const config = call?.args[call.args.indexOf("-c") + 1] ?? "";
			expect(config.endsWith("sgconfig.yml")).toBe(true);
		},
		TIMEOUT,
	);

	it(
		"case 8: a rule whose invalid snippet does not match fails: changes-required, exit 1",
		() => {
			useFakeAstGrep({
				FAKE_SG_TEST_STDOUT: FAIL("no-evil"),
				FAKE_SG_TEST_EXIT: "4",
			});
			const r = repoWith(["no-evil"]);
			const { exitCode, env } = selftest(r.dir);
			expect(exitCode).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(env.summary).toContain("no-evil");
			expect(env.data.selftests).toEqual([{ id: "no-evil", result: "failed" }]);
		},
		TIMEOUT,
	);

	it(
		"case 8: the plain check never runs a selftest",
		() => {
			const { calls } = useFakeAstGrep();
			const r = repoWith(["no-evil"]);
			r.commit("feat: rule\n");
			runCli(["ratchet"], { cwd: r.dir });
			expect(calls().map((call) => call.args[0])).toEqual(["scan"]);
		},
		TIMEOUT,
	);

	it(
		"reads the working tree's rule and test, never HEAD's",
		() => {
			const { calls } = useFakeAstGrep({
				FAKE_SG_TEST_STDOUT: PASS("no-evil"),
			});
			const r = repoWith(["no-evil"]);
			r.commit("feat: rule\n");
			r.put(
				".odin/rules/tests/no-evil-test.yml",
				testText("no-evil", "evil(9)"),
			);
			selftest(r.dir);
			expect(calls()[0]?.files["tests/no-evil-test.yml"]).toBe(
				testText("no-evil", "evil(9)"),
			);
		},
		TIMEOUT,
	);
});

describe("odin ratchet --selftest: D5 and R3-J, zero tests run is never acceptable", () => {
	it(
		"a test file ast-grep ran no test for is broken: PASS <id> must be seen",
		() => {
			useFakeAstGrep({
				FAKE_SG_TEST_STDOUT:
					"Running 1 tests\nConfiguration not found! nope\ntest result: ok. 0 passed; 0 failed;\n",
			});
			const r = repoWith(["no-evil"]);
			const { exitCode, env } = selftest(r.dir);
			expect(exitCode).toBe(2);
			expect(env.summary).toContain(
				"selftest .odin/rules/tests/no-evil-test.yml: ast-grep ran no test for no-evil",
			);
		},
		TIMEOUT,
	);

	it(
		"rules configured but no selftest file: uncertain, a no selftest diagnostic each, nothing run",
		() => {
			const { calls } = useFakeAstGrep();
			const r = repoWith(["no-evil", "other"], []);
			const { exitCode, env } = selftest(r.dir);
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("uncertain");
			expect(env.diagnostics).toEqual(
				expect.arrayContaining(["no selftest: no-evil", "no selftest: other"]),
			);
			expect(env.data.selftests).toEqual([
				{ id: "no-evil", result: "no selftest" },
				{ id: "other", result: "no selftest" },
			]);
			expect(calls()).toHaveLength(0);
		},
		TIMEOUT,
	);

	it(
		"a rule with no selftest beside one that passes: acceptable, with the no selftest diagnostic",
		() => {
			useFakeAstGrep({ FAKE_SG_TEST_STDOUT: PASS("no-evil") });
			const r = repoWith(["no-evil", "other"], ["no-evil"]);
			const { env } = selftest(r.dir);
			expect(env.verdict).toBe("acceptable");
			expect(env.diagnostics).toContain("no selftest: other");
		},
		TIMEOUT,
	);

	it(
		"F4: a FAIL line wins over a later PASS line for the same rule",
		() => {
			useFakeAstGrep({
				FAKE_SG_TEST_STDOUT: `${FAIL("no-evil")}${PASS("no-evil")}`,
				FAKE_SG_TEST_EXIT: "4",
			});
			const { exitCode, env } = selftest(repoWith(["no-evil"]).dir);
			expect(exitCode).toBe(1);
			expect(env.data.selftests).toEqual([{ id: "no-evil", result: "failed" }]);
		},
		TIMEOUT,
	);

	it(
		"F4: with several tested rules, one with no result line is broken, naming it, though another passed",
		() => {
			useFakeAstGrep({ FAKE_SG_TEST_STDOUT: PASS("a") });
			const { exitCode, env } = selftest(repoWith(["a", "b"]).dir);
			expect(exitCode).toBe(2);
			expect(env.summary).toContain(
				"selftest .odin/rules/tests/b-test.yml: ast-grep ran no test for b",
			);
			expect(env.summary).not.toContain("no test for a");
		},
		TIMEOUT,
	);

	it(
		"F5: one passed and one not run (an unsupported language) is uncertain, never acceptable",
		() => {
			useFakeAstGrep({ FAKE_SG_TEST_STDOUT: PASS("no-evil") });
			const r = repoWith(["no-evil", "other"]);
			const go = { ...JSON.parse(ruleText("other")), language: "Go" };
			r.put(".odin/rules/other.yml", JSON.stringify(go));
			const { exitCode, env } = selftest(r.dir);
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("uncertain");
			expect(env.summary).toBe("ratchet selftest: 1 passed; not run: other.");
			expect(env.data.selftests).toEqual([
				{ id: "no-evil", result: "passed" },
				{ id: "other", result: "not run" },
			]);
		},
		TIMEOUT,
	);

	it(
		"no rule ratchet configured: uncertain, never acceptable",
		() => {
			useFakeAstGrep();
			const r = evidenceRepo();
			r.put(".odin/config.json", JSON.stringify({ version: 1 }));
			const { env } = selftest(r.dir);
			expect(env.verdict).toBe("uncertain");
			expect(env.summary).toBe(
				"ratchet selftest: no rule ratchets configured; nothing was tested.",
			);
		},
		TIMEOUT,
	);

	it(
		"a malformed selftest is broken",
		() => {
			useFakeAstGrep({
				FAKE_SG_TEST_STDOUT: "",
				FAKE_SG_TEST_EXIT: "8",
			});
			const r = repoWith(["no-evil"]);
			const { exitCode, env } = selftest(r.dir);
			expect(exitCode).toBe(2);
			expect(env.summary).toContain("ast-grep test failed: exit 8");
		},
		TIMEOUT,
	);

	it(
		"ast-grep missing: uncertain, with the unavailable diagnostic",
		() => {
			const r = repoWith(["no-evil"]);
			useNoAstGrep();
			const { env } = selftest(r.dir);
			expect(env.verdict).toBe("uncertain");
			expect(env.diagnostics).toContain(
				"ratchet no-evil: unavailable: ast-grep",
			);
			expect(env.data.selftests).toEqual([
				{ id: "no-evil", result: "not run" },
			]);
		},
		TIMEOUT,
	);

	it(
		"an unsupported language is not run, with the contributions-welcome note",
		() => {
			useFakeAstGrep();
			const r = repoWith(["no-evil"]);
			const go = { ...JSON.parse(ruleText("no-evil")), language: "Go" };
			r.put(".odin/rules/no-evil.yml", JSON.stringify(go));
			const { env } = selftest(r.dir);
			expect(env.verdict).toBe("uncertain");
			expect(env.diagnostics).toContain(
				"ratchet no-evil: unsupported language Go: no mechanical rule possible (contributions welcome)",
			);
		},
		TIMEOUT,
	);

	it(
		"a rule file that is not JSON is broken",
		() => {
			useFakeAstGrep();
			const r = repoWith(["no-evil"]);
			r.put(".odin/rules/no-evil.yml", "id: no-evil\n");
			const { exitCode, env } = selftest(r.dir);
			expect(exitCode).toBe(2);
			expect(env.summary).toContain("rule files must be JSON-formatted YAML");
		},
		TIMEOUT,
	);
});

describe("odin ratchet --selftest: R3 path safety", () => {
	it(
		"a linked tests folder is refused, never followed",
		() => {
			useFakeAstGrep({ FAKE_SG_TEST_STDOUT: PASS("no-evil") });
			const r = repoWith(["no-evil"], []);
			const elsewhere = join(r.dir, "elsewhere");
			mkdirSync(elsewhere);
			writeFileSync(join(elsewhere, "no-evil-test.yml"), testText("no-evil"));
			symlinkSync(
				elsewhere,
				join(r.dir, ".odin", "rules", "tests"),
				"junction",
			);
			const { exitCode, env } = selftest(r.dir);
			expect(exitCode).toBe(2);
			expect(env.summary).toMatch(/tests is a link, never followed/);
		},
		TIMEOUT,
	);

	it(
		"a linked rules folder is refused, never followed",
		() => {
			useFakeAstGrep({ FAKE_SG_TEST_STDOUT: PASS("no-evil") });
			const r = evidenceRepo();
			r.put(
				".odin/config.json",
				JSON.stringify({ version: 1, ratchets: [entry("no-evil")] }),
			);
			r.put("elsewhere/no-evil.yml", ruleText("no-evil"));
			symlinkSync(
				join(r.dir, "elsewhere"),
				join(r.dir, ".odin", "rules"),
				"junction",
			);
			const { exitCode, env } = selftest(r.dir);
			expect(exitCode).toBe(2);
			expect(env.summary).toMatch(/rules is a link, never followed/);
		},
		TIMEOUT,
	);

	it.each([
		{ name: "the rule file", path: [".odin", "rules", "no-evil.yml"] },
		{
			name: "the test file",
			path: [".odin", "rules", "tests", "no-evil-test.yml"],
		},
	])(
		"F14: $name itself linked is refused, never followed",
		({ path }) => {
			useFakeAstGrep({ FAKE_SG_TEST_STDOUT: PASS("no-evil") });
			const r = repoWith(["no-evil"]);
			const at = join(r.dir, ...path);
			const real = join(r.dir, "elsewhere", path.at(-1) ?? "");
			mkdirSync(join(r.dir, "elsewhere"));
			renameSync(at, real);
			linkTo({ target: real, path: at });
			const { exitCode, env } = selftest(r.dir);
			expect(exitCode).toBe(2);
			expect(env.summary).toContain(`${path.at(-1)} is a link, never followed`);
		},
		TIMEOUT,
	);

	it(
		"--selftest goes alone",
		() => {
			const r = repoWith(["no-evil"]);
			const { exitCode, env } = selftest(r.dir, ["--selftest", "--update"]);
			expect(exitCode).toBe(2);
			expect(env.summary).toContain("--selftest goes alone");
		},
		TIMEOUT,
	);
});

describe("odin ratchet --selftest: the real ast-grep", () => {
	itReal(
		"a matching invalid snippet passes, one that does not match fails",
		() => {
			const r = repoWith(["no-evil", "other"]);
			r.put(".odin/rules/tests/other-test.yml", testText("other", "ok(2)"));
			const { exitCode, env } = selftest(r.dir);
			expect(exitCode).toBe(1);
			expect(env.data.selftests).toEqual([
				{ id: "no-evil", result: "passed" },
				{ id: "other", result: "failed" },
			]);
		},
		TIMEOUT,
	);

	itReal(
		"a test file naming another id runs no test for its rule: broken",
		() => {
			const r = repoWith(["no-evil"]);
			r.put(".odin/rules/tests/no-evil-test.yml", testText("nope"));
			const { exitCode, env } = selftest(r.dir);
			expect(exitCode).toBe(2);
			expect(env.summary).toContain("ast-grep ran no test for no-evil");
		},
		TIMEOUT,
	);

	itReal(
		"a malformed test file is broken",
		() => {
			const r = repoWith(["no-evil"]);
			r.put(".odin/rules/tests/no-evil-test.yml", "id: no-evil\nvalid: [\n");
			const { exitCode } = selftest(r.dir);
			expect(exitCode).toBe(2);
		},
		TIMEOUT,
	);
});
