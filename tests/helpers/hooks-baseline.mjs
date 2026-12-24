// hooks-baseline.mjs — the hooks.json of an earlier commit, spelled the way Odin spells
// it today, for tests that pin "every other hook entry is as it was at <commit>".
//
// Since those commits five deliberate changes touched the file: hook scripts moved from
// `.claude/hooks/` to `hooks/`, the Jev hooks were removed with Jev, the read-only
// guard's matcher was widened to every file-writing and shell tool (MultiEdit,
// NotebookEdit, PowerShell), the cross-agent-consistency hook was removed (its
// PostToolBatch payload never carried what it read, so it never produced a result), and
// the outward-action hook's matcher gained the file-writing tools (W4 fix 1 D). The
// old file is rewritten for all five before it is compared, so a test still fails on any
// other difference. Entries added since then on purpose (the secret-read guard, the
// guidance injector) and commands added on purpose to an existing entry (the guidance
// reset) are taken out of today's file by withoutAdditions, matched exactly.

import { readFileSync } from "node:fs";

// Scripts whose entries were removed on purpose since the pinned commits.
const REMOVED_SCRIPTS = ["/scripts/jev-", "/hooks/cross-agent-consistency.mjs"];
const READONLY_GUARD = "/hooks/enforce-readonly-agent.mjs";
const READONLY_MATCHER_BEFORE = "Edit|Write|Bash";
const READONLY_MATCHER = "Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell";

// W4 fix 1 D widened the outward-action hook's matcher to the file-writing tools,
// pinned by tests/approve-outward-actions.test.mjs.
const OUTWARD_HOOK = "/hooks/approve-outward-actions.mjs";
const OUTWARD_FILE_TOOLS = "Edit|Write|MultiEdit|NotebookEdit|";

/** The outward-action hook's matcher with the file-writing tools added after
    `Bash|PowerShell|`, as hooks.json lists them today. */
const widenedOutward = (matcher) =>
	matcher.replace(
		/^Bash\|PowerShell\|/,
		`Bash|PowerShell|${OUTWARD_FILE_TOOLS}`,
	);

/** The read-only guard's and the outward-action hook's entries with their
    widened matchers; every other entry unchanged. */
const withWidenedGuard = (entry) => {
	const runs = (script) => entry.hooks.some((h) => h.command.includes(script));
	if (entry.matcher === READONLY_MATCHER_BEFORE && runs(READONLY_GUARD))
		return { ...entry, matcher: READONLY_MATCHER };
	if (runs(OUTWARD_HOOK) && !entry.matcher.includes(OUTWARD_FILE_TOOLS))
		return { ...entry, matcher: widenedOutward(entry.matcher) };
	return entry;
};

const isRemoved = (hook) =>
	REMOVED_SCRIPTS.some((script) => hook.command.includes(script));

/** Entries with their removed hooks dropped; an entry left with no hook is dropped. */
const withoutRemoved = (entries) =>
	entries
		.map((entry) => ({
			...entry,
			hooks: entry.hooks.filter((hook) => !isRemoved(hook)),
		}))
		.map(withWidenedGuard)
		.filter((entry) => entry.hooks.length > 0);

const END_ASKS = {
	type: "command",
	command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/end-asks.mjs"',
	timeout: 10,
};

const RECORD_REVIEW = {
	type: "command",
	command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/record-review.mjs"',
	timeout: 10,
};

