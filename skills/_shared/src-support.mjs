// src-support.mjs: when `--support` may write a changed file inside a `src` folder into a
// re-proof's scratch copy (reprove-support.mjs). The copy holds the base's code, so
// production code written there would run the slice's own code and prove nothing. Odin
// does not check who uses the file: no search for that is ever complete. The developer
// says it: the file is taken only when a `Test support:` line of the slice's own approved
// contract names it (approved-retirements.mjs approvedSupport), and every time with a note
// of what that means and of the files that mention its name, for the developer to judge.
//
// Importable-only: no CLI, no isMain.
// Importable: isSrcCode, srcSupport.

import { spawnSync } from "node:child_process";
import { basename, dirname, posix } from "node:path";
import { extOf, isTest, JS_CODE_EXTS } from "./source-vocab.mjs";

/** A path inside a `src` folder, at any depth (`packages/app/src/...` too). */
const IN_SRC = /(^|\/)src\//;

/** True for a code file of the run's language inside a `src` folder that is no test and
    no test wiring (`conftest.py`, `__mocks__/`), which a re-proof writes or leaves by
    rules of its own. */
export const isSrcCode = (path, python) => {
	if (!IN_SRC.test(path) || isTest(path)) return false;
	return python
		? extOf(path) === "py" && basename(path) !== "conftest.py"
		: JS_CODE_EXTS.includes(extOf(path)) && !/(^|\/)__mocks__\//.test(path);
};

/** The name others use for the file at `path`: its own without its endings, or its
    folder's for an index file or a package's `__init__.py`. */
const nameOf = (path) => {
	const name = basename(path).replace(/(?<=.)\..*$/, "");
	return ["index", "__init__"].includes(name) ? basename(dirname(path)) : name;
};

/** The files at `commit` that hold the name of `path` as a whole word, without itself, the
    tests and Odin's own files. */
const mentionsOf = (path, { top, commit }) => {
	const args = ["grep", "-l", "-z", "-w", "-i", "-F", "-e", nameOf(path)];
	const res = spawnSync("git", [...args, commit, "--", ".", ":!.odin"], {
		cwd: top,
		encoding: "utf-8",
		maxBuffer: 64 * 1024 * 1024,
	});
	const said = String(res.error?.message ?? res.stderr);
	// Exit 1 with nothing said: no file.
	if (res.status !== 0 && `${res.status}${said}` !== "1")
		throw new Error(`git grep failed: ${said.split("\n")[0]}`);
	return res.stdout
		.split("\0")
		.filter(Boolean)
		.map((entry) => entry.slice(commit.length + 1))
		.filter((file) => file !== path && !isTest(file));
};

const SHOWN = 10;

const mentionText = (files) => {
	if (files.length === 0)
		return "No other file mentions its name; Odin cannot rule out a use.";
	const more = files.length - SHOWN;
	const rest = more > 0 ? ` and ${more} more (${files.length} in all)` : "";
	return `Mentioned in: ${files.slice(0, SHOWN).join(", ")}${rest}`;
};

/** Whether `--support` may overlay `path` (from the top folder `top`), a file isSrcCode
    takes that `commit` changes: `{ note }` for the developer when `contract`, what
    approvedSupport gives (its paths from the top folder), names it, else `{ why }`. */
export const srcSupport = (path, { lines, problem }, at) => {
	const mentions = mentionText(mentionsOf(path, at));
	if (lines.some((line) => posix.normalize(line) === path))
		return {
			note: `\`${path}\` was written over the base as test support, as the contract says. If the application uses it, this proof does not count. ${mentions}`,
		};
	return {
		why: `a file inside src is overlaid only when the slice's own approved contract names it (${problem ?? "it names no such file"}). If the application does not use it, add "  - Test support: \`${path}\`" under the behavior whose test needs it, and have the contract approved again. ${mentions}`,
	};
};
