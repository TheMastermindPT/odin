// _cpd-absent.mjs — remembers, per Claude session, that fence-duplication-check.mjs found
// no cpd, so later artifact edits in that session neither probe for it again nor repeat
// the SKIPPED warning. One flag file per session under
// `<git-common-dir>/odin/cpd-absent/`, named by a hash of the hook event's `session_id`
// (never the id itself in a path). A new session probes again, so a cpd installed since
// is found. Writing a flag prunes the ones older than PRUNE_AFTER_MS.
//
// Not cached: an `ODIN_CPD_BIN` override (the caller always probes it). When no flag can
// be read or written (no session_id, no repository, git or the disk failing) the caller
// probes and warns as without a cache, and says why (degrade-distinguishes-broken).
//
// Importable: cpdAbsentFlag, isKnownAbsent, rememberAbsent.

import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { readCommonDir } from "../skills/_shared/cycles.mjs";
import { runGit } from "./_git-branch.mjs";

const PRUNE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/** The flag file of `sessionId` in the repository at `projectDir`: `{ file }`, or
    `{ problem }` naming why there is none. */
export function cpdAbsentFlag(projectDir, sessionId) {
	if (typeof sessionId !== "string" || sessionId === "")
		return { problem: "the hook event has no session_id" };
	const res = runGit(projectDir, [
		"rev-parse",
		"--path-format=absolute",
		"--git-common-dir",
	]);
	if (res.error) return { problem: `git could not run (${res.error})` };
	const { common, outside, problem } = readCommonDir(res, projectDir);
	if (problem) return { problem };
	if (outside) return { problem: "the project is not in a git repository" };
	const name = createHash("sha256")
		.update(sessionId)
		.digest("hex")
		.slice(0, 32);
	return { file: join(common, "odin", "cpd-absent", `${name}.flag`) };
}

/** True when this session already found no cpd. */
export const isKnownAbsent = (file) => existsSync(file);

/** Deletes the flags in `dir` older than PRUNE_AFTER_MS; one it cannot read or delete
    is left for the next write. */
function prune(dir) {
	const now = Date.now();
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		try {
			if (now - statSync(path).mtimeMs > PRUNE_AFTER_MS)
				rmSync(path, { force: true });
		} catch {
			// Best effort: a stale flag only costs one file.
		}
	}
}

/** Records that this session found no cpd: null, or why the flag could not be written. */
export function rememberAbsent(file) {
	const dir = dirname(file);
	try {
		mkdirSync(dir, { recursive: true });
		prune(dir);
		writeFileSync(file, `${new Date().toISOString()}\n`);
		return null;
	} catch (error) {
		return `cannot write ${file} (${error?.code ?? error?.message ?? error})`;
	}
}
