// status-brief.ts — `odin status --brief`: exactly four lines for a lead or a worker
// picking the work up, read by plain status's pipeline (status-read.ts):
//   1  `<branch> @ <short sha>` (`no commit yet` when unborn) and the dirty counts;
//   2  `preflight: <v> · reprove-red: <v>`, each the newest verdict in
//      `<git-dir>/odin/verdicts.jsonl` (verdict-log.ts): `<verdict> (<age>)`, or
//      `stale (<verdict> on <short sha>, <age>)` when the judged commit is not HEAD,
//      tagged ` (pin)` for an `--expect green` run; `unavailable: no verdict recorded`
//      with none, `broken: <why>` when the file cannot be read;
//   3  `touched: <n> files (<first three>)`, the paths HEAD changed since the merge-base
//      with its base (status-base.ts), or `touched: unavailable (<why>)`;
//   4  `next: <action> · decisions: <n> since <brief> changed`, the decisions logged
//      (decision-log.ts decisionsFor, read in the home `odin decide` writes to:
//      decision-home.ts) since the current feature's intent.md last
//      changed: its last commit (`git log -1 --format=%cI`), else its file time
//      (`since <brief> modified`); `decisions: none` without a brief,
//      `decisions: broken (<why>)` when the log folder cannot be read, and the count
//      followed by ` (<n> unreadable)` when log files were skipped. ` · approval
//      without human provenance` is added when an approved file's approval was
//      recorded with no human answer (`provenance: none`; a legacy one never is).

import { statSync } from "node:fs";
import { join } from "node:path";
import { decisionLogHome } from "./decision-home.ts";
import { decisionsFor } from "./decision-log.ts";
import { isApproved } from "./status-artifacts.ts";
import { readBase, readTouched, type Touched } from "./status-base.ts";
import { readGit } from "./status-git.ts";
import type { Next } from "./status-next.ts";
import { readStatus, type StatusRead } from "./status-read.ts";
import { agoText } from "./status-waiting.ts";
import { readVerdicts, type VerdictEntry } from "./verdict-log.ts";

type VerdictView =
	| {
			readonly status: "ok";
			readonly verdict: string;
			readonly at: string;
			readonly candidate: string;
			readonly stale: boolean;
			readonly pin: boolean;
	  }
	| { readonly status: "unavailable"; readonly reason: string }
	| { readonly status: "broken"; readonly reason: string };

type Decisions =
	| {
			readonly status: "ok";
			readonly count: number;
			/** The log files skipped as unreadable (decision-log.ts `corrupt`). */
			readonly unreadable: number;
			readonly brief: string;
			readonly since: string;
			readonly anchor: "changed" | "modified";
	  }
	| { readonly status: "none" }
	| { readonly status: "broken"; readonly reason: string };

export type BriefData = {
	readonly mode: "brief";
	readonly branch: string;
	readonly head: string | null;
	readonly dirty: { readonly changed: number; readonly untracked: number };
	readonly verdicts: {
		readonly preflight: VerdictView;
		readonly reprove_red: VerdictView;
	};
	readonly touched: Touched;
	readonly next: Next;
	readonly decisions: Decisions;
	readonly unprovenanced: boolean;
	readonly lines: readonly string[];
};

const NO_VERDICT: VerdictView = {
	status: "unavailable",
	reason: "no verdict recorded",
};

const viewOf = (
	entry: VerdictEntry | undefined,
	head: string | null,
): VerdictView =>
	entry === undefined
		? NO_VERDICT
		: {
				status: "ok",
				verdict: entry.verdict,
				at: entry.at,
				candidate: entry.candidate,
				stale: entry.candidate !== head,
				pin: entry.expect === "green",
			};

const verdictsOf = (read: StatusRead, head: string | null) => {
	const found = readVerdicts(read.repo.gitDir);
	if (found.status === "broken") {
		const broken = { status: "broken", reason: found.reason } as const;
		return { preflight: broken, reprove_red: broken };
	}
	const latest = found.status === "ok" ? found.latest : {};
	return {
		preflight: viewOf(latest.preflight, head),
		reprove_red: viewOf(latest["reprove-red"], head),
	};
};

const verdictText = (view: VerdictView, now: number): string => {
	if (view.status === "unavailable") return `unavailable: ${view.reason}`;
	if (view.status === "broken") return `broken: ${view.reason}`;
	const ago = agoText(view.at, now);
	const pin = view.pin ? " (pin)" : "";
	return view.stale
		? `stale (${view.verdict} on ${view.candidate.slice(0, 7)}, ${ago})${pin}`
		: `${view.verdict} (${ago})${pin}`;
};

/** When the brief at `rel` (under `home`) last changed: its last commit, else its file
    time; null when neither can be read. */
