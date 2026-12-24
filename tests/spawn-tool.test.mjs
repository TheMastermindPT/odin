// tests/spawn-tool.test.mjs — skills/_shared/spawn-tool.mjs launches tools with Node
// built-ins only. On Windows it must find a tool the way cmd.exe does and hand every
// argument to a .cmd shim byte-exact (no redirect, no split, no variable expansion), and
// refuse what cmd.exe cannot carry (a newline) instead of passing it cut.

import { spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	launchThroughCmd,
	NEWLINE_THROUGH_CMD,
	resolveCommand,
	spawnToolSync,
	toolLaunch,
} from "../skills/_shared/spawn-tool.mjs";
import { scaled } from "./helpers/timeout.mjs";
import { treeRunner } from "./helpers/tree-runner.mjs";

const windows = process.platform === "win32";
const TEST_TIMEOUT = scaled(60_000);

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});
const tempDir = (prefix) => {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
};

// Arguments that a careless cmd.exe launch mangles: quotes, backslash runs before a quote
// or at the end, every cmd.exe metacharacter, variable syntax and an empty string.
const TRICKY_ARGS = [
	"plain",
	"with spaces",
	"",
	'say "hi"',
	'"',
	"trailing\\",
	"two trailing\\\\",
	'a\\\\"b',
	// A quote then a metacharacter: the shim's own `%*` re-parse would see `&`, `|`, `>`
	// outside quotes unless the carets were doubled.
	'a"&b',
	'x" | y',
	'q" > out2.txt',
	"C:\\dir\\file",
	"a&b",
	"a|b",
	"%PATH%",
	"%",
	"^",
	"^^",
	"!x!",
	"(x)",
	"<>",
	"a > out.txt",
	"a;b,c=d",
	"*?",
	"`tick`",
	"$HOME",
	"() => $B",
];

/** A node one-liner that prints its own arguments as JSON (exact bytes, empty ones too). */
const ECHO = [
	"-e",
	"process.stdout.write(JSON.stringify(process.argv.slice(1)))",
];
const echoed = (res) => JSON.parse(res.stdout);

describe("spawn-tool — on every system", () => {
	it(
		"passes arguments unchanged to a directly runnable binary",
		() => {
			const res = spawnToolSync(process.execPath, [...ECHO, ...TRICKY_ARGS], {
				encoding: "utf-8",
			});
			expect(res.error).toBeUndefined();
			expect(res.status).toBe(0);
			expect(echoed(res)).toEqual(TRICKY_ARGS);
		},
		TEST_TIMEOUT,
	);

	it("reports a missing binary as ENOENT, never as a run", () => {
		// PATH is only an empty folder: an unreadable folder on the host's own PATH
		// (WSL adds Windows folders to it) makes Linux say EACCES instead of ENOENT.
		const empty = tempDir("odin-spawn-nopath-");
		const env = Object.fromEntries(
			Object.entries(process.env).filter(([k]) => k.toUpperCase() !== "PATH"),
		);
		env.PATH = empty;
		const res = spawnToolSync("odin-no-such-tool-7f3a", ["--version"], {
			encoding: "utf-8",
			env,
		});
		expect(res.error?.code).toBe("ENOENT");
		expect(res.status).toBeNull();
	});

	it(
		"a timed-out binary takes its whole process tree down before the call returns",
		async () => {
			const dir = tempDir("odin-spawn-direct-tree-");
			const late = join(dir, "late.txt");
			const timeout = scaled(1_000);
			// The grandchild writes after the timeout, then leaves: a red run leaks
			// nothing for long.
			const runner = treeRunner(dir, late, timeout + 1_500);
			const res = spawnToolSync(runner.command, runner.args, {
				encoding: "utf-8",
				env: { ...process.env, ...runner.env },
				timeout,
			});
			expect(res.error?.code).toBe("ETIMEDOUT");
			expect(res.status).toBeNull();
			// The caller lives on (as reprove-red does for its after-run checks).
			await new Promise((done) => setTimeout(done, 3_000));
			expect(existsSync(late), "the grandchild wrote after the call").toBe(
				false,
			);
			expect(res.killTree).toMatchObject({ ok: true });
		},
		TEST_TIMEOUT,
	);
});

/** A PATH environment holding only `dir` in front of the current PATH, under one key. */
const envWithPath = (dir) => {
	const env = Object.fromEntries(
		Object.entries(process.env).filter(([k]) => k.toUpperCase() !== "PATH"),
	);
	env.PATH = `${dir};${process.env.PATH}`;
	return env;
};

/** A dir (with a space and parentheses in its name) holding `echoargs.cmd`, a shim that
    forwards `%*` to a node script printing its arguments as JSON, like an npm shim. */
const shimDir = () => {
	const dir = tempDir("odin spawn (shim) ");
	writeFileSync(
		join(dir, "echoargs.mjs"),
		"process.stdout.write(JSON.stringify(process.argv.slice(2)));\n",
	);
	writeFileSync(
		join(dir, "echoargs.cmd"),
		`@"${process.execPath}" "%~dp0echoargs.mjs" %*\r\n`,
	);
	return dir;
};

