// tests/planted-node.test.mjs: a program planted in the repository being read never runs
// in place of the one a tool asks for. On Windows an npm tool is a `.cmd` shim that calls
// `node`, and cmd.exe looks for it in the current folder first: a `node.cmd` in the
// repository would run. So ast-grep is asked its version outside the repository, and a
// scan that must run in it is told not to look there (structural.mjs).

import { execFileSync, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { realPath } from "../skills/_shared/real-path.mjs";
import { findCommand } from "../skills/_shared/spawn-tool.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TIMEOUT = scaled(60_000);

/** The answer to the known line that every scan of facts/js.mjs holds. */
const KNOWN_LINE = {
	ruleId: "call-TypeScript",
	file: "odin-probe.ts",
	range: {
		byteOffset: { start: 0, end: 25 },
		start: { line: 0 },
		end: { line: 0 },
	},
	metaVariables: {
		single: { FIRST: { range: { byteOffset: { start: 11, end: 14 } } } },
	},
};

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

/** A repository with a `node.cmd` that leaves a mark, and a PATH whose `ast-grep` is a
    shim calling `node`: `{ repo, mark, run(script, ...args) }`. */
const planted = () => {
	const dir = realPath(mkdtempSync(join(tmpdir(), "odin-planted-")));
	dirs.push(dir);
	const repo = join(dir, "repo");
	const tools = join(dir, "tools");
	const mark = join(dir, "mark.txt");
	mkdirSync(repo);
	mkdirSync(tools);
	writeFileSync(join(repo, "a.test.js"), 'it("a", () => {});\n');
	writeFileSync(join(repo, "node.cmd"), `@echo ran> "${mark}"\r\n`);
	writeFileSync(join(tools, "ast-grep.cmd"), '@node "%~dp0fake.mjs" %*\r\n');
	writeFileSync(
		join(tools, "fake.mjs"),
		[
			'if (process.argv[2] === "--version") console.log("ast-grep 0.44.0");',
			`if (process.argv[2] === "scan") console.log(${JSON.stringify(JSON.stringify([KNOWN_LINE]))});\n`,
		].join("\n"),
	);
	execFileSync("git", ["init", "-q"], { cwd: repo });
	execFileSync("git", ["add", "a.test.js"], { cwd: repo });
	const PATH = [
		tools,
		dirname(process.execPath),
		dirname(findCommand("git")),
	].join(delimiter);
	const env = Object.fromEntries(
		// A shell that already turns the current-folder lookup off would hide the fault.
		Object.entries(process.env).filter(
			([key]) => !/^(?:path|NoDefaultCurrentDirectoryInExePath)$/i.test(key),
		),
	);
	const run = (script, ...args) =>
		spawnSync(process.execPath, [join(ROOT, script), ...args], {
			cwd: repo,
			encoding: "utf-8",
			env: { ...env, PATH },
		});
	return { repo, mark, run };
};

describe.skipIf(process.platform !== "win32")(
	"a node.cmd in the repository never runs (Windows)",
	() => {
		it(
			"when facts-sweep looks for ast-grep",
			() => {
				const { mark, run } = planted();
				const { stdout } = run("bin/odin", "facts-sweep", "--lang", "js");
				expect(stdout).toContain("ast-grep 0.44.0 (PATH)");
				expect(existsSync(mark)).toBe(false);
			},
			TIMEOUT,
		);

		it(
			"when structural.mjs looks for ast-grep and scans with it",
			() => {
				const { mark, run } = planted();
				const { stdout } = run(
					"skills/_shared/structural.mjs",
					..."--tool ast-grep --pattern it --lang js .".split(" "),
				);
				expect(stdout).toContain("---ast-grep---");
				expect(existsSync(mark)).toBe(false);
			},
			TIMEOUT,
		);
	},
);
