// _secret-word-use.mjs: how a command uses a word of its command line, for the
// secret-read guard (_secret-read-targets.mjs). Pure string work: no file system.
//
//   "none"     the command never opens it: the target of a write (`> .env`, the last
//              operand of `cp`), text (a printed line, a git message, a search pattern,
//              an exclusion), a file only used by its name (`rm`, `test -f`, `git
//              check-ignore`), or a property in PowerShell (`$_.Key`)
//   "disk"     a plain operand of any other command: it counts when such a file is there.
//              Only in a command that no directory change or `-C` moves, with no step
//              before it that may make the file: else the disk says too little
//   "value"    a value given to a variable (`F=.env`): judged by its name, and so is the
//              value alone
//   undefined  judged by its name alone: an operand of a command that surely opens its
//              files, or names files the disk cannot show (a git revision, an archive,
//              another machine, a search below the folder); a loop's list; and every word
//              this reading is not sure of
//
// A command that prints names (`echo .env`, `ls`) may hand them to one that opens them
// (`| xargs cat`, `cat $(echo .env)`), so there its words are judged by name too.
//
// Importable: wordUses, isSettled.

import { COMMAND_PREFIXES, CWD_CHANGE } from "./_base-shell-words.mjs";
import { isProgram } from "./_code-names.mjs";
import { commandBase, isKnownReader } from "./_shell-writes.mjs";

const setOf = (names) => new Set(names.split(" "));

// They print their words, or the names of files.
const PRINTERS = setOf(
	"echo printf ls dir stat write-host write-output get-childitem gci",
);
// They use a file by its name and print none of it, nor its name.
const NAME_USERS = setOf(
	"test [ [[ touch rm rmdir unlink mkdir chmod test-path remove-item del ri",
);
const BY_NAME = setOf(
	"cat bat head tail less more nl source . get-content gc type ssh scp sftp rsync docker podman kubectl wsl tar unzip 7z find fd for select foreach join-path",
);
// Words of the shell itself: none makes a file.
const SHELL_WORDS = setOf(
	"for select foreach case done fi esac } export local set true false :",
);
const SEARCHERS = setOf("grep egrep fgrep rg");
const PS_SEARCHERS = setOf("select-string sls");
const COPIERS = setOf("cp mv install");
const PS_COPIERS = setOf("copy-item cp copy cpi move-item mv move mi");
const PS_WRITERS = setOf(
	"set-content sc add-content ac out-file new-item ni tee-object tee",
);

// What may open a name it is handed: a runner, a loop, a shell at the end of a pipe.
const HANDS_ON =
	/\b(?:xargs|parallel|read|mapfile|readarray|eval|source)\b|\|\s*(?:sudo\s+)?(?:ba|z|da|k)?sh\b/;

const ASSIGNMENT = /^[A-Za-z_]\w*=/;
const EXCLUDES = /^--?(?:exclude|ignore)(?:-dir)?(?:=|$)/i;
const PS_PROPERTY = /^\$\w+(?:\.\w+)+$/;

const isOption = ({ word }) => word.startsWith("-");
const operandsOf = (args) => args.filter((item) => !isOption(item));

/** The words right after an option that `test` accepts. */
const valuesAfter = (args, test) =>
	args.filter((_, at) => at > 0 && test.test(args[at - 1].word));

/** The words an exclusion names: the option holding its value, or the next word. */
const excluded = (args) =>
	args.filter(
		({ word }, at) =>
			EXCLUDES.test(word) ||
			(at > 0 && /^--?exclude(?:-dir)?$/i.test(args[at - 1].word)),
	);

// Options of grep and rg that give the pattern (`-e`, `--regexp`) or a file of patterns
// (`-f`, `--file`), their value attached, after `=` or the next word: then no operand is
// the pattern. A letter before them that takes the rest of its cluster as its own value
// (`-tjsonfile`, `-g.env`) gives none.
const GIVES_PATTERN = /^(?:-[^-gtABCmMdj]*?[ef]|--(?:reg|fi)[a-z]*(?:=|$))/;
// The pattern itself: the next word after the first two, or the word that holds it.
const PATTERN_OPTION = /^(?:-[^-efgtABCmMdj]*e|--regexp)$/;
const JOINED_PATTERN = /^(?:-[^-efgtABCmMdj]*e.|--regexp=)/;
// Options whose next word is their value.
const VALUE_OPTION = /^-[A-Za-z]*[ABCmdgjM]$/;
const RG_VALUE_OPTION = /^(?:-[A-Za-z]*[ABCmdgjMtT]|--type(?:-not)?)$/;
const NO_PATTERN_AFTER = /^(?:-[A-Za-z]*f|--(?!$)[^=]*)$/;

/** The pattern of a grep or rg call: what an option gives (GIVES_PATTERN), else the first
    operand, when nothing before it may take that word as its own value (`rg --glob .env
    KEY`).
    `takesNext`: the options whose next word is surely their value. An excluding glob
    (`-g '!.env'`) picks no file. */
