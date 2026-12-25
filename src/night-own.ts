// night-own.ts: whether a call comes from a session of `odin run` (ODIN_RUN=1) that works in
// the night. `odin approve record` and `odin accept` then take only an answer that `odin
// run --answer-to` kept for this very file, and for an acceptance this commit
// (skills/_shared/approval.mjs `onlyKept`). Any other answer may be to any question.
// It is night for such a call when
//   its turn began in the night (ODIN_RUN_NIGHT=1, run-host.ts), whatever the hour is now;
//   a night is on in the repository of the call or in that of the file, so that the folder
//   of the call decides nothing; or
//   the state of such a night cannot be read.
// By day a session asks the developer itself, and `odin run` keeps that answer without the
// file it is about, so there the rule of the day stays (approval.mjs judgeAnswers).
//
// Importable: isNightSession.

import { dirname } from "node:path";
import { nightAround, nightHome } from "../skills/_shared/night.mjs";
import type { AbsPath } from "./packet-types.ts";

const isNightAt = (folder: AbsPath): boolean => {
	const { common } = nightHome(folder);
	if (common === undefined) return false;
	const { on, problem } = nightAround(common);
	return on || problem !== null;
};

/** Whether a session of `odin run` calls from `cwd` about `file` in the night. */
export const isNightSession = (file: AbsPath, cwd: AbsPath): boolean =>
	process.env.ODIN_RUN === "1" &&
	(process.env.ODIN_RUN_NIGHT === "1" || [dirname(file), cwd].some(isNightAt));
