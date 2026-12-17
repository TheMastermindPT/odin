// _git-path-options.mjs: the paths git itself writes through its own options
// (W4 fix 1 round 3 T4), for the shell-write rule (_shell-writes.mjs). git is a
// known reader, and its other writes are judged by the git checks; only these
// values name a place git writes files: the global `--work-tree`,
// `checkout-index --prefix`, `--output` (and `-o` for format-patch and
// archive), `clone`/`init --separate-git-dir`, and the target of `worktree add`
// and `clone`. They are best effort: only a value pointing into a git folder
// asks, so a computed `--work-tree "$W"` stays a read.
//
// `checkout <ref> -- <paths>` and `restore` overwrite their paths in the work
// tree: gitOverwrites names them, for the protected-path guard.
//
// Importable: gitPathValues, gitOverwrites.

// Global options that take the next word as their value.
const GLOBAL_VALUES = new Set([
	"-C",
	"-c",
	"--git-dir",
	"--work-tree",
	"--namespace",
	"--super-prefix",
	"--config-env",
	"--list-cmds",
]);

// Each subcommand's path-writing options; `--output` counts for any.
const SUB_PATH_OPTIONS = {
	"checkout-index": ["--prefix"],
	"format-patch": ["-o", "--output-directory"],
	archive: ["-o"],
	clone: ["--separate-git-dir"],
	init: ["--separate-git-dir"],
};

const WORKTREE_ADD_VALUES = new Set(["-b", "-B", "--reason"]);
const CLONE_VALUES = new Set([
	"-o",
	"--origin",
	"-b",
	"--branch",
	"-u",
	"--upload-pack",
	"--reference",
	"--reference-if-able",
	"--separate-git-dir",
	"--depth",
	"--shallow-since",
	"--shallow-exclude",
	"-c",
	"--config",
	"--template",
	"--filter",
	"-j",
	"--jobs",
	"--server-option",
	"--bundle-uri",
	"--ref-format",
]);

/** The index of the subcommand in git's arguments `args`. */
function subcommandAt(args) {
	for (let k = 0; k < args.length; k++) {
		const v = args[k].value;
		if (!v.startsWith("-")) return k;
		if (GLOBAL_VALUES.has(v)) k++;
	}
	return args.length;
}

/** The value `{ word, value }` the option `name` gives at `k`, or null. */
function optionValueAt(args, k, name) {
	const v = args[k].value;
	if (v === name) return { word: args[k + 1], value: args[k + 1]?.value };
	// A joined value may be empty here and computed (`--output="$O"`).
	const joined = name.startsWith("--") ? `${name}=` : name;
	if (!v.startsWith(joined)) return null;
	return { word: args[k], value: v.slice(joined.length) };
}

/** Every value the options `names` give in `args`. */
function optionValues(args, names) {
	const found = [];
	for (let k = 0; k < args.length; k++)
		for (const name of names) {
			const hit = optionValueAt(args, k, name);
			if (hit !== null) found.push(hit);
		}
	return found;
}

/** The operands in `args`, past options and the values of `valueOptions`. */
function operands(args, valueOptions) {
	const found = [];
	for (let k = 0; k < args.length; k++) {
		const v = args[k].value;
		if (v === "--") return [...found, ...args.slice(k + 1)];
		if (!v.startsWith("-")) found.push(args[k]);
		else if (valueOptions.has(v)) k++;
	}
	return found;
}

/** The directory a `worktree add` or `clone` makes, as a list. */
function targetOperand(sub, rest) {
	if (sub === "worktree" && rest[0]?.value === "add")
		return operands(rest.slice(1), WORKTREE_ADD_VALUES).slice(0, 1);
	if (sub === "clone") return operands(rest, CLONE_VALUES).slice(1, 2);
	return [];
}

/** `{ word, value }` for each path git's arguments `args` make it write. */
export function gitPathValues(args) {
	const at = subcommandAt(args);
	const sub = args[at]?.value;
	const rest = args.slice(at + 1);
	const names = ["--output", ...(SUB_PATH_OPTIONS[sub] ?? [])];
	return [
		...optionValues(args.slice(0, at), ["--work-tree"]),
		...optionValues(rest, names),
		...targetOperand(sub, rest).map((word) => ({ word, value: word.value })),
	].filter(({ word }) => word !== undefined);
}

// restore's options that take the next word as their value.
const RESTORE_VALUES = new Set(["-s", "--source", "--pathspec-from-file"]);

/** The words naming the paths a `checkout ... -- <paths>` or a `restore`
    overwrites in the work tree. */
export function gitOverwrites(args) {
	const at = subcommandAt(args);
	const read = OVERWRITERS.get(args[at]?.value);
	return read === undefined ? [] : read(args.slice(at + 1));
}

/** The words after a `--`, or none. */
const afterDashes = (rest) =>
	rest.slice(rest.findIndex((w) => w.value === "--") + 1 || rest.length);

// The subcommands that overwrite work tree paths, and how to find them.
const OVERWRITERS = new Map([
	["restore", (rest) => operands(rest, RESTORE_VALUES)],
	["checkout", afterDashes],
]);
