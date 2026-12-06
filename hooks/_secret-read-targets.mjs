// _secret-read-targets.mjs — what a tool call would read, for the secret-read guard
// (guard-secret-reads.mjs). Pure string work: no file system, no subprocess, so the
// guard's fast path stays cheap.
//
//   Read, Edit, MultiEdit, NotebookEdit   `file_path` / `notebook_path` (a file)
//   Grep                                  `path` (a file) and `glob` (a pattern)
//   Bash, PowerShell                      the words of `command` (shellWords), each
//                                         marked `moved` when a directory change
//                                         (`cd`, `pushd`, `Set-Location`, …) comes
//                                         before it in command position
//
// Importable: targetsOf, globSecretKind.

const FILE_TOOLS = new Set(["Read", "Edit", "MultiEdit", "NotebookEdit"]);
const SHELL_TOOLS = new Set(["Bash", "PowerShell"]);

// Shell operators split words outside quotes: `;`, `|`, `||`, `&&`, `&`, `(`, `)`, `<`,
// `>`, `>>`, `2>` (its `2` is a harmless word) and line breaks.
const OPERATORS = new Set([";", "|", "&", "(", ")", "<", ">", "\n", "\r"]);
// The operators after which the next word is a command name.
const COMMAND_STARTS = new Set([";", "|", "&", "(", "\n", "\r"]);
// The words after which the next word is still a command name.
const COMMAND_PREFIXES = new Set([
	"if",
	"then",
	"else",
	"elif",
	"do",
	"while",
	"until",
	"{",
	"!",
	"time",
	"exec",
	"command",
]);
// A command that changes the shell's folder (PowerShell's in any case).
const CWD_CHANGE =
	/^(?:cd|pushd|popd|chdir|set-location|sl|push-location|pop-location)$/i;
const QUOTES = new Set(["'", '"']);
const SPACE = /\s/;

/** Ends the word being read in `state` ({ words, word, quote, atCommand, moved }), if
    there is one: each word records whether a directory change came before it. */
const endWord = (state) => {
	if (state.word === null) return;
	state.words.push({ word: state.word, moved: state.moved });
	if (state.atCommand && CWD_CHANGE.test(state.word)) state.moved = true;
	state.atCommand = state.atCommand && COMMAND_PREFIXES.has(state.word);
	state.word = null;
};

/** One character inside quotes: the closing quote ends them, anything else is text. */
const readQuoted = (state, ch) => {
	if (ch === state.quote) state.quote = null;
	else state.word += ch;
};

/** One character outside quotes: a quote opens, a space or operator ends the word. */
const readBare = (state, ch) => {
	if (QUOTES.has(ch)) {
		state.quote = ch;
		state.word ??= "";
	} else if (SPACE.test(ch) || OPERATORS.has(ch)) {
		endWord(state);
		if (COMMAND_STARTS.has(ch)) state.atCommand = true;
	} else state.word = (state.word ?? "") + ch;
};

/** The words of a shell command (`{ word, moved }`) with their quotes removed, split on
    whitespace and the shell operators outside quotes. An unclosed quote runs to the
    end. */
const shellWords = (command) => {
	const state = {
		words: [],
		word: null,
		quote: null,
		atCommand: true,
		moved: false,
	};
	for (const ch of command)
		(state.quote === null ? readBare : readQuoted)(state, ch);
	endWord(state);
	return state.words;
};

// `--flag=<value>` and `-flag=<value>`: the value is a path too.
const FLAG_VALUE = /^--?[^=\s]+=(.+)$/;

/** The words of `command` that could name a file: each word, and the value of a
    `--flag=` or `-flag=` word, split by whether a word holds whitespace. Such a word
    was one quoted argument: usually a message (`-m "guard .env reads"`), sometimes a
    path with a space (`cat "a b/.env"`), so it goes to `spaced`, which the guard
    checks against the disk instead of by name alone. */
