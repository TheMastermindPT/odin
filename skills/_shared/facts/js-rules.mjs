// facts/js-rules.mjs: the ast-grep rules the JS/TS facts adapter (facts/js.mjs) runs, one
// set per grammar, written as JSON (which YAML holds). Each only finds a kind of node; what
// it means is decided in facts/js-calls.mjs and js-tests.mjs. Every rule matches on the
// syntax tree, so a name in a string or a comment never counts.
//
//   call      a call whose callee starts with a test or describe name (`it`,
//             `test.describe.skip`, `it.each(…)` and the call on it), its callee as CALLEE
//             and its first argument, if any, as FIRST
//   far       a call of such a name on anything else (`vitest.it(…)`, `runner().test(…)`)
//             that a function (or a plain name) follows: its second argument, or its
//             third after an options object. Without one it is a method like any other (`/x/.test(line)`)
//   maker     such a call that only makes the next one (`runner().it.each(…)`)
//   table     the arguments of an `.each` or `.for`
//   hole      a `${…}` directly in a template literal that is a call's argument
//   block     a call or far call inside a loop, an `if`, a function with a name, or a
//             callback of something that is no test or describe
//   other     a call of any other name, in no test and no hook, that may register a test:
//             a title or a function in its arguments, or a table before it
//   guarded   a `test.skip(…)` or `test.fixme(…)` under an `if`, `switch`, `catch`,
//             ternary or `&&` of its own function
//   helper    one of those inside a function that has a name (it runs when that is called)
//   comment   a comment
//   error     code the grammar could not read
//   end       the marker comment facts/js.mjs appends, when it stands outside everything
//
// AST_GREP_MIN_VERSION (ast-grep-tool.mjs) is the oldest ast-grep that reads them all.
//
// Importable (pure): GRAMMARS, END_MARK, rulesText.

import { DESCRIBE_HEADS, TEST_HEADS } from "../js-test-names.mjs";

/** Each ast-grep grammar and the file extensions it reads. */
export const GRAMMARS = {
	TypeScript: ["ts", "mts", "cts"],
	Tsx: ["tsx"],
	JavaScript: ["js", "mjs", "cjs", "jsx"],
};

/** How the marker comment at the end of an exported file starts. */
export const END_MARK = "// odin-facts-end";

const NAMES = [...TEST_HEADS, ...DESCRIBE_HEADS].join("|");
const NAME = String.raw`(?:${NAMES})(?:[^\w$]|$)`;
const anyKind = (kinds) => ({ any: kinds.map((kind) => ({ kind })) });
const NO_COMMENT = { not: { kind: "comment" } };
/** The argument at `position`, comments left out, when `rule` holds for it. */
const argument = (position, rule) => ({
	field: "arguments",
	kind: "arguments",
	has: { nthChild: { position, ofRule: NO_COMMENT }, ...rule },
});

const NEAR = { field: "function", regex: `^${NAME}` };
const FAR = { field: "function", regex: String.raw`\.\s*${NAME}` };
const MAKER = {
	field: "function",
	regex: String.raw`(?s)\.\s*(?:${NAMES})\b.*\.\s*(?:each|for|skipIf|runIf)$`,
};
// A plain name may hold a function.
const FUNCTION = anyKind([
	"arrow_function",
	"function_expression",
	"identifier",
]);
const BODY = {
	any: [
		{ has: argument(2, FUNCTION) },
		{
			all: [
				{ has: argument(2, { kind: "object" }) },
				{ has: argument(3, FUNCTION) },
			],
		},
	],
};
const FIRST = { has: argument(1, { pattern: "$FIRST" }) };
const farCall = (rules) => ({
	kind: "call_expression",
	all: [
		{ has: { ...FAR, pattern: "$CALLEE" } },
		{ not: { has: NEAR } },
		...rules,
	],
});
const ANNOTATION = {
	kind: "call_expression",
	has: {
		field: "function",
		regex: String.raw`^(?:it|test)\s*\.\s*(?:skip|fixme)$`,
	},
};

