// odin-cli.test.ts — the `odin` dispatcher and its envelope contract
// (docs/design/w1-cli-and-slices.md section 3): one JSON envelope on stdout for exit
// 0, 1 and 2; broken is exit 2 with `data: null`; `--schema` prints the command's
// envelope schema without a repository; bin/odin runs on every OS.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runCli } from "../src/cli.ts";
import {
	brokenResult,
	type Command,
	envelopeSchema,
	SCHEMA_DIALECT,
	schema,
	toEnvelope,
	UsageError,
} from "../src/contract.ts";
import { validate } from "./helpers/json-schema.ts";
import { ODIN, runOdin } from "./helpers/odin.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const context = { cwd: ROOT };
const parse = (text: string) => JSON.parse(text) as Record<string, unknown>;
const VERSION = (
	JSON.parse(
		readFileSync(new URL("../package.json", import.meta.url), "utf-8"),
	) as {
		version: string;
	}
).version;

const ENVELOPE_KEYS = [
	"command",
	"contract",
	"data",
	"diagnostics",
	"status",
	"summary",
];

/** A judging command for the exit-1 and verdict paths, which no W1 meta command has. */
const judge: Command = {
	name: "judge",
	summary: "test",
	usage: "judge",
	judges: true,
	dataSchema: schema.object({ findings: schema.array(schema.string()) }),
	run: () => ({
		status: "ok",
		exitCode: 1,
		verdict: "changes-required",
		summary: "1 finding",
		data: { findings: ["f"] },
	}),
};

describe("odin envelope", () => {
	it("exit 0: ok, the command's data, an empty diagnostics list", () => {
		const out = runCli(["--version"], context);
		const env = parse(out.text);
		expect(out.exitCode).toBe(0);
		expect(Object.keys(env).sort()).toEqual(ENVELOPE_KEYS);
		expect(env).toMatchObject({
			contract: 1,
			command: "version",
			status: "ok",
			data: { version: VERSION },
			diagnostics: [],
		});
		expect(out.text.endsWith("\n")).toBe(true);
		expect(out.text.trimEnd()).not.toContain("\n");
	});

	it("exit 1: ok with findings and the verdict of a judging command", () => {
		const { envelope, exitCode } = toEnvelope(judge, judge.run([], context));
		expect(exitCode).toBe(1);
		expect(envelope).toMatchObject({
			status: "ok",
			verdict: "changes-required",
			data: { findings: ["f"] },
		});
		expect(validate(envelope, envelopeSchema(judge))).toEqual([]);
	});

	it("exit 2: broken, data null, never exit 0; a judging command says verdict broken", () => {
		const broken = brokenResult(new UsageError("bad call"), "judge");
		const action = toEnvelope({ name: "x", judges: false }, broken);
		const judged = toEnvelope(judge, broken);
		expect(action.exitCode).toBe(2);
		expect(action.envelope).toEqual({
			contract: 1,
			command: "x",
			status: "broken",
			summary: "bad call",
			data: null,
			diagnostics: ["broken: bad call", "usage: judge"],
		});
		expect(judged.exitCode).toBe(2);
		expect(judged.envelope.verdict).toBe("broken");
	});

	it("a judging command that returns no verdict is broken, not ok", () => {
		const { envelope, exitCode } = toEnvelope(judge, {
			status: "ok",
			exitCode: 0,
			summary: "s",
			data: { findings: [] },
		});
		expect(exitCode).toBe(2);
		expect(envelope).toMatchObject({
			status: "broken",
			verdict: "broken",
			data: null,
		});
	});

	it("a broken error keeps only its first line as the summary", () => {
		const { envelope } = toEnvelope(judge, brokenResult(new Error("one\ntwo")));
		expect(envelope.summary).toBe("one");
		expect(envelope.diagnostics).toEqual(["broken: one"]);
	});
});

