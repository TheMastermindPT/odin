// node-gate.test.mjs — bin/odin's Node check (bin/_node-gate.mjs). Before bin/odin loads
// src/cli.ts it needs Node 24 or newer with type stripping (the floor in
// skills/_shared/node-floor.mjs, the one doctor's node check and the session hook read).
// Too old: hand off once to ODIN_NODE_BIN (marked ODIN_NODE_REEXEC=1, so it never loops),
// else print one broken envelope and exit 2. The Node facts are injected, so an old Node
// is simulated on whatever Node runs the tests.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { nodeGate } from "../bin/_node-gate.mjs";
import { MIN_NODE_MAJOR } from "../skills/_shared/node-floor.mjs";
import { ODIN, runOdin } from "./helpers/odin.ts";

const SUMMARY = (found) =>
	`odin needs Node 24 or newer with type stripping (found v${found}); install it, or set ODIN_NODE_BIN to a Node 24 binary`;

const OLD = { version: "18.20.4", typescript: undefined };
const NEW = { version: "24.1.0", typescript: "strip" };
const ARGV = ["/plugin/bin/odin", "doctor", "--x"];

/** A spawn that records its calls and answers `result`. */
const fakeSpawn = (result = { status: 0 }) => {
	const calls = [];
	const spawn = (...args) => {
		calls.push(args);
		return result;
	};
	return { spawn, calls };
};

const gate = (facts, env = {}, spawn = fakeSpawn().spawn) =>
	nodeGate({ ...facts, env, argv: ARGV, spawn });

const envelopeOf = (outcome) => {
	expect(outcome.stdout.endsWith("\n")).toBe(true);
	expect(outcome.stdout.trimEnd()).not.toContain("\n");
	return JSON.parse(outcome.stdout);
};

describe("node gate: the floor", () => {
	it("is Node 24, one owner for bin/odin, doctor and the session hook", () => {
		expect(MIN_NODE_MAJOR).toBe(24);
	});

	it.each([
		["24.0.0", "strip"],
		["25.2.1", "transform"],
	])("Node %s with type stripping %s runs odin", (version, typescript) => {
		expect(gate({ version, typescript })).toEqual({ run: true });
	});

	it.each([
		["23.9.0", "strip"],
		["24.1.0", false],
		["24.1.0", undefined],
		["18.20.4", undefined],
	])("Node %s with type stripping %s is refused", (version, typescript) => {
		const outcome = gate({ version, typescript });
		expect(outcome.run).toBe(false);
		expect(outcome.exitCode).toBe(2);
	});
});

describe("node gate: the refusal", () => {
	it("prints one contract-1 broken envelope and exits 2", () => {
		const outcome = gate(OLD);
		expect(outcome.exitCode).toBe(2);
		expect(envelopeOf(outcome)).toEqual({
			contract: 1,
			command: "odin",
			status: "broken",
			verdict: "broken",
			summary: SUMMARY("18.20.4"),
			data: null,
			diagnostics: [`broken: ${SUMMARY("18.20.4")}`],
		});
	});

	it("names type stripping when the version is new enough but stripping is off", () => {
		const outcome = gate({ version: "24.1.0", typescript: false });
		expect(envelopeOf(outcome).summary).toBe(SUMMARY("24.1.0"));
	});
});

