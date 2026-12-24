// pytest-call.ts: how a command starts pytest, read from its words, only when that is
// sure: `pytest` or `python -m pytest` is the program itself, or comes right after `uv
// run`, `poetry run`, `pdm run` or `hatch run`. A container, a script, coverage or an
// option of the launcher that is not known here (another folder, another Python) gives
// null: what runs there cannot be told from the words.
//
// Importable: pytestCallOf, PytestCall.

import { dirname } from "node:path";

/** Where `words` hold `pytest`, and the folders its venv may be in, from the root:
    `sure` when the first of them that is there is the one it runs from. */
export type PytestCall = {
	readonly at: number;
	readonly venvs: readonly string[];
	readonly sure: boolean;
};

type Words = readonly string[];

const PYTEST = /(?:^|[\\/])(?:pytest|py\.test)(?:\.exe)?$/i;
const PYTHON = /(?:^|[\\/])(?:python(?:\d+(?:\.\d+)?)?|py)(?:\.exe)?$/i;
// Python's options without a value, and the version `py` takes (`py -3.13`).
const PYTHON_FLAG = /^-(?:[bBdEIOPqsSuvx]+|\d(?:\.\d+)?)$/;

const UV_VALUE = /^--(?:with|extra|group)$/;
const UV_FLAG =
	/^(?:--(?:with|extra|group)=.+|--(?:frozen|locked|no-sync|all-extras|all-groups|dev|no-dev|quiet)|-q|--)$/;

/** Where the program of `uv run` is, after the options known here. */
const afterUvOptions = (words: Words): number => {
	let at = 2;
	for (;;) {
		const word = words[at] ?? "";
		if (UV_VALUE.test(word)) at += 2;
		else if (UV_FLAG.test(word)) at += 1;
		else return at;
	}
};

/** Each launcher: where its program is, and the root's folders its venv may be in (hatch
    keeps its own elsewhere). */
const LAUNCHERS: ReadonlyMap<
	string,
	{ readonly program: (words: Words) => number; readonly venvs: Words }
> = new Map([
	["uv", { program: afterUvOptions, venvs: [".venv"] }],
	["poetry", { program: () => 2, venvs: [".venv"] }],
	["pdm", { program: () => 2, venvs: [".venv"] }],
	["hatch", { program: () => 2, venvs: [] }],
]);

/** Where pytest is when the program at `first` is pytest or a Python that runs it. */
const pytestFrom = (words: Words, first: number): number | null => {
	const program = words[first] ?? "";
	if (PYTEST.test(program)) return first;
	if (!PYTHON.test(program)) return null;
	const rest = words.slice(first + 1);
	const flags = rest.findIndex((word) => !PYTHON_FLAG.test(word));
	const runs = rest[flags] === "-m" && rest[flags + 1] === "pytest";
	return runs ? first + 1 + flags + 1 : null;
};

/** The venv folders of a program written with a path (`.venv/bin/pytest`), or null. */
const venvsOfPath = (program: string): Words | null =>
	/[\\/]/.test(program)
		? [dirname(dirname(program.replaceAll("\\", "/")))]
		: null;

/** How `words` start pytest, or null when they do not, or when that is not sure. */
export const pytestCallOf = (words: Words): PytestCall | null => {
	const launcher = LAUNCHERS.get(words[0] ?? "");
	if (launcher && words[1] !== "run") return null;
	const first = launcher ? launcher.program(words) : 0;
	const at = pytestFrom(words, first);
	if (at === null) return null;
	const venvs = venvsOfPath(words[first] ?? "") ?? launcher?.venvs;
	return venvs
		? { at, venvs, sure: true }
		: { at, venvs: [".venv", "venv"], sure: false };
};
