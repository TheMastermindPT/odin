// status-schema.ts — the JSON Schema of `odin status`'s `data` (status.ts builds it; the
// envelope around it is contract.ts's). A part with no data is
// `{ status: "unavailable", reason }`; one that was looked at and is empty is
// `{ status: "none" }` (or an empty list). Times are ISO strings.

import { type JsonSchema, schema } from "./contract.ts";
import { NIGHT_PROPERTIES } from "./night-view.ts";
import { ACCEPTANCE_STATES } from "./status-artifacts.ts";
import { DECISION_KINDS, STANDINGS } from "./status-decisions-given.ts";
import { NEXT_ACTIONS } from "./status-next.ts";

const str = schema.string;
const int = schema.integer;
const nullable = (item: JsonSchema) => schema.oneOf(item, schema.null());
const tagged = (
	status: string,
	properties: { readonly [name: string]: JsonSchema } = {},
) => schema.object({ status: schema.constant(status), ...properties });

const UNAVAILABLE = tagged("unavailable", { reason: str() });
const NONE = tagged("none");
const BROKEN = tagged("broken", { reason: str() });

const DOC_STATUS = schema.oneOf(str(), UNAVAILABLE);

// inspectApproval's state, or `unknown: <why>` / `broken: <why>`: a
// string, since the subset of JSON Schema contract.ts emits has no pattern keyword.
const APPROVAL = str();

const FILE = {
	file: str(),
	title: nullable(str()),
	status: DOC_STATUS,
	approval: APPROVAL,
	provenance: nullable(schema.oneOfValues(["recorded", "none", "legacy"])),
};

/** The proofs the developer accepted a slice without, and why they could not be made. */
export const UNPROVEN = schema.object({
	proofs: schema.array(str()),
	reason: str(),
});

// The full commit accepted, and why it is void, broken or settled; `unproven` only when
// the developer accepted it without a proof; `fix_commit` only when a deep-review fix alone
// voids it (`unproven` stays beside it).
const ACCEPTANCE = schema.object(
	{
		state: schema.oneOfValues(ACCEPTANCE_STATES),
		commit: nullable(str()),
		reason: nullable(str()),
		fix_commit: str(),
		unproven: UNPROVEN,
	},
	["state", "commit", "reason"],
);

// `build_branch` only when the slice records one, `acceptance` only when there is a state
// to show.
const SLICE = schema.object(
	{
		id: str(),
		...FILE,
		contract_faults: schema.array(str()),
		build_branch: str(),
		acceptance: ACCEPTANCE,
	},
	["id", ...Object.keys(FILE)],
);

const INTENT = schema.object(
	{ ...FILE, contract_faults: schema.array(str()) },
	Object.keys(FILE),
);

const FEATURE = schema.object({
	slug: str(),
	path: str(),
	status: DOC_STATUS,
	current: schema.boolean(),
	branch: nullable(str()),
	last_changed: nullable(str()),
	intent: nullable(INTENT),
	slices: schema.array(SLICE),
});

/** Plain status's `features` (also `odin board`'s features view). */
export const FEATURES = schema.oneOf(schema.array(FEATURE), UNAVAILABLE);

const BRIEFS = schema.oneOf(
	schema.object({
		active: schema.array(
			schema.object({ kind: str(), ...FILE }, [
				"kind",
				"file",
				"title",
				"status",
			]),
		),
		settled: int(),
	}),
	UNAVAILABLE,
);

const GIT = schema.object({
	branch: str(),
	head: schema.oneOf(tagged("ok", { sha: str(), subject: str() }), UNAVAILABLE),
	changed: int(),
	untracked: int(),
});

const ACTIVITY = schema.oneOf(
	tagged("ok", { branch: str(), stage: str(), time: str() }),
	tagged("none", { reason: str() }),
	UNAVAILABLE,
);

const HANDOFF = schema.oneOf(
	tagged("pending", {
		next: str(),
		time: nullable(str()),
		artifact: nullable(str()),
		drift: nullable(schema.oneOfValues(["changed", "missing"])),
		slice: nullable(str()),
		branch: nullable(str()),
	}),
	NONE,
	BROKEN,
);

const SESSION_STATE = schema.oneOf(
	tagged("saved", { time: str(), commit: nullable(str()) }),
	NONE,
	BROKEN,
);

const ISSUE_DRAFTS = schema.oneOf(
	tagged("ok", { pending: int() }),
	NONE,
	UNAVAILABLE,
);

const NEXT = schema.object({
	action: schema.oneOfValues(NEXT_ACTIONS),
	reason: str(),
	target: nullable(str()),
});

// guidance-staleness.ts's report: present only when the card shows a guidance line.
const GUIDANCE_FILE = schema.object(
	{
		path: str(),
		kind: schema.oneOfValues(["agents", "claude", "shadow"]),
		folder: str(),
		state: schema.oneOfValues(["fresh", "stale", "uncommitted", "unknown"]),
		commits: int(),
		threshold: int(),
		why: str(),
		scope: str(),
	},
	["path", "kind", "folder", "state", "threshold"],
);

const GUIDANCE = schema.oneOf(
	tagged("ok", { files: schema.array(GUIDANCE_FILE) }),
	tagged("unknown", { why: str() }),
);

