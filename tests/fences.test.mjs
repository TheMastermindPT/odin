// tests/fences.test.mjs — contract tests for the shared fence parser in
// skills/_shared/fences.mjs (slice S6-fence-rule, D26, B93, of
// .odin/artifacts/designs/2026-10-04_19-05-47_risk-lanes-short-cycles.md).

import { describe, expect, it } from "vitest";

import { parseFences } from "../skills/_shared/fences.mjs";

const T = "```";
const F = "````";
const TL = "~~~";

/** A parsed fence from `start` to `end` holding `lines`; backticks, no info by default. */
const fence = (start, end, lines, over = {}) => ({
	start,
	end,
	marker: "`",
	ticks: 3,
	info: "",
	lang: "",
	lines,
	...over,
});

/** An unterminated fence opened at `start`. */
const open = (start, lines, over = {}) => {
	const { end: _end, ...rest } = fence(start, 0, lines, over);
	return rest;
};

const none = { fences: [], unterminated: null };

describe("S6 fence parser (B93)", () => {
	it("parses a fence by line, backtick count and info string, with LF or CRLF", () => {
		const text = `a\n${T}js title=x\nl1\nl2\n${T}\nb`;
		const expected = {
			fences: [fence(2, 5, ["l1", "l2"], { info: "js title=x", lang: "js" })],
			unterminated: null,
		};
		expect(parseFences(text)).toEqual(expected);
		expect(parseFences(text.replaceAll("\n", "\r\n"))).toEqual(expected);
	});

	it("a longer outer fence holds a shorter one as content", () => {
		expect(parseFences(`${F}md\n${T}js\nx\n${T}\n${F}`)).toEqual({
			fences: [
				fence(1, 5, [`${T}js`, "x", T], { ticks: 4, info: "md", lang: "md" }),
			],
			unterminated: null,
		});
	});

	// Each case: the text, then the fences it parses to.
	it.each([
		["a longer closer closes", `${T}\nx\n${T}\`\``, [fence(1, 3, ["x"])]],
		[
			"a closer with trailing text is content",
			`${T}\nx\n${T} y\n${T}`,
			[fence(1, 4, ["x", `${T} y`])],
		],
		[
			"3 spaces of indentation open and close",
			`   ${T}\nx\n   ${T}`,
			[fence(1, 3, ["x"])],
		],
		["an empty fence", `${T}\n${T}`, [fence(1, 2, [])]],
		[
			"the language is lower-cased",
			`${T}JS\nx\n${T}`,
			[fence(1, 3, ["x"], { info: "JS", lang: "js" })],
		],
		// Pins added after S6 mutation (developer choice): a closer starts the line, may end
		// in spaces or tabs, carries nothing else; the info string is trimmed.
		[
			"a closer must start the line",
			`${T}\ntext ${T}\n${T}`,
			[fence(1, 3, [`text ${T}`])],
		],
		[
			"a closer may end in spaces or tabs",
			`${T}\nx\n${T} \t`,
			[fence(1, 3, ["x"])],
		],
		[
			"a closer carries nothing else",
			`${T}\n${T}y\n${T}`,
			[fence(1, 3, [`${T}y`])],
		],
		[
			"the info string is trimmed",
			`${T} js \nx\n${T}`,
			[fence(1, 3, ["x"], { info: "js", lang: "js" })],
		],
	])("%s", (_name, text, fences) => {
		expect(parseFences(text).fences).toEqual(fences);
	});

	it("4 spaces of indentation open no fence", () => {
		expect(parseFences(`    ${T}\nx\n${T}`)).toEqual({
			fences: [],
			unterminated: open(3, []),
		});
	});

	it("a backtick in the info string, or only two backticks, is no fence", () => {
		expect(parseFences(`${T}a\`b\nx`)).toEqual(none);
		expect(parseFences("``\nx\n``")).toEqual(none);
	});

	it("reports an unterminated fence", () => {
		expect(parseFences(`x\n${T}py\na\nb`)).toEqual({
			fences: [],
			unterminated: open(2, ["a", "b"], { info: "py", lang: "py" }),
		});
	});
});

const tilde = (start, end, lines, over = {}) =>
	fence(start, end, lines, { marker: "~", ...over });

describe("tilde fences (contract C1)", () => {
	it("a backtick fence reports its marker", () => {
		expect(parseFences(`${T}js\nx\n${T}`).fences[0].marker).toBe("`");
	});

	it("opens and closes a tilde fence", () => {
		expect(parseFences(`a\n${TL}ts\nl1\n${TL}\nb`)).toEqual({
			fences: [tilde(2, 4, ["l1"], { info: "ts", lang: "ts" })],
			unterminated: null,
		});
	});

	// Each case: the text, then the fences it parses to.
	it.each([
		["a longer tilde closer closes", `${TL}\nx\n~~~~~`, [tilde(1, 3, ["x"])]],
		[
			"a shorter tilde closer is content",
			`~~~~\nx\n${TL}\n~~~~`,
			[tilde(1, 4, ["x", TL], { ticks: 4 })],
		],
		[
			"a backtick line inside a tilde fence is content",
			`${TL}\n${T}\nx\n${TL}`,
			[tilde(1, 4, [T, "x"])],
		],
		[
			"a tilde line inside a backtick fence is content",
			`${T}\n${TL}\nx\n${T}`,
			[fence(1, 4, [TL, "x"])],
		],
		[
			"a tilde info string may hold a backtick",
			`${TL}a\`b\nx\n${TL}`,
			[tilde(1, 3, ["x"], { info: "a`b", lang: "a`b" })],
		],
		[
			"a tilde closer carries only trailing whitespace",
			`${TL}\n${TL} y\n${TL} \t`,
			[tilde(1, 3, [`${TL} y`])],
		],
		[
			"3 spaces of indentation open a tilde fence",
			`   ${TL}\nx\n   ${TL}`,
			[tilde(1, 3, ["x"])],
		],
	])("%s", (_name, text, fences) => {
		expect(parseFences(text).fences).toEqual(fences);
	});

	it("a mixed run, or a 4-space-indented tilde line, is no fence", () => {
		expect(parseFences("~`~\nx")).toEqual(none);
		expect(parseFences(`    ${TL}\nx\n    ${TL}`)).toEqual(none);
	});

	it("reports an unterminated tilde fence with its marker", () => {
		expect(parseFences(`x\n${TL}py\na`)).toEqual({
			fences: [],
			unterminated: open(2, ["a"], { marker: "~", info: "py", lang: "py" }),
		});
	});
});