const shellPaths = (command) => {
	const words = shellWords(command)
		.flatMap((item) => {
			const value = FLAG_VALUE.exec(item.word)?.[1];
			return value === undefined ? [item] : [item, { ...item, word: value }];
		})
		.filter((item) => item.word !== "");
	return {
		plain: words.filter((item) => !SPACE.test(item.word)),
		spaced: words.filter((item) => SPACE.test(item.word)),
	};
};

// File-name patterns that pick secret files, each with its kind, and the ones that
// pick only safe files even though a secret pattern also takes them.
const SECRET_GLOBS = [
	["env file", [".env*", "*.env"]],
	["key or certificate file", ["*.pem", "*.key", "*.p12", "*.pfx", "*.jks"]],
	["SSH private key", ["id_rsa*", "id_dsa*", "id_ecdsa*", "id_ed25519*"]],
	["credentials file", [".netrc", "_netrc", ".pypirc", ".git-credentials"]],
];
// The same templates isEnvFile exempts (source-vocab.mjs ENV_TEMPLATE_RE), in both
// the `.env*.<ext>` and the `*.env.<ext>` shapes.
const TEMPLATE_EXTS = ["example", "sample", "template", "dist"];
const SAFE_GLOBS = [
	...TEMPLATE_EXTS.flatMap((ext) => [`.env*.${ext}`, `*.env.${ext}`]),
	"*.pub",
];

/** A file-name pattern as a regex over a glob's own text (`*` takes anything,
    a `*` in that text included), in any case. */
const patternOf = (glob) =>
	new RegExp(
		`^${glob.replace(/[.+^${}()|[\]\\?]/g, "\\$&").replaceAll("*", ".*")}$`,
		"i",
	);
const SECRET_PATTERNS = SECRET_GLOBS.flatMap(([kind, globs]) =>
	globs.map((glob) => [kind, patternOf(glob)]),
);
const SAFE_PATTERNS = SAFE_GLOBS.map(patternOf);

// A glob of many `{a,b}` groups grows fast; past this many forms the rest is left out.
const MAX_FORMS = 1000;

/** `glob` with each simple (not nested) `{a,b}` group expanded, at most MAX_FORMS. */
const expandBraces = (glob) => {
	const forms = [];
	const pending = [glob];
	while (pending.length > 0 && forms.length < MAX_FORMS) {
		const next = pending.pop();
		const group = /\{([^{}]*)\}/.exec(next);
		if (group === null) forms.push(next);
		else
			for (const alt of group[1].split(","))
				pending.push(
					next.slice(0, group.index) +
						alt +
						next.slice(group.index + group[0].length),
				);
	}
	return forms;
};

/** The kind of secret file a Grep `glob` picks by name, or null when it picks none. */
export const globSecretKind = (glob) => {
	for (const form of expandBraces(glob)) {
		const slashed = form.replaceAll("\\", "/");
		const base = slashed.slice(slashed.lastIndexOf("/") + 1);
		if (SAFE_PATTERNS.some((re) => re.test(base))) continue;
		const hit = SECRET_PATTERNS.find(([, re]) => re.test(base));
		if (hit) return hit[0];
	}
	return null;
};

const isText = (value) => typeof value === "string" && value !== "";

/** What a tool call would read: `files` (paths a tool opens, checked by their real
    path too), `words` (shell words `{ word, moved }`, checked as written and by their
    real path), `spaced` (the same for quoted shell words holding whitespace, a hit
    only when that file exists) and `globs` (Grep patterns). A field that is not a
    non-empty string adds nothing. */
export const targetsOf = (toolName, input) => {
	const targets = { files: [], words: [], spaced: [], globs: [] };
	if (FILE_TOOLS.has(toolName))
		targets.files.push(
			...[input.file_path, input.notebook_path].filter(isText),
		);
	if (toolName === "Grep") {
		if (isText(input.path)) targets.files.push(input.path);
		if (isText(input.glob)) targets.globs.push(input.glob);
	}
	if (SHELL_TOOLS.has(toolName) && isText(input.command)) {
		const { plain, spaced } = shellPaths(input.command);
		targets.words.push(...plain);
		targets.spaced.push(...spaced);
	}
	return targets;
};