const anchorOf = (
	home: string,
	rel: string,
): { since: string; anchor: "changed" | "modified" } | null => {
	const log = readGit(home, ["log", "-1", "--format=%cI", "--", rel]);
	const committed = log.ok ? log.stdout.trim() : "";
	if (committed !== "") return { since: committed, anchor: "changed" };
	const stat = statSync(join(home, rel), { throwIfNoEntry: false });
	return stat ? { since: stat.mtime.toISOString(), anchor: "modified" } : null;
};

/** The decision-log home of the worktree (decision-home.ts), or why git cannot name it. */
export const logHomeOf = (
	read: Pick<StatusRead, "repo">,
): { home: string } | { unreadable: string } => {
	try {
		return { home: decisionLogHome(read.repo.root) };
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		return { unreadable: `the log home cannot be located: ${why}` };
	}
};

const decisionsOf = (
	read: StatusRead,
): { decisions: Decisions; diagnostics: readonly string[] } => {
	const located = logHomeOf(read);
	if ("unreadable" in located)
		return {
			decisions: { status: "broken", reason: located.unreadable },
			diagnostics: [],
		};
	const all = decisionsFor(located.home);
	if (all.unreadable !== null)
		return {
			decisions: { status: "broken", reason: all.unreadable },
			diagnostics: all.diagnostics,
		};
	const brief = read.picked.current?.intent?.file;
	const at = brief === undefined ? null : anchorOf(read.home, brief);
	if (brief === undefined || at === null)
		return { decisions: { status: "none" }, diagnostics: all.diagnostics };
	const since = decisionsFor(located.home, { since: at.since });
	const counts = {
		count: since.entries.length,
		unreadable: all.corrupt.length,
	};
	return {
		decisions: { status: "ok", ...counts, brief, ...at },
		diagnostics: all.diagnostics,
	};
};

const decisionsText = (decisions: Decisions): string => {
	if (decisions.status === "none") return "decisions: none";
	if (decisions.status === "broken")
		return `decisions: broken (${decisions.reason})`;
	const skipped = decisions.unreadable
		? ` (${decisions.unreadable} unreadable)`
		: "";
	return `decisions: ${decisions.count} since ${decisions.brief} ${decisions.anchor}${skipped}`;
};

/** True when an approved file's approval was recorded without a human answer. */
const unprovenancedOf = ({ picked, parts }: StatusRead): boolean => {
	const feature = picked.current;
	const files = [
		...(feature?.intent ? [feature.intent] : []),
		...(feature?.slices ?? []),
		...("status" in parts.briefs ? [] : parts.briefs.active),
	];
	return files.some((f) => isApproved(f.approval) && f.provenance === "none");
};

const touchedText = (touched: Touched): string => {
	if (touched.status === "unavailable")
		return `touched: unavailable (${touched.reason})`;
	const n = touched.files.length;
	const top = [...touched.files].sort().slice(0, 3);
	return `touched: ${n} file${n === 1 ? "" : "s"}${top.length ? ` (${top.join(", ")})` : ""}`;
};

const headLine = (read: StatusRead): string => {
	const { git } = read.parts;
	const at = git.head.status === "ok" ? git.head.sha : "no commit yet";
	const dirty =
		git.changed + git.untracked === 0
			? "clean"
			: `${git.changed} changed, ${git.untracked} untracked`;
	return `${git.branch} @ ${at} · ${dirty}`;
};

/** `odin status --brief` for the worktree at `cwd`: its data and diagnostics. */
export const readBrief = (
	cwd: string,
	now: number = Date.now(),
): { data: BriefData; diagnostics: readonly string[] } => {
	const read = readStatus(cwd);
	const { git, next } = read.parts;
	const born = git.head.status === "ok";
	const full = born
		? readGit(read.repo.root, ["rev-parse", "--verify", "--quiet", "HEAD"])
		: null;
	const head = full?.ok ? full.stdout.trim() : null;
	const verdicts = verdictsOf(read, head);
	const at = { root: read.repo.root, born };
	const touched = readTouched(at, readBase(at));
	const { decisions, diagnostics } = decisionsOf(read);
	const unprovenanced = unprovenancedOf(read);
	const flag = unprovenanced ? " · approval without human provenance" : "";
	const lines = [
		headLine(read),
		`preflight: ${verdictText(verdicts.preflight, now)} · reprove-red: ${verdictText(verdicts.reprove_red, now)}`,
		touchedText(touched),
		`next: ${next.action} · ${decisionsText(decisions)}${flag}`,
	];
	return {
		data: {
			mode: "brief",
			branch: git.branch,
			head: born && git.head.status === "ok" ? git.head.sha : null,
			dirty: { changed: git.changed, untracked: git.untracked },
			verdicts,
			touched,
			next,
			decisions,
			unprovenanced,
			lines,
		},
		diagnostics: [...read.diagnostics, ...diagnostics],
	};
};
