// bare-repo.mjs: whether a repository is bare, read from its git config files. Pure `fs`,
// for main-checkout.mjs, which may not start git. An `include` in them is not followed.
//
// Importable: isBare.

import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The text of `file`, "" when there is none; any other failure throws. */
const textOrNone = (file) => {
	try {
		return readFileSync(file, "utf-8");
	} catch (error) {
		if (error?.code === "ENOENT") return "";
		throw new Error(`cannot read ${file} (${error?.code ?? error})`);
	}
};

const CORE = /^\[\s*core\s*\]/i;
const BARE = /^\s*bare\s*(?:=\s*"?([^"#;]*?)"?\s*(?:[#;].*)?)?$/i;
const TRUE = /^(?:true|yes|on|[1-9]\d*)$/i;

/** What the git config `text` sets `core.bare` to, its last word; undefined when it does
    not. A `bare` with no value is true, as git reads it. */
const bareIn = (text) => {
	const last = text
		.split(/^\s*(?=\[)/m)
		.filter((section) => CORE.test(section))
		.flatMap((section) => section.replace(CORE, "").split(/\r?\n/))
		.map((line) => BARE.exec(line))
		.findLast((set) => set !== null);
	return last && TRUE.test(last[1] ?? "true");
};

/** Whether the repository whose common dir is `common` is bare: `core.bare`, which git
    moves to `config.worktree` with per-worktree config on. Throws when a config file is
    there but cannot be read. */
export const isBare = (common) =>
	["config.worktree", "config"]
		.map((name) => bareIn(textOrNone(join(common, name))))
		.find((bare) => bare !== undefined) === true;
