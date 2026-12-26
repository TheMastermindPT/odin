// contract-faults.mjs: what a Test Contract holds that would pass without a test. A fault is
// certain and refuses the contract; a doubt may be a note, so it is only told.
//
// A fault is one of three:
//   - the same ID in two behaviors the parser reads (one test would stand for both);
//   - no behavior that is read and no TDD-exempt item in the whole contract;
//   - an item at the margin whose bold name is Behavior (any spelling near it) and an ID,
//     with a colon, or with an `Example:` under it and a new ID, and that is not read.
// Anything else that begins like a behavior, or has an example and is none, is a doubt: also
// an ID with a remark or more words beside it. Text struck out, in an HTML comment or in a
// code fence is not looked at.
//
// Importable (pure): contractFaults.

const ITEM = /^(\s*)((?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)?(?:#+\s+)?(.*)$/;
/** The whole bold name of a behavior, its ID and a colon in or right after it. */
const NAME =
	/^(\*\*|__)beh[aeiouv]+r\s+([\w.-]*\d[\w.-]*?)\s*(?:(:)\s*\1|\1\s*(:?))/i;
/** How a text without its marks begins when it may be a behavior: the word, or an ID such
    as `B4`, never `404` or `UTF-8`. */
const BEGIN = /^(?:(beh[aeiouv]+rs?)(?![a-z])[\s#_-]*|(?=[a-z]{1,2}-?\d))/i;
const ID = /^[\w.-]*\d[\w.-]*/;
/** A colon that ends a bold label, or follows a name (and a remark) without one. */
const LABEL_COLON = /^(\*\*|__).+?(?::\s*\1|\1\s*(?:\(.*?\))?\s*:)/;
const NAME_COLON = /^\s*(?:\(.*?\))?\s*:/;
const EXAMPLE = /^examples?\b[^:]{0,20}:/i;
/** An ID alone with a remark, `**B1 (note)**`: read as a behavior, but it may be a note. With
    the word before it, it is one (`**Behavior B1 (X-1):**`, as the design skill writes). */
const REMARKED = /^- \*\*[\w-]+ \(/;
/** The contract of another file, by its content hash. */
const POINTER = /\.md\b[\s\S]*\b[0-9a-f]{64}\b/;

const NOTE = "if it is a note, take the bold ID away";
const quoted = (text) =>
	`"${text.length > 80 ? `${text.slice(0, 80)}...` : text}"`;

/** IDs that one test title could stand for are one ID (test-titles.mjs reads a Python
    name in any letter case, `-` as `_`). */
const sameId = (id) => id.toLowerCase().replace(/[_.]/g, "-");

/** The lines of `body` as they are judged: HTML comments blank, and a line break that is no
    newline a space, since the patterns here stop at one. */
const cleanLines = (body) =>
	body
		.map(({ line }) => line.replace(/[\r\u2028\u2029]/g, " "))
		.join("\n")
		.replace(/`[^`\n]*`|<!--[\s\S]*?-->/g, (found) =>
			found.startsWith("`") ? found : found.replace(/[^\n]/g, ""),
		)
		.split("\n");

const itemOf = (line, no) => {
	const [, indent, marker = "", text] = ITEM.exec(line);
	const flat = text.replace(/\*+|__|`/g, "").trim();
	return { no, marker, text: text.trim(), flat, isIndented: indent !== "" };
};

/** The numbers of the lines at the margin that have an example under them, each the last
    one there above it. */
const withExample = (items) => {
	const found = new Set();
	let owner = null;
	for (const { no, flat, isIndented } of items) {
		if (EXAMPLE.test(flat)) found.add(owner);
		else if (flat !== "" && !isIndented) owner = no;
	}
	return found;
};

/** True for an item that is certainly meant as a behavior. */
const isMeant = ({ marker, text, isIndented }, hasExample, known) => {
	const [name, , id, inside, after] = NAME.exec(text.replace(/`/g, "")) ?? [];
	if (name === undefined) return false;
	const isItem = marker !== "" && !isIndented;
	const isNew = hasExample && !known.has(sameId(id));
	return isItem && (Boolean(inside || after) || isNew);
};

/** The ID that `flat` begins with, after the word if it has it; "" for none. */
const idOf = (flat) => ID.exec(flat.replace(BEGIN, ""))?.[0] ?? "";

/** True for a text that begins like a behavior in some form of one, and does not only
    mention a behavior of the contract. */
const isLike = ({ marker, text, flat }, known) => {
	const begin = BEGIN.exec(flat);
	if (begin === null) return false;
	const id = idOf(flat);
	const rest = flat.slice(begin[0].length + id.length);
	const hasColon = LABEL_COLON.test(text) || NAME_COLON.test(rest);
	const isNamed = begin[1] !== undefined && id !== "" && marker !== "";
	if (known.has(sameId(id))) return hasColon;
	return hasColon || isNamed || /^(?:\*\*|__)/.test(text);
};

/** The finding on an item the parser did not read, or none. `said` has no line number, so
    a question or a step that holds it stays the same when the document grows. */
const unreadOf = (item, hasExample, known) => {
	const isFault = isMeant(item, hasExample, known);
	const isTold = isFault || hasExample || isLike(item, known);
	if (!isTold) return [];
	const id = idOf(item.flat).replace(/[^A-Za-z0-9-]/g, "-");
	const name = id === "" || known.has(sameId(id)) ? "<new ID>" : id;
	const said = isFault
		? `${quoted(item.text)} is not read as a behavior, so nothing asks for its test`
		: `${quoted(item.text)} may be meant as a behavior but is not read as one`;
	const problem = `${said}; if it is one, write it on one line as \`- **Behavior ${name}**: <what happens>\`; ${NOTE}`;
	return [{ isFault, line: item.no, said, problem }];
};

/** One finding per behavior (`{ id, line, text }`) whose ID an earlier one has. */
const repeats = (behaviors) =>
	behaviors.flatMap((own) => {
		const first = behaviors.find(({ id }) => sameId(id) === sameId(own.id));
		if (first === own) return [];
		const said = `${own.id} repeats the ID of another behavior, so one test would stand for both`;
		const isFault = ![own, first].some(({ text }) => REMARKED.test(text));
		const problem = `${said} (the other is at line ${first.line}); give one of them an ID of its own; ${NOTE}`;
		return [{ isFault, line: own.line, said, problem }];
	});

/** The finding on a contract with nothing in it that is read; no fault when it points to
    the contract of another file. */
const emptyContract = (line, lines) => {
	const said = "no behavior is read in this contract, and no TDD-exempt item";
	const problem = `${said}; write each one as \`- **Behavior B1**: <what happens>\``;
	return { isFault: !POINTER.test(lines.join("\n")), line, said, problem };
};

/** The faults and doubts of the contract section `{ line, body }`, of which the parser read
    `behaviors` (`{ id, line }`), the TDD-exempt lines `exempt` and the lines `nested` of its
    test lists. `{ faults, doubts }`, each `[{ line, problem, said }]` in line order. */
export const contractFaults = (
	{ line, body },
	{ behaviors, exempt, nested },
) => {
	const lines = cleanLines(body);
	const items = lines.map((text, i) => itemOf(text, body[i].no));
	const textAt = new Map(body.map(({ no }, i) => [no, lines[i]]));
	const read = behaviors
		.map((b) => ({ id: b.id, line: b.line, text: textAt.get(b.line) }))
		.filter(({ text }) => text.trim() !== "");
	const taken = new Set([...read.map((b) => b.line), ...exempt, ...nested]);
	const known = new Set(read.map(({ id }) => sameId(id)));
	const examples = withExample(items);
	const found = [
		...repeats(read),
		...items
			.filter(({ no, flat }) => !taken.has(no) && !/^(?:~~|$)/.test(flat))
			.flatMap((item) => unreadOf(item, examples.has(item.no), known)),
	].sort((a, b) => a.line - b.line);
	const isEmpty = read.length + exempt.length === 0;
	if (isEmpty && !found.some(({ isFault }) => isFault))
		found.unshift(emptyContract(line, lines));
	const of = (wanted) =>
		found
			.filter(({ isFault }) => isFault === wanted)
			.map(({ isFault: _, ...finding }) => finding);
	return { faults: of(true), doubts: of(false) };
};
