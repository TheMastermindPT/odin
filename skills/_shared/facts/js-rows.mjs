// facts/js-rows.mjs: the constants the tables of a JS/TS test name, when the file itself
// says all they hold: the text of each, followed through the names it uses in turn. The
// same text at two commits is the same table (changed-tests.mjs).
//
// A name is told when it is one plain `const` at the top of the file that is used only in
// tables, in the constants followed and in the bodies of tests, and is never changed in
// place. Any other (an import, a `let`, a parameter, a constant handed to other code) is not.
//
// Importable (pure): rowsReader.

import { holds } from "./js-calls.mjs";

const CHANGERS =
	"push|pop|shift|unshift|splice|sort|reverse|fill|copyWithin|set|add|delete|clear";

/** True when `code` changes what `name` holds: `X[0].n = 1`, `X.push(…)`, `delete X.n`. */
const isWritten = (code, name) => {
	const own = String.raw`(?<![\w$.]|\bconst\s+)${name.replaceAll("$", String.raw`\$`)}(?![\w$])`;
	const path = String.raw`(?:\s*(?:[?!]?\.\s*[\w$]+|!|(?:\?\.)?\[[^\]]*\]))*?`;
	const after = String.raw`\s*(?:=(?![=>])|[-+*/%&|^?<>]+=(?!=)|\+\+|--)`;
	return new RegExp(
		String.raw`(?:\bdelete\s+|\+\+|--)${own}|${own}${path}(?:${after}|\s*\.\s*(?:${CHANGERS})\s*\()`,
	).test(code);
};

/** A reader of the tables of one file: `names`, `constants` and `tables` are its hits
    (facts/js-rules.mjs), `textOf` its text, `code` that without comments. For a list of
    tables it gives the text of every constant they name, or null when one is not told. */
export const rowsReader = ({ names, constants, tables, textOf, code }) => {
	const nameOf = ({ start, end }) => textOf(start, end);
	const namesIn = (node) => names.filter((n) => holds(node, n)).map(nameOf);
	return (open) => {
		const found = new Map();
		const queue = open.flatMap(namesIn);
		for (const name of queue) {
			if (found.has(name)) continue;
			const own = constants.filter(({ callee }) => nameOf(callee) === name);
			if (own.length !== 1 || isWritten(code, name)) return null;
			found.set(name, own[0]);
			queue.push(...namesIn(own[0]).filter((used) => used !== name));
		}
		const places = [...tables, ...found.values()];
		const isOpen = (n) =>
			found.has(nameOf(n)) && !places.some((place) => holds(place, n));
		return names.some(isOpen)
			? null
			: [...found.values()].map(nameOf).join("\n");
	};
};
