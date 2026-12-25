// contract-faults.mjs: what a Test Contract holds that would pass without a test. A fault is
// certain and refuses the contract; a doubt may be a note, so it is only told.
//
// A fault is one of three:
//   - the same ID in two behaviors the parser reads (one test would stand for both);
//   - no behavior that is read and no TDD-exempt item in the whole contract;
//   - an item or paragraph that begins with the word Behavior (any spelling near it) and an
//     ID, and is not read (nothing would ask for its test).
// Marked as put off, a plural, a heading, or a mention without a colon of a behavior the
// contract has, the last one is a doubt. An ID without the word is never more than a doubt,
// and so is an `Example:` under anything that is not a behavior. Text struck out, in an HTML
// comment or in a code fence is not looked at.
//
// Importable (pure): contractFaults.

/** A line's indent, its list or heading marker (with a checkbox), and its text. */
const LINE =
	/^(\s*)(?:([-*+\u2022\u2013\u2014]|\d+[.)]|#{1,6})\s+)?(?:\[[ xX]\]\s+)?(.*)$/;
const BOLD = /^(\*\*|__)(?!\s)(.+?)\1(.*)$/;
/** Behavior, Behaviour and slips such as Behavoir, with what follows. */
const WORD = /^beh[aeiouv]+r(s?)(?![a-z])[\s#_-]*(.*)$/i;
/** The word as a whole label, or with one word that is no ID. */
const LABEL = /^beh[aeiouv]+r(?:\s+[\w-]+)?\s*:?$/i;
/** An ID with a digit, also in forms the parser does not take (`B4.1`, `B 4`). */
const ID = /^((?:[a-z]+[-_.])*(?:[a-z]+|[a-z] )?\d[\w.-]*)(.*)$/i;
/** An ID that may be a behavior's without the word: `B4`, never `404` or `UTF-8`. */
const ID_ALONE = /^[a-z]{1,2}-?\d/i;
/** A colon right after the name, or after a remark in parentheses. */
const COLON = /^[_\s]*(?:\(.*?\))?\s*:/;
/** Right after the name: the behavior is put off. */
const PUT_OFF =
	/^[\s,:(\u2013\u2014-]*(?:is\s+)?(?:deferred|postponed|out of scope)(?=\s*(?:$|[.,;:()\u2013\u2014-]|(?:to|until|for)\b))/i;
/** How a list of what is put off begins. */
const PUT_OFF_LIST = /^(?:deferred|postponed|out of scope|non-goals?)\b/i;
const EXAMPLE = /^examples?\b[^:]{0,20}:/i;
/** A behavior read by its ID alone, with a remark: `**B1 (note)**`. */
const REMARKED = /^- \*\*(?!Behavior )[\w-]+ \(/;
/** The contract of another file, by its content hash. */
const POINTER = /\.md\b[\s\S]*\b[0-9a-f]{64}\b/;
const HIDDEN_BREAK = /[\r\u2028\u2029]/;

const NOTE = "if it is a note, take the bold ID away";
const MAX_SHOWN = 80;
const quoted = (text) =>
	`"${text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN)}...` : text}"`;

/** IDs that one test title could stand for are one ID (test-titles.mjs reads a Python
    name in any letter case, `-` as `_`). */
const sameId = (id) => id.toLowerCase().replace(/ /g, "").replace(/[_.]/g, "-");

/** The lines of `body` as they are judged: HTML comments blank, and a line break that is no
    newline a space, since the patterns here stop at one. */
const cleanLines = (body) =>
	body
		.map(({ line }) => line.split(HIDDEN_BREAK).join(" "))
		.join("\n")
		.replace(/`[^`\n]*`|<!--[\s\S]*?-->/g, (found) =>
			found.startsWith("`") ? found : found.replace(/[^\n]/g, ""),
		)
		.split("\n");

/** The word, plural, ID and the `tail` after them that `flat` starts with. */
const nameOf = (flat) => {
	const word = WORD.exec(flat);
	const [, whole = "", rest = ""] = ID.exec(word?.[2] ?? flat) ?? [];
	const id = whole.replace(/[._-]+$/, "");
	return {
		hasWord: word !== null,
		isPlural: Boolean(word?.[1]),
		id,
		tail: whole.slice(id.length) + rest,
	};
};

/** Where a line stands. `wrapped` goes on with the text above it (`before`). */
const placeOf = (indent, marker, before) => {
	if (marker.startsWith("#")) return "heading";
	if (marker !== "") return "listed";
	const isStart = before.trim() === "" || /^#{1,6}\s/.test(before);
	return indent === 0 && isStart ? "paragraph" : "wrapped";
};

/** One line as an item: where it stands, what name it starts with and in what form. */
const itemOf = (line, before) => {
	const [, space, marker = "", text] = LINE.exec(line);
	const indent = space.replace(/\t/g, "    ").length;
	const [, , label = "", rest = ""] = BOLD.exec(text) ?? [];
	const flat = text.replace(/\*+|__|`/g, "").trim();
	const name = nameOf(flat);
	const isBold = label !== "";
	const hasColon =
		label.includes(":") || [rest, name.tail].some((part) => COLON.test(part));
	return {
		text: text.trim(),
		flat,
		label,
		indent,
		place: placeOf(indent, marker, before),
		isBold,
		hasColon,
		isFull: isBold && hasColon,
		...name,
	};
};

/** The index of the last of `items` before `at` that has text and that `isOver` holds for,
    or -1. */
const lastBefore = (items, at, isOver) =>
	items.findLastIndex((item, i) => i < at && item.flat !== "" && isOver(item));

/** The index of the line that `items[at]` stands under: the nearest one further left, or
    for a list at the margin the paragraph or heading above it. */
const parentOf = (items, at) => {
	const { indent, place } = items[at];
	if (indent > 0) return lastBefore(items, at, (item) => item.indent < indent);
	if (place !== "listed") return -1;
	return lastBefore(
		items,
		at,
		(item) => item.indent === 0 && item.place !== "listed",
	);
};

/** `at` and every line it stands under, nearest first. */
const chainOf = (items, at) =>
	at === -1 ? [] : [at, ...chainOf(items, parentOf(items, at))];

/** The line an example belongs to; at the margin the last one there before it. */
const ownerOf = (items, at) =>
	items[at].indent > 0
		? parentOf(items, at)
		: lastBefore(
				items,
				at,
				({ indent, flat }) => indent === 0 && !EXAMPLE.test(flat),
			);

/** The indexes of the lines with an example that belongs to nothing the parser read. */
const exampleOwners = (items) =>
	new Set(
		items.flatMap(({ flat }, at) => {
			if (!EXAMPLE.test(flat)) return [];
			const chain = chainOf(items, ownerOf(items, at));
			return chain.some((i) => items[i].isTaken) ? [] : chain.slice(0, 1);
		}),
	);

/** An item that begins with the word and an ID. */
const judgeNamed = ({
	place,
	isKnown,
	isBold,
	hasColon,
	isPutOff,
	isPlural,
}) => {
	if (place === "heading") return isKnown ? null : "doubt";
	const isProse = place === "paragraph" && !isBold;
	const isMention = !hasColon && (isKnown || isProse);
	return isPutOff || isPlural || isMention ? "doubt" : "fault";
};

/** True for an ID without the word, or the word without an ID, in a form that a behavior
    could have. */
const isHalfNamed = ({ hasWord, id, label, isKnown, isBold, ...form }) => {
	if (hasWord) return form.isFull && LABEL.test(label);
	if (!ID_ALONE.test(id)) return false;
	return form.isFull || (!isKnown && (isBold || form.hasColon));
};

/** `fault`, `doubt` or null for one item the parser did not read. */
const judge = (item) => {
	if (item.flat.startsWith("~~")) return null;
	if (item.place !== "wrapped" || item.isFull) {
		if (item.hasWord && item.id !== "") {
			const verdict = judgeNamed(item);
			if (verdict !== null) return verdict;
		} else if (isHalfNamed(item)) return "doubt";
	}
	return item.hasExample ? "doubt" : null;
};

/** How to write `item` so that it is read. */
const readForm = ({ id, isKnown, hasHiddenBreak }) => {
	const own = id.replace(/ /g, "").replace(/[^A-Za-z0-9-]/g, "-");
	const name = own === "" || isKnown ? "<new ID>" : own;
	const oneLine = hasHiddenBreak ? " without the hidden line break in it" : "";
	return `write it as \`- **Behavior ${name}**: <what happens>\`${oneLine}`;
};

const PROBLEM = {
	fault: (item) =>
		`not read as a behavior, so nothing would ask for its test: ${quoted(item.text)}; ${readForm(item)}; ${NOTE}`,
	doubt: (item) =>
		`may be meant as a behavior but is not read as one: ${quoted(item.text)}; if it is one, ${readForm(item)}; ${NOTE}`,
};

// `said` is for the developer who accepts the work: it has no line number, so a question
// stays the same when the document grows above the contract.

/** The finding on an unread item, or none. */
const unreadOf = (item) => {
	const verdict = judge(item);
	if (verdict === null) return [];
	const said = `${quoted(item.text)} is not read as a behavior, so no test was asked for it.`;
	return [{ verdict, line: item.no, problem: PROBLEM[verdict](item), said }];
};

/** One finding per behavior (`{ id, line, text }`) whose ID an earlier one has. */
const repeats = (behaviors) =>
	behaviors.flatMap((own, at) => {
		const first = behaviors.find(({ id }) => sameId(id) === sameId(own.id));
		if (first === behaviors[at]) return [];
		const isNote = [own, first].some(({ text }) => REMARKED.test(text));
		return [
			{
				verdict: isNote ? "doubt" : "fault",
				line: own.line,
				problem: `${own.id} repeats the ID ${first.id} of line ${first.line}: one test would stand for both; give one of them an ID of its own; ${NOTE}`,
				said: `${first.id} stands twice in the contract, so one test may stand for two behaviors.`,
			},
		];
	});

/** The finding on a contract with nothing in it that is read. */
const emptyContract = (line, lines) => ({
	verdict: POINTER.test(lines.join("\n")) ? "doubt" : "fault",
	line,
	problem:
		"no behavior is read in this contract, and no TDD-exempt item: write each behavior as `- **Behavior B1**: <what happens>`",
	said: "No behavior is read in the contract, so no test was asked for.",
});

/** The items of the cleaned `lines` of `body`, those with a number in `taken` marked as
    read by the parser. */
const itemsOf = (body, lines, taken) =>
	body.map(({ line, no }, i) => ({
		...itemOf(lines[i], lines[i - 1] ?? ""),
		no,
		isTaken: taken.has(no),
		hasHiddenBreak: HIDDEN_BREAK.test(line),
	}));

/** The findings on what the parser did not read; `known` are the IDs it did. */
const unreadIn = (items, known) => {
	const owners = exampleOwners(items);
	const isInList = (at) =>
		chainOf(items, parentOf(items, at)).some((i) =>
			PUT_OFF_LIST.test(items[i].flat),
		);
	return items.flatMap((item, at) =>
		item.isTaken || item.flat === ""
			? []
			: unreadOf({
					...item,
					isKnown: known.has(sameId(item.id)),
					isPutOff: PUT_OFF.test(item.tail) || isInList(at),
					hasExample: owners.has(at),
				}),
	);
};

/** The faults and doubts of the contract section `{ line, body }`, of which the parser read
    `behaviors` (`{ id, line }`), the TDD-exempt lines `exempt` and the lines `nested` of its
    test lists. `{ faults, doubts }`, each `[{ line, problem, said }]` in line order. */
export const contractFaults = (
	{ line, body },
	{ behaviors, exempt, nested },
) => {
	const lines = cleanLines(body);
	const textAt = new Map(body.map(({ no }, i) => [no, lines[i]]));
	const read = behaviors
		.map((b) => ({ id: b.id, line: b.line, text: textAt.get(b.line) }))
		.filter(({ text }) => text.trim() !== "");
	const taken = new Set([...read.map((b) => b.line), ...exempt, ...nested]);
	const known = new Set(read.map(({ id }) => sameId(id)));
	const found = [
		...repeats(read),
		...unreadIn(itemsOf(body, lines, taken), known),
	];
	const of = (wanted) =>
		found
			.filter(({ verdict }) => verdict === wanted)
			.map(({ verdict: _, ...one }) => one)
			.sort((a, b) => a.line - b.line);
	const isEmpty = read.length === 0 && exempt.length === 0;
	if (isEmpty && of("fault").length === 0)
		found.push(emptyContract(line, lines));
	return { faults: of("fault"), doubts: of("doubt") };
};
