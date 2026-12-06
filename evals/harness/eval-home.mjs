// eval-home.mjs: where the eval checkouts and the private eval cases live on this
// machine. Case files name their worktrees and repositories as `${ODIN_EVAL_HOME}/...`
// (e.g. `${ODIN_EVAL_HOME}/SampleApp-evals/wt-head`), never an absolute path from one
// machine. Set ODIN_EVAL_HOME to the folder holding them (the project checkouts and
// their pinned worktrees). The case files themselves live in a private eval pack outside this repository:
// set ODIN_EVAL_PACK to its folder, and the harness reads `<pack>/evals/cases/...`. A
// path that needs either variable while it is unset is an error naming the variable,
// never a silent wrong path.
//
// Importable-only: no CLI. Importable: EVAL_HOME_VAR, EVAL_PACK_VAR, expandEvalHome,
// readCase, evalHomePath, evalPackPath.

import { readFileSync } from "node:fs";

export const EVAL_HOME_VAR = "ODIN_EVAL_HOME";
export const EVAL_PACK_VAR = "ODIN_EVAL_PACK";
const TOKEN = `\${${EVAL_HOME_VAR}}`;

/** The folder `name` names in `env`, with forward slashes and no trailing slash.
    Throws `set <name> to <what>` when it is unset or empty. */
const folderFrom = (name, what, env) => {
	const folder = env[name];
	if (!folder) throw new Error(`set ${name} to ${what}`);
	return folder.replaceAll("\\", "/").replace(/\/+$/, "");
};

/** `text` with every `${ODIN_EVAL_HOME}` replaced by the variable's value (forward
    slashes, no trailing slash). Throws when the text needs it and it is unset. */
export function expandEvalHome(text, env = process.env) {
	if (!text.includes(TOKEN)) return text;
	const home = folderFrom(
		EVAL_HOME_VAR,
		"the folder that holds the eval checkouts (the project checkouts and their pinned worktrees)",
		env,
	);
	return text.replaceAll(TOKEN, home);
}

/** A case or config file, parsed after `${ODIN_EVAL_HOME}` is expanded. */
export const readCase = (path, env = process.env) =>
	JSON.parse(expandEvalHome(readFileSync(path, "utf-8"), env));

/** `<ODIN_EVAL_HOME>/<relative>`; throws when the variable is unset. */
export const evalHomePath = (relative, env = process.env) =>
	expandEvalHome(`${TOKEN}/${relative}`, env);

/** `<ODIN_EVAL_PACK>/<relative>`; throws when the variable is unset. */
export const evalPackPath = (relative, env = process.env) =>
	`${folderFrom(
		EVAL_PACK_VAR,
		"the private eval pack folder (it holds evals/cases/, evals/legacy/ and the skill eval lists)",
		env,
	)}/${relative}`;
