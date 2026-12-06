// _inplace-editors.mjs: the files an in-place editor rewrites (W4 fix 1 round 3
// T1), for the outward-action hook. `sed -i`, `perl -i` and `awk -i inplace`
// write their file operands, so those are firm write positions; without the
// in-place option they only read. The script is the first operand unless an
// option gave it (`-e`, `-f`). An option the tables do not know may take the
// next word, so every operand then counts as a file (fail closed).
//
// Importable: inplaceFiles.

// Option kinds: "flag" takes no value; "value" takes the rest of its cluster or
// else the next word; "rest" takes only the rest of its cluster; "program" is a
// value that gives the script; "inplace" turns on in-place editing (its suffix
// is the rest of the cluster); "include" is awk's `-i`, in place when its value
// is `inplace`.
const flags = (letters) =>
	Object.fromEntries([...letters].map((l) => [l, "flag"]));

const EDITORS = {
	sed: {
		short: {
			...flags("nErsuz"),
			e: "program",
			f: "program",
			l: "value",
			i: "inplace",
		},
		long: {
			quiet: "flag",
			silent: "flag",
			debug: "flag",
			"follow-symlinks": "flag",
			posix: "flag",
			"regexp-extended": "flag",
			separate: "flag",
			sandbox: "flag",
			unbuffered: "flag",
			"null-data": "flag",
			"zero-terminated": "flag",
			help: "flag",
			version: "flag",
			expression: "program",
			file: "program",
			"line-length": "value",
			"in-place": "inplace",
		},
		// GNU sed reads options after operands too.
		permutes: true,
	},
	perl: {
		short: {
			...flags("pnasSTtcwWXUuvVh"),
			e: "program",
			E: "program",
			i: "inplace",
			l: "rest",
			0: "rest",
			C: "rest",
			F: "rest",
			d: "rest",
			D: "rest",
			x: "rest",
			M: "value",
			m: "value",
			I: "value",
		},
		long: {},
		permutes: false,
	},
	awk: {
		short: {
			...flags("bcCDghLMNnOPrsStVY"),
			f: "program",
			e: "program",
			E: "program",
			v: "value",
			F: "value",
			l: "value",
			i: "include",
			d: "rest",
			o: "rest",
			p: "rest",
		},
		long: {
			file: "program",
			source: "program",
			exec: "program",
			assign: "value",
			"field-separator": "value",
			load: "value",
			include: "include",
			"characters-as-bytes": "flag",
			traditional: "flag",
			copyright: "flag",
			"gen-pot": "flag",
			help: "flag",
			bignum: "flag",
			"use-lc-numeric": "flag",
			"non-decimal-data": "flag",
			optimize: "flag",
			"no-optimize": "flag",
			posix: "flag",
			"re-interval": "flag",
			sandbox: "flag",
			trace: "flag",
			version: "flag",
			csv: "flag",
		},
		permutes: false,
	},
};
const NAMES = new Map([
	["sed", "sed"],
	["gsed", "sed"],
	["perl", "perl"],
	["awk", "awk"],
	["gawk", "awk"],
]);

const ASSIGNMENT = /^[A-Za-z_]\w*=/;
const isOptionWord = (word) => /^-./.test(word.value);

/** The long option `name` names in `long`, through a unique abbreviation. */
function longKind(name, long) {
	if (Object.hasOwn(long, name)) return long[name];
	const matches = Object.keys(long).filter((n) => n.startsWith(name));
	return matches.length === 1 ? long[matches[0]] : undefined;
}

/** Records an option of `kind` with `value` (undefined: none) into `state`. */
function noteKind(state, kind, value) {
	state.unknown ||= kind === undefined;
	state.program ||= kind === "program";
	state.inplace ||= turnsInplace(kind, value);
}

const turnsInplace = (kind, value) =>
	kind === "inplace" || (kind === "include" && value === "inplace");

const TAKES_NEXT = new Set(["value", "program", "include"]);

/** Reads the long option at `k`; returns the words it used. */
function readLong(args, k, spec, state) {
	const v = args[k].value;
	const eq = v.indexOf("=");
	const kind = longKind(v.slice(2, eq === -1 ? undefined : eq), spec.long);
	const joined = eq !== -1;
	const takesNext = TAKES_NEXT.has(kind) && !joined;
	noteKind(state, kind, joined ? v.slice(eq + 1) : args[k + 1]?.value);
	return takesNext ? 2 : 1;
}

/** Reads the short cluster at `k`; returns the words it used. */
function readCluster(args, k, spec, state) {
	const v = args[k].value;
	for (let j = 1; j < v.length; j++) {
		const kind = spec.short[v[j]];
		if (kind === "flag") continue;
		const rest = v.slice(j + 1);
		const takesNext = TAKES_NEXT.has(kind) && rest === "";
		noteKind(state, kind, takesNext ? args[k + 1]?.value : rest);
		return takesNext ? 2 : 1;
	}
	return 1;
}

/** The words from `k` that are all operands (after `--`, or once an editor
    that does not permute has met its first operand), or null. */
function operandsFrom(args, k, stopped) {
	if (args[k].value === "--") return args.slice(k + 1);
	return stopped ? args.slice(k) : null;
}

/** Reads the word at `k` (an operand or an option); returns the words used. */
function readWord(args, k, spec, { state, operands }) {
	const word = args[k];
	if (!isOptionWord(word)) {
		operands.push(word);
		return 1;
	}
	return word.value.startsWith("--")
		? readLong(args, k, spec, state)
		: readCluster(args, k, spec, state);
}

function readEditorArgs(args, spec) {
	const read = {
		state: { inplace: false, program: false, unknown: false },
		operands: [],
	};
	for (let k = 0; k < args.length; ) {
		const stopped = read.operands.length > 0 && !spec.permutes;
		const rest = operandsFrom(args, k, stopped);
		if (rest !== null) {
			read.operands.push(...rest);
			break;
		}
		k += readWord(args, k, spec, read);
	}
	return { ...read.state, operands: read.operands };
}

/** The files an in-place call edits: its operands past the script, without
    awk's `name=value` assignments. */
function editedFiles(read, editor) {
	const files = read.operands.slice(read.program ? 0 : 1);
	return editor === "awk"
		? files.filter((w) => !ASSIGNMENT.test(w.value))
		: files;
}

/** The words an in-place editor `name` rewrites, or null when `name` is no
    in-place editor or runs without its in-place option. */
export function inplaceFiles(name, args) {
	const editor = NAMES.get(name);
	if (editor === undefined) return null;
	const read = readEditorArgs(args, EDITORS[editor]);
	if (!read.inplace) return null;
	if (read.unknown) return new Set(args.filter((w) => !isOptionWord(w)));
	return new Set(editedFiles(read, editor));
}
