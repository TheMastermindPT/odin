// _shell-writes.mjs — which arguments of a shell command may write into a git
// folder (W4 fix 1 C, round 2 R2), for the outward-action hook.
//
// One rule: a command that is not a known reader may write any argument it is
// given, so every literal argument that points into a git folder is a write
// target. An argument points there by its text after call punctuation and a
// leading option prefix (`-t`, `--target=`, `-e`, `of=`) are stripped. Three
// narrowings keep common reads silent:
//
//   known readers   cat, ls, rg, git, echo, Get-Content, ... (KNOWN_READERS);
//                   `find` only without -delete, -fprint or -fls
//   cp, install     only the destination (`-t <dir>`, else the last operand), so
//                   `cp .git/config backup.txt` reads; `install -d` writes
//                   every operand; an option the table does not know falls
//                   back to every argument (fail closed)
//   PowerShell      only path positions (-Path, -LiteralPath, -FilePath,
//                   -Destination, a content cmdlet's first positional, and
//                   Copy-Item's destination), never content
//
// Link makers (`ln`, `mklink`, `fsutil hardlink`, `cp -l`/`-s`, and `New-Item`
// with an -ItemType of SymbolicLink, Junction, HardLink or a computed one) judge
// every argument, and odin's own state is not exempt (`keepsOdin` false): a link
// made there still leads into the git folder.
//
// A target is `firm` when a computed value or an unknown place must ask broken
// (round 3 T1): the destinations of cp and install, the operands of tee,
// truncate and mv, dd's `of=`, the files of an in-place editor
// (_inplace-editors.mjs), every argument of a link maker, and PowerShell path
// positions. Any other argument is best effort: it asks only when its literal
// or glob parts point into a git folder. An operand of rm, rmdir, unlink or
// shred is best effort too, with a `reach` (_reach-writes.mjs), as are the
// targets of mv, rsync, downloads and extractions.
//
// An argument of a command the hook does not know is a `guess`: it may be written, so it
// counts for a git folder, but reading or running a file under `.claude/` or `.husky/`
// is everyday work, so there a guess counts only when it is code that writes
// (_git-folder.mjs). An option that says the command writes (`--write`, `--fix`,
// `-o <file>`) makes it a sure write (`reach` "place").
//
// Words are the hook tokenizer's (`value`, `expression`); `isComputed` is the
// hook's. Importable: argumentTargets, isKnownReader, commandBase.

import { gitOverwrites, gitPathValues } from "./_git-path-options.mjs";
import { inplaceFiles } from "./_inplace-editors.mjs";
import {
	isNetFileCall,
	netFileTargets,
	pathPieces,
	withoutProvider,
} from "./_ps-paths.mjs";
import {
	createdTargets,
	downloadTargets,
	extractTargets,
	isDownloader,
	moveTargets,
	rsyncTargets,
} from "./_reach-writes.mjs";

/** A command word's name: its last path part, lowercase, without `.exe`,
    `.cmd` or `.bat`. */
export const commandBase = (value) =>
	value
		.split(/[\\/]/)
		.pop()
		.toLowerCase()
		.replace(/\.(exe|cmd|bat)$/, "");

const KNOWN_READERS = new Set([
	"cat",
	"less",
	"more",
	"head",
	"tail",
	"rg",
	"grep",
	"egrep",
	"fgrep",
	"ls",
	"dir",
	"find",
	"diff",
	"cmp",
	"wc",
	"file",
	"stat",
	// git's own writes are judged by the git checks.
	"git",
	"test",
	"[",
	// Their redirections are still writes.
	"echo",
	"printf",
	"get-content",
	"gc",
	"type",
	"select-string",
	"sls",
	"get-childitem",
	"gci",
	"test-path",
	"get-item",
	"gi",
	"resolve-path",
	// Path and checksum tools only print (round 3 T7).
	"du",
	"realpath",
	"readlink",
	"dirname",
	"basename",
	"cygpath",
	"sha256sum",
	"md5sum",
	"join-path",
	"split-path",
	"convert-path",
	// Directory changes write nothing; where they lead is followed by the hook.
	"cd",
	"pushd",
	"popd",
	"chdir",
	"sl",
	"set-location",
	"push-location",
	"pop-location",
]);

// find's own writes; a writer it runs by -exec, -execdir, -ok or -okdir gets
// its operands at run time, which the hook judges apart (round 3 T7).
const FIND_WRITES = /^-(delete|f(print|ls))/;

