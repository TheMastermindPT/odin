// _git-config-modes.mjs — which `git config` calls can write (W4 fix 1 B), for the
// outward-action hook. The split follows git-config(1): its subcommands and its
// DEPRECATED MODES. A call reads when its first argument is `get` or `list`, or when
// it has a read mode (`--get`, `--list`, ...); it writes when its first argument is
// a write subcommand, when it has a write mode, an option this table does not know
// (git accepts unique abbreviations, so `--rename` is `--rename-section`; anything
// that cannot be read for sure counts as a write), or two or more positionals
// (`git config <name> <value>`). Each word is judged with only the word before it
// and whether that word was itself a value (one left-to-right pass,
// consumedValues), so the hook can fold a call's words from the right in
// linear time (D13). The fold also ends options at the first `--` that is not a
// value: every word after it is positional, as git reads it (W4 CR2 G1).

// Every read: the read subcommands and the read modes, long and short.
export const GIT_CONFIG_READS = new Set([
	"get",
	"list",
	"--get",
	"--get-all",
	"--get-regexp",
	"--get-urlmatch",
	"--get-color",
	"--get-colorbool",
	"--list",
	"-l",
]);

const WRITE_SUBCOMMANDS = new Set([
	"set",
	"unset",
	"rename-section",
	"remove-section",
	"edit",
]);

const WRITE_MODES = [
	"--add",
	"--replace-all",
	"--unset",
	"--unset-all",
	"--rename-section",
	"--remove-section",
	"--edit",
	"-e",
];
// Options whose value is the next word unless joined (`--file=x`, `-fx`).
// Exported for the table-driven test (round 2 CV1).
export const VALUE_OPTIONS = [
	"--file",
	"-f",
	"--blob",
	"--type",
	"--default",
	"--value",
	"--url",
	"--comment",
];
// Options that change neither the mode nor what follows.
export const FLAGS = [
	"--global",
	"--system",
	"--local",
	"--worktree",
	"--includes",
	"--no-includes",
	"--null",
	"-z",
	"--name-only",
	"--show-origin",
	"--show-scope",
	"--show-names",
	"--all",
	"--regexp",
	"--fixed-value",
	"--append",
	"--no-type",
	"--bool",
	"--int",
	"--bool-or-int",
	"--bool-or-str",
	"--path",
	"--expiry-date",
];

const KINDS = new Map([
	...[...GIT_CONFIG_READS]
		.filter((o) => o.startsWith("-"))
		.map((o) => [o, "read"]),
	...WRITE_MODES.map((o) => [o, "write"]),
	...VALUE_OPTIONS.map((o) => [o, "value"]),
	...FLAGS.map((o) => [o, "flag"]),
]);
const LONG_NAMES = [...KINDS.keys()].filter((o) => o.startsWith("--"));

/** The kind of a long option name, through git's unique abbreviations: an
    ambiguous or unknown name is a write (fail closed). */
function longKind(name) {
	const exact = KINDS.get(name);
	if (exact !== undefined) return exact;
	const kinds = new Set(
		LONG_NAMES.filter((n) => n.startsWith(name)).map((n) => KINDS.get(n)),
	);
	return kinds.size === 1 ? [...kinds][0] : "write";
}

/** `{ kind, joined }` of an option word: a long option, or a short cluster
    (`-lz`, `-fpath`) read letter by letter. */
function optionKind(value) {
	if (value.startsWith("--")) {
		const eq = value.indexOf("=");
		const kind = longKind(eq === -1 ? value : value.slice(0, eq));
		return { kind, joined: eq !== -1 };
	}
	return clusterKind(value);
}

function clusterKind(value) {
	let mode = "flag";
	for (let j = 1; j < value.length; j++) {
		const kind = KINDS.get(`-${value[j]}`);
		if (kind === undefined || kind === "write") return { kind: "write" };
		if (kind === "value") return { kind, joined: j + 1 < value.length };
		if (kind === "read") mode = "read";
	}
	return { kind: mode };
}

/** "read" or "write" for a call's first argument when it is a subcommand, or
    null when it is not one (git only reads a subcommand there). */
export function configSubcommand(value) {
	if (WRITE_SUBCOMMANDS.has(value)) return "write";
	return GIT_CONFIG_READS.has(value) && !value.startsWith("-") ? "read" : null;
}

// A name or value (anything not `-x…`), and the bare `-` and `--`.
const POSITIONAL = /^(?!-.)|^--$/;

/** What one argument of a deprecated-mode call is, given the argument before it
    (`previous`, undefined for the first) and whether that one was itself
    consumed as a value (`previousConsumed`, round 3 T5: in `--comment -f a.b`,
    `-f` is the comment, so `a.b` is a name): "read" or "write" (a mode),
    "flag", or "positional". The value of a value option is a "flag": it is
    not a name. */
export function configArgumentKind(value, previous, previousConsumed = false) {
	if (isValueOf(previous, previousConsumed)) return "flag";
	if (POSITIONAL.test(value)) return "positional";
	const { kind } = optionKind(value);
	return kind === "value" ? "flag" : kind;
}

/** Is the argument after `previous` that option's value? */
const isValueOf = (previous, previousConsumed) =>
	previous !== undefined && !previousConsumed && takesNextWord(previous);

/** For each of `values`, left to right: is it a value option's value? */
export function consumedValues(values) {
	const consumed = [];
	values.forEach((_, k) => {
		consumed.push(isValueOf(values[k - 1], consumed[k - 1] ?? false));
	});
	return consumed;
}

const takesNextWord = (value) => {
	if (!value.startsWith("-") || value === "--") return false;
	const { kind, joined } = optionKind(value);
	return kind === "value" && !joined;
};
