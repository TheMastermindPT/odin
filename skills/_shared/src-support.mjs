// src-support.mjs: when `--support` may write a changed file inside a `src` folder into a
// re-proof's scratch copy (reprove-support.mjs). The copy holds the base's code, so
// production code written there would run the slice's own code and prove nothing, and no
// name and no search shows for sure that a file is only for tests. So the developer says
// it: the file is taken only when a `Test support:` line of the slice's approved contract
// names it (approved-retirements.mjs approvedSupport).
//
// Odin's search for who uses the file (module-users.mjs) never allows it. A production file
// that certainly imports it refuses it, whatever the contract says; a use that nobody can
// tell is named, in the refusal and in the note of an overlay, for the developer to judge.
//
// Importable-only: no CLI, no isMain.
// Importable: isSrcCode, srcSupport.

import { basename } from "node:path";
import { usersOf } from "./module-users.mjs";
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

const SHOWN = 20;

/** The first of `users`, with a count of the rest. */
const listed = (users) => {
	const more = users.length - SHOWN;
	return `${users.slice(0, SHOWN).join(", ")}${more > 0 ? `, and ${more} more` : ""}`;
};

const NOT_NAMED = "it names no such file";

/** Whether `--support` may overlay `path` (from the top folder), a changed file isSrcCode
    takes: `{ why }` when it may not, else `{ note }`, null when no other use was found.
    `named` is what the approved contract says: `{ isNamed, problem }`, `problem` why it
    says nothing. `where` is usersOf's (module-users.mjs). */
export const srcSupport = (path, { isNamed, problem = NOT_NAMED }, where) => {
	const { certain, possible } = usersOf(path, where);
	if (certain !== undefined)
		return {
			why: `production code uses it at ${certain.where} (${certain.user}), so it is never overlaid`,
		};
	const users = `could also be used by ${listed(possible)}`;
	if (isNamed)
		return { note: possible.length ? `support ${path} ${users}` : null };
	return {
		why: `a file inside src is overlaid only when the approved contract of the slice names it (${problem}): add "  - Test support: \`${path}\`" under the behavior whose test needs it, and have the contract approved again${possible.length ? `; it ${users}` : ""}`,
	};
};
