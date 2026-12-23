// facts/js-rules.mjs: the ast-grep rules the JS/TS facts adapter (facts/js.mjs) runs, one
// set per grammar, written as JSON (which YAML holds). Each only finds a kind of node; what
// it means is decided in facts/js-tests.mjs. Every rule matches on the syntax tree, so a
// name in a string or a comment never counts.
//
//   call      a call whose callee starts with a test or describe name (`it`,
//             `test.describe.skip`, `it.each(…)` and the call on it), its callee as CALLEE
//             and its first argument, if any, as FIRST
//   loaded    a call on such a name of a module loaded in place
//             (`require("node:test").test(…)`, `(await import("vitest")).it(…)`)
//   hole      a `${…}` directly in a template literal that is such a call's argument
//   guarded   a `test.skip(…)` or `test.fixme(…)` under an `if`, `switch`, `catch`,
//             ternary or `&&` of its own function
//   helper    one of those inside a function that has a name (it runs when that is called)
//   error     code the grammar could not read
//   end       the marker comment facts/js.mjs appends, when it stands outside everything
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
const CALLEE = {
	field: "function",
	regex: String.raw`^(?:${NAMES})(?:[^\w$]|$)`,
};
const LOADED_NAME = String.raw`^(?:require\s*\([^()]*\)|\(\s*await\s+import\s*\([^()]*\)\s*\))\s*\.\s*(?:${NAMES})(?:\s*\.\s*\w+)*$`;
const FIRST_ARGUMENT = {
	field: "arguments",
	kind: "arguments",
	has: {
		nthChild: { position: 1, ofRule: { not: { kind: "comment" } } },
		pattern: "$FIRST",
	},
};
const ANNOTATION = {
	kind: "call_expression",
	has: {
		field: "function",
		regex: String.raw`^(?:it|test)\s*\.\s*(?:skip|fixme)$`,
	},
};
const anyKind = (kinds) => ({ any: kinds.map((kind) => ({ kind })) });
const FUNCTIONS = anyKind([
	"arrow_function",
	"function_expression",
	"function_declaration",
	"method_definition",
]);

const RULES = {
	call: {
		kind: "call_expression",
		all: [
			{ has: { ...CALLEE, pattern: "$CALLEE" } },
			// The second branch keeps a call with no argument (`test.skip()`).
			{ any: [{ has: FIRST_ARGUMENT }, { kind: "call_expression" }] },
		],
	},
	loaded: {
		kind: "call_expression",
		all: [
			{ has: { field: "function", regex: LOADED_NAME, pattern: "$CALLEE" } },
			{ has: FIRST_ARGUMENT },
		],
	},
	hole: {
		kind: "template_substitution",
		inside: {
			kind: "template_string",
			inside: {
				kind: "arguments",
				inside: { kind: "call_expression", has: CALLEE },
			},
		},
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
			stopBy: FUNCTIONS,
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
