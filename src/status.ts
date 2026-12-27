// status.ts — `odin status [--all | --brief | --resolve [<slice>]]`: a read-only report of where the work
// stands, as an action command (no verdict). Every mode reads each worktree through
// status-read.ts (`--resolve [<slice>]` too, status-resolve.ts), which reads, through
// the modules that own each part:
//   git           top folder, branch, HEAD, changed and untracked files (status-git.ts);
//   home          where `.odin/` is read: the worktree, else the main checkout of a
//                 linked worktree whose `.odin/` is gitignored (status-home.ts);
//   features      each feature's intent and slices, with their status and read-only
//                 approval state, and the active flat briefs (status-artifacts.ts),
//                 and each built slice's human acceptance (acceptance-state.ts);
//   activity      the latest stage on this branch, a pending chain handoff, the saved
//                 session state and the pending odin issue drafts (status-activity.ts);
//   next          one action by a fixed precedence over what was read (status-next.ts).
// Plain `odin status` prints the resume card (`data.lines`, status-card.ts, 6-12
// lines, then a `NEXT:` line derived from the envelope's `next`, next-step.ts) and the
// parts it is built from. `--all` prints one row per worktree and the
// fleet checks (status-fleet.ts); `--brief` prints four lines for a handoff
// (status-brief.ts); `--resolve` names the one feature and slice on the branch, or
// says why not. `data.mode` tells `--all`, `--brief` and `--resolve` apart; plain
// status has none, its data as it was. Plain status also reads the guidance files' staleness
// (guidance-staleness.ts): `data.guidance` and its card line appear only when the
// repository has guidance files or their state cannot be read. The developer's recorded
// decisions about the current feature (status-decisions.ts) are the same: `data.decisions`
// and their lines appear only when there are some, or a record cannot be read. What a
// person still checks after a merge of the target solved by hand is a diagnostic
// (status-merge.ts). The night (night-view.ts) is like the decisions: `data.night` and its
// line, first on the card, appear only while it is on, something is postponed, or its
// files cannot be read.
//
// It writes nothing, but for what it keeps to be fast in the git folder (gap-cache.ts):
// no file, no index refresh (every git call `--no-optional-locks`),
// no approval stamp (inspectApproval, never checkApproval or recordApproval). It is a
// report, never a gate: ok is always exit 0, a `reconcile` next step (something broken
// or contradictory) included; a cwd in no repository, any argument (but one `<slice>`
// after `--resolve`), or `--all` with `--brief`, or `--resolve` with either, is a
// broken call (exit 2).

import { acceptedGaps } from "./accepted-gaps.ts";
import { parseCall, requirePositionals } from "./args.ts";
import { type Command, type CommandResult, UsageError } from "./contract.ts";
import { guidanceStaleness } from "./guidance-staleness.ts";
import { statusNext } from "./next-step.ts";
import { nightLines, nightView } from "./night-view.ts";
import { readBrief } from "./status-brief.ts";
import { cardLines, showsGuidance } from "./status-card.ts";
import { readDecisions } from "./status-decisions.ts";
import { decisionLines } from "./status-decisions-card.ts";
import { readFleet } from "./status-fleet.ts";
import { mergeNotes } from "./status-merge.ts";
import { readStatus } from "./status-read.ts";
import { readResolve } from "./status-resolve.ts";
import { STATUS_DATA_SCHEMA } from "./status-schema.ts";

const USAGE = "odin status [--all | --brief | --resolve [<slice>]]";

const plain = (cwd: string): CommandResult => {
	const read = readStatus(cwd);
	const { parts } = read;
	const guidance = guidanceStaleness(read.repo.root);
	const { report, diagnostics } = readDecisions(read);
	const decided = decisionLines(report);
	const next = statusNext(parts.next);
	const night = nightView(read.repo.commonDir);
	const atNight = nightLines(night);
	const { gaps, untold } = acceptedGaps(read, read.picked.current);
	const byId = new Map(gaps.map(({ id, text }) => [id, text]));
	const card = cardLines(parts, guidance, decided, byId);
	return {
		status: "ok",
		exitCode: 0,
		summary: `status: ${parts.git.branch}; next: ${parts.next.reason}`,
		data: {
			...parts,
			...(showsGuidance(guidance) ? { guidance } : {}),
			...(report === null ? {} : { decisions: report }),
			...(atNight.length === 0 ? {} : { night }),
			lines: [...atNight, ...card, `NEXT: ${next}`],
		},
		diagnostics: [
			...read.diagnostics,
			...diagnostics,
			...untold,
			...mergeNotes(read),
		],
		next,
	};
};

const all = (cwd: string): CommandResult => {
	const { data, diagnostics } = readFleet(cwd);
	return {
		status: "ok",
		exitCode: 0,
		summary: `status --all: ${data.worktrees.length} worktree(s)`,
		data,
		diagnostics,
	};
};

const brief = (cwd: string): CommandResult => {
	const { data, diagnostics } = readBrief(cwd);
	return {
		status: "ok",
		exitCode: 0,
		summary: `status --brief: ${data.branch}; next: ${data.next.action}`,
		data,
		diagnostics,
	};
};

const resolve = (cwd: string, slice: string | undefined): CommandResult => {
	const { data, diagnostics } = readResolve(cwd, slice);
	const { resolved } = data;
	const picked = resolved
		? `${resolved.feature}${resolved.slice ? ` slice ${resolved.slice}` : ""}`
		: `none (${data.why})`;
	return {
		status: "ok",
		exitCode: 0,
		summary: `status --resolve: ${picked}`,
		data,
		diagnostics,
	};
};

export const STATUS_OPTIONS = {
	all: { type: "boolean" },
	brief: { type: "boolean" },
	resolve: { type: "boolean" },
} as const;

const MODES = ["all", "brief", "resolve"] as const;
type Mode = (typeof MODES)[number] | "plain";
type ModeFlags = { readonly [M in (typeof MODES)[number]]?: boolean };

/** The one mode the flags ask for; two together are a broken call. */
const modeOf = (values: ModeFlags): Mode => {
	const chosen = MODES.filter((mode) => values[mode]);
	if (chosen.length > 1)
		throw new UsageError(
			chosen.includes("resolve")
				? "--resolve cannot be used with --all or --brief"
				: "--all and --brief cannot be used together",
		);
	return chosen[0] ?? "plain";
};

/** The modes that take no argument. */
const BY_MODE = { plain, all, brief } as const;

export const statusCommand: Command = {
	name: "status",
	summary:
		"Show a resume card (or --all: every worktree; --brief: four lines; --resolve: the one feature and slice on this branch, or why not): git state, the current feature's slices and approvals, last activity and the next step; read-only.",
	usage: USAGE,
	judges: false,
	dataSchema: STATUS_DATA_SCHEMA,
	run: (args, { cwd }): CommandResult => {
		const { values, positionals } = parseCall(args, STATUS_OPTIONS);
		const mode = modeOf(values);
		if (mode === "resolve") {
			// At most one positional: the optional `<slice>`.
			if (positionals.length > 1) requirePositionals(positionals, 1, "a slice");
			return resolve(cwd, positionals[0]);
		}
		requirePositionals(positionals, 0, "nothing");
		return BY_MODE[mode](cwd);
	},
};