describe("odin dispatcher", () => {
	it.each([
		[["nope"], "unknown command: nope"],
		[[], "no command given"],
		[["--schema"], "unknown command: --schema"],
	])("odin %j is broken with a usage diagnostic", (argv, summary) => {
		const out = runCli(argv, context);
		const env = parse(out.text);
		expect(out.exitCode).toBe(2);
		expect(env).toMatchObject({
			command: "odin",
			status: "broken",
			data: null,
		});
		expect(env.summary).toContain(summary);
		expect(env.diagnostics).toEqual([
			`broken: ${env.summary}`,
			expect.stringMatching(/^usage: odin /),
		]);
	});

	it("bad arguments to a command are that command's broken envelope", () => {
		const out = runCli(["--version", "--loud"], context);
		const env = parse(out.text);
		expect(out.exitCode).toBe(2);
		expect(env).toMatchObject({
			command: "version",
			status: "broken",
			data: null,
		});
		expect(env.diagnostics).toEqual([
			expect.stringMatching(/^broken: Unknown option .--loud./),
			"usage: odin --version",
		]);
	});

	it("--help lists every command with its usage, and the version matches package.json", () => {
		const help = parse(runCli(["--help"], context).text);
		const names = (help.data as { commands: { name: string }[] }).commands.map(
			(c) => c.name,
		);
		expect(names).toEqual(expect.arrayContaining(["help", "version"]));
		expect(parse(runCli(["version"], context).text).summary).toBe(
			`odin ${VERSION}`,
		);
	});
});

describe("odin <command> --schema", () => {
	const commands = () =>
		(
			parse(runCli(["--help"], context).text).data as {
				commands: { name: string }[];
			}
		).commands.map((c) => c.name);

	it("prints a draft 2020-12 schema for every command, exit 0, outside any repository", () => {
		for (const name of commands()) {
			const out = runCli([name, "--schema"], { cwd: tmpdir() });
			expect.soft(out.exitCode, name).toBe(0);
			const printed = parse(out.text);
			expect.soft(printed.$schema, name).toBe(SCHEMA_DIALECT);
			expect.soft(printed.oneOf, name).toHaveLength(2);
		}
	});

	it("accepts the command's real ok and broken envelopes", () => {
		for (const argv of [
			["--version"],
			["--version", "x"],
			["--help"],
			["help", "x"],
		]) {
			const env = parse(runCli(argv, context).text);
			const printed = parse(
				runCli([String(env.command), "--schema"], context).text,
			);
			expect.soft(validate(env, printed), argv.join(" ")).toEqual([]);
		}
	});

	it("rejects envelopes that break the contract", () => {
		const printed = parse(runCli(["version", "--schema"], context).text);
		const ok = parse(runCli(["--version"], context).text);
		const wrong = [
			{ ...ok, status: "broken" },
			{ ...ok, contract: 2 },
			{ ...ok, command: "help" },
			{ ...ok, extra: true },
			{ ...ok, verdict: "acceptable" },
			{ ...ok, data: { version: 1 } },
			{ ...ok, diagnostics: [3] },
		];
		for (const env of wrong)
			expect.soft(validate(env, printed), JSON.stringify(env)).not.toEqual([]);
		const judged = envelopeSchema(judge);
		const verdictless = toEnvelope(judge, judge.run([], context)).envelope;
		const { verdict: _, ...noVerdict } = verdictless;
		expect(validate(noVerdict, judged)).not.toEqual([]);
		expect(validate({ ...verdictless, verdict: "broken" }, judged)).not.toEqual(
			[],
		);
	});
});

describe("bin/odin", () => {
	const versionOf = (stdout: string) => parse(stdout).data;

	it("runs under node", () => {
		const res = runOdin(["--version"], tmpdir());
		expect(res.status).toBe(0);
		expect(versionOf(res.stdout)).toEqual({ version: VERSION });
	});

	it("prints one envelope and exits 2 for an unknown command", () => {
		const res = runOdin(["nope"], tmpdir());
		expect(res.status).toBe(2);
		expect(res.json()).toMatchObject({ status: "broken", data: null });
	});

	it("is executable in git, so a checkout on Linux or macOS can run it directly", () => {
		const res = spawnSync("git", ["ls-files", "-s", "--", "bin/odin"], {
			cwd: ROOT,
			encoding: "utf-8",
		});
		expect(res.stdout).toMatch(/^100755 /);
		expect(
			readFileSync(ODIN, "utf-8").startsWith("#!/usr/bin/env node\n"),
		).toBe(true);
	});

	it.runIf(process.platform === "win32")(
		"runs through bin/odin.cmd on Windows",
		() => {
			const res = spawnSync(
				"cmd.exe",
				["/d", "/c", `${ODIN}.cmd`, "--version"],
				{
					cwd: tmpdir(),
					encoding: "utf-8",
				},
			);
			expect(res.status).toBe(0);
			expect(versionOf(res.stdout)).toEqual({ version: VERSION });
		},
	);

	it.runIf(process.platform !== "win32")(
		"runs as a command on Linux and macOS",
		() => {
			const res = spawnSync(ODIN, ["--version"], {
				cwd: tmpdir(),
				encoding: "utf-8",
			});
			expect(res.status).toBe(0);
			expect(versionOf(res.stdout)).toEqual({ version: VERSION });
		},
	);
});