// Their words are a command string the hook analyses as a command of its own,
// so they are judged there; judging them here too would repeat the work at
// every nesting level.
const STRING_EVALUATORS = new Set(["eval", "invoke-expression", "iex"]);

/** Is the command `name` at `at` a known reader? */
export function isKnownReader(name, words, at) {
	if (!KNOWN_READERS.has(name)) return false;
	if (name !== "find") return true;
	return !words.slice(at + 1).some((w) => FIND_WRITES.test(w.value));
}

// PowerShell aliases of the cmdlets judged by path position.
const PS_ALIASES = new Map([
	["cp", "copy-item"],
	["copy", "copy-item"],
	["cpi", "copy-item"],
	["mv", "move-item"],
	["move", "move-item"],
	["mi", "move-item"],
	["rm", "remove-item"],
	["del", "remove-item"],
	["erase", "remove-item"],
	["rd", "remove-item"],
	["ri", "remove-item"],
	["rmdir", "remove-item"],
	["sc", "set-content"],
	["ac", "add-content"],
	["ni", "new-item"],
	["tee", "tee-object"],
	["clc", "clear-content"],
	["ren", "rename-item"],
	["rni", "rename-item"],
]);

// ---- pointing values ------------------------------------------------------------

const PUNCTUATION = /^[(,'"]+|[),'"]+$/g;
// `--name=`, `-Name:`, a short option cluster before a joined value (`-t.git`,
// `-es/a/b/`), or `name=` (`of=`).
const OPTION_PREFIX =
	/^(--?[A-Za-z][\w-]*[=:]|-[A-Za-z]+(?=[^A-Za-z])|[A-Za-z_]\w*=)/;

/** The text of an argument that may name a path, or null for a bare option. */
function pointingValue(word) {
	const value = word.value.replace(PUNCTUATION, "").replace(OPTION_PREFIX, "");
	return value === "" || value.startsWith("-") ? null : value;
}

// A null value (a bare option) is dropped later unless the word is computed.
const target = (word, value, keepsOdin, firm) => ({
	word,
	value,
	keepsOdin,
	firm,
});

const isOperand = (word) => !/^-./.test(word.value);

/** Every argument, judged soft (or `firm`, for a link maker). */
const everyArgument = (args, keepsOdin = true, firm = false) =>
	args.map((w) => target(w, pointingValue(w), keepsOdin, firm));

const linkTargets = (args) => everyArgument(args, false, true);

// ---- cp and install -------------------------------------------------------------

const COPY_SPECS = {
	cp: {
		flags: "abdfiHlLnPpRrsTuvxZ",
		values: "St",
		links: "ls",
		long: "archive attributes-only backup copy-contents debug dereference force interactive link no-clobber no-dereference no-preserve no-target-directory one-file-system parents preserve recursive reflink remove-destination sparse strip-trailing-slashes suffix symbolic-link target-directory update verbose context help version keep-directory-symlink",
		longValues: "suffix target-directory",
		longLinks: "link symbolic-link",
		dirs: "",
		longDirs: "",
	},
	install: {
		flags: "bCcDdpsTvZ",
		values: "gmoSt",
		links: "",
		long: "backup compare debug directory group mode owner preserve-timestamps preserve-context strip strip-program suffix target-directory no-target-directory verbose context help version",
		longValues: "group mode owner strip-program suffix target-directory",
		longLinks: "",
		// W4 CR2 G3: `install -d` creates every operand.
		dirs: "d",
		longDirs: "directory",
	},
};

const names = (text) => text.split(" ").filter(Boolean);

/** The long option `name` abbreviates in `spec`, or undefined (unknown or
    ambiguous). */
function longName(name, spec) {
	const all = names(spec.long);
	if (all.includes(name)) return name;
	const matches = all.filter((n) => n.startsWith(name));
	return matches.length === 1 ? matches[0] : undefined;
}

/** Reads one cp/install option at `k` into `state`; returns the words it used. */
function readCopyOption(args, k, spec, state) {
	const v = args[k].value;
	return v.startsWith("--")
		? readCopyLong(args, k, spec, state)
		: readCopyCluster(args, k, spec, state);
}

function readCopyLong(args, k, spec, state) {
	const v = args[k].value;
	const eq = v.indexOf("=");
	const name = longName(v.slice(2, eq === -1 ? undefined : eq), spec);
	if (name === undefined) {
		state.unknown = true;
		return 1;
	}
	if (names(spec.longLinks).includes(name)) state.link = true;
	if (names(spec.longDirs).includes(name)) state.directory = true;
	if (!names(spec.longValues).includes(name)) return 1;
	const { value, width } = optionValue(args, k, eq + 1);
	if (name === "target-directory") state.target = value;
	return width;
}

/** The value of the option word at `k`: joined from `from` when text follows
    there (`from` 0: none), else the next word; `width` is the words used. */
function optionValue(args, k, from) {
	const text = args[k].value;
	if (from > 0 && from <= text.length)
		return { value: { word: args[k], value: text.slice(from) }, width: 1 };
	const next = args[k + 1];
	return { value: { word: next, value: next?.value }, width: 2 };
}

function readCopyCluster(args, k, spec, state) {
	const v = args[k].value;
	for (let j = 1; j < v.length; j++) {
		const letter = v[j];
		if (spec.links.includes(letter)) state.link = true;
		if (spec.dirs.includes(letter)) state.directory = true;
		if (spec.values.includes(letter))
			return readClusterValue(args, k, j, state);
		if (!spec.flags.includes(letter)) state.unknown = true;
	}
	return 1;
}

/** A value letter at `j` of the cluster at `k`: `-t` names the target. */
function readClusterValue(args, k, j, state) {
	const joined = j + 1 < args[k].value.length;
	const { value, width } = optionValue(args, k, joined ? j + 1 : 0);
	if (args[k].value[j] === "t") state.target = value;
	return width;
}

/** `{ operands, target, link, directory, unknown }` of a cp or install call. */
function readCopyArgs(args, spec) {
	const state = {
		operands: [],
		target: undefined,
		link: false,
		directory: false,
		unknown: false,
	};
	for (let k = 0; k < args.length; ) {
		const v = args[k].value;
		if (v === "--") {
			state.operands.push(...args.slice(k + 1));
			break;
		}
		if (isOperand(args[k])) {
			state.operands.push(args[k]);
			k++;
		} else k += readCopyOption(args, k, spec, state);
	}
	return state;
}

/** cp and install write their destination; in install's directory mode,
    every operand; with a link flag, every argument; with an option the table
    does not know, every argument may be one. */
function copyTargets(args, spec) {
	const state = readCopyArgs(args, spec);
	if (state.link) return linkTargets(args);
	const targets = state.directory
		? state.operands.map((w) => target(w, w.value, true, true))
		: destinationTargets(state);
	return state.unknown ? [...targets, ...everyArgument(args)] : targets;
}

/** The one destination of a copy: `-t <dir>`, else the last of two or more
    operands; with the paths its sources make there (_reach-writes.mjs). */
function destinationTargets(state) {
	const last = state.operands.length > 1 ? state.operands.at(-1) : undefined;
	const dest =
		state.target ??
		(last === undefined ? undefined : { word: last, value: last.value });
	if (dest?.word === undefined) return [];
	const sources =
		state.target === undefined ? state.operands.slice(0, -1) : state.operands;
	return [
		target(dest.word, dest.value, true, true),
		...createdTargets(dest, sources),
	];
}

// ---- known operand writers ----------------------------------------------------------

const FIRM_ARGUMENTS = new Map([
	["tee", isOperand],
	["truncate", isOperand],
	["dd", (w) => w.value.startsWith("of=")],
]);

const operandTargets = (args, isFirm) =>
	args.map((w) => target(w, pointingValue(w), true, isFirm(w)));

// ---- PowerShell path positions ------------------------------------------------------

const PS_PATH_PARAMETERS = [
	"path",
	"literalpath",
	"filepath",
	"destination",
	"pspath",
	"lp",
];
const PS_VALUE_PARAMETERS = [
	"value",
	"encoding",
	"itemtype",
	"type",
	"width",
	"inputobject",
	"stream",
	"delimiter",
	"filter",
	"include",
	"exclude",
	"credential",
	"name",
	"target",
	"newname",
];
// Which positionals each cmdlet writes; Copy-Item reads its -Path.
const PS_CMDLETS = new Map([
	["set-content", [0]],
	["add-content", [0]],
	["out-file", [0]],
	["new-item", [0]],
	["tee-object", [0]],
	["remove-item", [0]],
	["clear-content", [0]],
	["rename-item", [0]],
	["move-item", [0, 1]],
	["copy-item", [1]],
]);
const LINK_ITEM_TYPE = /^(symboliclink|junction|hardlink)$/i;
// The cmdlets that remove or rename their path: it may hold a protected one.
const PS_REMOVERS = new Set(["remove-item", "rename-item"]);

const abbreviates = (name) => (full) => name !== "" && full.startsWith(name);

/** `{ positionals, paths, itemType }` of a PowerShell cmdlet call. */
function readPsArgs(cmdlet, args) {
	const pathNames =
		cmdlet === "copy-item" ? ["destination"] : PS_PATH_PARAMETERS;
	const read = { positionals: [], paths: [], itemType: undefined };
	for (let k = 0; k < args.length; k++) {
		const match = /^-([A-Za-z]+)(?::(.*))?$/.exec(args[k].value);
		if (match === null) read.positionals.push(args[k]);
		else k += readPsParameter(args, k, match, pathNames, read);
	}
	return read;
}

/** Reads the parameter at `k`; returns how many extra words it used. */
function readPsParameter(args, k, [, rawName, joined], pathNames, read) {
	const name = rawName.toLowerCase();
	const isPath = pathNames.some(abbreviates(name));
	const takesValue = isPath || PS_VALUE_PARAMETERS.some(abbreviates(name));
	if (!takesValue) return 0;
	const value =
		joined === undefined
			? { word: args[k + 1], value: args[k + 1]?.value }
			: { word: args[k], value: joined };
	if (isPath) read.paths.push(value);
	if (abbreviates(name)("itemtype") || name === "type") read.itemType = value;
	if (abbreviates(name)("name")) read.name = value;
	return joined === undefined ? 1 : 0;
}

/** A firm path target, its computed state known by the caller. */
const firmPath = (word, value, computed) => ({
	...target(word, value, true, true),
	computed,
});

/** Each comma-separated piece of a path value (round 3 T3, _ps-paths.mjs);
    a value joined to its option (`-Path:a,b`) is split on its commas, each
    piece computed when the word is. */
function pieceTargets({ word, value }, isComputed) {
	if (value !== word.value)
		return value
			.split(",")
			.map((piece) => firmPath(word, withoutProvider(piece), isComputed(word)));
	return pathPieces(word, isComputed).map((piece) =>
		firmPath(word, piece.value, piece.computed),
	);
}

/** New-Item's -Name, joined to each piece of its -Path (or the cwd): the
    items it makes (W4 CR2 G4). */
function newItemTargets(parent, name, isComputed) {
	const parents =
		parent === undefined
			? [{ value: ".", computed: false }]
			: pieceTargets(parent, isComputed);
	return parents.map((dir) =>
		firmPath(
			name.word,
			`${dir.value}/${name.value}`,
			isComputed(name.word) || dir.computed,
		),
	);
}

const makesLink = (type, isComputed) =>
	type?.word !== undefined &&
	(isComputed(type.word) || LINK_ITEM_TYPE.test(type.value));

function psTargets(cmdlet, args, isComputed) {
	const read = readPsArgs(cmdlet, args);
	const newItem = cmdlet === "new-item";
	if (newItem && makesLink(read.itemType, isComputed)) return linkTargets(args);
	const positional = PS_CMDLETS.get(cmdlet)
		.map((at) => read.positionals[at])
		.filter((w) => w !== undefined)
		.map((word) => ({ word, value: word.value }));
	const paths = [...read.paths, ...positional].filter(
		({ word }) => word !== undefined,
	);
	if (newItem && read.name?.word !== undefined)
		return newItemTargets(paths[0], read.name, isComputed);
	const pieces = paths.flatMap((path) => pieceTargets(path, isComputed));
	return PS_REMOVERS.has(cmdlet)
		? pieces.map((t) => ({ ...t, reach: "holds" }))
		: pieces;
}

// ---- dispatch -----------------------------------------------------------------------

/** The arguments of the command at `at`: a PowerShell method call's
    parenthesized ones (`[IO.File]::AppendAllText('.git\config', 'x')`), then
    the words after it. */
const argumentsOf = (words, at) => [
	...(words[at].expression ?? []).flatMap((segment) => segment.words),
	...words.slice(at + 1),
];

/** The name a command word runs as in `mode`. */
function runName(value, mode) {
	const base = commandBase(value);
	return mode === "ps" ? (PS_ALIASES.get(base) ?? base) : base;
}

// Commands that delete their operands: still best effort for a git folder, but
// their `reach` lets the protected-path guard judge them by their place and by
// what they hold (_protected-paths.mjs).
const REMOVERS = new Set(["rm", "rmdir", "unlink", "shred"]);

/** `ln`, `mklink` or `fsutil hardlink`. */
const isLinkMaker = (name, args) =>
	name === "ln" ||
	name === "mklink" ||
	(name === "fsutil" && args[0]?.value.toLowerCase() === "hardlink");

function judge(name, args, isComputed) {
	if (Object.hasOwn(COPY_SPECS, name))
		return copyTargets(args, COPY_SPECS[name]);
	if (isLinkMaker(name, args)) return linkTargets(args);
	if (FIRM_ARGUMENTS.has(name))
		return operandTargets(args, FIRM_ARGUMENTS.get(name));
	const edited = inplaceFiles(name, args);
	if (edited !== null) return operandTargets(args, (w) => edited.has(w));
	if (PS_CMDLETS.has(name)) return psTargets(name, args, isComputed);
	return reachTargets(name, args) ?? unknownTargets(name, args);
}

// Commands that change the files they are given.
const CHANGERS = new Set(["patch", "chmod", "sponge", "touch"]);
// The options by which any other command says that it writes: its own files, or the one
// the option names.
const REWRITES = /^--(write|fix|apply|in-place|overwrite)(=|$)/;
const LONG_OUTPUT = /^--out(put)?(-?(file|dir))?$/i;
const JOINED_OUTPUT = /^--out(put)?(-?(file|dir))?=/i;
// `-O` is another option (`python -O`).
const namesOutput = (value) => value === "-o" || LONG_OUTPUT.test(value);
// Words that say so for one tool only, also behind a runner (`npx prettier -w`).
const REWRITES_OF = new Map([
	["prettier", ["-w"]],
	["yq", ["-i", "--inplace"]],
	["husky", ["add"]],
]);

/** Does the call name a tool and, after it, a word by which that one writes? */
const rewritesByTool = (values) =>
	values.some((value, k) =>
		REWRITES_OF.get(commandBase(value))?.some((word) =>
			values.includes(word, k + 1),
		),
	);

/** The arguments of a command the hook does not know. Any of them may be written into a
    git folder; only those it says it writes are judged as writes to a protected path,
    the rest are a guess (`node .claude/x.mjs` runs it). */
function unknownTargets(name, args) {
	const values = args.map((w) => w.value);
	const changes =
		CHANGERS.has(name) ||
		values.some((value) => REWRITES.test(value)) ||
		rewritesByTool([name, ...values]);
	return everyArgument(args).map((t, k) =>
		changes || isOutputValue(args, k)
			? { ...t, reach: "place" }
			: { ...t, guess: true },
	);
}

const isOutputValue = (args, k) =>
	JOINED_OUTPUT.test(args[k].value) ||
	(k > 0 && namesOutput(args[k - 1].value));

const guesses = (args) =>
	everyArgument(args).map((t) => ({ ...t, guess: true }));

/** The targets of a remover, mv, rsync, a download or an extraction, with
    their reach (_reach-writes.mjs); null for any other command. Every other
    argument stays a best-effort target too. */
function reachTargets(name, args) {
	if (REMOVERS.has(name))
		return everyArgument(args).map((t) => ({ ...t, reach: "holds" }));
	// Every mv operand stays firm, an option's joined value best effort
	// (`-t.git/hooks`), as for the other operand writers.
	if (name === "mv")
		return [...moveTargets(args), ...operandTargets(args, isOperand)];
	const extra =
		name === "rsync"
			? rsyncTargets(args)
			: isDownloader(name)
				? downloadTargets(name, args)
				: extractTargets(name, args);
	return extra === null ? null : [...extra, ...guesses(args)];
}

/** git's own path values, best effort, and the paths a checkout or restore
    overwrites, sure writes (_git-path-options.mjs). */
const gitTargets = (args) => [
	...gitPathValues(args).map(({ word, value }) =>
		target(word, value, true, false),
	),
	...gitOverwrites(args).map((word) => ({
		...target(word, word.value, true, false),
		reach: "place",
	})),
];

/** A target worth noting: one with a value, or a computed word (whose value is
    only known at run time). */
const kept = (isComputed) => (t) =>
	t.value === null || t.value === undefined
		? isComputed(t.word) && { ...t, value: t.word.value }
		: t;

/** `{ word, value, keepsOdin, firm, guess }` for each argument the command at `at`
    may write into a git folder; none for a known reader or a string
    evaluator. */
export function argumentTargets(words, at, { mode, isComputed }) {
	const name = runName(words[at].value, mode);
	// Best effort: only a value pointing into a git folder asks (round 3 T4).
	if (name === "git") return gitTargets(argumentsOf(words, at));
	if (STRING_EVALUATORS.has(name) || isKnownReader(name, words, at)) return [];
	if (isNetFileCall(words[at])) return netFileTargets(words[at], isComputed);
	return judge(name, argumentsOf(words, at), isComputed)
		.map(kept(isComputed))
		.filter(Boolean);
}