const searchTextWith = (takesNext) => (args) => {
	const excluding = args.filter(({ word }) => word.startsWith("!"));
	const pattern = args.some(({ word }) => GIVES_PATTERN.test(word))
		? [
				...valuesAfter(args, PATTERN_OPTION),
				...args.filter(({ word }) => JOINED_PATTERN.test(word)),
			]
		: firstPattern(args, takesNext);
	return [...excluding, ...pattern];
};

const firstPattern = (args, takesNext) => {
	for (let at = 0; at < args.length; at++) {
		const { word } = args[at];
		if (takesNext.test(word)) at++;
		else if (NO_PATTERN_AFTER.test(word)) return [];
		else if (word === "--") return args.slice(at + 1, at + 2);
		else if (!isOption(args[at])) return [args[at]];
	}
	return [];
};

const JQ_FILTER_FILE = /^(?:-[A-Za-z]*f|--from-file)/;

/** jq's filter: its first operand, when no long option before it may take that word. With
    the filter in a file (`-f`, wherever it stands) every operand is a file. */
const jqFilter = (args) =>
	args.some(({ word }) => JQ_FILTER_FILE.test(word))
		? []
		: firstPattern(args, /^-L$/);

/** A jq filter given to another command: the value of `--jq`, and of `-q` for gh. */
const filterValues = (args, name) => [
	...valuesAfter(args, name === "gh" ? /^(?:--jq|-q)$/ : /^--jq$/),
	...args.filter(({ word }) => word.startsWith("--jq=")),
];

/** Select-String's pattern: the value of -Pattern, else a leading operand. */
const psSearchText = (args) => {
	const given = valuesAfter(args, /^-patt/i);
	if (given.length > 0) return given;
	return args.length > 0 && !isOption(args[0]) ? [args[0]] : [];
};

/** What cp, mv and install write: the last operand of two or more, when no option names
    the target instead. */
const copyTarget = (args) => {
	const operands = operandsOf(args);
	const elsewhere = args.some(({ word }) =>
		/^(?:-[A-Za-z]*[tT]|--(?:no-)?target)/.test(word),
	);
	return elsewhere || operands.length < 2 ? [] : operands.slice(-1);
};

/** What Copy-Item writes: the value of -Destination, else the second of two operands
    when no parameter may have taken one. */
const psCopyTarget = (args) => {
	const given = valuesAfter(args, /^-des/i);
	if (given.length > 0) return given;
	const plain = args.every(
		(item) => !isOption(item) || /^-(?:force|recurse)$/i.test(item.word),
	);
	const operands = operandsOf(args);
	return plain && operands.length === 2 ? operands.slice(1) : [];
};

const GIT_VALUE_OPTION = /^(?:-[Cc]|--git-dir|--work-tree|--namespace)$/;
const GIT_PRINTS = setOf("check-ignore ls-files status");
const GIT_MESSAGES = setOf("commit tag merge stash");
const MESSAGE_OPTION = /^(?:-[A-Za-z]*m|--message)$/;

/** Where git's subcommand stands in `args`, or -1. */
const gitSubAt = (args) =>
	args.findIndex(
		(item, at) =>
			!isOption(item) &&
			(at === 0 || !GIT_VALUE_OPTION.test(args[at - 1].word)),
	);

/** The words of a git call that it never opens: all of a call that only uses names,
    the message of a commit. */
const gitUnread = (args, handsOn) => {
	const at = gitSubAt(args);
	const sub = args[at]?.word;
	const rest = args.slice(at + 1);
	if (sub === "rm") return rest;
	if (GIT_PRINTS.has(sub)) return printed(rest, handsOn);
	if (!GIT_MESSAGES.has(sub)) return [];
	return [
		...valuesAfter(rest, MESSAGE_OPTION),
		...rest.filter(({ word }) => word.startsWith("--message=")),
	];
};

const all = (args) => args;
const none = () => [];
const printed = (args, handsOn) => (handsOn ? [] : args);

/** Which of its arguments the command `name` never opens, as a function of them and of
    whether what it prints may be handed on. */
const unreadBy = (name, bash) => {
	if (NAME_USERS.has(name)) return all;
	if (PRINTERS.has(name)) return printed;
	if (name === "git") return gitUnread;
	if (name === "jq") return jqFilter;
	if (SEARCHERS.has(name))
		return searchTextWith(name === "rg" ? RG_VALUE_OPTION : VALUE_OPTION);
	return bash ? bashWriter(name) : psUnreadBy(name);
};

const bashWriter = (name) => {
	if (name === "tee") return all;
	return COPIERS.has(name) ? copyTarget : none;
};

const psUnreadBy = (name) => {
	if (PS_SEARCHERS.has(name)) return psSearchText;
	if (PS_WRITERS.has(name)) return all;
	return PS_COPIERS.has(name) ? psCopyTarget : none;
};

const isJudgedByName = (name) =>
	BY_NAME.has(name) ||
	SEARCHERS.has(name) ||
	PS_SEARCHERS.has(name) ||
	name === "git" ||
	// `$f = Get-ChildItem .env`, or a command kept in a variable.
	name.startsWith("$");

/** Where the command name of `words` stands: past prefixes and assignments. */
const nameAt = (words) =>
	words.findIndex(
		({ word }) => !COMMAND_PREFIXES.has(word) && !ASSIGNMENT.test(word),
	);

