// facts/js-imports.mjs: what a JS/TS source imports, read by the ast-grep that reads its
// tests (facts/js.mjs), so a name in a comment or in a string is never an import.
//
// The rules find a kind of node each, as facts/js-rules.mjs's do:
//
//   import    an import statement, the module it names as FIRST (none for the TypeScript
//             form `import x = require("…")`)
//   export    an export statement that names a module
//   load      a call of `import`, `require`, `require.resolve`, `require.context` or
//             `import.meta.glob`, its callee as CALLEE, its first argument as FIRST
//   type      such a call in a TypeScript type, which loads nothing
//
// Importable: IMPORTS (the reader facts/js.mjs runJsFacts takes).

import {
	argument,
	COMMENT_RULE,
	END_RULE,
	rulesOf,
	TYPED_GRAMMARS,
} from "./js-rules.mjs";

const SOURCE = { field: "source", pattern: "$FIRST" };
const LOADER = String.raw`^(?:import|require|require\.resolve|require\.context|import\.meta\.glob\w*)$`;
const TYPE_KINDS = [
	"type_alias_declaration",
	"interface_declaration",
	"type_annotation",
	"type_arguments",
	"type_query",
];

const RULES = {
	import: {
		kind: "import_statement",
		any: [{ has: SOURCE }, { kind: "import_statement" }],
	},
	export: { kind: "export_statement", has: SOURCE },
	load: {
		kind: "call_expression",
		all: [
			{ has: { field: "function", regex: LOADER, pattern: "$CALLEE" } },
			{
				any: [
					{ has: argument(1, { pattern: "$FIRST" }) },
					{ kind: "call_expression" },
				],
			},
		],
	},
	comment: COMMENT_RULE,
	end: END_RULE,
};
const TYPE_RULE = {
	kind: "call_expression",
	inside: { stopBy: "end", any: TYPE_KINDS.map((kind) => ({ kind })) },
};

const rulesText = () =>
	[...rulesOf(RULES), ...rulesOf({ type: TYPE_RULE }, TYPED_GRAMMARS)].join(
		"\n---\n",
	);

/** The text a string literal `raw` holds, or null for one put together or with an escape. */
const literalOf = (raw) => {
	const found = /^(["'`])([^\\]*)\1$/s.exec(raw.trim());
	const isPlain = found !== null && !(found[1] === "`" && raw.includes("${"));
	return isPlain && !found[2].includes(found[1]) ? found[2] : null;
};

const TYPE_ONLY = /^(?:import|export)\s+type\b(?!\s*(?:,|=|from\b))/;

/** True when every name a statement imports is marked `type`: some compilers keep the
    import then, others drop it. */
const isAllTypes = (code) => {
	const names = /^(?:import|export)\s*\{([^}]*)\}\s*from\b/.exec(code)?.[1];
	const list = (names ?? "").split(",").filter((name) => name.trim());
	return list.length > 0 && list.every((name) => /^\s*type\s/.test(name));
};

const REQUIRE_CLAUSE = /=\s*require\s*\(\s*(.*?)\s*\)/s;

/** An import or export statement as `{ lines, spec, isType, isMaybe }`. */
const statementOf = ({ start, end, lines, first }, codeOf) => {
	const code = codeOf(start, end);
	const source =
		first === null
			? (REQUIRE_CLAUSE.exec(code)?.[1] ?? "")
			: codeOf(first.start, first.end);
	return {
		lines,
		spec: literalOf(source),
		isType: TYPE_ONLY.test(code),
		isMaybe: isAllTypes(code),
	};
};

/** A loader call as `{ lines, spec, isType, pattern? }`: `spec` null for a module that is
    worked out, `pattern` then its first argument as written, and `isFolder` for one that
    names a folder to load from. */
const loadOf = ({ start, lines, callee, first }, codeOf, types) => {
	const name = codeOf(callee.start, callee.end);
	const pattern = first === null ? "" : codeOf(first.start, first.end);
	const isFolder = name === "require.context";
	const isPlain = !isFolder && !name.startsWith("import.meta");
	const spec = isPlain ? literalOf(pattern) : null;
	return {
		lines,
		spec,
		isType: types.has(start),
		isMaybe: false,
		...(spec === null ? { pattern, isFolder } : {}),
	};
};

/** The imports of the file holding `text`, from ast-grep's `hits` in it: `{ status: "ok",
    imports, code }`, `code` the text without its comments; `{ status: "unsure", why }` when
    ast-grep did not reach its end. */
const importsOf = (text, hits) => {
	const bytes = Buffer.from(text);
	const of = (rule) => hits.filter((hit) => hit.rule === rule);
	if (!of("end").some(({ start }) => start >= bytes.length))
		return { status: "unsure", why: "ast-grep did not reach the end" };
	const code = Buffer.from(bytes);
	for (const { start, end } of of("comment"))
		for (let at = start; at < Math.min(end, code.length); at++)
			if (code[at] !== 10) code[at] = 32;
	const codeOf = (start, end) => code.toString("utf-8", start, end);
	const types = new Set(of("type").map(({ start }) => start));
	return {
		status: "ok",
		code: codeOf(0, code.length),
		imports: [
			...[...of("import"), ...of("export")].map((hit) =>
				statementOf(hit, codeOf),
			),
			...of("load").map((hit) => loadOf(hit, codeOf, types)),
		],
	};
};

/** What facts/js.mjs runs and reads for imports: its rules, a line every scan must read
    right, and the reader of one file's hits. */
export const IMPORTS = {
	rulesText,
	probe: 'import /* c */ "a";\n',
	isRight: ({ rule, first }) => rule === "import" && first?.start === 15,
	read: importsOf,
};
