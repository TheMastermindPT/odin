// _read-only-tools.mjs: the commands of the subagent Bash allowlist (_shared.mjs) that
// read or write by what follows their name, judged on their words (_bash-words.mjs):
//
//   find           no action that runs a program, deletes or writes a file (-exec,
//                  -execdir, -ok, -okdir, -delete, -fprint, -fprint0, -fprintf, -fls)
//   awk            only the options -F and -v, a program written in the command that
//                  names no `system`, `|`, `>` (`||` and `>=` are fine) or `@`, and no
//                  option after it (`-i inplace` rewrites its files)
//   git branch     its listing forms: known listing flags only, and a name only after a
//                  flag that makes it a pattern or a commit (`git branch x` makes a branch)
//   git worktree   `list` only
//
// Anything not known to read is refused. Each has the `test(text, words)` shape of the
// allowlist's regular expressions; `words` is null when they cannot be told.
//
// Importable: FIND_READS, AWK_READS, BRANCH_LISTS, WORKTREE_LISTS.

const startsWith = (words, ...names) =>
	words !== null && names.every((name, at) => words[at] === name);

const FIND_ACTION = /^-(?:exec|execdir|ok|okdir|delete|fprint0?|fprintf|fls)$/;

export const FIND_READS = {
	test: (_text, words) =>
		startsWith(words, "find") && !words.some((word) => FIND_ACTION.test(word)),
};

// What lets an awk program run a command or write a file: `@` calls a function by a name
// in a variable (gawk), or loads an extension.
const AWK_ACTS = /\bsystem\b|(?<!\|)\|(?!\|)|>(?!=)|@/;
const AWK_VALUE_OPTION = /^-[Fv]/;

/** The index of an awk call's program among its words, past its -F and -v options (each
    value joined or the next word). */
const awkProgramAt = (words) => {
	let at = 1;
	while (AWK_VALUE_OPTION.test(words[at] ?? ""))
		at += words[at].length === 2 ? 2 : 1;
	return at;
};

export const AWK_READS = {
	test: (_text, words) => {
		if (!startsWith(words, "awk")) return false;
		const [program, ...operands] = words.slice(awkProgramAt(words));
		return (
			program !== undefined &&
			![program, ...operands].some((word) => /^-./.test(word)) &&
			!AWK_ACTS.test(program)
		);
	},
};

// The flags that put `git branch` in its listing mode, so a name after them is a pattern
// or a commit, and the ones that only shape a listing.
const LIST_MODE = /^--(?:list|(?:no-)?(?:contains|merged)|points-at)(?:=|$)/;
const LIST_SHAPE =
	/^(?:-[arv]+|--(?:all|remotes|verbose|show-current|ignore-case|(?:no-)?(?:color|column|abbrev)|(?:sort|format|color|column|abbrev)=.*))$/;

export const BRANCH_LISTS = {
	test: (_text, words) => {
		if (!startsWith(words, "git", "branch")) return false;
		const args = words.slice(2);
		const flags = args.filter((word) => word.startsWith("-"));
		return (
			flags.every((flag) => LIST_MODE.test(flag) || LIST_SHAPE.test(flag)) &&
			(flags.length === args.length ||
				flags.some((flag) => LIST_MODE.test(flag)))
		);
	},
};

export const WORKTREE_LISTS = {
	test: (_text, words) => startsWith(words, "git", "worktree", "list"),
};
