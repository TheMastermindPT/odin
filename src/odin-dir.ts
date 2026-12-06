// odin-dir.ts — where odin's commands write their own files, and how, atomically.
//   odinDirOf      the canonical `.odin/` under a home (status-home.ts: the main
//                  checkout for a linked worktree). Contained the way evidence-out.ts
//                  judges `--out`: the canonical `.odin/` (real-path.mjs realPosix,
//                  links and 8.3 names resolved) must lie strictly under the canonical
//                  home, so a `.odin/` that leads outside through a link is refused, and
//                  so is a dangling one.
//   replaceFile    `text` to a unique temp file beside the target, renamed over it: a
//                  reader never sees half a file, and a target that is a link is
//                  replaced, never written through.
//   createFile     the same, but linked into place, so an existing target is never
//                  overwritten (EEXIST, even when it appears between check and write).

import { randomUUID } from "node:crypto";
import {
	existsSync,
	linkSync,
	lstatSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { realPosix } from "../skills/_shared/real-path.mjs";

export const strictlyInside = (folder: string, path: string): boolean => {
	const r = relative(folder, path).replaceAll("\\", "/");
	return !(r === "" || r === ".." || r.startsWith("../") || isAbsolute(r));
};

/** The canonical `.odin/` under `home`; throws (as `who`, refusing to write `what`)
    when it leads elsewhere through a link. */
export const odinDirOf = (home: string, who: string, what: string): string => {
	const dir = join(home, ".odin");
	const isLink = lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink();
	if (isLink && !existsSync(dir))
		throw new Error(
			`${who}: ${dir} is a link to a missing target: refusing to write ${what}`,
		);
	const real = realPosix(dir);
	const root = realPosix(home);
	if (!strictlyInside(root, real))
		throw new Error(
			`${who}: ${dir} leads outside ${root} through a link (to ${real}): refusing to write ${what}`,
		);
	return real;
};

const tempBeside = (target: string): string =>
	`${target}.${process.pid}.${randomUUID()}.tmp`;

/** Writes `text` to `target` atomically, replacing what is there. */
export const replaceFile = (target: string, text: string): void => {
	const temp = tempBeside(target);
	try {
		writeFileSync(temp, text, { flag: "wx" });
		renameSync(temp, target);
	} catch (error) {
		rmSync(temp, { force: true });
		throw error;
	}
};

/** Writes `text` to `target` atomically; throws EEXIST when `target` exists. */
export const createFile = (target: string, text: string): void => {
	const temp = tempBeside(target);
	try {
		writeFileSync(temp, text, { flag: "wx" });
		linkSync(temp, target);
	} finally {
		rmSync(temp, { force: true });
	}
};
