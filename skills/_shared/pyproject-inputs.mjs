// pyproject-inputs.mjs: whether two pyproject.toml texts give a test run the same
// dependencies and settings. The file also holds settings of tools that neither an
// install nor a test run reads (linters, formatters, type checkers, release tools): a
// difference in those alone is no reason to refuse a linked `.venv` (reprove-links.mjs).
//
// Only the tables listed in UNREAD are left out. Any other difference counts, a table this
// module does not know among them; comments, key order and layout do not. A text that
// cannot be decoded or parsed (toml-subset.mjs) is never the same as another text.
//
// Importable (pure): samePyprojectInputs.

import { isTable, parseTomlSubset } from "./toml-subset.mjs";

/** The `[tool.<name>]` tables no package manager, build backend or test runner reads. */
const UNREAD = new Set([
	"bandit",
	"basedpyright",
	"black",
	"codespell",
	"commitizen",
	"deptry",
	"flake8",
	"importlinter",
	"interrogate",
	"isort",
	"mutmut",
	"mypy",
	"pylint",
	"pyright",
	"ruff",
	"towncrier",
	"vulture",
]);

/** A parsed value as plain JSON data, tables with sorted keys; a string and a bare scalar
    of the same text (`"1"`, `1`) stay apart. */
const plain = (value) => {
	if (typeof value === "string") return { string: value };
	if (Array.isArray(value)) return value.map(plain);
	if (!isTable(value)) return { bare: value.text };
	const keys = Object.keys(value).sort();
	return { table: keys.map((key) => [key, plain(value[key])]) };
};

/** `bytes` without its unread tables, as one comparable text; throws when it cannot be
    read. */
const inputsOf = (bytes) => {
	const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	const root = parseTomlSubset(text);
	if (root.tool === undefined || !isTable(root.tool))
		return JSON.stringify(plain(root));
	for (const name of UNREAD) delete root.tool[name];
	if (Object.keys(root.tool).length === 0) delete root.tool;
	return JSON.stringify(plain(root));
};

/** True when the pyproject.toml contents `a` and `b` (bytes) differ at most in tables no
    install or test run reads. */
export const samePyprojectInputs = (a, b) => {
	try {
		return inputsOf(a) === inputsOf(b);
	} catch {
		return false; // unreadable: the whole files are compared, and they differ
	}
};
