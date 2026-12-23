// tests/shell-need.test.mjs: skills/_shared/shell-need.mjs wordsProblem, which finds the
// word of a command that only a shell could run. Its readers of a typed line are tested
// through `odin init --suite` (odin-init-onboard.test.mjs).

import { describe, expect, it } from "vitest";
import { parseOdinConfig } from "../skills/_shared/odin-config.mjs";
import {
	commandProblems,
	wordsProblem,
} from "../skills/_shared/shell-need.mjs";

describe("commandProblems", () => {
	it("a config with commands that need a shell parses, so no reader of another key stops, and each is named here", () => {
		const command = ["a", "&&", "b"];
		const config = parseOdinConfig(
			JSON.stringify({
				version: 1,
				maturity: "production",
				suite: { command },
				mutation: { command },
			}),
		);
		expect(config.maturity).toBe("production");
		expect(commandProblems(config)).toEqual([
			expect.stringContaining(".odin/config.json: suite.command[1] needs"),
			expect.stringContaining(".odin/config.json: mutation.command[1] needs"),
		]);
		expect(commandProblems(parseOdinConfig('{"version":1}'))).toEqual([]);
	});
});

describe("wordsProblem", () => {
	it.each([
		[["npm", "run", "lint", "&&", "npm", "test"], 3, "&&"],
		[["npm", "run", "lint", "||", "npm", "test"], 3, "||"],
		[["npm", "run", "lint", ";", "npm", "test"], 3, ";"],
		[["npm", "run", "lint", "&", "npm", "test"], 3, "&"],
		[["npm", "test", "|", "tee"], 2, "|"],
		[["npm", "test", "|&", "tee"], 2, "|&"],
		[["npm", "test", ">", "out.txt"], 2, ">"],
		[["npm", "test", ">>", "out.txt"], 2, ">>"],
		[["npm", "test", "2>", "out.txt"], 2, "2>"],
		[["npm", "test", "&>", "out.txt"], 2, "&>"],
		[["npm", "test", "2>&1"], 2, "2>&1"],
		[["npm", "test", "<", "in.txt"], 2, "<"],
		[["npm", "run", "lint;", "npm", "test"], 2, ";"],
		[["npm", "run", "lint&&", "npm", "test"], 2, "&&"],
		[["npm", "run", "lint", "||npm", "test"], 3, "||"],
	])("%j needs a shell: names the word", (words, at, syntax) => {
		const found = wordsProblem(words);
		expect(found?.at).toBe(at);
		expect(found?.problem).toContain(`needs a shell (it holds \`${syntax}\`)`);
		expect(found?.problem).toContain("in one script");
	});

	it.each([
		[["sh", "-c", "true", "npm", "test"], 3],
		[["sh", "-c", "npm run lint", "&&", "npm", "test"], 3],
		[["bash", "-euo", "pipefail", "-c", "true", "npm"], 5],
		[["env", "CI=1", "/bin/bash", "-lc", "true", "npm"], 5],
		[["C:\\Program Files\\Git\\bin\\bash.exe", "-c", "true", "npm"], 3],
		[["bash", "-ceuo", "pipefail", "true", "npm", "test"], 4],
		[["bash", "-c", "--", "true", "npm", "test"], 4],
		[["bash", "-c", "-e", "true", "npm", "test"], 4],
		[["sh", "-c", "awk '{ print $1 }' f", "npm", "test"], 3],
		[["wsl", "-d", "Ubuntu", "--", "bash", "-c", "true", "npm"], 7],
		[["docker", "run", "--rm", "node:24", "sh", "-c", "true", "npm"], 7],
		[["docker", "exec", "-it", "web", "sh", "-c", "true", "npm"], 7],
	])("%j: the words after a shell's own text never run", (words, at) => {
		const found = wordsProblem(words);
		expect(found?.at).toBe(at);
		expect(found?.problem).toContain("only that text");
	});

	it.each([
		[["sh", "-c", "npm run lint && npm test"]],
		[["sh", "-c", "true;"]],
		[["bash", "-ceuo", "pipefail", "npm run lint && npm test"]],
		[["bash", "-ceo", "pipefail", "npm test"]],
		[["bash", "-c", "--", "npm run lint && npm test"]],
		[["bash", "-c", "-e", "npm run lint; npm test"]],
		[["sh", "-c", 'tool "$@"', "_", "{files}"]],
		[["sh", "-c", "tool $1", "_", "{files:,}"]],
		[["sh", "-c", "tool $*", "_", "a"]],
		[["pytest", "-k", "fish", "-c", "setup.cfg", "tests"]],
		[["env", "CI=1", "pytest", "-k", "fish", "-c", "setup.cfg", "tests"]],
		[["vitest", "--project", "bash", "-c", "x", "run"]],
		[["java", "-cp", "build;lib/*;", "M"]],
		[["bash", "check.sh", "-c", "a", "b"]],
		[["pytest", "tests/bash", "-c", "setup.cfg", "tests"]],
		[["dotnet", "test", "--logger", "trx;LogFileName=r.trx"]],
		[["mvn", "test", "-Dtest=Outer$Inner"]],
		[["vitest", "run", "src/routes/$id.test.ts"]],
		[["node", "-e", "a;b"]],
		[["node", "-e", "process.exit(0);"]],
		[["uv", "run", "--with", ">=8", "pytest"]],
		[["java", "-cp", "lib/a.jar;lib/b.jar", "Main"]],
		[["msbuild", "/t:Clean;Build"]],
		[["vitest", "-t", "^a$|^b$"]],
		[["jest", "<rootDir>/src", "--config=<rootDir>/jest.config.js"]],
		[["tool", "--url=http://localhost/?a=1&b=2"]],
		[["stryker", "run", "--mutate", "{files:,}"]],
		[[".venv\\Scripts\\python.exe", "-m", "pytest"]],
	])("%j needs no shell", (words) => {
		expect(wordsProblem(words)).toBeNull();
	});
});
