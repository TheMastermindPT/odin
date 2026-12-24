// facts/js-session.mjs: the JS/TS engine of a facts session (facts/session.mjs): one
// ast-grep for the whole repository (facts/ast-grep-find.mjs), asked for every file in one
// call (facts/js.mjs).
//
// Nothing stands in for it. With no usable ast-grep (none, one inside the repository, one
// too old, a program that is something else) a `required` engine throws one message with
// the reason and the install command (ast-grep-tool.mjs), so the run stops as a broken
// setup: never a missing test, never a pass. The comparison (facts/js-compare.mjs) takes
// an engine that is not required and reports it unavailable. It is looked for only when a
// JS/TS file is asked for.
//
// Importable: jsEngine, jsFacts.

import { astGrepNeeded } from "../ast-grep-tool.mjs";
import { findAstGrep, probeAstGrep } from "./ast-grep-find.mjs";
import { extOf, isJs, isToolFault, runJsFacts } from "./js.mjs";
import { blobOf, factsSession, newRun } from "./session.mjs";

const answerOf = (file) =>
	file.status === "ok" ? { status: "ok", file } : file;

/** The JS/TS engine for the repository at `root`: `configured` is the `facts.astGrep`
    entry, `env` the environment, `spawn` stands in for spawnToolSync in tests. */
export const jsEngine = ({ root, configured, env, spawn, required = true }) => {
	const stop = (why) => {
		if (required) throw new Error(astGrepNeeded(why));
	};
	const ask = (found, sources) => {
		const got = runJsFacts({
			bin: found.bin,
			sources: sources.map(({ key, path, text }) => ({
				key,
				ext: extOf(path),
				text,
			})),
			spawn,
		});
		const { why, calls, files } = got;
		const said =
			why !== undefined && isToolFault(why)
				? probeAstGrep(found.bin, spawn)
				: {};
		if (said.why !== undefined) stop(said.why);
		return {
			calls,
			...(why === undefined ? {} : { why: said.why ?? why }),
			files: new Map([...files].map(([key, file]) => [key, answerOf(file)])),
		};
	};
	let run;
	const runFor = () => {
		if (run === undefined) {
			const found = findAstGrep({ root, configured, env, spawn });
			if (found.why !== undefined) stop(found.why);
			run = newRun({
				found,
				unusable: found.why,
				ask: (sources) => ask(found, sources),
				// The grammar is the extension's: one text under two of them is two sources.
				keyOf: (path, source) => `${blobOf(source)}.${extOf(path)}`,
			});
		}
		return run;
	};
	return { reads: isJs, runFor };
};

/** A session of the JS/TS engine alone, its options jsEngine's. */
export const jsFacts = (options) => factsSession([jsEngine(options)]);
