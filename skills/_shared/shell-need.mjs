// shell-need.mjs: whether a command can only run in a shell. Odin starts one program with a
// list of words and never a shell, so `npm run lint && npm test` would run only
// `npm run lint`, with `&&`, `npm` and `test` as extra words for it: a pass would prove a
// suite whose tests never ran. Such a command is refused, never cut or guessed.
//
//   wordsProblem   a list of words: the one rule for `odin init --suite`, the config's two
//                  commands and `odin queue`, so all give one answer. The quotes are gone,
//                  so only a word that is an operator (`&&`, `;`, `>`, `2>&1`...), or that
//                  starts or ends with `&&` or `||`, or is a bare name with a `;` at one
//                  end (`lint;`), needs a shell. Any other `;`, `$` or `>` is text:
//                  `trx;Log=a`, `routes/$id.ts`, `>=8`. So is a word with a blank, a quote
//                  or a parenthesis: it is code, `a();`. A shell's own `-c` takes one text:
//                  a word after it never runs, unless the text reads it (`$1`, `$@`).
//   lineProblem    a line as typed (`odin init --suite`), read before wordsProblem: the
//                  quotes still tell syntax from text, so any syntax outside them counts
//   lostBackslash  a line as typed whose backslash a shell would drop, as in an unquoted
//                  Windows path: `.venv\Scripts\python.exe` would become
//                  `.venvScriptspython.exe`
//   commandProblem, commandProblems  wordsProblem for the commands a config holds. The
//                  parser (odin-config.mjs) accepts them, since one bad command must not
//                  stop the readers of every other key: whoever runs, proves or shows a
//                  command asks here.
//
// Each returns what is wrong and what to do instead, or null (commandProblems: a list).

const SCRIPT =
	"put the whole command in one script (a package.json script, a script file) and give the command that runs it, like `npm run check`";

/** `found` (the syntax only, never the whole word) as a reason. */
const needs = (found) =>
	`needs a shell (it holds \`${found}\`). Odin starts one program and no shell, so only the first part would run: ${SCRIPT}`;

// In a typed line: an escaped character or a quoted run, then the syntax left without them.
const LITERAL = /\\[\s\S]|'[^']*'|"(?:\\[\s\S]|[^"\\])*"/g;
const LINE_SYNTAX = /&&|\|\||[;&|<>()`]|\$[\w{(@*?]/;
const ASSIGNMENT = /^[A-Za-z_]\w*=/;

/** Why the typed `line` (its quotes closed) needs a shell, or null. */
export const lineProblem = (line) => {
	const bare = line.trim().replace(LITERAL, "Q");
	const found = ASSIGNMENT.exec(bare) ?? LINE_SYNTAX.exec(bare);
	return found === null
		? null
		: `${needs(found[0])}. A character meant as plain text goes in single quotes`;
};

// What a backslash outside quotes may escape in a typed line: a quote, a backslash and the
// shell's own syntax. Before anything else it is a path's separator.
const ESCAPABLE = /['"\\&|;<>()$`]/;
// A network path in double quotes, `"\\server\share`: a shell reads its `\\` as one `\`. A
// pattern (`"\\d+"`) has no host name with a single backslash after it.
const NETWORK_PATH = /^"\\\\\w[\w.-]+\\[^\\]/;

/** The indexes in `line` of the backslashes that would be lost. */
const lostAt = (line) =>
	[...line.matchAll(LITERAL)].flatMap(({ 0: text, index }) => {
		const opensWord = index === 0 || /\s/.test(line[index - 1]);
		if (text === "\\\\" && opensWord) return [index, index + 1];
		if (NETWORK_PATH.test(text)) return [index + 1, index + 2];
		return text[0] === "\\" && !ESCAPABLE.test(text[1]) ? [index] : [];
	});

/** Why the typed `line` would lose a backslash, with the form that works, or null. */
export const lostBackslash = (line) => {
	const lost = new Set(lostAt(line));
	if (lost.size === 0) return null;
	const slashed = line
		.split("")
		.map((c, i) => (lost.has(i) ? "/" : c))
		.join("");
	const example = /\/\s/.test(slashed) ? "" : `, like ${slashed}`;
	return `a shell drops this backslash: put the word in single quotes, or write a path with /${example}`;
};

