// reprove-vitest.mjs: which Vitest config holds the tests of a re-proof, asked of Vitest
// itself. Real configs are code, so their text (vitest-configs.mjs, for a command that runs
// nothing) often cannot tell. A re-proof runs the project's code in its clean copy anyway, so
// after a run that collected no test in a file, `vitest list --filesOnly` is asked there, once
// for each other config of the run folder (Vitest 2.1 and later; an earlier one gives no
// answer). One config that holds every file is used. Of several, the ones named for mutation
// runs are left out; when more than one is left none is chosen: the red could then rest on a
// setup nobody meant.
//
// Importable: secondCommand, withConfig.

import { readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { uncollectedIn } from "./reprove-junit.mjs";
import { spawnToolSync } from "./spawn-tool.mjs";
import { configsOf } from "./vitest-configs.mjs";

const VITEST = /(?:^|[\\/])vitest(?:\.mjs|\.cmd)?$/;
/** Options that say already which tests Vitest looks at. */
const CHOSEN = /^(?:-[cr]|--(?:config|root|dir|project|workspace))(?:=|$)/;
const FOR_MUTATION = /(?:^|[.-])(?:mutations?|stryker)(?=[.-])/i;
/** The milliseconds all questions of one re-proof may take together. */
const ASK_LIMIT = 120_000;

/** Where the word `run` of a Vitest command stands; -1 in any other. */
const runAt = (command) =>
	command.findIndex((word, i) => word === "run" && VITEST.test(command[i - 1]));

/** `command` with `--config <config>` after its `run`; as it is when none was chosen. */
export const withConfig = (command, config) =>
	config === undefined
		? command
		: command.toSpliced(runAt(command) + 1, 0, "--config", config);

/** The configs in `runDir` that `command` could be given: none when it is no Vitest run or
    names its own. */
const configsFor = (command, runDir) => {
	const at = runAt(command);
	const isSettled = command.slice(at).some((word) => CHOSEN.test(word));
	return at < 0 || isSettled ? [] : configsOf(runDir).others;
};

const slashed = (path) => path.replace(/\\/g, "/").toLowerCase();

/** The files of `files` that `config` holds, or null when Vitest gives no answer. */
const heldBy = (command, config, { files, runDir, scratch, env, end }) => {
	// In the copy's own git folder: no test sees it, and it goes away with the copy.
	const json = join(scratch, ".git", "odin-vitest-list.json");
	rmSync(json, { force: true });
	const [exe, ...args] = command.slice(0, runAt(command));
	const list = ["--filesOnly", `--json=${json}`, "--config", config];
	// A timeout of 0 would be none.
	const timeout = Math.max(1, end - Date.now());
	const options = { cwd: runDir, env, stdio: "ignore", timeout };
	spawnToolSync(exe, [...args, "list", ...files, ...list], {
		...options,
		windowsHide: true,
	});
	try {
		const held = JSON.parse(readFileSync(json, "utf-8"));
		const paths = new Set(held.map(({ file }) => slashed(file)));
		// A filter of `vitest list` matches part of a path, so others may be listed too.
		return files.filter((file) => paths.has(slashed(resolve(runDir, file))));
	} catch {
		return null;
	}
};

const namesOf = (answers) => answers.map(({ name }) => name).join(", ");

/** What to do about `file`, which the configs in `held` hold, when none was chosen. */
const wayOf = (held, silent) => {
	const options = held.map(({ name }) => `--config ${name}`).join(" or ");
	if (options) return `add the config you mean after \`run\`: ${options}`;
	const more = silent.length > 0 ? ` (no answer for ${namesOf(silent)})` : "";
	return `if another config holds it, pass --config <file>${more}`;
};

/** Asks Vitest which of `configs` holds the files of a run that collected no test in
    `files`: `{ config, said }`, the one to run again with and the line that says so, when
    it holds all the `selected` files, and `ways`, a Map(file -> what to do). */
const askVitest = (command, configs, { files, selected, ...place }) => {
	const end = Date.now() + ASK_LIMIT;
	const answers = configs.map((name) => ({
		name,
		held: heldBy(command, name, { ...place, files, end }),
	}));
	const silent = answers.filter(({ held }) => held === null);
	const holders = files.map((file) => {
		const all = answers.filter(({ held }) => held?.includes(file));
		const plain = all.filter(({ name }) => !FOR_MUTATION.test(name));
		return plain.length > 0 ? plain : all;
	});
	const config = holders[0][0]?.name;
	const isOne = holders.every((held) => namesOf(held) === config);
	if (!isOne || files.length < selected.length)
		return {
			ways: new Map(files.map((f, i) => [f, wayOf(holders[i], silent)])),
		};
	const left = answers.filter(({ name, held }) => name !== config && held?.[0]);
	const others = left.length > 0 ? `; left out: ${namesOf(left)}` : "";
	return {
		config,
		said: `ran with --config ${config}, which holds ${files.join(", ")} by \`vitest list\`: Vitest's own config collected no test there${others}`,
		ways: new Map(
			files.map((file) => [file, `it ran with --config ${config}`]),
		),
	};
};

/** The command to run again in the scratch copy, or undefined: when the run `run` of
    `command` collected no test in a file by its report (`reportOf`), Vitest is asked which
    config holds it. `vitest` keeps the answer for the call's other runs, so it is asked
    once. */
export const secondCommand = (vitest, command, run, reportOf) => {
	const configs = vitest.ways ? [] : configsFor(command, run.runDir);
	if (configs.length === 0) return undefined;
	const files = [...uncollectedIn(run, reportOf(run)).keys()];
	if (files.length === 0) return undefined;
	Object.assign(vitest, askVitest(command, configs, { ...run, files }));
	if (vitest.config === undefined) return undefined;
	rmSync(run.reportFile, { force: true });
	return withConfig(command, vitest.config);
};