const WRITTEN_FUNCTION = anyKind(["arrow_function", "function_expression"]);
/** A callee that is a table's: `dbTest.each(…)`, `` dbTest.for`…` ``. */
const TABLE_CALL = String.raw`(?s)\.\s*(?:each|for)\s*[(<${"`"}]`;
/** Calls that register no test, whatever stands in them. */
const NO_TEST_CALL = {
	field: "function",
	regex: String.raw`^(?:(?:it|test)\s*\.\s*)?(?:before|after|around)(?:Each|All)$|^(?:vi|jest)\s*\.`,
};
/** A test, but no `test.describe`: what stands in its body registers none. */
const IN_TEST = {
	all: [
		{
			has: {
				field: "function",
				regex: `^(?:${[...TEST_HEADS].join("|")})(?:[^\\w$]|$)`,
			},
		},
		{
			not: {
				has: { field: "function", regex: String.raw`^test\s*\.\s*describe\b` },
			},
		},
	],
};

const RULES = {
	call: {
		kind: "call_expression",
		all: [
			{ has: { ...NEAR, pattern: "$CALLEE" } },
			// The second branch keeps a call with no argument (`test.skip()`).
			{ any: [FIRST, { kind: "call_expression" }] },
		],
	},
	far: farCall([FIRST, BODY]),
	maker: farCall([{ has: MAKER }]),
	table: {
		...anyKind(["arguments", "template_string"]),
		inside: {
			kind: "call_expression",
			has: { field: "function", regex: String.raw`\.\s*(?:each|for)$` },
		},
	},
	hole: {
		kind: "template_substitution",
		inside: {
			kind: "template_string",
			inside: {
				kind: "arguments",
				inside: { kind: "call_expression", any: [{ has: NEAR }, { has: FAR }] },
			},
		},
	},
	block: {
		kind: "call_expression",
		all: [
			{ any: [{ has: NEAR }, { all: [{ has: FAR }, BODY] }] },
			{
				inside: {
					stopBy: "end",
					any: [
						...[
							"for_statement",
							"for_in_statement",
							"while_statement",
							"do_statement",
							"if_statement",
							"switch_statement",
							"try_statement",
							"function_declaration",
							"method_definition",
							"variable_declarator",
						].map((kind) => ({ kind })),
						{
							kind: "call_expression",
							not: { any: [{ has: NEAR }, { has: FAR }] },
						},
					],
				},
			},
		],
	},
	other: {
		kind: "call_expression",
		all: [
			{
				has: argument(1, {
					pattern: "$FIRST",
					not: anyKind(["arrow_function", "function_expression"]),
				}),
			},
			{
				any: [
					{ has: argument(1, anyKind(["string", "template_string"])) },
					{ has: argument(2, WRITTEN_FUNCTION) },
					{ has: argument(3, WRITTEN_FUNCTION) },
					{ all: [BODY, { inside: { kind: "expression_statement" } }] },
					{ has: { field: "function", regex: TABLE_CALL } },
				],
			},
			{ not: { any: [{ has: NEAR }, { has: NO_TEST_CALL }] } },
			{
				not: {
					inside: {
						stopBy: "end",
						kind: "call_expression",
						any: [{ has: NO_TEST_CALL }, IN_TEST],
					},
				},
			},
		],
	},
	guarded: {
		...ANNOTATION,
		inside: {
			...anyKind([
				"if_statement",
				"switch_statement",
				"catch_clause",
				"ternary_expression",
				"binary_expression",
			]),
			stopBy: anyKind([
				"arrow_function",
				"function_expression",
				"function_declaration",
				"method_definition",
			]),
		},
	},
	helper: {
		...ANNOTATION,
		inside: {
			...anyKind([
				"function_declaration",
				"method_definition",
				"variable_declarator",
			]),
			stopBy: "end",
		},
	},
	comment: { kind: "comment" },
	error: { kind: "ERROR" },
	end: {
		kind: "comment",
		regex: `^${END_MARK}`,
		inside: { kind: "program" },
	},
};

/** The rule file of every grammar: one JSON document per rule, `ruleId` being its name
    above, a `-` and the grammar. */
export const rulesText = () =>
	Object.keys(GRAMMARS)
		.flatMap((language) =>
			Object.entries(RULES).map(([name, rule]) =>
				JSON.stringify({
					id: `${name}-${language}`,
					language,
					severity: "hint",
					rule,
				}),
			),
		)
		.join("\n---\n");
