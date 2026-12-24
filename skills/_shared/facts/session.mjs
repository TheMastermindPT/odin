// facts/session.mjs: the test facts of one run, asked for file by file, fetched in as few
// calls of each language's tool as can be: one per tool, unless a file nobody queued is
// asked for after that call (then one more, for it and whatever else is queued).
//
// A session holds one engine per language (facts/python-session.mjs, facts/js-session.mjs):
//
//   { reads(path), runFor(path) }
//
// `runFor` gives the record of the tool that reads the file at `path` (newRun): `found`,
// what was chosen (its `why` when nothing is usable), `ask(sources)`, one call for `[{ key,
// path, text }]`, and `keyOf(path, source)`. Nothing is looked for before a file of that
// language is asked for: files are queued unread, and wait.
//
// Before the first call every queued provider is read (`queue(() => [{ path, source }])`:
// the slice's changed test files of both sides), so their files go in that call. Facts are
// cached by key, so a file the same on both sides is read once.
//
// A file's facts are `{ status: "ok", file }`, `{ status: "unavailable", why }` (no usable
// tool), or `{ status: "broken" | "unsure", why }` (the tool cannot read it, or the call
// failed). `note(path, why)` keeps what a reader of the run must be told, once per path and
// reason. A file of no engine (`reads` false) is the text scanner's (repo-view.mjs).
//
// Importable: blobOf, newRun, factsSession.

import { createHash } from "node:crypto";

/** The git blob id of `text`. */
export const blobOf = (text) =>
	createHash("sha1")
		.update(`blob ${Buffer.byteLength(text)}\0`)
		.update(text)
		.digest("hex");

/** The record of one tool: its choice, its cache, and what its calls did. `unusable` is why
    it can answer nothing, left out for one that can. */
export const newRun = ({ found, unusable, ask, keyOf }) => ({
	found,
	ask,
	keyOf,
	cache: new Map(),
	pending: new Map(),
	calls: 0,
	ms: 0,
	status: unusable === undefined ? "ok" : "unavailable",
	why: unusable,
});

const LEFT_OUT = { status: "broken", why: "the answer left this file out" };

/** One call for the pending sources of `run`, an answer cached for each. */
const call = (run) => {
	const sources = [...run.pending.values()];
	run.pending.clear();
	const started = performance.now();
	const { why, files, calls = 1, ...said } = run.ask(sources);
	run.calls += calls;
	run.ms += Math.round(performance.now() - started);
	if (why !== undefined) Object.assign(run, { status: "broken", why });
	Object.assign(run, said);
	for (const { key } of sources) run.cache.set(key, files.get(key) ?? LEFT_OUT);
};

/** The facts session over `engines` (see the header). */
export const factsSession = (engines) => {
	const providers = [];
	const waiting = new Map(engines.map((engine) => [engine, []]));
	const notes = new Map();
	const engineOf = (path) => engines.find((engine) => engine.reads(path));

	const add = (engine, { path, source }) => {
		const run = engine.runFor(path);
		const key = run.keyOf(path, source);
		if (!run.cache.has(key)) run.pending.set(key, { key, path, text: source });
	};

	/** Reads the queued providers, and makes the files of `engine` ready for its call. */
	const drain = (engine) => {
		for (const provider of providers.splice(0))
			for (const file of provider()) {
				const own = engineOf(file.path);
				if (own !== undefined) waiting.get(own).push(file);
			}
		for (const file of waiting.get(engine).splice(0)) add(engine, file);
	};

	return {
		/** True when the facts, and not the text scanner, answer for a file at `path`. */
		reads: (path) => engineOf(path) !== undefined,
		/** Queue a provider of `{ path, source }` files for the first call. */
		queue: (provider) => {
			providers.push(provider);
		},
		/** The facts of the file at `path` holding `source` (see the header). */
		factsOf: (path, source) => {
			const engine = engineOf(path);
			const run = engine.runFor(path);
			if (run.status === "unavailable")
				return { status: "unavailable", why: run.why };
			const key = run.keyOf(path, source);
			if (!run.cache.has(key)) {
				drain(engine);
				add(engine, { path, source });
				call(run);
			}
			return run.cache.get(key);
		},
		note: (path, why) => {
			notes.set(JSON.stringify([path, why]), { path, why });
		},
		/** What a reader of the run must be told, in the order first met. */
		notes: () => [...notes.values()],
		/** The record of the tool for `path`: `{ found, status, why, calls, ms }`, and what
		    its language adds (`python`, the interpreter's version). */
		runOf: (path) => engineOf(path).runFor(path),
	};
};