// status-decisions.ts's report: present only when the developer's decisions about the
// current feature are on record, or a record cannot be read.
const DECISIONS = schema.object({
	total: int(),
	unreadable: int(),
	folders: schema.array(str()),
	shown: schema.array(
		schema.object({
			kind: schema.oneOfValues(DECISION_KINDS),
			at: str(),
			about: schema.array(
				schema.object({
					file: str(),
					state: nullable(schema.oneOfValues(STANDINGS)),
					why: nullable(str()),
					unproven: schema.array(str()),
				}),
			),
			notes: schema.array(str()),
			answers: schema.array(
				schema.object({
					asked: nullable(str()),
					picked: nullable(str()),
					typed: schema.boolean(),
				}),
			),
			recorded: schema.array(str()),
		}),
	),
});

// `night` (night-view.ts) only while it is on, something is postponed or a file of it
// cannot be read.
const OPTIONAL_PARTS = ["guidance", "decisions", "night"];

const PLAIN_PROPERTIES = {
	root: str(),
	git: GIT,
	features: FEATURES,
	current_by: nullable(schema.oneOfValues(["branch", "latest-change"])),
	briefs: BRIEFS,
	activity: ACTIVITY,
	handoff: HANDOFF,
	session_state: SESSION_STATE,
	issue_drafts: ISSUE_DRAFTS,
	next: NEXT,
	guidance: GUIDANCE,
	decisions: DECISIONS,
	night: schema.object(NIGHT_PROPERTIES),
	lines: schema.array(str()),
};

const PLAIN = schema.object(
	PLAIN_PROPERTIES,
	Object.keys(PLAIN_PROPERTIES).filter((key) => !OPTIONAL_PARTS.includes(key)),
);

// ---- --all (status-fleet.ts) ---------------------------------------------------------

const DIRTY = schema.object({ changed: int(), untracked: int() });

const BEHIND = schema.oneOf(
	tagged("ok", {
		ref: str(),
		behind: int(),
		changed: schema.array(str()),
		note: str(),
	}),
	tagged("unknown", { ref: nullable(str()), reason: str() }),
);

const REBASE = schema.oneOf(
	tagged("ready"),
	tagged("blocked", { files: schema.array(str()) }),
	tagged("unknown", { reason: str() }),
);

const WAITING = schema.oneOf(
	schema.object({ who: schema.constant("human"), asked_at: str() }),
	// A `human` with a `reason` has a slice to accept (`--all` only, as `agent`, `none`).
	schema.object({
		who: schema.oneOfValues(["human", "lead", "agent", "none", "unknown"]),
		reason: str(),
	}),
);

/** One `--all` row's properties (`odin board` adds its commits to them). */
export const ROW_PROPERTIES = {
	path: str(),
	branch: nullable(str()),
	head: nullable(str()),
	feature: nullable(str()),
	next: nullable(NEXT),
	waiting_on: nullable(WAITING),
	behind_base: nullable(BEHIND),
	rebase: nullable(REBASE),
	dirty: nullable(DIRTY),
	state: str(),
};

const ROW = schema.object(ROW_PROPERTIES);

const FLEET_PROPERTIES = {
	overlaps: schema.array(
		schema.object({
			worktrees: schema.array(str()),
			slices: schema.array(str()),
			paths: schema.array(str()),
		}),
	),
	drift: schema.array(
		schema.object({ feature: str(), worktrees: schema.array(str()) }),
	),
};

/** The fleet checks `odin board` carries (board-schema.ts). */
export const FLEET = schema.object(FLEET_PROPERTIES);

const ALL = schema.object({
	mode: schema.constant("all"),
	worktrees: schema.array(ROW),
	fleet: schema.object({
		...FLEET_PROPERTIES,
		untied: schema.array(schema.object({ feature: str(), hint: str() })),
		untied_briefs: schema.array(schema.object({ file: str(), branch: str() })),
	}),
	lines: schema.array(str()),
});

// ---- --brief (status-brief.ts) -------------------------------------------------------

const VERDICT_VIEW = schema.oneOf(
	tagged("ok", {
		verdict: str(),
		at: str(),
		candidate: str(),
		stale: schema.boolean(),
		pin: schema.boolean(),
	}),
	UNAVAILABLE,
	BROKEN,
);

const BRIEF = schema.object({
	mode: schema.constant("brief"),
	branch: str(),
	head: nullable(str()),
	dirty: DIRTY,
	verdicts: schema.object({
		preflight: VERDICT_VIEW,
		reprove_red: VERDICT_VIEW,
	}),
	touched: schema.oneOf(
		tagged("ok", { files: schema.array(str()) }),
		UNAVAILABLE,
	),
	next: NEXT,
	decisions: schema.oneOf(
		tagged("ok", {
			count: int(),
			unreadable: int(),
			brief: str(),
			since: str(),
			anchor: schema.oneOfValues(["changed", "modified"]),
		}),
		NONE,
		BROKEN,
	),
	unprovenanced: schema.boolean(),
	lines: schema.array(str()),
});

// ---- --resolve (status-resolve.ts) ---------------------------------------------------

const RESOLVED = schema.object(
	{ feature: str(), intent: str(), slice: str(), slice_file: str() },
	["feature", "intent"],
);

const RESOLVE = schema.oneOf(
	schema.object({ mode: schema.constant("resolve"), resolved: RESOLVED }),
	schema.object({
		mode: schema.constant("resolve"),
		resolved: schema.null(),
		why: str(),
	}),
);

/** Plain status's data, `--all`'s, `--brief`'s or `--resolve`'s: closed objects, so
    exactly one fits. */
export const STATUS_DATA_SCHEMA = schema.oneOf(PLAIN, ALL, BRIEF, RESOLVE);
