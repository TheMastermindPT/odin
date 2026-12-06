// packet-decisions.ts — the decisions `odin decide` logged (decision-log.ts) that touch
// the slice a review packet is built for: those whose target is the slice file or the
// feature's intent.md (repository-relative), or that cite a touched file. Read from the
// decision-log home (decision-home.ts, where `odin decide` writes) of the feature's
// checkout and, when it differs, of the repository under review; a file reached twice
// counts once. Section 4 lists them (decisionsBlock); section 6 turns each
// rejected option into an Already rejected entry (packet-rejected.ts). Scout mode
// (packet-scout.ts) never calls anything here.

import { lineRuleIds } from "../skills/_shared/secret-rules.mjs";
import { decisionLogHome } from "./decision-home.ts";
import { type DecisionEntry, decisionsFor, LOG_DIR } from "./decision-log.ts";
import { insidePath, type Located } from "./packet-input.ts";
import type { AbsPath, Notes, RepoPath } from "./packet-types.ts";

const MAX_LISTED = 10;
const MAX_TEXT = 200;

export type SliceDecisions = {
	/** Every logged decision, newest first. */
	readonly entries: readonly DecisionEntry[];
	/** The repository-relative names of the slice file and intent.md. */
	readonly targets: ReadonlySet<RepoPath>;
	/** The log files skipped, as shown. */
	readonly corrupt: readonly string[];
};

/** The slice file and intent.md as a decision's target names them: relative to the
    repository under review or to the feature's home. */
const targetsOf = (located: Located): Set<RepoPath> => {
	const files = [located.slice.abs, located.intent?.abs].filter(
		(abs): abs is AbsPath => abs !== undefined,
	);
	return new Set(
		files.flatMap((abs) =>
			[located.root, located.home]
				.map((base) => insidePath(base, abs))
				.filter((rel): rel is RepoPath => rel !== null),
		),
	);
};

/** The decision-log homes (decision-home.ts) of the feature's checkout and of the
    repository under review, once each. A home git cannot name is a diagnostic and a
    `corrupt` entry, so the packet never reads it as no decision. */
const logHomes = (
	located: Located,
	notes: Notes,
	corrupt: string[],
): Set<AbsPath> => {
	const homes = new Set<AbsPath>();
	for (const dir of new Set([located.home, located.root]))
		try {
			homes.add(decisionLogHome(dir));
		} catch (error) {
			const why = `${LOG_DIR}/ of ${dir} cannot be located: ${error instanceof Error ? error.message : String(error)}`;
			notes.push(why);
			corrupt.push(why);
		}
	return homes;
};

/** The logged decisions of the homes logHomes names; each skipped log file adds a
    diagnostic to `notes`. */
export const readSliceDecisions = (
	located: Located,
	notes: Notes,
): SliceDecisions => {
	const seen = new Set<AbsPath>();
	const entries: DecisionEntry[] = [];
	const corrupt: string[] = [];
	for (const base of logHomes(located, notes, corrupt)) {
		const log = decisionsFor(base);
		notes.push(...log.diagnostics);
		corrupt.push(...log.corrupt);
		for (const entry of log.entries)
			if (!seen.has(entry.abs)) {
				seen.add(entry.abs);
				entries.push(entry);
			}
	}
	entries.sort(
		(a, b) =>
			Date.parse(b.decided) - Date.parse(a.decided) ||
			b.file.localeCompare(a.file),
	);
	return { entries, targets: targetsOf(located), corrupt };
};

/** True when `entry` targets the slice file or intent.md. */
export const targetsSlice = (decisions: SliceDecisions, entry: DecisionEntry) =>
	decisions.targets.has(entry.target);

/** The decisions that target the slice or cite one of `touched`, newest first. */
const touching = (
	decisions: SliceDecisions,
	touched: readonly RepoPath[],
): DecisionEntry[] =>
	decisions.entries.filter(
		(e) =>
			targetsSlice(decisions, e) ||
			e.cites.some((c) => touched.includes(c.path)),
	);

/** `text` on one line: line breaks and control characters out, spaces collapsed. */
const oneLine = (text: string): string =>
	text
		.replace(/\p{Cc}+/gu, " ")
		.replace(/\s+/g, " ")
		.trim();

/** One decision as its section 4 line: the choice and its rejected options, redacted
    when a secret rule hits any of them, at most MAX_TEXT characters before the file. */
const decisionLine = (e: DecisionEntry): string => {
	const choice = oneLine(e.choice);
	const rejected = e.rejected.map(oneLine);
	const rule = [choice, ...rejected].flatMap((t) => lineRuleIds(t))[0];
	if (rule) return `- [redacted: ${rule}] (${e.file})`;
	const text = `${choice}; rejected: ${rejected.join("; ") || "none"}`;
	const kept =
		text.length <= MAX_TEXT ? text : `${text.slice(0, MAX_TEXT - 1)}…`;
	return `- ${kept} (${e.file})`;
};

/** Section 4's block of the decisions touching the slice (newest first, at most 10),
    led by the log files skipped as unreadable; `- none` only when none was skipped. */
export const decisionsBlock = (
	decisions: SliceDecisions,
	touched: readonly RepoPath[],
): string[] => {
	const shown = touching(decisions, touched);
	const kept = shown.slice(0, MAX_LISTED);
	const more = shown.length - kept.length;
	const { corrupt } = decisions;
	const skipped = corrupt.length
		? [
				`- not available: unreadable decision log file(s): ${corrupt.join(", ")}`,
			]
		: [];
	const none = kept.length || corrupt.length ? [] : ["- none"];
	return [
		`Decisions touching this slice (from ${LOG_DIR}/):`,
		"",
		...skipped,
		...kept.map(decisionLine),
		...none,
		...(more ? [`- … ${more} more`] : []),
		"",
	];
};
