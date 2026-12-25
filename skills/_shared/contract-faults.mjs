// contract-faults.mjs: what a Test Contract holds that would pass without a test. Either an
// ID that stands twice (one test would cover two behaviors, even opposite ones), or an
// item meant as a behavior in a form test-contract.mjs does not read (nothing would ask
// for its test).
//
// Two answers, by how sure the text is:
//   fault   refused in a contract being approved, `unchecked` in the slice preflight
//   doubt   may be meant as a behavior, may be a note: told, never refused
//
// An item is a fault when it has a behavior's name and a behavior's form. The name is the
// word Behavior (any spelling near it) with an ID that has a digit, or an ID alone of a
// family the contract uses (`B4`, or `S3-A2` beside a read `S3-A1`). The form is a bold
// name with a colon, or, for an ID no read behavior has, a bold name or a colon beside the
// word Behavior, or an `Example:` line under it. A line that only mentions a behavior the
// contract has, a label without an ID, a constraint or a non-goal is neither. Text
// struck out (`~~...~~`), in a table or in a code fence is never looked at.
//
// Importable (pure): contractFaults.

/** A line's indent, its list or heading marker (with a checkbox), and its text. */
const LINE =
	/^(\s*)(?:([-*+\u2022\u2013\u2014]|\d+[.)]|#{1,6})\s+)?(?:\[[ xX]\]\s+)?(.*)$/;
const BOLD = /^(\*\*|__)(?!\s)(.+?)\1(.*)$/;
/** Behavior, Behaviour and slips such as Behavoir, with what follows. */
const WORD = /^beh[aeiouv]+r(s?)(?![a-z])[\s#_-]*(.*)$/i;
/** The word with no ID after it, or with one word that has no digit. */
const WORD_ALONE = /^beh[aeiouv]+r(?:\s+[\w-]+)?\s*:?$/i;
/** An ID with a digit, also in forms the parser does not take (`B4.1`, `B 4`). */
const ID = /^((?:[a-z]+[-_.])*(?:[a-z]+|[a-z] )?\d[\w.-]*)(.*)$/i;
/** A colon right after the name, or after a remark in parentheses. */
const COLON = /^[_\s]*(?:\(.*?\))?\s*:/;
const EXAMPLE = /^\s+[-*+]\s+(?:\*\*)?(Example|Tests?|Expected red)\b/i;

const MAX_SHOWN = 80;
const shown = (text) =>
	text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN)}...` : text;

/** IDs that one test title could stand for are one ID (test-titles.mjs reads a Python
    name in any letter case, `-` as `_`). */
const sameId = (id) => id.toLowerCase().replace(/ /g, "").replace(/[_.]/g, "-");

/** The family of an ID: its letters, each number as `#`, a last small letter left out
    (`B4` and `B4a` are `b#`, `S3-A2` is `s#-a#`). */
const familyOf = (id) =>
	id
		.replace(/ /g, "")
		.replace(/(\d)[a-z]$/, "$1")
		.replace(/\d+/g, "#")
		.toLowerCase();

/** The word, plural and ID that `flat` (a text without its bold and code marks) starts
    with, and the `tail` after them. */
const nameOf = (flat) => {
	const word = WORD.exec(flat);
	const id = ID.exec(word ? word[2] : flat);
	if (id === null) return { hasWord: word !== null, tail: "" };
	const own = id[1].replace(/[._-]+$/, "");
	return {
		hasWord: word !== null,
		isPlural: Boolean(word?.[1]),
		id: own,
		tail: id[1].slice(own.length) + id[2],
	};
};

/** Where a line stands: one of BY_PLACE's keys. */
const placeOf = (indent, marker) => {
	if (marker.startsWith("#")) return "heading";
	if (indent.length > 1 || indent === "\t") return "nested";
	return marker === "" ? "paragraph" : "listed";
};