/** Arguments holding `%ODIN_T%` and `!ODIN_T!`, which must stay as they are. */
const LITERAL_ARGS = [
	"%ODIN_T%",
	"%%ODIN_T%%",
	"a %ODIN_T% b",
	'"%ODIN_T%"',
	"100% of %ODIN_T%",
	"%ODIN_T:~0,1%",
	"!ODIN_T!",
	'"!ODIN_T!"',
	"^!ODIN_T^!",
	"!",
];

/** `env` with a value for ODIN_T and for the same name ending in one to three carets. */
const withVariables = (env) => ({
	...env,
	ODIN_T: "value",
	"ODIN_T^": "value",
	"ODIN_T^^": "value",
	"ODIN_T^^^": "value",
});

/** What the launch's program prints, started with `first` before its own arguments: the
    last of two settings of cmd.exe wins, so `first` stands for a computer's own default. */
const printedAfter = (first, launch, env) => {
	const res = spawnSync(launch.file, [...first, ...launch.args], {
		env,
		encoding: "utf-8",
		windowsVerbatimArguments: launch.verbatim,
	});
	expect(res.stderr).toBe("");
	return echoed(res);
};

describe.skipIf(!windows)("spawn-tool: text cmd.exe could replace", () => {
	it(
		"a .cmd shim gets % and ! unchanged, whatever variables exist",
		() => {
			const res = spawnToolSync("echoargs", LITERAL_ARGS, {
				env: withVariables(envWithPath(shimDir())),
				encoding: "utf-8",
			});
			expect(res.stderr).toBe("");
			expect(echoed(res)).toEqual(LITERAL_ARGS);
		},
		TEST_TIMEOUT,
	);

	it(
		"a program started through cmd.exe gets them unchanged too",
		() => {
			const launch = launchThroughCmd(process.execPath, [
				...ECHO,
				...LITERAL_ARGS,
			]);
			expect(printedAfter([], launch, withVariables(process.env))).toEqual(
				LITERAL_ARGS,
			);
		},
		TEST_TIMEOUT,
	);

	it.for([
		["delayed expansion on", "/v:on"],
		["command extensions off", "/e:off"],
	])(
		"the computer's own cmd.exe settings change nothing: %s",
		([, setting]) => {
			const env = withVariables(envWithPath(shimDir()));
			const shim = toolLaunch("echoargs", LITERAL_ARGS, { env });
			expect(printedAfter([setting], shim, env)).toEqual(LITERAL_ARGS);
			const program = launchThroughCmd(process.execPath, [
				...ECHO,
				...LITERAL_ARGS,
			]);
			expect(printedAfter([setting], program, env)).toEqual(LITERAL_ARGS);
		},
		TEST_TIMEOUT,
	);

	it.for(["%ODIN_T%", "a=b", "a,b;c", "a^b & (c)!"])(
		"a shim in a folder named %s runs",
		(name) => {
			const dir = join(tempDir("odin-spawn-name-"), name);
			cpSync(shimDir(), dir, { recursive: true });
			const res = spawnToolSync(join(dir, "echoargs.cmd"), ["x"], {
				env: withVariables(process.env),
				encoding: "utf-8",
			});
			expect(res.stderr).toBe("");
			expect(echoed(res)).toEqual(["x"]);
		},
		TEST_TIMEOUT,
	);
});

