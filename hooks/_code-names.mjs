// _code-names.mjs: names of code that look like secret files, for the secret-read guard
// (_secret-read-targets.mjs). Pure string work: no file system.
//
//   code name     a chain of identifiers as a program writes it (`runner.env`,
//                 `flagged[0].key`, `this.#last?.key`, `...env`): no slash, dash or `$`,
//                 and never a name starting with one dot (`.env`)
//   program       `python` or `node` running its stdin (no script, no `-c`), read word by
//                 word: an unquoted name in its body is never a file name. A shell is not
//                 one, and neither is a body that starts other programs (`subprocess`,
//                 `child_process`): there a bare word may be a file of a shell command.
//   env object    `process.env` and its like: the environment itself, on any command line
//
// The guard still looks whether a file of that name exists, so none of these opens one
// that is there.
//
// Importable: isCodeName, isEnvObject, newProgram, noteArgument, launchesPrograms,
// inBackticks.

const STEP = String.raw`[A-Za-z_]\w*(?:\[\w*\])*`;
const CODE_NAME = new RegExp(
	String.raw`^(?:\.{3}${STEP}|${STEP}\??\.#?${STEP})(?:\??\.#?${STEP})*$`,
);
const ENV_OBJECT = /^(?:\.{3})?(?:process|import\.meta|Deno|Bun)\.env$/;
const CODE_COMMAND = /^(?:.*[\\/])?(?:python[\d.]*|py|node)(?:\.exe)?$/i;

/** True when `word` reads as a chain of identifiers, not as a file. */
export const isCodeName = (word) => CODE_NAME.test(word);

/** True when `word` is the environment object of a program. */
export const isEnvObject = (word) => ENV_OBJECT.test(word);

/** The program a command's first word `name` starts: `code` while it may run its stdin
    as Python or JavaScript, `settled` once a `-` says it does. */
export const newProgram = (name) => ({
	code: CODE_COMMAND.test(name),
	settled: false,
});

// `-c`, `-e`, `-p`, `-m` (alone or in a bundle, `-ic`) and their long forms name the
// program on the command line, so stdin is only data.
const INLINE_PROGRAM = /^(?:-[A-Za-z]*[cepm]|--(?:eval|print)(?:=|$))/;

/** Reads one argument of `program`: a script or an inline program makes its stdin data,
    and a `-` before either settles that stdin is the program. */
export const noteArgument = (program, word) => {
	if (program === null || program.settled) return;
	if (word === "-") program.settled = true;
	else if (!word.startsWith("-") || INLINE_PROGRAM.test(word))
		program.code = false;
};

const LAUNCHER =
	/subprocess|\bos\.(?:system|popen|exec|spawn)|child_process|\bexeca\b/;

/** True when a program `body` can start other programs: a line of it may be a shell
    command, whose bare words are files. */
export const launchesPrograms = (body) => LAUNCHER.test(body);

/** True when `body` holds `word` between two backticks: a JavaScript string. */
export const inBackticks = (body, word) => body.includes(`\`${word}\``);
