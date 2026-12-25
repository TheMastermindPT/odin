// facts/python.mjs: the Python facts adapter. One call of the project's own interpreter
// (`-I -S -B odin_facts.py`: isolated, no `site` so no `.pth` file or `sitecustomize`
// runs, no bytecode written, `ast` only, no project code imported) parses every source it
// is given and returns, per source, each test function and class with its lines, its
// skip/skipif/xfail/parametrize marks and its class nesting.
//
// Which interpreter runs, and the checks it passes first, is facts/python-find.mjs's.
//
// Answers are never guessed: an interpreter that
// crashes, cannot start, prints more than the buffer or prints no readable JSON makes the
// whole call `broken`; a source Python cannot parse is `broken` with the reason and the
// version (an old interpreter can reject new syntax), never a test that is absent; an
// aliased mark (`skip = pytest.mark.skip`, then `@skip`) or a name defined twice is
// `unsure`.
//
// Importable: runPythonFacts, pythonAnswer.

import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "odin_facts.py");
const TIMEOUT_MS = 60_000;
const MAX_BUFFER = 64 * 1024 * 1024;

const lastLine = (text) =>
	String(text ?? "")
		.trim()
		.split(/\r?\n/)
		.at(-1) ?? "";

const isAnswer = (value) =>
	value?.status === "ok" &&
	value.files !== null &&
	typeof value.files === "object";

/** The parsed answer of a finished call, or a broken one. */
const answerOf = (res) => {
	if (res.error?.code === "ENOBUFS")
		return { status: "broken", why: "output too large" };
	if (res.error) return { status: "broken", why: lastLine(res.error.message) };
	if (res.status !== 0)
		return {
			status: "broken",
			why: `python exited ${res.status}: ${lastLine(res.stderr) || "no message"}`,
		};
	try {
		const value = JSON.parse(lastLine(res.stdout));
		if (isAnswer(value)) return value;
	} catch {}
	return { status: "broken", why: "python printed no readable JSON" };
};

/** The facts of every `{ key, text }` source from one call of `python` (its launcher
    `args` first, `-3` for `py`): `{ status: "ok", python (its version), files: Map(key ->
    file facts) }`, or `{ status: "broken", why }`. `want` is what to read of each: its
    `tests`, or its `imports`. `spawn` stands in for spawnSync in tests. */
export const runPythonFacts = ({
	python,
	args = [],
	sources,
	cwd,
	want = "tests",
	spawn = spawnSync,
}) => {
	const input = JSON.stringify({
		want,
		sources: sources.map(({ key, text }) => ({ key, text })),
	});
	const answer = answerOf(
		spawn(python, [...args, "-I", "-S", "-B", SCRIPT], {
			cwd,
			input,
			encoding: "utf-8",
			maxBuffer: MAX_BUFFER,
			timeout: TIMEOUT_MS,
			windowsHide: true,
		}),
	);
	if (answer.status !== "ok") return answer;
	return {
		status: "ok",
		python: answer.python,
		files: new Map(Object.entries(answer.files)),
	};
};

const KIND_OF = {
	skip: "unconditional",
	xfail: "unconditional",
	skipif: "conditional",
};

/** The strongest skip of `marks`: unconditional over conditional over false. */
const strongest = (marks) => {
	const kinds = marks.map((mark) => KIND_OF[mark]).filter(Boolean);
	return (
		["unconditional", "conditional"].find((kind) => kinds.includes(kind)) ??
		false
	);
};

/** The classes enclosing a def of `chain`, outermost first. */
const enclosing = (file, chain) =>
	chain.map((_, i) =>
		file.classes.find(
			(c) =>
				c.name === chain[i] &&
				c.chain.join("::") === chain.slice(0, i).join("::"),
		),
	);

const idOf = (def) => [...def.chain, def.name].join("::");

/** The answer for one def: its lines and how it is skipped, or unsure on an alias. */
const defAnswer = (file, def, wanted) => {
	const classes = enclosing(file, def.chain).filter(Boolean);
	if ([def, ...classes].some((node) => node.aliased))
		return { status: "unsure", why: `an aliased mark decorates ${wanted}` };
	const marks = [
		...def.marks,
		...file.module_marks,
		...classes.flatMap((c) => [...c.marks, ...c.pytestmark]),
	];
	return {
		status: "ok",
		value: {
			found: true,
			lines: [def.start, def.end],
			skipped: strongest(marks),
		},
	};
};

/** What the facts of one file say of the test `title` (a pytest node id after `<path>::`,
    a `[…]` case id dropped): `{ status: "ok", value: { found, lines?, skipped? } }`, or
    unsure or broken with `why`. */
export const pythonAnswer = (file, title) => {
	if (file.status !== "ok") return { status: file.status, why: file.why };
	const wanted = title.split("[")[0];
	const defs = file.defs.filter((def) => idOf(def) === wanted);
	if (defs.length === 0) return { status: "ok", value: { found: false } };
	if (defs.length > 1)
		return {
			status: "unsure",
			why: `${wanted} is defined ${defs.length} times`,
		};
	return defAnswer(file, defs[0], wanted);
};