// An option that runs the command in another folder.
const MOVES = /^(?:-C|--(?:prefix|cwd|chdir|directory)(?:=|$))/;
// The same for a package manager: into a package of the workspace.
const PACKAGE_MANAGERS = setOf("pnpm npm yarn");
const MOVES_PACKAGE = /^(?:-w|--(?:dir|filter|workspace)(?:=.*)?)$/;

/** Does a directory change or an option move any of the simple commands? */
const isMoved = (simple) =>
	simple.some(({ words }) => {
		const name = commandBase(words[nameAt(words)]?.word ?? "");
		const manages = PACKAGE_MANAGERS.has(name);
		return (
			CWD_CHANGE.test(name) ||
			words.some(
				({ word }) => MOVES.test(word) || (manages && MOVES_PACKAGE.test(word)),
			)
		);
	});

// Where a `>` writes no file.
const NO_FILE = /^(?:\/dev\/null|nul|\$null|\d+|-)$/i;

/** May a simple command make a file? Any may, but one that is known only to read. */
const mayMakeFile = ({ words, targets }) => {
	if (targets.some(({ word }) => !NO_FILE.test(word))) return true;
	const at = nameAt(words);
	if (at === -1) return false;
	const name = commandBase(words[at].word);
	if (name === "git") {
		const args = words.slice(at + 1);
		return !GIT_PRINTS.has(args[gitSubAt(args)]?.word);
	}
	const values = words.map(({ word }) => ({ value: word }));
	return !(SHELL_WORDS.has(name) || isKnownReader(name, values, at));
};

/** Whether each simple command runs before any that may have made a file. The commands
    of one pipeline run together, so none of them comes before another. */
const firstSteps = (simple) => {
	let made = false;
	let making = false;
	return simple.map((one) => {
		if (!one.piped) made ||= making;
		making ||= mayMakeFile(one);
		return !made;
	});
};

/** Does the disk still show what a command reads, whatever its simple commands did: is
    none moved, and may none make a file? For the commands in its substitutions. */
export const isSettled = (simple) =>
	!isMoved(simple) && !simple.some(mayMakeFile);

/** The use of an operand no rule knows: "disk" where the disk can settle it. */
const operandUse = (item, before, { name, onDisk }) => {
	const inlineCode = isProgram(name) && /^-(?:c|e|-eval)$/.test(before ?? "");
	if (ASSIGNMENT.test(item.word) && !inlineCode) return "value";
	return onDisk && !isJudgedByName(name) ? "disk" : undefined;
};

/** `[item, use]` for the words of one simple command `{ words, nested, detached }`. */
const usesIn = ({ words, nested, detached }, { bash, handsOn, onDisk }) => {
	if (detached) return [];
	const at = nameAt(words);
	const assigned = words
		.slice(0, at === -1 ? words.length : at)
		.filter(({ word }) => ASSIGNMENT.test(word))
		.map((item) => [item, "value"]);
	if (at === -1) return assigned;
	const name = commandBase(words[at].word);
	const args = words.slice(at + 1);
	const unread = new Set([
		...unreadBy(name, bash)(args, handsOn || nested),
		...excluded(args),
		...filterValues(args, name),
	]);
	const useOf = (item, k) =>
		unread.has(item)
			? "none"
			: operandUse(item, args[k - 1]?.word, { name, onDisk });
	return [...assigned, ...args.map((item, k) => [item, useOf(item, k)])];
};

const isProperty = (item) => !item.quoted && PS_PROPERTY.test(item.word);

/** The PowerShell properties among `words`: never a file, whatever the command. */
const propertyUses = (words, bash) =>
	bash ? [] : words.filter(isProperty).map((item) => [item, "none"]);

/** May a command hand a name it prints to one that opens it? PowerShell does with any
    pipe (`ls .env | gc`). */
const mayHandOn = ({ command, bash, inner }) =>
	inner || HANDS_ON.test(command) || (!bash && command.includes("|"));

/** The use of each word of a command line that is not judged by name alone, by its start
    offset: `{ word, use, dir }` (`dir`: the folder a directory change before it names).
    `simple` holds the simple commands as the shell reading found them (`{ words, targets,
    nested, detached }`, each word `{ word, start, quoted, dir }`): `nested` in a
    substitution or group, `detached` words after one closed, whose command is unknown.
    `inner` marks a command that is itself inside a substitution, `settled` whether the
    commands around it leave the disk as it is (isSettled). */
export const wordUses = (simple, { command, bash, inner, settled }) => {
	const handsOn = mayHandOn({ command, bash, inner });
	const still = settled && !isMoved(simple);
	const first = firstSteps(simple);
	const found = simple.flatMap((one, k) => [
		...one.targets.map((item) => [item, "none"]),
		...usesIn(one, { bash, handsOn, onDisk: still && first[k] }),
		...propertyUses(one.words, bash),
	]);
	return new Map(
		found
			.filter(([, use]) => use !== undefined)
			.map(([{ word, start, dir }, use]) => [start, { word, use, dir }]),
	);
};