// Entries added on purpose since the pinned commits, each exactly as registered and
// pinned by its own tests (W3a S3b: tests/guard-secret-reads.test.mjs). Only an entry
// equal to one of these is left out of a comparison, so any change to it still fails.
const ADDED_ENTRIES = [
	[
		"PreToolUse",
		{
			matcher: "Read|Edit|MultiEdit|NotebookEdit|Grep|Bash|PowerShell",
			hooks: [
				{
					type: "command",
					command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/guard-secret-reads.mjs"',
					timeout: 10,
				},
			],
		},
	],
	// W3c S5b: tests/inject-guidance.test.mjs.
	[
		"PostToolUse",
		{
			matcher: "Read|Edit|Write|MultiEdit|NotebookEdit",
			hooks: [
				{
					type: "command",
					command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/inject-guidance.mjs"',
					timeout: 10,
				},
			],
		},
	],
	// The review record: tests/record-review.test.mjs.
	["PostToolUse", { matcher: "SubagentHandback", hooks: [RECORD_REVIEW] }],
	[
		"SubagentStop",
		{
			matcher:
				"^(odin:)?(slice-verifier|artifact-code-reviewer|artifact-coverage-reviewer)$",
			hooks: [RECORD_REVIEW],
		},
	],
	// The end of a question: tests/open-question.test.mjs.
	["SubagentStop", { matcher: "", hooks: [END_ASKS] }],
	["Stop", { matcher: "", hooks: [END_ASKS] }],
	["SessionEnd", { matcher: "clear", hooks: [END_ASKS] }],
	// The night: tests/night-question.test.mjs, tests/offer-night.test.mjs.
	[
		"PreToolUse",
		{
			matcher: "AskUserQuestion",
			hooks: [
				{
					type: "command",
					command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/night-question.mjs"',
					timeout: 10,
				},
			],
		},
	],
	[
		"UserPromptSubmit",
		{
			matcher: "",
			hooks: [
				{
					type: "command",
					command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/offer-night.mjs"',
					timeout: 5,
				},
			],
		},
	],
];

// Commands appended on purpose to an existing entry (`[event, matcher, hook]`), each
// pinned by its own tests (W3c S5b: tests/inject-guidance.test.mjs). Only a hook equal
// to one of these, in an entry with that matcher, is left out.
const GUIDANCE_RESET = {
	type: "command",
	command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/guidance-reset.mjs"',
	timeout: 10,
};
const ADDED_HOOKS = [
	["SessionStart", "compact", GUIDANCE_RESET],
	["PreCompact", "", GUIDANCE_RESET],
];

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const isAdded = (event, entry) =>
	ADDED_ENTRIES.some(([at, added]) => at === event && same(added, entry));

const isAddedHook = (event, matcher, hook) =>
	ADDED_HOOKS.some(
		([at, where, added]) =>
			at === event && where === matcher && same(added, hook),
	);

/** `entry` without the hooks appended to it on purpose (ADDED_HOOKS); the same object
    when it has none, so callers can still find an entry by identity. */
const withoutAddedHooks = (event, entry) => {
	const hooks = entry.hooks.filter(
		(hook) => !isAddedHook(event, entry.matcher, hook),
	);
	return hooks.length === entry.hooks.length ? entry : { ...entry, hooks };
};

/** `hooks` (today's hooks.json) without the entries and hooks added on purpose since
    the pinned commits (ADDED_ENTRIES, ADDED_HOOKS); an event left with no entry is
    dropped. */
export function withoutAdditions(hooks) {
	return Object.fromEntries(
		Object.entries(hooks)
			.map(([event, entries]) => [
				event,
				entries
					.filter((entry) => !isAdded(event, entry))
					.map((entry) => withoutAddedHooks(event, entry)),
			])
			.filter(([, entries]) => entries.length > 0),
	);
}

/** `hooks` of an earlier `hooks/hooks.json`, frozen byte for byte as
    `tests/fixtures/history/<name>.json.txt` (a published copy may have no history to
    read it from), with the `.claude/hooks/` → `hooks/` move applied, the Jev and
    cross-agent-consistency hooks removed and the read-only guard's matcher widened. */
export function hooksAt(name) {
	const raw = readFileSync(
		new URL(`../fixtures/history/${name}.json.txt`, import.meta.url),
		"utf-8",
	);
	const { hooks } = JSON.parse(raw.replaceAll("/.claude/hooks/", "/hooks/"));
	return Object.fromEntries(
		Object.entries(hooks)
			.map(([event, entries]) => [event, withoutRemoved(entries)])
			.filter(([, entries]) => entries.length > 0),
	);
}
