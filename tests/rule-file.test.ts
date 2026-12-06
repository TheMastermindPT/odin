// rule-file.test.ts: src/rule-file.ts, the zero-dep reader of one `.odin/rules/<id>.yml`
// (Graduate-to-Rule S1, R3-J). A rule file is JSON-formatted YAML, read with JSON.parse
// and a closed-shape walker that fails closed: anything that is not JSON, a `regex` key
// anywhere (D3), a raw `ignores` or `files`, an id that is not the ratchet's, a missing
// `metadata.odin` header or an `allow` entry without a reason is an error naming the
// file. A language outside TypeScript, Tsx, JavaScript and Python is no error: the rule
// reads as unsupported, so the ratchet is uncertain. Seams: the pure functions.

import { describe, expect, it } from "vitest";
import {
	compiledRule,
	parseRuleFile,
	UNSUPPORTED_NOTE,
} from "../src/rule-file.ts";

const PATH = ".odin/rules/no-eval.yml";
const HEADER = {
	why: "eval runs text as code",
	source: "4f2a9c1",
	created: "2026-12-06",
};
const RULE = {
	id: "no-eval",
	language: "TypeScript",
	rule: { pattern: "eval($A)" },
	metadata: { odin: HEADER },
};
const textOf = (value: unknown) => JSON.stringify(value, null, 2);
const read = (value: unknown, id = "no-eval") =>
	parseRuleFile(textOf(value), { id, path: PATH });
const errorOf = (value: unknown, id = "no-eval"): string => {
	try {
		read(value, id);
	} catch (error) {
		return (error as Error).message;
	}
	throw new Error("expected the rule file to be rejected");
};
const REGEX = `${PATH}: regex rules are not allowed: use a pattern or kind`;

describe("parseRuleFile: a good rule", () => {
	it("reads the id, the language, the header and no allow entries", () => {
		const rule = read(RULE);
		expect(rule).toMatchObject({
			id: "no-eval",
			language: { name: "TypeScript", exts: ["ts", "mts", "cts"] },
			allow: [],
		});
	});

	it.each([
		["Tsx", ["tsx"]],
		["JavaScript", ["js", "mjs", "cjs", "jsx"]],
		["Python", ["py", "py3", "pyi", "bzl"]],
		["typescript", ["ts", "mts", "cts"]],
		["ts", ["ts", "mts", "cts"]],
	])("reads the language %s", (language, exts) => {
		expect(read({ ...RULE, language }).language?.exts).toEqual(exts);
	});

	it("accepts every rule key ast-grep composes with, nested", () => {
		const rule = {
			all: [
				{ kind: "call_expression" },
				{ has: { field: "function", pattern: "eval", stopBy: "end" } },
				{ not: { inside: { kind: "comment", stopBy: { kind: "program" } } } },
				{ any: [{ matches: "util" }, { precedes: { kind: "x" } }] },
				{
					follows: { kind: "y" },
					nthChild: { position: 1, ofRule: { kind: "z" } },
				},
				{ pattern: { context: "a($B)", selector: "call_expression" } },
			],
		};
		expect(() =>
			read({
				...RULE,
				rule,
				utils: { util: { kind: "identifier" } },
				constraints: { A: { kind: "string" } },
				message: "no eval",
				note: "use a parser",
				severity: "error",
			}),
		).not.toThrow();
	});

	it("reads metadata.odin.allow, each path a glob with a reason", () => {
		const allow = [
			{ path: "scripts/**", reason: "build scripts run trusted text" },
		];
		expect(
			read({ ...RULE, metadata: { odin: { ...HEADER, allow } } }).allow,
		).toEqual(allow);
	});
});