/** One line as an item: where it stands, what name it starts with and in what form. */
const itemOf = ({ line, no }) => {
	const [, indent, marker = "", text] = LINE.exec(line);
	const place = placeOf(indent, marker);
	const [, , label, rest] = BOLD.exec(text) ?? ["", "", "", ""];
	const name = nameOf(text.replace(/\*+|__|`/g, "").trim());
	const isBold = label !== "" || place === "heading";
	const hasColon =
		label.includes(":") || [rest, name.tail].some((part) => COLON.test(part));
	return {
		no,
		text: text.trim(),
		label,
		place,
		isBold,
		hasColon,
		isFull: isBold && hasColon,
		...name,
	};
};

// How an item with a behavior's name is judged, by its place. `isFull` is the bold name
// with a colon.
const BY_PLACE = {
	/** In the contract's own list. */
	listed: (item) => {
		if (item.isFull) return "fault";
		if (item.isKnown) return item.hasColon ? "doubt" : null;
		if (item.hasExample) return "fault";
		return judgeBare(item);
	},
	/** Under another item: a note about a behavior looks the same. */
	nested: ({ isFull, hasWord, isKnown }) => {
		if (!isFull) return null;
		if (hasWord) return isKnown ? "doubt" : "fault";
		return isKnown ? null : "doubt";
	},
	/** A heading above the behavior it names is common. */
	heading: ({ hasColon, isKnown }) => {
		if (isKnown) return null;
		return hasColon ? "fault" : "doubt";
	},
	paragraph: ({ isFull, isKnown }) => {
		if (!isFull) return null;
		return isKnown ? "doubt" : "fault";
	},
};

/** A listed item with a new ID that is bold or has a colon, not both. */
const judgeBare = ({ isBold, hasColon, hasWord }) => {
	if (!isBold && !hasColon) return null;
	return hasWord ? "fault" : "doubt";
};

/** An item without a behavior's name: a doubt when it is labelled Behavior or with some
    other ID, or has an example under it as only behaviors do. */
const judgeUnnamed = ({ place, isFull, id, label, hasExample }) => {
	if (place !== "listed") return null;
	const isLabelled = isFull && (id !== undefined || WORD_ALONE.test(label));
	return isLabelled || hasExample ? "doubt" : null;
};

/** `Behaviors B4 and B5`: a note about both, unless nothing else has them. */
const judgePlural = ({ isBold, isKnown }) =>
	isBold && !isKnown ? "doubt" : null;

/** `fault`, `doubt` or null for one item the parser did not read. `isNamed`: it starts with
    a behavior's name. */
const judge = (item) => {
	if (!item.isNamed) return judgeUnnamed(item);
	return item.isPlural ? judgePlural(item) : BY_PLACE[item.place](item);
};

/** True when a line under the item at `at` is an example or a test of it. */
const hasExampleUnder = (body, at) => {
	for (const { line } of body.slice(at + 1)) {
		if (/^\S/.test(line)) return false;
		if (EXAMPLE.test(line)) return true;
	}
	return false;
};

/** How to write `item` so that it is read. */
const readForm = ({ id, isKnown }) => {
	const own = id?.replace(/ /g, "").replace(/[^A-Za-z0-9-]/g, "-");
	const name = own === undefined || isKnown ? "<new ID>" : own;
	return `write it as \`- **Behavior ${name}**: <what happens>\``;
};

const tellFault = (item) =>
	`not read as a behavior, so nothing would ask for its test: "${shown(item.text)}"; ${readForm(item)}`;
const tellDoubt = (item) =>
	`may be meant as a behavior but is not read as one: "${shown(item.text)}"; if it is one, ${readForm(item)}`;

/** One problem per behavior whose ID an earlier one of the contract has. */
const repeats = (behaviors) => {
	const first = new Map();
	return behaviors.flatMap(({ id, line }) => {
		const had = first.get(sameId(id));
		if (had === undefined) {
			first.set(sameId(id), { id, line });
			return [];
		}
		return [
			{
				line,
				problem: `${id} repeats the ID ${had.id} of line ${had.line}: one test would stand for both; give one of them an ID of its own`,
			},
		];
	});
};

/** The faults and doubts of one contract section: `body` its lines (`{ line, no }`),
    `behaviors` the ones the parser read (`{ id, line }`) and `taken` the numbers of all
    lines it read as an entry. `{ faults, doubts }`, each `[{ line, problem }]` in line
    order. */
export const contractFaults = (body, behaviors, taken) => {
	const known = new Set(behaviors.map(({ id }) => sameId(id)));
	const families = new Set(["b#", ...behaviors.map(({ id }) => familyOf(id))]);
	const factsOf = ({ id, hasWord }) =>
		id === undefined
			? { isKnown: false, isNamed: false }
			: {
					isKnown: known.has(sameId(id)),
					isNamed: hasWord || families.has(familyOf(id)),
				};
	const items = body.flatMap((entry, at) => {
		if (taken.has(entry.no) || entry.line.trim() === "") return [];
		const read = itemOf(entry);
		if (read.text.startsWith("~~")) return [];
		const hasExample = hasExampleUnder(body, at);
		const item = { ...read, ...factsOf(read), hasExample };
		return [{ ...item, verdict: judge(item) }];
	});
	const told = (verdict, tell) =>
		items
			.filter((item) => item.verdict === verdict)
			.map((item) => ({ line: item.no, problem: tell(item) }));
	return {
		faults: [...repeats(behaviors), ...told("fault", tellFault)].sort(
			(a, b) => a.line - b.line,
		),
		doubts: told("doubt", tellDoubt),
	};
};
