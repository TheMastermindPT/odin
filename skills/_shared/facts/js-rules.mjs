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
//   loop      a `for … of` (or `in`) in none of those, what it runs over as CALLEE
//   hidden    a call or far call inside a function that is no direct argument of a test or
//             describe: what calls it, and under which describe, is not told here
//   other     a call in no test and no hook that may register a test, whatever its name
//             (js-tests.mjs leaves out the ones it reads and the built-in ones):
//             its first argument is a string, or it has a second one, its value is not used
//             and it stands in no helper function (IN_HELPER: the gap that leaves)
//   guarded   a `test.skip(…)` or `test.fixme(…)` under an `if`, `switch`, `catch`,
//             ternary or `&&` of its own function
//   helper    one of those inside a function that has a name (it runs when that is called)
//   giver     a variable, function, class or enum in no function but the body of a describe,
//             its name as CALLEE
//   change    a statement there that changes a variable in place, what it changes as CALLEE
//   list      an array or object that is all of a table, a variable or a spread
//   spread    a spread directly in a list, the list as CALLEE
//   whole     a name that is all of a table, a variable or a spread
//   name      a name outside the bodies of tests, and what reads a value without one
//             (`import("./rows")`): this and the five above are for the rows of tables
//             (facts/js-rows.mjs)
//   comment   a comment
//   error     code the grammar could not read
//   end       the marker comment facts/js.mjs appends, when it stands outside everything
//
// AST_GREP_MIN_VERSION (ast-grep-tool.mjs) is the oldest ast-grep that reads them all.
//
// Importable (pure): GRAMMARS, END_MARK, rulesText.

import { DESCRIBE_HEADS, TEST_HEADS } from "../js-test-names.mjs";
import { CHANGERS } from "./js-rows.mjs";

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

/** A call or far call. */
const A_TEST_CALL = { any: [{ has: NEAR }, { all: [{ has: FAR }, BODY] }] };
const CALLEE = { has: { field: "function", pattern: "$CALLEE" } };
/** The arguments of a describe, or of a call that runs a function once per item. */
const RUNS_NOW = {
	kind: "arguments",
	inside: {
		kind: "call_expression",
		any: [
			{ has: NEAR },
			{ has: FAR },
			{
				has: {
					field: "function",
					regex: String.raw`\.\s*(?:forEach|map|flatMap)$`,
				},
			},
		],
	},
};
const STATEMENT = { kind: "expression_statement" };
/** A call whose value nothing uses, as a test is registered: a statement of its own, or the
    whole body of an arrow function that runs there and then (RUNS_NOW). */
const UNUSED = {
	any: [
		{ inside: STATEMENT },
		{ inside: { kind: "await_expression", inside: STATEMENT } },
		{ inside: { kind: "arrow_function", inside: RUNS_NOW } },
	],
};
/** A call in a function with a name of its own, or kept in a variable. A helper that
    registers tests there and is called by its name is not seen: files are full of helpers
    that call something else, and each would leave every table of the file in doubt. */
const IN_HELPER = {
	inside: {
		stopBy: "end",
		...anyKind([
			"function_declaration",
			"method_definition",
			"variable_declarator",
		]),
	},
};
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

/** `rule`, told without the nodes around the match: ast-grep prints the whole text of each
    one an `inside` found, the file for every name in it. */
const quiet = (rule) => ({ not: { not: rule } });
const ON_TABLE = {
	has: { field: "function", regex: String.raw`\.\s*(?:each|for)$` },
};
/** The body of a test, which runs after every table is read; never a function in one. */
const TEST_BODY = {
	...anyKind(["arrow_function", "function_expression"]),
	inside: {
		kind: "arguments",
		inside: { kind: "call_expression", all: [IN_TEST, { not: ON_TABLE }] },
	},
};

const words = (text) => anyKind(text.split(" "));
/** In anything that may run its code more than once, or not at all. */
const IN_BLOCK = {
	inside: {
		stopBy: "end",
		any: [
			words(
				"for_statement for_in_statement while_statement do_statement if_statement switch_statement try_statement function_declaration method_definition variable_declarator",
			),
			{
				kind: "call_expression",
				not: { any: [{ has: NEAR }, { has: FAR }] },
			},
		],
	},
};
/** In no function but the body of a describe. */
const AT_LOAD = {
	not: {
		inside: {
			stopBy: "end",
			...words(
				"arrow_function function_expression function_declaration method_definition",
			),
			not: {
				inside: {
					kind: "arguments",
					inside: { kind: "call_expression", has: NEAR, not: IN_TEST },
				},
			},
		},
	},
};
const giver = (kinds) => ({
	...words(kinds),
	has: { field: "name", pattern: "$CALLEE" },
	...AT_LOAD,
});
/** Inside a table, a variable, a spread or what a loop runs over as all of its value: parentheses and a type
    (`as const`) may stand between. */
