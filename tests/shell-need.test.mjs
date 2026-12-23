// tests/shell-need.test.mjs: skills/_shared/shell-need.mjs wordsProblem, which finds the
// word of a command that only a shell could run. Its readers of a typed line are tested
// through `odin init --suite` (odin-init-onboard.test.mjs).

import { describe, expect, it } from "vitest";
import { wordsProblem } from "../skills/_shared/shell-need.mjs";

describe("wordsProblem", () => {
	it.each([
		[["npm", "run", "lint", "&&", "npm", "test"], 3, "&&"],
		[["npm", "run", "lint", "||", "npm", "test"], 3, "||"],
		[["npm", "run", "lint", ";", "npm", "test"], 3, ";"],
		[["npm", "run", "lint;", "npm", "test"], 2, ";"],
		[["node", "lint.js", "src;node", "test.js"], 2, ";"],
		[["npm", "run", "lint&&npm", "test"], 2, "&&"],
		[["npm", "test", "|", "tee"], 2, "|"],
		[["npm", "run", "lint", "&", "npm", "test"], 3, "&"],
		[["npm", "test", ">", "out.txt"], 2, ">"],
		[["npm", "test", ">out.txt"], 2, ">"],
		[["npm", "test", "2>&1"], 2, "2>"],
		[["npm", "test", "<", "in.txt"], 2, "<"],
		[["npm", "test", "$DIR"], 2, "$D"],
		[["npm", "test", "--dir=$" + "{DIR}"], 2, "$" + "{"],
		[["npm", "test", "$(ls)"], 2, "$("],
		[["npm", "test", "`ls`"], 2, "`"],
		[["CI=1", "npm", "test"], 0, "CI="],
		[["sh", "-c", "npm run lint", "&&", "npm", "test"], 3, "&&"],
	])("%j needs a shell: names the word", (words, at, syntax) => {
		const found = wordsProblem(words);
		expect(found?.at).toBe(at);
		expect(found?.problem).toContain(`needs a shell (it holds \`${syntax}\`)`);
		expect(found?.problem).toContain("in one script");
	});

	it.each([
		[["sh", "-c", "npm run lint && npm test"]],
		[["bash", "-lc", "lint&&test"]],
		[["C:\\Windows\\cmd.exe", "/c", "lint&&test"]],
		[["node", "-e", "a();b()"]],
		[["node", "-e", "process.exit(0);"]],
		[["vitest", "-t", "^a$|^b$"]],
		[["jest", "<rootDir>/src", "--config=<rootDir>/jest.config.js"]],
		[["uv", "run", "--with", "pytest>=8", "pytest"]],
		[["tool", "--url=http://localhost/?a=1&b=2"]],
		[["stryker", "run", "--mutate", "{files:,}"]],
		[[".venv\\Scripts\\python.exe", "-m", "pytest"]],
		[["make", "MODE=ci", "test"]],
	])("%j needs no shell", (words) => {
		expect(wordsProblem(words)).toBeNull();
	});
});
