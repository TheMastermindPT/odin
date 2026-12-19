// _code-names.mjs: names of code that look like secret files, for the secret-read guard
// (_secret-read-targets.mjs). Pure string work: no file system.
//
//   code name     a chain of identifiers as a program writes it (`runner.env`,
//                 `flagged[0].key`, `this.#last?.key`, `...env`): no slash, dash or `$`,
//                 and never a name starting with one dot (`.env`)
//   code command  a command that runs its heredoc body as Python or JavaScript, where an
//                 unquoted name is never a file name. A shell is not one: there every
//                 bare word may be a file.
//   env object    `process.env` and its like: the environment itself, on any command line
//
// The guard still looks whether a file of that name exists, so none of these opens one
// that is there.
//
// Importable: isCodeName, isEnvObject, runsCode.

const STEP = String.raw`[A-Za-z_]\w*(?:\[\w*\])*`;
const CODE_NAME = new RegExp(
	String.raw`^(?:\.{3}${STEP}|${STEP}\??\.#?${STEP})(?:\??\.#?${STEP})*$`,
);
const ENV_OBJECT = /^(?:\.{3})?(?:process|import\.meta|Deno|Bun)\.env$/;
const CODE_COMMAND =
	/^(?:.*[\\/])?(?:python[\d.]*|py|node|deno|bun)(?:\.exe)?$/i;

/** True when `word` reads as a chain of identifiers, not as a file. */
export const isCodeName = (word) => CODE_NAME.test(word);

/** True when `word` is the environment object of a program. */
export const isEnvObject = (word) => ENV_OBJECT.test(word);

/** True when the command `name` runs its stdin as Python or JavaScript. */
export const runsCode = (name) => name !== null && CODE_COMMAND.test(name);