describe("node gate: ODIN_NODE_BIN", () => {
	it("re-runs the same script and arguments with that binary, once, and exits with its status", () => {
		const { spawn, calls } = fakeSpawn({ status: 1 });
		const env = { ODIN_NODE_BIN: "/opt/node24/bin/node", KEEP: "me" };
		const outcome = gate(OLD, env, spawn);
		expect(outcome).toEqual({ run: false, exitCode: 1, stdout: "" });
		expect(calls).toHaveLength(1);
		const [bin, args, options] = calls[0];
		expect(bin).toBe("/opt/node24/bin/node");
		expect(args).toEqual(ARGV);
		expect(options.stdio).toBe("inherit");
		expect(options.shell).toBeFalsy();
		expect(options.env).toEqual({ ...env, ODIN_NODE_REEXEC: "1" });
	});

	it("never hands off a second time: ODIN_NODE_REEXEC=1 refuses and names why", () => {
		const { spawn, calls } = fakeSpawn();
		const env = { ODIN_NODE_BIN: "/opt/old/node", ODIN_NODE_REEXEC: "1" };
		const outcome = gate(OLD, env, spawn);
		expect(calls).toEqual([]);
		expect(outcome.exitCode).toBe(2);
		const envelope = envelopeOf(outcome);
		expect(envelope.summary).toBe(SUMMARY("18.20.4"));
		expect(envelope.diagnostics).toEqual([
			`broken: ${SUMMARY("18.20.4")}`,
			"ODIN_NODE_BIN /opt/old/node is also too old (Node v18.20.4, type stripping off)",
		]);
	});

	it("a binary that cannot be started falls through to the refusal and names why", () => {
		const { spawn } = fakeSpawn({
			status: null,
			error: new Error("spawnSync /nope ENOENT"),
		});
		const outcome = gate(OLD, { ODIN_NODE_BIN: "/nope" }, spawn);
		expect(outcome.exitCode).toBe(2);
		expect(envelopeOf(outcome).diagnostics).toEqual([
			`broken: ${SUMMARY("18.20.4")}`,
			"cannot start ODIN_NODE_BIN /nope: spawnSync /nope ENOENT",
		]);
	});

	it("an empty ODIN_NODE_BIN is not a binary: plain refusal", () => {
		const { spawn, calls } = fakeSpawn();
		const outcome = gate(OLD, { ODIN_NODE_BIN: "" }, spawn);
		expect(calls).toEqual([]);
		expect(envelopeOf(outcome).diagnostics).toEqual([
			`broken: ${SUMMARY("18.20.4")}`,
		]);
	});

	it("a new enough Node never hands off, even with ODIN_NODE_BIN set", () => {
		const { spawn, calls } = fakeSpawn();
		expect(gate(NEW, { ODIN_NODE_BIN: "/opt/node" }, spawn)).toEqual({
			run: true,
		});
		expect(calls).toEqual([]);
	});

	describe("through a real spawn", () => {
		const dirs = [];
		afterEach(() => {
			for (const dir of dirs.splice(0))
				rmSync(dir, { recursive: true, force: true });
		});

		it("the child gets the script and arguments and ODIN_NODE_REEXEC=1", () => {
			const dir = mkdtempSync(join(tmpdir(), "odin-node-gate-"));
			dirs.push(dir);
			const record = join(dir, "argv.json");
			const script = join(dir, "record.mjs");
			writeFileSync(
				script,
				`import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(record)}, JSON.stringify({ args: process.argv.slice(2), reexec: process.env.ODIN_NODE_REEXEC }));\nprocess.exit(7);\n`,
			);
			const outcome = nodeGate({
				...OLD,
				env: { ...process.env, ODIN_NODE_BIN: process.execPath },
				argv: [script, "doctor", "a b"],
				spawn: (bin, args, options) =>
					spawnSync(bin, args, { ...options, stdio: "ignore" }),
			});
			expect(outcome.exitCode).toBe(7);
			expect(JSON.parse(readFileSync(record, "utf-8"))).toEqual({
				args: ["doctor", "a b"],
				reexec: "1",
			});
		});
	});
});

describe("bin/odin", () => {
	it("loads src/cli.ts only after the gate, with a dynamic import", () => {
		const text = readFileSync(ODIN, "utf-8");
		expect(text).not.toMatch(/^import[^(]*cli\.ts/m);
		expect(text).toMatch(/import\("\.\.\/src\/cli\.ts"\)/);
		expect(text).toMatch(/from "\.\/_node-gate\.mjs"/);
	});

	it("bin/odin.cmd only calls bin/odin, so it needs no gate of its own", () => {
		const lines = readFileSync(`${ODIN}.cmd`, "utf-8").trim().split("\n");
		expect(lines.at(-1)).toBe('@node "%~dp0odin" %*');
		// The others only hand over the line that cmd.exe got (src/cmd-line.ts).
		for (const line of lines.slice(0, -1))
			expect(line).toMatch(/^@(?:rem|setlocal|set "ODIN_CMD_LINE=) ?/);
	});

	it("a normal run is unchanged, also when ODIN_NODE_REEXEC is already set", () => {
		const res = runOdin(["nope"], tmpdir(), {
			...process.env,
			ODIN_NODE_REEXEC: "1",
		});
		expect(res.status).toBe(2);
		expect(res.json()).toMatchObject({
			command: "odin",
			status: "broken",
			summary: "unknown command: nope (see odin --help)",
		});
	});
});
