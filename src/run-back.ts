// run-back.ts: a session of the night that changed an approved `intent.md`. The approval is
// then open again and the whole feature waits for the developer, often for one added line
// that belongs in the slice file. So the session is told once what it changed and takes it
// back itself; when it does not, the feature waits. Only the newest session, one of this
// night, is told: whatever else changed the intent may be the developer.
//
// Importable: takeBackText.

import { resolve } from "node:path";
import { inspectApproval } from "../skills/_shared/approval-match.mjs";
import type { AbsPath } from "./packet-types.ts";
import type { Newest } from "./run-log.ts";
import type { Plan } from "./run-step.ts";
import { readRepo } from "./status-git.ts";
import { homeOf } from "./status-home.ts";

const SHOWN = 20;

/** Whether the turn ended well in the night and was not told already. */
const isToTell = ({ isAtNight, isBack, ended }: Newest): boolean =>
	isAtNight && !isBack && ended === "finished";

/** What the session of `newest` is told when `plan` waits for the approval of an intent
    that it changed; null when it is not to be told. */
export const takeBackText = (
	root: AbsPath,
	plan: Plan,
	newest: Newest | null,
): string | null => {
	const [file = ""] = plan.toApprove ?? [];
	if (plan.state !== "re-approve" || !file.endsWith("/intent.md")) return null;
	if (newest === null || !isToTell(newest)) return null;
	const path = resolve(homeOf(readRepo(root)).root, file);
	const seen = inspectApproval(path);
	if (seen.state !== "reopens") return null;
	const changes = seen.changes.slice(0, SHOWN).join("; ");
	return `You changed ${file}, which the developer approved, so its approval is open again and the feature stands still. The changes: ${changes}. Take them back: make those parts read as in the approved copy ${seen.copy} again. A decision that you added belongs in the slice file you wrote; in intent.md only \`## Developer Context\` may grow and \`later_slices\` change. Then run odin approve check on it, which must say keep. When the change of the intent is needed for the work, leave it and end your turn: the developer then decides.`;
};
