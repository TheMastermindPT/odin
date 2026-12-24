// facts/python-session.mjs: the Python engine of a facts session (facts/session.mjs), and
// a session of Python alone.
//
// Each test file's interpreter is looked up from its folder (facts/python-find.mjs) under
// `venvRoot`, once per folder; folders that find the same one share its calls. A file
// Python cannot parse is broken with the reason, and so is every file of a call that
// crashed or printed nothing readable.
//
// Importable: pythonEngine, pythonFacts.

import { posix } from "node:path";
import { isPython } from "../test-titles.mjs";
import { runPythonFacts } from "./python.mjs";
import { findInterpreter } from "./python-find.mjs";
import { blobOf, factsSession, newRun } from "./session.mjs";

const folderOf = (path) => posix.dirname(path).replace(/^\.$/, "");

/** One interpreter call as the session reads it. */
const ask = (found, { root, spawn }, sources) => {
	const facts = runPythonFacts({
		python: found.python,
		args: found.args,
		cwd: root,
		sources: sources.map(({ key, text }) => ({ key, text })),
		spawn,
	});
	if (facts.status !== "ok") {
		const broken = { status: "broken", why: facts.why };
		return {
			why: facts.why,
			files: new Map(sources.map(({ key }) => [key, broken])),
		};
	}
	const files = [...facts.files].map(([key, file]) => [
		key,
		file.status === "ok"
			? { status: "ok", file }
			: { status: "broken", why: file.why },
	]);
	return { files: new Map(files), python: facts.python };
};

/** The Python engine for the repository at `root`: venvs are looked up under `venvRoot`
    (default `root`), `configured` is the `facts.python` entry, `env` the environment,
    `spawn` stands in for spawnSync in tests. */
export const pythonEngine = ({
	root,
	venvRoot = root,
	configured,
	env = process.env,
	spawn,
}) => {
	const choices = new Map();
	const runs = new Map();
	const runFor = (path) => {
		const folder = folderOf(path);
		if (!choices.has(folder)) {
			const found = findInterpreter({
				root: venvRoot,
				folder,
				configured,
				env,
			});
			const unusable = found.python === undefined ? found.why : undefined;
			const key = found.python ?? `none:${found.why}`;
			if (!runs.has(key))
				runs.set(
					key,
					newRun({
						found,
						unusable,
						ask: (sources) => ask(found, { root, spawn }, sources),
						keyOf: (_path, source) => blobOf(source),
					}),
				);
			choices.set(folder, runs.get(key));
		}
		return choices.get(folder);
	};
	return { reads: isPython, runFor };
};

/** A session of the Python engine alone, its options pythonEngine's. */
export const pythonFacts = (options) => factsSession([pythonEngine(options)]);
