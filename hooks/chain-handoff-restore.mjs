// chain-handoff-restore.mjs — SessionStart hook (matcher `clear`) that shows the
// pending chain step after `/clear` (S17-chain-handoff, D37). A pipeline skill
// writes `<git-dir>/odin/handoff.json` with skills/_shared/handoff.mjs as it ends
// its stage; this hook reads the file of the event's worktree once, prints a short
// summary as `hookSpecificOutput.additionalContext`, and renames the file to
// `handoff.consumed.json`, so a later `/clear` shows nothing. A chain stage that
// starts first retires the file instead (chain-handoff-retire.mjs, S31).
//
// Absent is silent: no repository, or no handoff, prints nothing. Broken is
// distinct (degrade-distinguishes-broken): an unreadable handoff prints
// `[odin-hook] handoff unreadable: <why>` and moves to `handoff.broken.json`; a hook
// that cannot look prints `[odin-hook] handoff not checked: <why>`. Never blocks;
// always exits 0.

import { existsSync, readFileSync, renameSync } from "node:fs";
import {
	HandoffUnreadable,
	handoffDrift,
	parseHandoff,
} from "../skills/_shared/handoff.mjs";
import { limitGitTime, runGit } from "./_git-branch.mjs";
import { sanitizeForContext } from "./_shared.mjs";

const EVENT = "SessionStart";
// git's answer for a directory in no repository (LC_ALL=C).
const OUTSIDE = "not a git repository";

/** The worktree's absolute git dir for `dir`, or null outside a repository;
    any other git failure throws. */
function gitDirOf(dir) {
	const res = runGit(dir, ["rev-parse", "--path-format=absolute", "--git-dir"]);
	if (res.error) throw new Error(`git could not run (${res.error})`);
	if (res.status === 0) return res.out;
	if (res.err.includes(OUTSIDE)) return null;
	throw new Error(`git refused ${dir}: ${res.err.split("\n")[0]}`);
}

/** The context lines for a handoff record. */
function summary(rec, drift) {
	const safe = (value) => sanitizeForContext(value ?? "none");
	const artifact = rec.artifact
		? `${safe(rec.artifact.path)} (content_hash ${safe(rec.artifact.content_hash).slice(0, 12)})`
		: "none";
	const head =
		drift === null
			? `[odin] Pending step (handoff from ${safe(rec.time)}):`
			: `[odin] Stale handoff (artifact ${drift} since ${safe(rec.time)}):`;
	return [
		head,
		`next: ${safe(rec.next)}`,
		`artifact: ${artifact}`,
		`slice: ${safe(rec.slice)}`,
		`lane: ${safe(rec.lane)}`,
		`branch: ${safe(rec.branch)}`,
		...(Array.isArray(rec.decisions) ? rec.decisions : []).map(
			(d) => `open decision: ${safe(d)}`,
		),
	];
}

/** Why a handoff could not be read: its shape, or the read that failed. */
const unreadableWhy = (err) =>
	err instanceof HandoffUnreadable
		? err.message
		: `cannot read (${err.code ?? err.message})`;

/** The context to show for `dir`'s worktree, or null when nothing is pending. */
function pending(dir) {
	const gitDir = gitDirOf(dir);
	if (gitDir === null) return null;
	const path = `${gitDir}/odin/handoff.json`;
	if (!existsSync(path)) return null;
	let rec;
	try {
		rec = parseHandoff(readFileSync(path, "utf-8"));
	} catch (err) {
		renameSync(path, `${gitDir}/odin/handoff.broken.json`);
		return `[odin-hook] handoff unreadable: ${sanitizeForContext(unreadableWhy(err))}`;
	}
	// Build everything first: a handoff that cannot be shown is never consumed.
	const context = summary(rec, handoffDrift(rec, topOf(dir))).join("\n");
	renameSync(path, `${gitDir}/odin/handoff.consumed.json`);
	return context;
}

/** The worktree's top level; a failed read throws (never an empty path). */
function topOf(dir) {
	const res = runGit(dir, ["rev-parse", "--show-toplevel"]);
	if (res.error) throw new Error(`git could not run (${res.error})`);
	if (res.status !== 0)
		throw new Error(`git refused ${dir}: ${res.err.split("\n")[0]}`);
	return res.out;
}

/** The context for this event: pending, broken, or null. */
function contextFor(stdin) {
	let event;
	try {
		event = JSON.parse(stdin);
	} catch {
		return "[odin-hook] handoff not checked: the hook event is not valid JSON";
	}
	try {
		return pending(event?.cwd ?? process.cwd());
	} catch (err) {
		return `[odin-hook] handoff not checked: ${sanitizeForContext(err?.message ?? err)}`;
	}
}

/** The event text; an unreadable stdin is a "not checked" answer, never a crash. */
function readStdin() {
	try {
		return { text: readFileSync(0, "utf-8") };
	} catch (err) {
		const why = sanitizeForContext(err?.code ?? err?.message);
		return {
			problem: `[odin-hook] handoff not checked: cannot read the hook event (${why})`,
		};
	}
}

function main() {
	limitGitTime(6_000);
	const stdin = readStdin();
	const context = stdin.problem ?? contextFor(stdin.text);
	if (context === null) return;
	process.stdout.write(
		JSON.stringify({
			hookSpecificOutput: { hookEventName: EVENT, additionalContext: context },
		}),
	);
}

main();