describe.skipIf(!windows)("spawn-tool — Windows .cmd shims", () => {
	it(
		"delivers every tricky argument to a .cmd shim byte-exact, writing nothing",
		() => {
			const dir = shimDir();
			const cwd = tempDir("odin-spawn-cwd-");
			const res = spawnToolSync("echoargs", TRICKY_ARGS, {
				cwd,
				env: envWithPath(dir),
				encoding: "utf-8",
			});
			expect(res.error).toBeUndefined();
			expect(res.stderr).toBe("");
			expect(res.status).toBe(0);
			expect(echoed(res)).toEqual(TRICKY_ARGS);
			// `>` stayed an argument: no redirect wrote a file.
			expect(readdirSync(cwd)).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it.for(["two\nlines", "carriage\rreturn"])(
		"refuses an argument with a line break for a .cmd shim (%j) instead of passing it cut",
		(arg) => {
			const res = spawnToolSync("echoargs", ["before", arg, "after"], {
				env: envWithPath(shimDir()),
				encoding: "utf-8",
			});
			expect(res.error?.code).toBe(NEWLINE_THROUGH_CMD);
			expect(res.status).toBeNull();
			expect(res.stdout).toBe("");
		},
	);

	it("refuses a line that cmd.exe would call too long, the longer line of the shim itself included", () => {
		// A shim as npm writes it: its own line names a program and a script before the
		// arguments, so it is longer than the line that starts the shim.
		const dir = tempDir("odin-spawn-long-");
		const script = join(dir, "node_modules", "a-tool", "bin", "ran.mjs");
		mkdirSync(dirname(script), { recursive: true });
		writeFileSync(script, 'console.log("ran");\n');
		writeFileSync(
			join(dir, "ran.cmd"),
			`@"${process.execPath}" "%~dp0node_modules\\a-tool\\bin\\ran.mjs" %*\r\n`,
		);
		const run = (length) =>
			spawnToolSync("ran", ["a".repeat(length)], {
				env: envWithPath(dir),
				encoding: "utf-8",
			});
		// The whole line: cmd.exe, its options, the quotes, the shim and the argument.
		const line = [
			process.env.ComSpec || "cmd.exe",
			`/d /e:on /v:off /s /c ""${join(dir, "ran.cmd")}" ^^^"^^^""`,
		].join(" ");
		const longest = 8191 - 300 - line.length;
		const fits = run(longest);
		expect(fits.error).toBeUndefined();
		expect(fits.stdout.trim()).toBe("ran");

		for (const over of [run(longest + 1), run(longest + 300)]) {
			expect(over.error?.code).toBe("ENAMETOOLONG");
			expect(over.error?.message).toContain("8191");
			expect(over.status).toBeNull();
		}
	});

	it("finds an extensionless name as its .cmd, the way cmd.exe does", () => {
		const dir = shimDir();
		expect(resolveCommand("echoargs", { env: envWithPath(dir) })).toBe(
			join(dir, "echoargs.cmd"),
		);
	});

	it(
		"runs an explicit .cmd path through the same escaping",
		() => {
			const res = spawnToolSync(
				join(shimDir(), "echoargs.cmd"),
				["a b", "x&y"],
				{
					encoding: "utf-8",
				},
			);
			expect(echoed(res)).toEqual(["a b", "x&y"]);
		},
		TEST_TIMEOUT,
	);

	it("runs an explicit .exe path directly, not through cmd.exe", () => {
		expect(resolveCommand(process.execPath)).toBe(process.execPath);
		// A newline is fine for a direct launch: only cmd.exe cuts it.
		const res = spawnToolSync(process.execPath, [...ECHO, "two\nlines"], {
			encoding: "utf-8",
		});
		expect(echoed(res)).toEqual(["two\nlines"]);
	});

	it("never runs a tool from the working directory that is not on PATH", () => {
		const cwd = shimDir();
		const res = spawnToolSync("echoargs", [], {
			cwd,
			env: envWithPath(tempDir("odin-spawn-empty-")),
			encoding: "utf-8",
		});
		expect(res.error?.code).toBe("ENOENT");
	});

	it(
		"with a timeout, a shim that finishes in time gives its exact arguments, output and status",
		() => {
			const res = spawnToolSync("echoargs", TRICKY_ARGS, {
				cwd: tempDir("odin-spawn-cwd-"),
				env: envWithPath(shimDir()),
				encoding: "utf-8",
				timeout: scaled(30_000),
			});
			expect(res.error).toBeUndefined();
			expect(res.status).toBe(0);
			expect(echoed(res)).toEqual(TRICKY_ARGS);
			expect(res.output).toHaveLength(3);
			expect(res.killTree).toBeUndefined();
		},
		TEST_TIMEOUT,
	);

	it(
		"a timed-out shim takes its whole process tree down: the grandchild's heartbeat stops",
		async () => {
			const dir = tempDir("odin-spawn-tree-");
			const beat = join(dir, "beat.txt");
			writeFileSync(
				join(dir, "beater.mjs"),
				[
					'import { writeFileSync } from "node:fs";',
					`setInterval(() => writeFileSync(${JSON.stringify(beat)}, String(Date.now())), 50);`,
					// Leaves on its own if the kill fails, so a red run leaks nothing for long.
					"setTimeout(() => process.exit(0), 30_000);",
				].join("\n"),
			);
			writeFileSync(
				join(dir, "beater.cmd"),
				`@"${process.execPath}" "%~dp0beater.mjs" %*\r\n`,
			);
			const res = spawnToolSync("beater", [], {
				env: envWithPath(dir),
				encoding: "utf-8",
				timeout: scaled(3_000),
			});
			expect(res.error?.code).toBe("ETIMEDOUT");
			expect(existsSync(beat), "the grandchild started").toBe(true);
			await new Promise((done) => setTimeout(done, 500));
			const settled = readFileSync(beat, "utf-8");
			await new Promise((done) => setTimeout(done, 1_000));
			expect(readFileSync(beat, "utf-8"), "the heartbeat stopped").toBe(
				settled,
			);
			expect(res.killTree).toMatchObject({ ok: true });
		},
		TEST_TIMEOUT,
	);

	it("reports a missing name as ENOENT with spawnSync's error fields", () => {
		const res = spawnToolSync("odin-no-such-tool-7f3a", ["x"], {
			encoding: "utf-8",
		});
		expect(res.error).toMatchObject({
			code: "ENOENT",
			path: "odin-no-such-tool-7f3a",
			spawnargs: ["x"],
		});
		expect(res.stdout).toBe("");
	});
});
