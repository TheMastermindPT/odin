// reprove-groups.mjs: joins `odin reprove-red` calls into as few as is safe, for `odin
// preflight` (slice-preflight.mjs), `odin next` and `odin accept` (src/next-state.ts).
//
// Two calls are joined only when each of them would make the very same run: they name one
// test each in the same JavaScript/TypeScript test file, and every other word is the same
// (revisions, kind, slice, run folder, links, support files, variables, limits, runner).
// Such a runner gets the file, never the test (reprove-red.mjs selectionOf), so the whole
// file runs for each call, and the joined call reads every named test out of that one run.
// Nothing changes for a test: its neighbours, its time limit and what breaks its run are
// what they were (docs/design/both-halves.md, **Several tests in one call**).
//
// Never joined:
//   - tests of two files: they would run beside each other in one copy, and one that does
//     not load or crashes would take the other with it;
//   - pytest tests: each runs alone today. Beside others one may pass on the commit only
//     by what another left behind, and running them in reverse order does not show it;
//   - a call with no runner, which a person completes, and one that names no test.
//
// A joined line stays under MAX_LINE characters: cmd.exe (bin/odin.cmd) takes 8191, and
// the words a caller puts before it (`--slice-file`, `--repeat`) need room.
//
// Importable: groupedLines, joinedLines, MAX_LINE.

import { isJs } from "./runners.mjs";
import { shellLine, shellWords } from "./shell-word.mjs";

/** The most characters of a joined line; a single test's own line may be longer. */
export const MAX_LINE = 6000;

/** The call of `line` when it may be joined: its words before and after its one `--test`
    value, that value, and the `key` two calls share when they make the same run; else
    null. */
const joinable = (line) => {
	const words = shellWords(line);
	const own = words.slice(0, Math.max(words.indexOf("--"), 0));
	const at = own.indexOf("--test");
	if (at === -1 || at !== own.lastIndexOf("--test")) return null;
	const test = own[at + 1] ?? "";
	const [path] = test.split("::");
	if (!isJs(path)) return null;
	const [before, after] = [words.slice(0, at), words.slice(at + 2)];
	return { before, after, test, key: JSON.stringify([path, before, after]) };
};

/** The line of the call `call` with `tests` as its named tests. */
const lineOf = ({ before, after }, tests) =>
	shellLine([...before, ...tests.flatMap((id) => ["--test", id]), ...after]);

/** The line of each test of the joinable `calls` of one key, by the test: the same one for
    all, or as many as MAX_LINE needs. */
const joined = (calls) => {
	const [first] = calls;
	const parts = [];
	for (const test of new Set(calls.map((call) => call.test))) {
		const part = parts.at(-1);
		const isRoom =
			part !== undefined && lineOf(first, [...part, test]).length <= MAX_LINE;
		if (isRoom) part.push(test);
		else parts.push([test]);
	}
	return new Map(
		parts.flatMap((tests) => {
			const line = lineOf(first, tests);
			return tests.map((test) => [test, line]);
		}),
	);
};

/** For each of the calls `lines` (the words after `odin reprove-red`, as shellLine writes
    them), in their order, the line to run for it: joined with the others that make the
    same run (see the header), else itself. */
export const joinedLines = (lines) => {
	const groups = Map.groupBy(
		lines.map((line) => ({ line, ...joinable(line) })),
		({ line, key }) => key ?? line,
	);
	const all = new Map();
	for (const calls of groups.values()) {
		const byTest = calls[0].key === undefined ? null : joined(calls);
		for (const { line, test } of calls)
			all.set(line, byTest?.get(test) ?? line);
	}
	return lines.map((line) => all.get(line));
};

/** The calls `lines` as few as is safe, each joined one in the place of its first. */
export const groupedLines = (lines) => [...new Set(joinedLines(lines))];
