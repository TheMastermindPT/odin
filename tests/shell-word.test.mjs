// tests/shell-word.test.mjs — skills/_shared/shell-word.mjs, the one quoting rule for the
// call lines odin prints for a POSIX shell (the Bash tool's shell, Git Bash on Windows
// included): a word the shell reads as written stays bare, any other is single-quoted
// with an embedded `'` written as `'\''`. Each case is also read back by a real `sh`.

import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
	shellLine,
	shellWord,
	shellWords,
} from "../skills/_shared/shell-word.mjs";

/** The words `sh` reads from `line`, one per NUL-terminated printf field. */
const readBySh = (line) => {
	const res = spawnSync("sh", ["-c", `printf '%s\\0' ${line}`], {
		encoding: "utf-8",
	});
	expect(res.status, res.stderr).toBe(0);
	return res.stdout.split("\0").slice(0, -1);
};

describe("shellWord", () => {
	it.each([
		"--commit",
		"tests/a.test.mjs::b1_asks",
		"--outputFile={report}",
		"../.venv/bin/python",
		"user@host:1,2%+",
	])("leaves %s bare: the shell reads it as written", (word) => {
		expect(shellWord(word)).toBe(word);
		expect(readBySh(shellWord(word))).toEqual([word]);
	});

	it.each([
		[
			"a word with spaces",
			"tests/a.test.mjs::B1: rejects empty item",
			"'tests/a.test.mjs::B1: rejects empty item'",
		],
		["an embedded single quote", "B1: it's empty", "'B1: it'\\''s empty'"],
		["an empty string", "", "''"],
		["a dollar sign", "$HOME", "'$HOME'"],
		["a backtick", "`id`", "'`id`'"],
		["a double quote", 'say "hi"', `'say "hi"'`],
		["a glob and a tilde", "~/*.mjs", "'~/*.mjs'"],
	])("single-quotes %s", (_, word, quoted) => {
		expect(shellWord(word)).toBe(quoted);
		expect(readBySh(shellWord(word))).toEqual([word]);
	});
});

describe("shellLine", () => {
	it("joins the words with spaces, each quoted only when it needs it", () => {
		const words = ["--test", 't.test.mjs::B1: it\'s `x` $y "z"', "", "--"];
		const line = shellLine(words);
		expect(line).toBe(`--test 't.test.mjs::B1: it'\\''s \`x\` $y "z"' '' --`);
		expect(readBySh(line)).toEqual(words);
	});

	it("is empty for no words", () => {
		expect(shellLine([])).toBe("");
	});
});

describe("shellWords", () => {
	it("reads back every line shellLine writes, as sh does", () => {
		const words = ["--test", 't.test.mjs::B1: it\'s `x` $y "z"', "", "--"];
		const line = shellLine(words);
		expect(shellWords(line)).toEqual(words);
		expect(shellWords(line)).toEqual(readBySh(line));
		expect(shellWords("  a   b ")).toEqual(["a", "b"]);
		expect(shellWords("")).toEqual([]);
	});

	it("throws on a quote left open, never a guessed split", () => {
		expect(() => shellWords("--test 'a b")).toThrow(/unterminated/);
		expect(() => shellWords('pytest -k "a b')).toThrow(/unterminated/);
	});

	it.each([
		['pytest -k "a b"', ["pytest", "-k", "a b"]],
		['a"b c"d', ["ab cd"]],
		['"it\'s"', ["it's"]],
		['"a \\"q\\" \\\\ \\x"', ['a "q" \\ \\x']],
		['""', [""]],
	])("reads a double-quoted run as sh does: %s", (line, words) => {
		expect(shellWords(line)).toEqual(words);
		expect(readBySh(line)).toEqual(words);
	});

	it.each(['"$HOME"', '"`id`"'])(
		"refuses %s: sh would expand inside double quotes, so no literal reading is right",
		(line) => {
			expect(() => shellWords(line)).toThrow(/single quotes/);
		},
	);
});
