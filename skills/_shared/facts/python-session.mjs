// facts/python-session.mjs: the Python facts of one run, asked for file by file, fetched
// in as few interpreter calls as can be: one per interpreter, unless a file nobody queued
// is asked for after that call (then one more, for it and whatever else is queued).
//
// Each test file's interpreter is looked up from its folder (facts/python-find.mjs) under
// `venvRoot`, once per folder. Before the first call to an interpreter, every queued
// provider is read (`queue(() => [{ path, source }])`: the slice's changed test files of
// both sides), so their files go in that call. Facts are cached by interpreter and git
// blob, so a file the same on both sides is parsed once.
//
// A file's facts are `{ status: "ok", file }`, `{ status: "unavailable", why }` (no
// usable interpreter) or `{ status: "broken", why }` (Python cannot parse it, or the call
// crashed or printed nothing readable). `note(path, why)` keeps what a reader of the run
// must be told (a scanner answer used, a broken file), once per path and reason.
//
// Importable: pythonFacts.

import { createHash } from "node:crypto";
import { posix } from "node:path";
import { runPythonFacts } from "./python.mjs";
import { findInterpreter } from "./python-find.mjs";

/** The git blob id of `text`. */
export const blobOf = (text) =>
	createHash("sha1")
		.update(`blob ${Buffer.byteLength(text)}\0`)
		.update(text)
		.digest("hex");

const folderOf = (path) => posix.dirname(path).replace(/^\.$/, "");

/** One interpreter's record: its choice, its cache, and what its calls did. */
const runOf = (found) => ({
	found,
	cache: new Map(),
	pending: new Map(),
	calls: 0,
	ms: 0,
	status: found.python === undefined ? "unavailable" : "ok",
	why: found.python === undefined ? found.why : undefined,
	python: undefined,
});

/** Runs one call for the pending sources of `run`, caching an answer for each. */
const call = (run, { root, spawn }) => {
	const sources = [...run.pending].map(([key, text]) => ({ key, text }));
	run.pending.clear();
	const started = performance.now();
	const facts = runPythonFacts({
		python: run.found.python,
		args: run.found.args,
		cwd: root,
		sources,
		spawn,
	});
	run.calls++;
	run.ms += Math.round(performance.now() - started);
	if (facts.status !== "ok") {
		run.status = "broken";
		run.why = facts.why;
	} else run.python = facts.python;
	for (const { key } of sources) {
		const file = facts.status === "ok" ? facts.files.get(key) : undefined;
		run.cache.set(key, answerOf(facts, file));
	}
};

const LEFT_OUT = { status: "broken", why: "the answer left this file out" };

/** A file's facts from a finished call's answer `facts`. */
const answerOf = (facts, file) => {
	if (facts.status !== "ok") return { status: "broken", why: facts.why };
	if (file === undefined) return LEFT_OUT;
	return file.status === "ok"
		? { status: "ok", file }
		: { status: "broken", why: file.why };
};

/** The facts session of one run over the repository at `root`: venvs are looked up under
    `venvRoot` (default `root`), `configured` is the `facts.python` entry, `env` the
    environment, `spawn` stands in for spawnSync in tests. */
export const pythonFacts = ({
	root,
	venvRoot = root,
	configured,
	env = process.env,
	spawn,
}) => {
	const choices = new Map();
	const runs = new Map();
	const providers = [];
	const notes = new Map();

	/** The interpreter run for a test file at `path` (shared by every folder that finds
	    the same interpreter). */
	const runFor = (path) => {
		const folder = folderOf(path);
		if (!choices.has(folder)) {
			const found = findInterpreter({
				root: venvRoot,
				folder,
				configured,
				env,
			});
			const key = found.python ?? `none:${found.why}`;
			if (!runs.has(key)) runs.set(key, runOf(found));
			choices.set(folder, runs.get(key));
		}
		return choices.get(folder);
	};

	const enqueue = (path, source) => {
		const run = runFor(path);
		const key = blobOf(source);
		if (run.found.python !== undefined && !run.cache.has(key))
			run.pending.set(key, source);
	};

	const drain = () => {
		for (const provider of providers.splice(0))
			for (const { path, source } of provider()) enqueue(path, source);
	};

	return {
		/** Queue a provider of `{ path, source }` files for the first call. */
		queue: (provider) => {
			providers.push(provider);
		},
		/** The interpreter a test file at `path` runs under (findInterpreter's answer). */
		interpreterFor: (path) => runFor(path).found,
		/** The facts of the file at `path` holding `source` (see the header). */
		factsOf: (path, source) => {
			const run = runFor(path);
			if (run.found.python === undefined)
				return { status: "unavailable", why: run.found.why };
			const key = blobOf(source);
			if (!run.cache.has(key)) {
				drain();
				run.pending.set(key, source);
				call(run, { root, spawn });
			}
			return run.cache.get(key);
		},
		note: (path, why) => {
			notes.set(JSON.stringify([path, why]), { path, why });
		},
		/** What a reader of the run must be told, in the order first met. */
		notes: () => [...notes.values()],
		/** The record of the interpreter for `path`: `{ found, status, why, python, calls,
		    ms }`. */
		runOf: (path) => runFor(path),
	};
};
