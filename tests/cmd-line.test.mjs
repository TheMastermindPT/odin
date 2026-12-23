// tests/cmd-line.test.mjs: a call through bin/odin.cmd whose text holds a line break.
// cmd.exe ends a command at its first line break, so the rest never reaches odin: such a
// call is refused before anything runs, and `odin run --answer-file=<path>` is the way to
// give an answer of several lines from PowerShell and cmd (src/cmd-line.ts,
// src/run-answer-file.ts).

import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { isCut } from "../src/cmd-line.ts";
import { answerGiven } from "../src/run-answer-file.ts";
import { temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);
const ODIN_CMD = fileURLToPath(new URL("../bin/odin.cmd", import.meta.url));
const { temp, clean } = temps("odin-cmd-line-");
afterEach(clean);

const NOTE = "The contract changed: read the changed files again.";

describe("whether cmd.exe cut the call", () => {
	it.each([
		`C:\\WINDOWS\\system32\\cmd.exe /c ""C:\\plug in\\bin\\odin.cmd" run "--answer=Red\n${NOTE}""`,
		`cmd.exe /c ""C:\\bin\\odin.cmd" run --answer "Red\r\n${NOTE}""`,
		'cmd.exe /c "C:\\bin\\ODIN.CMD run "a\rb""',
		'cmd.exe /d /s /c "odin run --answer="a\nb""',
		'cmd.exe /d /s /c "cd /d C:\\x&&odin run "a\nb""',
	])("it did: %j", (line) => {
		expect(isCut(line)).toBe(true);
	});

	it.each([
		undefined,
		"",
		'"C:\\WINDOWS\\system32\\cmd.exe" ',
		'cmd.exe /c ""C:\\bin\\odin.cmd" run "--answer=Red""',
		// Nothing follows the line break, so nothing is lost.
		'cmd.exe /c "odin status\r\n"',
		// The text of another program that calls odin itself.
		'cmd.exe /c ""C:\\odin\\bin\\tool.cmd" "a\nodin b""',
	])("it did not: %j", (line) => {
		expect(isCut(line)).toBe(false);
	});
});

const isWindows = process.platform === "win32";

/** `command` run by Windows PowerShell in a new folder, with a queue of its own. */
const powershell = (command) => {
	const cwd = temp();
	const script = `${cwd}/call.ps1`;
	writeFileSync(script, `${command}\nexit $LASTEXITCODE\n`);
	return spawnSync(
		"powershell.exe",
		["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script],
		{
			cwd,
			encoding: "utf-8",
			env: { ...process.env, ODIN_QUEUE_DIR: `${cwd}/queue` },
		},
	);
};

describe.runIf(isWindows)("bin/odin.cmd from PowerShell", () => {
	it(
		"refuses an answer of two lines, runs nothing, and names the way that works",
		() => {
			const { status, stdout } = powershell(
				`& '${ODIN_CMD}' run --answer-to=ba0a70fa.4 "--answer=Red\`n${NOTE}"`,
			);
			expect(status, stdout).toBe(2);
			const { summary, diagnostics } = JSON.parse(stdout);
			expect(summary).toMatch(/line break.*nothing was run/);
			expect(diagnostics.join("\n")).toContain("--answer-file=<path>");
		},
		TIMEOUT,
	);

	it(
		"refuses a cut odin queue call with that command's own code for broken",
		() => {
			const { status, stdout } = powershell(
				`& '${ODIN_CMD}' queue -- node -e "1\`n2"`,
			);
			expect(status, stdout).toBe(125);
			expect(JSON.parse(stdout).status).toBe("broken");
		},
		TIMEOUT,
	);

	it(
		"passes a call of one line on as it is, with ! and % in it",
		() => {
			const { status, stdout } = powershell(
				`& '${ODIN_CMD}' "no!such! 100% command"`,
			);
			expect(status).toBe(2);
			expect(JSON.parse(stdout).summary).toContain("no!such! 100% command");
		},
		TIMEOUT,
	);
});

describe("--answer-file", () => {
	const fileWith = (bytes) => {
		const dir = temp();
		writeFileSync(`${dir}/answer.txt`, bytes);
		return dir;
	};
	const read = (cwd, answer) =>
		answerGiven({ "answer-file": "answer.txt", answer }, cwd);

	it("gives every line of the file, from the folder of the call", () => {
		const text = `Which colour?: Verde-água\r\n${NOTE}\r\n`;
		expect(read(fileWith(text))).toBe(`Which colour?: Verde-água\n${NOTE}\n`);
		// Windows PowerShell writes UTF-8 with a mark in front.
		expect(read(fileWith(`\uFEFF${text}`))).toMatch(/^Which/);
	});

	it("without it, the answer is the one of --answer, or none", () => {
		expect(answerGiven({ answer: "Red" }, temp())).toBe("Red");
		expect(answerGiven({}, temp())).toBeUndefined();
	});

	it.each([
		["is not there", () => temp(), /cannot be read/],
		["is empty", () => fileWith(" \r\n"), /is empty/],
		[
			"is UTF-16, as > writes it in Windows PowerShell",
			() => fileWith(Buffer.from("\uFEFFRed", "utf16le")),
			/is not UTF-8/,
		],
		[
			"has bytes of another encoding",
			() => fileWith(Buffer.from([0x52, 0xe9])),
			/is not UTF-8/,
		],
	])("is refused when the file %s", (_what, make, why) => {
		expect(() => read(make())).toThrow(why);
	});

	it("does not go with --answer", () => {
		expect(() => read(fileWith("Red"), "Blue")).toThrow(/--answer-file/);
	});
});