describe("parseRuleFile: case 1, regex anywhere is rejected (D3)", () => {
	it.each([
		["at the top of rule", { regex: "eval" }],
		["beside a pattern", { pattern: "eval($A)", regex: "^e" }],
		["inside all", { all: [{ kind: "call_expression" }, { regex: "e" }] }],
		["inside any", { any: [{ regex: "e" }] }],
		["inside not", { not: { regex: "e" } }],
		["inside has", { kind: "x", has: { regex: "e" } }],
		["inside inside", { kind: "x", inside: { regex: "e", stopBy: "end" } }],
		[
			"inside a stopBy rule",
			{ kind: "x", has: { kind: "y", stopBy: { regex: "e" } } },
		],
	])("%s", (_where, rule) => {
		expect(errorOf({ ...RULE, rule })).toContain(REGEX);
	});

	it("under constraints", () => {
		expect(errorOf({ ...RULE, constraints: { A: { regex: "^x" } } })).toContain(
			REGEX,
		);
	});

	it("under utils, and in metadata too", () => {
		expect(errorOf({ ...RULE, utils: { u: { regex: "x" } } })).toContain(REGEX);
		expect(
			errorOf({ ...RULE, metadata: { odin: HEADER, other: { regex: "x" } } }),
		).toContain(REGEX);
	});
});

describe("parseRuleFile: case 2, an unsupported language is no error", () => {
	it("reads Go as unsupported, with the contributions-welcome note", () => {
		expect(read({ ...RULE, language: "Go" }).language).toBeNull();
		expect(UNSUPPORTED_NOTE("Go")).toBe(
			"unsupported language Go: no mechanical rule possible (contributions welcome)",
		);
	});

	it("still rejects a broken unsupported rule: broken wins over unsupported", () => {
		expect(
			errorOf({ ...RULE, language: "Go", rule: { regex: "x" } }),
		).toContain(REGEX);
	});
});

describe("parseRuleFile: case 5 and R2, suppressions only through allow", () => {
	it.each([
		[
			{ path: "scripts/**" },
			"metadata.odin.allow[0].reason must be a non-empty text",
		],
		[
			{ path: "scripts/**", reason: "  " },
			"metadata.odin.allow[0].reason must be a non-empty text",
		],
		[
			{ path: "scripts/**", reason: "a\nb" },
			"metadata.odin.allow[0].reason must be a non-empty text",
		],
		[
			{ path: "../x", reason: "r" },
			"metadata.odin.allow[0].path must be a glob from the repository root (*, ** and ? only)",
		],
		[
			{ path: "x", reason: "r", until: "2027" },
			'metadata.odin.allow[0]: unknown key "until"',
		],
	])("allow %j is rejected", (entry, problem) => {
		expect(
			errorOf({ ...RULE, metadata: { odin: { ...HEADER, allow: [entry] } } }),
		).toBe(`${PATH}: ${problem}`);
	});

	it("a raw top-level ignores is rejected", () => {
		expect(errorOf({ ...RULE, ignores: ["scripts/**"] })).toBe(
			`${PATH}: ignores is not allowed: suppress through metadata.odin.allow [{path, reason}]`,
		);
	});

	it("a raw top-level files is rejected: the ratchet's paths scope the rule", () => {
		expect(errorOf({ ...RULE, files: ["src/**"] })).toBe(
			`${PATH}: files is not allowed: scope the rule with the ratchet's paths`,
		);
	});
});

