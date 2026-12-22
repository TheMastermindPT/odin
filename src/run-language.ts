// run-language.ts: the language in which the sessions of `odin run` speak to the developer.
// The window that starts the run says it (`--language <name>`), since a new session has
// read nothing the developer wrote. It is any name, in any script, as free text. It stays
// with the run's files of the worktree (run-log.ts), on this computer only, until another
// one is given: two people may work in one repository in two languages.
//
// Importable: languageGiven, keepLanguage, languageIn.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { UsageError } from "./contract.ts";
import { madePlace, placeIn } from "./run-place.ts";
import { Stopped } from "./run-step.ts";

const FILE = "language";
/** One line, without control characters. */
const NAME = /^[^\p{Cc}]{1,100}$/u;

/** The language `--language` names, or null without it. */
export const languageGiven = (text: string | undefined): string | null => {
	if (text === undefined) return null;
	const name = text.trim();
	if (!NAME.test(name))
		throw new UsageError(
			"--language takes the name of a language, on one line of at most 100 characters",
		);
	return name;
};

/** Keeps `name` in the run's `folder`, for the worktree with `gitDir`. */
export const keepLanguage = (
	folder: string,
	gitDir: string,
	name: string,
): void => {
	mkdirSync(folder, { recursive: true });
	writeFileSync(join(folder, FILE), `${madePlace(gitDir)}\n${name}\n`);
};

/** The language kept in the run's `folder` for the worktree with `gitDir`, or null when
    none was given: one of a former worktree at the same path is not its own. */
export const languageIn = (folder: string, gitDir: string): string | null => {
	const file = join(folder, FILE);
	try {
		const [place, name] = readFileSync(file, "utf-8").split("\n");
		return name && place === placeIn(gitDir) ? name : null;
	} catch (error) {
		if (error instanceof Stopped) throw error;
		const { code } = error as NodeJS.ErrnoException;
		if (code === "ENOENT") return null;
		throw new Stopped(`cannot read the language of the run: ${file} (${code})`);
	}
};
