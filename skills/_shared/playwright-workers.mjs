// playwright-workers.mjs: gives a Playwright run of a re-proof a number of workers that the
// computer has room for, where nobody chose one. The command may choose (`--workers`, `-j`),
// or the config it uses, which is read as text, never run: any word with "workers" in it or
// in a file it imports by a relative path counts, in code too. A config that takes settings
// from a package may set them there, so it counts as one that chooses, and so does a config
// that cannot be read. The option would beat the config, and a suite with `workers: 1` may
// need its tests one after the other.
//
// Importable: withBrowserWorkers.

import { readdirSync, statSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join, resolve } from "node:path";
import { filesFrom, isPlaywright } from "./electron-launch.mjs";
import { isDefaultName, withoutComments } from "./playwright-configs.mjs";

const GIVEN = /^(?:-j|--workers(?:=|$))/;
const CONFIG = /^(?:-c|--config(?:=|$))/;
const IMPORT = /\b(?:from|import|require)\s*\(?\s*(['"])([^'"\n]+)\1/g;
/** Modules that set no workers. */
const PLAIN = /^(?:\.|@playwright\/|dotenv(?:\/|$))/;

/** True when the config `file` sets the workers, or nobody can tell. */
const maySetWorkers = (file) =>
	!statSync(file, { throwIfNoEntry: false })?.isFile() ||
	[...filesFrom(file)].some(({ source }) => {
		const code = withoutComments(source);
		const modules = [...code.matchAll(IMPORT)].map(([, , name]) => name);
		return (
			/workers/i.test(code) ||
			modules.some((name) => !PLAIN.test(name) && !isBuiltin(name))
		);
	});

/** The configs a run in `runDir` with the words `rest` after `test` may use. */
const configsOf = (rest, runDir) => {
	const at = rest.findIndex((word) => CONFIG.test(word));
	if (at === -1)
		return readdirSync(runDir)
			.filter(isDefaultName)
			.map((name) => join(runDir, name));
	const [, given = rest[at + 1] ?? ""] = /=(.*)/.exec(rest[at]) ?? [];
	return [resolve(runDir, given)];
};

/** `command` as it runs in `runDir`: `{ args, said }`, with the workers of `limit` and the
    line that says so when it is a Playwright run for which nobody chose them, else, or
    when `limit` is null, `args` as given. */
export const withBrowserWorkers = (command, runDir, limit) => {
	if (limit === null) return { args: command };
	const at = command.findIndex(
		(word, i) => word === "test" && isPlaywright(command[i - 1] ?? ""),
	);
	const rest = command.slice(at + 1);
	const isChosen =
		at === -1 ||
		rest.some((word) => GIVEN.test(word)) ||
		configsOf(rest, runDir).some(maySetWorkers);
	if (isChosen) return { args: command };
	const args = command.toSpliced(at + 1, 0, `--workers=${limit.workers}`);
	return { args, said: limit.said };
};
