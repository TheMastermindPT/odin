// _code-names.mjs: names of code that look like secret files, for the secret-read guard
// (_secret-read-targets.mjs). Pure string work: no file system.
//
//   code name     a chain of identifiers as a program writes it (`runner.env`,
//                 `flagged[0].key`, `this.#last?.key`, `...env`): no slash, dash or `$`,
//                 and never a name starting with one dot (`.env`)
//   program       a heredoc body `python` or `node` reads. A name in it is code only
//                 where it is written as code every time: after `(`, `!`, `return`, ...
//                 or before `is`, `==`, ... (attributesOf). On a line of its own, after
//                 another word (`cat server.key`), in quotes or in backticks it may be a
//                 file, so it is not code.
//   env object    `process.env` and its like: the environment itself, on any command line
//
// The guard still looks whether a file of that name exists, so none of these opens one
// that is there.
//
// Importable: isCodeName, isEnvObject, isProgram, attributesOf.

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

/** True when the command `name` is one whose heredoc may be Python or JavaScript. */
export const isProgram = (name) => name !== null && CODE_COMMAND.test(name);

// A chain of identifiers anywhere in a text, longest first.
const CHAIN = new RegExp(String.raw`(?:\.{3})?${STEP}(?:\??\.#?${STEP})*`, "g");
// What only code writes right before or right after a name, on its line. Left out on
// purpose, since data and shell lines have them too: `:`, `,`, `;`, `&`, `|`, `<`, `)`
// and a lone `=` before the name.
const CODE_BEFORE =
	/(?:[(![+?]|[=!]==?|=>|(?:^|[^\w$.])(?:return|if|elif|else|while|not|and|or|await|typeof|yield))[ \t]*$/;
const CODE_AFTER =
	/^[ \t]*(?:\[|[=!]=|=(?!=)|\?[^.]|(?:is|not|in|and|or|if|else)(?![\w$]))/;
// How far from a name its neighbours are looked for.
const NEAR = 12;

/** True when the name at `[start, end)` of `body` is written as code there. */
const writtenAsCode = (body, start, end) =>
	body.startsWith("...", start) ||
	CODE_BEFORE.test(body.slice(Math.max(0, start - NEAR), start)) ||
	CODE_AFTER.test(body.slice(end, end + NEAR));

/** The names of code in a program `body` that are written as code every time they
    occur, so none of them can be a file the program is given. */
export const attributesOf = (body) => {
	const code = new Set();
	const other = new Set();
	for (const { 0: name, index } of body.matchAll(CHAIN)) {
		if (!isCodeName(name)) continue;
		const set = writtenAsCode(body, index, index + name.length) ? code : other;
		set.add(name);
	}
	return new Set([...code].filter((name) => !other.has(name)));
};