const AS_ALL = {
	stopBy: words(
		"arguments array arrow_function assignment_pattern await_expression binary_expression call_expression class_body for_in_statement member_expression object sequence_expression spread_element statement_block subscript_expression template_substitution ternary_expression unary_expression variable_declarator",
	),
	any: [
		{ kind: "arguments", inside: { kind: "call_expression", ...ON_TABLE } },
		{ kind: "variable_declarator" },
		{ kind: "spread_element" },
		{ kind: "for_in_statement" },
	],
};
const A_LIST = { ...words("array object"), ...quiet({ inside: AS_ALL }) };

const RULES = {
	giver: giver(
		"variable_declarator function_declaration generator_function_declaration class_declaration",
	),
	"giver-typed": giver("abstract_class_declaration enum_declaration"),
	change: {
		kind: "expression_statement",
		has: {
			any: [
				{
					...words("assignment_expression augmented_assignment_expression"),
					has: { field: "left", pattern: "$CALLEE" },
				},
				{
					kind: "call_expression",
					has: {
						field: "function",
						regex: String.raw`\.\s*(?:${CHANGERS})$`,
						has: { field: "object", pattern: "$CALLEE" },
					},
				},
				{
					kind: "call_expression",
					all: [
						{ has: { field: "function", regex: "^Object\\.(assign|define)" } },
						{ has: { field: "arguments", pattern: "$CALLEE" } },
					],
				},
				{
					kind: "update_expression",
					has: { field: "argument", pattern: "$CALLEE" },
				},
				{
					kind: "unary_expression",
					regex: String.raw`^delete\b`,
					has: { field: "argument", pattern: "$CALLEE" },
				},
			],
		},
		...AT_LOAD,
	},
	list: A_LIST,
	spread: {
		kind: "spread_element",
		inside: { ...A_LIST, pattern: "$CALLEE" },
	},
	whole: { kind: "identifier", ...quiet({ inside: AS_ALL }) },
	name: {
		...anyKind([
			"identifier",
			"shorthand_property_identifier",
			"this",
			"import",
			"meta_property",
		]),
		not: { inside: { ...TEST_BODY, stopBy: "end" } },
	},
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
		inside: { kind: "call_expression", ...ON_TABLE },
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
		all: [A_TEST_CALL, IN_BLOCK],
	},
	loop: {
		kind: "for_in_statement",
		has: { field: "right", pattern: "$CALLEE" },
		all: [AT_LOAD, { not: IN_BLOCK }],
	},
	hidden: {
		kind: "call_expression",
		all: [
			A_TEST_CALL,
			{
				inside: {
					stopBy: "end",
					any: [
						...["function_declaration", "method_definition"].map((kind) => ({
							kind,
						})),
						{
							...anyKind(["arrow_function", "function_expression"]),
							not: {
								inside: {
									kind: "arguments",
									inside: {
										kind: "call_expression",
										any: [{ has: NEAR }, { has: FAR }],
									},
								},
							},
						},
					],
				},
			},
		],
	},
	other: {
		kind: "call_expression",
		all: [
			CALLEE,
			FIRST,
			{
				any: [
					{ has: argument(1, { kind: "string" }) },
					{ all: [{ has: argument(2, {}) }, { not: IN_HELPER }, UNUSED] },
				],
			},
			{ not: { has: NO_TEST_CALL } },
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

/** The rules of `language`: the JavaScript grammar does not know the kinds of the typed
    ones, whose hits are read by the name before the `-`. */
const rulesOf = (language) =>
	Object.entries(RULES).filter(
		([name]) => language !== "JavaScript" || !name.endsWith("-typed"),
	);

/** The rule file of every grammar: one JSON document per rule, `ruleId` being its name
    above, a `-` and the grammar. */
export const rulesText = () =>
	Object.keys(GRAMMARS)
		.flatMap((language) =>
			rulesOf(language).map(([name, rule]) =>
				JSON.stringify({
					id: `${name}-${language}`,
					language,
					severity: "hint",
					rule,
				}),
			),
		)
		.join("\n---\n");
