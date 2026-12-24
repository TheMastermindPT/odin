// facts/test-facts.mjs: the facts session of a run (facts/session.mjs) over every language
// Odin reads with a parser: Python with its own `ast`, JS/TS with ast-grep.
//
// Importable: testFacts.

import { jsEngine } from "./js-session.mjs";
import { pythonEngine } from "./python-session.mjs";
import { factsSession } from "./session.mjs";

/** The facts session of one run over the repository at `root`: `facts` is the section of
    its `.odin/config.json`, `venvRoot` where Python's venvs are looked up (default
    `root`), `env` the environment. */
export const testFacts = ({ root, venvRoot, facts = {}, env }) =>
	factsSession([
		pythonEngine({ root, venvRoot, configured: facts.python, env }),
		jsEngine({ root, configured: facts.astGrep, env }),
	]);
