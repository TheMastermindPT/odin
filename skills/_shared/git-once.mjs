// git-once.mjs: within one read-only command, each question about the history is asked of
// git once. `odin next` and `odin status` judge every slice by the same few commits, and a
// git process costs more than all the rest of them.
//
// Answers are kept only while askingOnce runs, never for the process: a name (`main`, `HEAD`)
// can move between two commands, and `odin run` makes many. So a command opens it around
// reads alone, with no commit, checkout, fetch or wait inside. `run` must not be async.
//
// Kept are the answers of READS, which the commits and names of the repository alone decide.
// Anything that reads the files of a worktree is asked each time, and so is what failed.
// The folder git runs in and git's own variables (GIT_DIR, GIT_NO_REPLACE_OBJECTS) are part
// of the question.
//
// Importable: askingOnce, isAskingOnce, askOnce.

const READS = new Set(["log", "merge-base", "rev-list", "rev-parse"]);

/** The answers of the command that runs now, or null outside one. */
let kept = null;

/** What `run()` returns, each question in it asked once. A call inside another shares the
    answers of the outer one. */
export const askingOnce = (run) => {
	if (kept !== null) return run();
	kept = new Map();
	try {
		return run();
	} finally {
		kept = null;
	}
};

/** True while askingOnce runs. */
export const isAskingOnce = () => kept !== null;

/** git's subcommand in `args`, after the options of git itself. */
const subcommandOf = (args) =>
	args.find((arg, i) => !arg.startsWith("-") && args[i - 1] !== "-c");

/** True for an answer: success, or the plain no of `merge-base --is-ancestor`. */
const isAnswer = ({ status }, args) =>
	status === 0 || (status === 1 && args.includes("--is-ancestor"));

const gitVariables = () =>
	Object.entries(process.env).filter(([name]) => /^GIT_/i.test(name));

/** What `ask()` returns, the result (with its `status`) of `git ...args` run in `cwd`; inside
    askingOnce, the one it returned for the same question before. */
export const askOnce = (cwd, args, ask) => {
	if (kept === null || !READS.has(subcommandOf(args))) return ask();
	const question = JSON.stringify([cwd, args, gitVariables()]);
	const known = kept.get(question);
	if (known !== undefined) return known;
	const result = ask();
	if (isAnswer(result, args)) kept.set(question, result);
	return result;
};