describe("parseRuleFile: R3-J, JSON only and a closed shape", () => {
	it.each([
		["plain YAML", "id: no-eval\nlanguage: TypeScript\n"],
		["YAML with an anchor", "base: &b\n  kind: x\nrule: *b\n"],
		["a JSON text cut short", '{"id": "no-eval"'],
		["an empty file", ""],
	])("%s is rejected", (_what, text) => {
		expect(() => parseRuleFile(text, { id: "no-eval", path: PATH })).toThrow(
			`${PATH}: rule files must be JSON-formatted YAML`,
		);
	});

	it("F15: a leading UTF-8 byte order mark is stripped before JSON.parse", () => {
		const rule = parseRuleFile(`\uFEFF${textOf(RULE)}`, {
			id: "no-eval",
			path: PATH,
		});
		expect(rule.languageName).toBe("TypeScript");
		expect(rule.body).toEqual(RULE);
		expect(JSON.parse(compiledRule(rule))).toEqual(RULE);
	});

	it("a JSON value that is not an object is rejected", () => {
		expect(errorOf([RULE])).toBe(`${PATH}: must be a JSON object`);
	});

	it("an id that is not the ratchet's is rejected", () => {
		expect(errorOf(RULE, "other")).toBe(
			`${PATH}: id "no-eval" does not match the ratchet id "other"`,
		);
		expect(errorOf({ ...RULE, id: 3 })).toBe(
			`${PATH}: id 3 does not match the ratchet id "no-eval"`,
		);
	});

	it.each([
		[{ ...RULE, fix: "x" }, 'unknown key "fix"'],
		[{ ...RULE, language: 3 }, "language must be a non-empty text"],
		[{ ...RULE, language: "" }, "language must be a non-empty text"],
		[{ ...RULE, language: "  " }, "language must be a non-empty text"],
		[
			{ ...RULE, language: "Type\u0000Script" },
			"language must be a non-empty text",
		],
		[
			{ ...RULE, language: "TypeScript\n" },
			"language must be a non-empty text",
		],
		[{ ...RULE, rule: "eval" }, "rule must be an object"],
		[{ ...RULE, rule: { patern: "x" } }, 'rule: unknown rule key "patern"'],
		[
			{ ...RULE, rule: { all: [{ kind: "x", hass: {} }] } },
			'rule.all[0]: unknown rule key "hass"',
		],
		[
			{ ...RULE, rule: { all: { kind: "x" } } },
			"rule.all must be a list of rules",
		],
		[{ ...RULE, rule: { not: [] } }, "rule.not must be an object"],
		[
			{ ...RULE, severity: "off" },
			"severity must be one of hint, info, warning, error",
		],
		[{ ...RULE, message: 3 }, "message must be a text"],
		[{ ...RULE, constraints: [] }, "constraints must be an object"],
	])("%j is rejected", (value, problem) => {
		expect(errorOf(value)).toBe(`${PATH}: ${problem}`);
	});

	it.each([
		[
			{ ...RULE, metadata: undefined },
			"metadata.odin must hold why, source and created",
		],
		[
			{ ...RULE, metadata: { odin: { ...HEADER, why: "" } } },
			"metadata.odin.why must be one non-empty line",
		],
		[
			{ ...RULE, metadata: { odin: { ...HEADER, why: "a\nb" } } },
			"metadata.odin.why must be one non-empty line",
		],
		[
			{ ...RULE, metadata: { odin: { ...HEADER, source: "" } } },
			"metadata.odin.source must be a commit SHA or a finding fingerprint (fp), in hex",
		],
		[
			{ ...RULE, metadata: { odin: { ...HEADER, source: "HEAD~1" } } },
			"metadata.odin.source must be a commit SHA or a finding fingerprint (fp), in hex",
		],
		[
			{ ...RULE, metadata: { odin: { ...HEADER, created: "2026-02-30" } } },
			"metadata.odin.created must be a date (YYYY-MM-DD)",
		],
		[
			{ ...RULE, metadata: { odin: { why: "w", source: "4f2a9c1" } } },
			"metadata.odin.created must be a date (YYYY-MM-DD)",
		],
		[
			{ ...RULE, metadata: { odin: { ...HEADER, owner: "me" } } },
			'metadata.odin: unknown key "owner"',
		],
	])("a bad header %j is rejected", (value, problem) => {
		expect(errorOf(value)).toBe(`${PATH}: ${problem}`);
	});

	it("a finding fingerprint is a source, with or without fp:", () => {
		for (const source of ["0123456789abcdef", "fp:0123456789abcdef"])
			expect(() =>
				read({ ...RULE, metadata: { odin: { ...HEADER, source } } }),
			).not.toThrow();
	});
});

describe("compiledRule: the copy ast-grep runs", () => {
	it("scopes the rule to exactly the flat names it is given, files and ignores", () => {
		const rule = read(RULE);
		const copy = JSON.parse(
			compiledRule(rule, { files: ["f0.ts", "f1.ts"], ignores: ["f1.ts"] }),
		);
		expect(copy).toMatchObject({
			...RULE,
			files: ["f0.ts", "f1.ts"],
			ignores: ["f1.ts"],
		});
	});

	it("a rule with no file gets a file list that matches nothing, never every file", () => {
		const copy = JSON.parse(
			compiledRule(read(RULE), { files: [], ignores: [] }),
		);
		expect(copy.files).toHaveLength(1);
		expect(copy.files[0]).not.toMatch(/\.(ts|mts|cts)$/);
	});

	it("unscoped for a selftest: no files and no ignores", () => {
		const copy = JSON.parse(compiledRule(read(RULE)));
		expect(copy).not.toHaveProperty("files");
		expect(copy).not.toHaveProperty("ignores");
	});
});
