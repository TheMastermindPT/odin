// facts/js-rows.mjs: the text of what the tables of a JS/TS test hold, when the file itself
// shows how many rows they have. The same text at two commits is the same table
// (changed-tests.mjs).
//
// The file shows that for an array written out, in place or as one plain variable; a spread
// in one is told the same way. Such a variable is given once, in no function but the body
// of a describe, used only in tables, in the variables followed, in spreads into another
// such variable and in the bodies of tests, and never changed in place. Anything else that makes rows (an import, a parameter, a
// call, a variable handed to other code) is not told, unless all it names, and all that
// those name in turn, are such variables.
//
// What one row uses is not asked that much: the functions, classes and variables of the
// file are compared by their text, with those they use in turn. An import, and a change
// made inside a function, are not seen, as for a test without a table.
//
// Importable (pure): CHANGERS, rowsReader.

import { holds } from "./js-calls.mjs";

export const CHANGERS =
	"push|pop|shift|unshift|splice|sort|reverse|fill|copyWithin|set|add|delete|clear";

/** True when `code` changes what `name` holds: `X[0].n = 1`, `X.push(…)`, `delete X.n`. */
const isWritten = (code, name) => {
	const own = String.raw`(?<![\w$.]|\b(?:const|let|var)\s+)${name.replaceAll("$", String.raw`\$`)}(?![\w$])`;
	const path = String.raw`(?:\s*(?:[?!]?\.\s*[\w$]+|!|(?:\?\.)?\[[^\]]*\]))*?`;
	const after = String.raw`\s*(?:=(?![=>])|[-+*/%&|^?<>]+=(?!=)|\+\+|--)`;
	return new RegExp(
		String.raw`(?:\bdelete\s+|\+\+|--)${own}|${own}${path}(?:${after}|\s*\.\s*(?:${CHANGERS})\s*\()`,
	).test(code);
};

/** What stands between a variable's name and the list that is its value: maybe a type, whose
    parameters have names that are no rows. */
const IS_VALUE = /^[^=]*(?:=>[^=]*)*=[\s(]*$/;

/** What of `node` holds rows: the one of `lists` that is all of a variable, else `node`. */
const heldIn = (node, lists, textOf) =>
	lists.find(
		({ start }) => node.callee && IS_VALUE.test(textOf(node.callee.end, start)),
	) ?? node;

/** True when the name `n` stands in `list`, and in none of the `spreads` directly in it. */
const isPart = (n, list, spreads) =>
	holds(list, n) &&
	!spreads.some((s) => s.callee.start === list.start && holds(s, n));

/** A reader of the tables of one file: `of(rule)` is its hits (facts/js-rules.mjs),
    `loops` the ones that only make a test, whose `list` counts as a table (js-tests.mjs),
    `textOf` its text, `code` that without comments. For a list of tables it gives the text
    of all they name in the file, or null when that does not show how many rows they have.
    The `role` of a name is what it stands for: "all" the rows, something that "makes" them,
    or a "part" of one. */
export const rowsReader = ({ of, loops, textOf, code }) => {
	const textAt = ({ start, end }) => textOf(start, end);
	const [names, tables, spreads] = ["name", "table", "spread"].map(of);
	const wholes = new Set(of("whole").map(({ start }) => start));
	const lists = [
		...of("list"),
		...tables.filter((table) => textAt(table).startsWith("`")),
	];
	const variables = of("giver").filter((g) => g.start === g.callee.start);
	const givers = [...of("giver"), ...of("change")].map((giver) => ({
		giver,
		given: textAt(giver.callee).match(/[\w$]+/g) ?? [],
	}));
	const giversOf = (name) =>
		givers.filter((g) => g.given.includes(name)).map((g) => g.giver);
	const read = new Map();
	/** The names in `node`, which holds all rows, each with its role; read once. */
	const namesIn = (node) => {
		const own = lists.filter((list) => list === node || holds(node, list));
		const held = heldIn(node, own, textOf);
		const roleOf = (n) => {
			if (own.some((list) => isPart(n, list, spreads))) return "part";
			return wholes.has(n.start) ? "all" : "makes";
		};
		if (!read.has(node))
			read.set(
				node,
				names
					.filter((n) => holds(held, n))
					.filter((n) => n.start !== node.callee?.start)
					.map((n) => ({ name: textAt(n), role: roleOf(n) })),
			);
		return read.get(node);
	};
	/** True for a name given once, by a variable that is never changed in place. */
	const isPlain = (name) => {
		const [own, other] = giversOf(name);
		const isOne = variables.includes(own) && other === undefined;
		return isOne && textAt(own.callee) === name && !isWritten(code, name);
	};

	/** The spreads of one name into a variable that never changes, which only read it. */
	const copies = spreads
		.filter((s) => wholes.has(s.start + "...".length))
		.filter((s) =>
			variables
				.filter((v) => holds(v, s))
				.some(({ callee }) => isPlain(textAt(callee))),
		);

	return (open) => {
		const seen = new Set();
		const found = new Set();
		const counted = new Set();
		const queue = open.flatMap(namesIn);
		for (const { name, role } of queue) {
			if (seen.has(`${role} ${name}`)) continue;
			seen.add(`${role} ${name}`);
			if (role !== "part") counted.add(name);
			for (const giver of giversOf(name)) {
				found.add(giver);
				const used = namesIn(giver);
				queue.push(
					...(role === "all" ? used : used.map((n) => ({ ...n, role }))),
				);
			}
		}
		const places = [
			...tables,
			...copies,
			...loops.map(({ list }) => list),
			...variables.filter((v) => found.has(v)),
		];
		const isOpen = (n) =>
			counted.has(textAt(n)) && !places.some((place) => holds(place, n));
		const isShown = [...counted].every(isPlain) && !names.some(isOpen);
		return isShown ? [...found].map(textAt).join("\n") : null;
	};
};