// A POSIX shell as a program: its bare name or a whole path, never a project's own
// `tests/bash`.
const SHELL =
	/^(?:(?:[A-Za-z]:)?[\\/](?:.*[\\/])?)?(?:sh|bash|dash|ash|zsh|ksh|fish)(?:\.exe)?$/i;
// A program that starts the command in its later words, and its options that take no value,
// so that the word after them can be that command.
const LAUNCHER = /^(?:.*[\\/])?(?:env|wsl|docker)(?:\.exe)?$/i;
const NO_VALUE = /^(?:--?|-e|-i|-t|-it|-ti|--exec|--rm)$/;

/** True when the shell named at `at` is what runs: the first word, or the command of a
    launcher; never the value of an option (`pytest -k fish`). */
const isStarted = (words, at) => {
	if (at === 0) return true;
	const before = words[at - 1];
	return (
		LAUNCHER.test(words[0]) &&
		(!before.startsWith("-") || NO_VALUE.test(before))
	);
};

const TEXT_FLAG = /^-[A-Za-z]*c[A-Za-z]*$/;
// Options whose value is the next word: `-o pipefail`, also as in `-ceuo pipefail`.
const VALUE_FLAG = /^(?:[-+][A-Za-z]*[oO][A-Za-z]*|--(?:rcfile|init-file))$/;

/** Where in `words` the text of a shell's `-c` is, or -1: the first word after all of the
    shell's options, which `--` ends. */
const shellTextAt = (words) => {
	const shell = words.findIndex(
		(word, at) => SHELL.test(word) && isStarted(words, at),
	);
	if (shell === -1) return -1;
	let hasText = false;
	let at = shell + 1;
	while (/^[-+]/.test(words[at] ?? "")) {
		const option = words[at];
		hasText ||= TEXT_FLAG.test(option);
		at += VALUE_FLAG.test(option) ? 2 : 1;
		if (option === "--") break;
	}
	return hasText ? at : -1;
};

/** True when a shell's `text` reads the words after it: `$0` to `$9`, `$@` or `$*`, not
    escaped or in single quotes (awk's own `'{ print $1 }'`). */
const readsWords = (text) =>
	/\$\{?[\d@*]/.test(
		text.replace(LITERAL, (part) => (part[0] === '"' ? part : "")),
	);

const REDIRECT = String.raw`(?:\d*|&)(?:<{1,3}|>{1,2}|<>|>\|)(?:&(?:\d+|-))?`;
const OPERATOR = new RegExp(`^(?:&&|\\|\\||\\|&|;;|[;&|]|${REDIRECT})$`);
// A `;` counts only on a bare name (`lint;`): a path list may end in one (`build;lib/*;`).
const GLUED = /^(?:&&|\|\||;(?=[\w.:-]+$))|(?:&&|\|\||(?<=^[\w.:-]+);)$/;
const CODE = /[\s'"()]/;

/** The shell syntax in one word, or null. */
const syntaxOf = (word) => {
	const found =
		OPERATOR.exec(word) ?? (CODE.test(word) ? null : GLUED.exec(word));
	return found?.[0] ?? null;
};

/** The first of `words` that needs a shell or that a shell never runs, `{ at, problem }`,
    or null. */
export const wordsProblem = (words) => {
	const text = shellTextAt(words);
	const hasRest = text !== -1 && words.length > text + 1;
	if (hasRest && !readsWords(words[text]))
		return {
			at: text + 1,
			problem: `comes after the text that \`-c\` gives the shell, and only that text would run: put the whole command in that one word, in quotes, or ${SCRIPT}`,
		};
	for (const [at, word] of words.entries()) {
		const found = at === text ? null : syntaxOf(word);
		if (found !== null) return { at, problem: needs(found) };
	}
	return null;
};

/** What is wrong with the config's command `name` (`suite.command`), its words `words`
    (null: none), or null. */
export const commandProblem = (name, words) => {
	const found = words === null ? null : wordsProblem(words);
	return found === null
		? null
		: `.odin/config.json: ${name}[${found.at}] ${found.problem}`;
};

/** What is wrong with the commands of a checked config, one text each. */
export const commandProblems = ({ suite, mutation }) =>
	[
		commandProblem("suite.command", suite.command),
		commandProblem("mutation.command", mutation.command),
	].filter((problem) => problem !== null);
