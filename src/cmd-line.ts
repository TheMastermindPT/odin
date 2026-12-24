// cmd-line.ts: a call through bin/odin.cmd that cmd.exe cut. PowerShell and cmd start a
// `.cmd` file through cmd.exe, which ends a command at its first line break: the rest of
// the text never becomes an argument, and nothing says so. An answer of several lines
// would arrive as its first line. bin/odin.cmd therefore hands over the whole line that
// cmd.exe was started with (`ODIN_CMD_LINE`), and a call with more text behind a line
// break is refused before any command runs. The line is not read for the lost arguments:
// what cmd.exe makes of quotes, `%` and `^` cannot be repeated safely.
// `odin` counts anywhere before the break, not only as the first word: a call refused
// without need is seen, and a cut one is not.
// Left as it is on purpose: a script of someone else's (`tool.cmd`) that calls odin. When
// `odin` stands in the text it was given before a line break, its odin call is refused
// without need; when it does not, what cmd.exe cut from the script's own arguments cannot
// be seen here.
//
// Importable: isCut, takeCut, cutError.

import { fileURLToPath } from "node:url";
import { UsageError } from "./contract.ts";

const VARIABLE = "ODIN_CMD_LINE";
const ODIN = fileURLToPath(new URL("../bin/odin", import.meta.url));

/** The word `odin` or `odin.cmd`, also behind a folder. */
const CALL = /(?:^|[\s"'\\/&|(@])odin(?:\.cmd)?(?=["'\s]|$)/i;

/** Whether `line`, with which cmd.exe was started, calls odin and goes on after its
    first line break. */
export const isCut = (line: string | undefined): boolean => {
	const [before = "", ...after] = (line ?? "").split(/[\r\n]/);
	return CALL.test(before) && after.some((text) => /[^\s"]/.test(text));
};

/** Whether the call that `env` comes from was cut. The line is taken out of `env`, so no
    program that odin starts gets it. */
export const takeCut = (env: NodeJS.ProcessEnv): boolean => {
	const line = env[VARIABLE];
	delete env[VARIABLE];
	return isCut(line);
};

/** Why a cut call is refused, and the ways that work. */
export const cutError = (): UsageError =>
	new UsageError(
		"the call has a line break in it, and cmd.exe dropped all that follows it; nothing was run",
		{
			detail: [
				"odin run: write the answer to a UTF-8 file and give --answer-file=<path> in place of --answer=<text>",
				`any other command: call it from Git Bash, or from PowerShell with node "${ODIN}"`,
			],
		},
	);
