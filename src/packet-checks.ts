// packet-checks.ts — `odin packet` sections 4 to 7: guardrails (the write-set, what
// a candidate changed outside it, the rules that apply, the standing decisions and the
// logged decisions touching the slice, the repository's GLOSSARY.md when it has one),
// the minimum known impact, what earlier reviews, mechanism options and logged decisions
// already rejected on the slice and its touched files, and the evidence of a candidate.

import { splitFrontmatter } from "../skills/_shared/frontmatter.mjs";
import {
	classifyLane,
	isLaneExcluded,
	loadLaneThresholds,
	readHubs,
} from "../skills/_shared/lane.mjs";
import { guidanceNote, guidanceStaleness } from "./guidance-staleness.ts";
import { demoteHeadings, findSection, trimBlank } from "./markdown.ts";
import { decisionsBlock } from "./packet-decisions.ts";
import { glossaryBlock, glossaryData } from "./packet-glossary.ts";
import {
	coChange,
	companionTests,
	thinHistory,
	trackedFiles,
} from "./packet-impact.ts";
import {
	type BuiltSection,
	bullets,
	code,
	notAvailable,
	type PacketModel,
} from "./packet-model.ts";
import { alreadyRejected, entryLine } from "./packet-rejected.ts";
import {
	checkScripts,
	NO_RULE_FILES,
	NO_STANDING_DECISIONS,
	ruleFiles,
	standingDecisions,
} from "./packet-rules.ts";
import type { Notes } from "./packet-types.ts";
import { isFeatureOwn, outsideWriteSet } from "./packet-writeset.ts";
import { headingsHint, leftOutNote } from "./packet-writeset-text.ts";

const NO_WRITE_SET =
	"the slice declares no write-set (no Test Contract test paths, no `Write set` list)";

/** The diagnostics on how the write-set was read: no file listed (the headings it accepts
    and those the slice has), and what it names that was left out. */
const writeSetNotes = (model: PacketModel): string[] => {
	const { normative, writeSet, writeSetRead } = model;
	const left = leftOutNote(writeSetRead);
	const noted = left ? [`write-set: ${left}`] : [];
	if (writeSetRead.listsFiles) return noted;
	const why = writeSet.length
		? "the slice lists no file under a write-set heading: only its Test Contract paths count"
		: NO_WRITE_SET;
	return [`${why}; ${headingsHint(normative)}`, ...noted];
};

/** The line under the write-set on what it names that was left out, or nothing. */
const leftOutBlock = (model: PacketModel): string[] => {
	const left = leftOutNote(model.writeSetRead);
	return left ? [`In the write-set, ${left}`, ""] : [];
};

/** The candidate's changed files outside the write-set, or null outside candidate mode. */
const outOfScope = (model: PacketModel): string[] | null => {
	if (!model.changed) return null;
	const changed = model.changed
		.map((f) => f.path)
		.filter((p) => !isFeatureOwn(model.located.feature, p));
	return model.writeSet.length
		? outsideWriteSet(model.writeSet, changed)
		: changed;
};

const outOfScopeBlock = (
	model: PacketModel,
	outside: string[] | null,
	notes: Notes,
) => {
	if (outside === null) return [];
	if (!model.writeSet.length)
		return [
			"Changed outside the write-set:",
			"",
			`- ${notAvailable(`${NO_WRITE_SET}: not checked`)}`,
		];
	if (outside.length)
		notes.push(`${outside.length} changed file(s) outside the write-set`);
	return [
		`Changed outside the write-set (the feature's own \`.odin/\` files excepted):`,
		"",
		bullets(outside.map(code), "none"),
	];
};

/** The rule files that apply to `paths`, each with its staleness note beside it
    (guidance-staleness.ts); a staleness git cannot read is a note, never fresh. */
const ruleLines = (
	root: string,
	paths: readonly string[],
	notes: Notes,
): string[] => {
	const files = ruleFiles(root, paths);
	if (files.length === 0) return [];
	const report = guidanceStaleness(root, files);
	if (report.status === "unknown") {
		notes.push(`rule-file staleness unknown (${report.why})`);
		return files.map(code);
	}
	const byPath = new Map(report.files.map((file) => [file.path, file]));
	return files.map((path) => `${code(path)}${guidanceNote(byPath.get(path))}`);
};

/** Section 4: guardrails. */
export const guardrailsSection = (model: PacketModel, notes: Notes) => {
	const { root } = model.located;
	notes.push(...writeSetNotes(model));
	const outside = outOfScope(model);
	const decisions = standingDecisions(root);
	const ruled = model.changed
		? model.changed.map((f) => f.path)
		: model.touched;
	const body = [
		"Allowed write-set (from the slice file):",
		"",
		bullets(model.writeSet.map(code), notAvailable(NO_WRITE_SET)),
		"",
		...leftOutBlock(model),
		...outOfScopeBlock(model, outside, notes),
		...(outside === null ? [] : [""]),
		"Rules that apply to the touched paths (read them):",
		"",
		bullets(ruleLines(root, ruled, notes), NO_RULE_FILES),
		"",
		"Standing decisions:",
		"",
		decisions?.length ? decisions.join("\n") : NO_STANDING_DECISIONS,
		"",
		...decisionsBlock(model.decisions, model.touched),
		...glossaryBlock(model.glossary, notes),
		"Local checks:",
		"",
		bullets(
			checkScripts(root),
			"none found (no package.json scripts or pyproject.toml tools)",
		),
	].join("\n");
	return {
		title: "4. Guardrails",
		body,
		status: model.writeSet.length ? "built" : "not-available",
		data: {
			write_set: [...model.writeSet],
			out_of_scope: outside ?? [],
			glossary: glossaryData(model.glossary),
		},
	} satisfies BuiltSection;
};

const IMPACT_LABEL =
	"Minimum known impact only (git history + path heuristics + optional import graph). Still inspect callers and run full slice checks.";

const touchedBlock = (model: PacketModel): string[] => {
	if (!model.changed)
		return [
			"Touched files (planned, from the write-set):",
			"",
			bullets(model.touched.map(code), notAvailable(NO_WRITE_SET)),
		];
	const rows = model.changed.map((f) =>
		f.added === undefined
			? `${code(f.path)} (binary)`
			: `${code(f.path)} +${f.added} -${f.deleted ?? 0}`,
	);
	const added = model.changed.reduce((sum, f) => sum + (f.added ?? 0), 0);
	const deleted = model.changed.reduce((sum, f) => sum + (f.deleted ?? 0), 0);
	return [
		`Touched files (base..candidate: ${model.changed.length} file(s), +${added} -${deleted}):`,
		"",
		bullets(rows, "none"),
	];
};

/** The hubs among the touched files, or why they are unknown. */
const hubsOf = (model: PacketModel, notes: Notes) => {
	if (!model.graph) {
		notes.push("graph not provided: hub fan-in not checked");
		return {
			hubs: undefined,
			line: notAvailable("graph not provided: hub fan-in not checked"),
		};
	}
	const read = readHubs(model.graph.abs, model.touched);
	if ("broken" in read) {
		notes.push(`graph broken: ${model.graph.display}: ${read.broken}`);
		return {
			hubs: undefined,
			line: notAvailable(`graph broken: ${read.broken}`),
		};
	}
	const list = read.hubs.map(code).join(", ");
	return {
		hubs: read.hubs,
		line: `hubs (imported by 3+ modules, ${code(model.graph.display)}): ${list || "none"}`,
	};
};

const laneBlock = (model: PacketModel, notes: Notes): string[] => {
	const hub = hubsOf(model, notes);
	const listed = model.changed
		? model.changed.filter((f) => !isFeatureOwn(model.located.feature, f.path))
		: model.touched.map((path) => ({ path }));
	// The files lane.mjs's own CLI judges: generated and media files never count.
	const files = listed.filter((f) => !isLaneExcluded(f.path));
	const lane = classifyLane(
		{ files, slices: 1, hubs: hub.hubs },
		loadLaneThresholds(model.located.root),
	);
	const dropped = listed.length - files.length;
	const diagnostics = [
		...lane.diagnostics,
		...(dropped ? [`excluded generated/media files: ${dropped}`] : []),
	];
	return [
		"Lane signals:",
		"",
		`- lane.mjs: ${lane.lane}; reasons: ${lane.reasons.join("; ")}`,
		...diagnostics.map((d) => `- signal note: ${d}`),
		`- ${hub.line}`,
	];
};

const coChangeBlock = (model: PacketModel, notes: Notes): string[] => {
	const result = coChange(model.located.root, model.historyRev, model.touched);
	const head =
		"Co-change neighbours (git log, last 200 commits, wide commits skipped):";
	if (!result.available) {
		notes.push(`co-change not available: ${result.why}`);
		return [head, "", `- ${notAvailable(result.why)}`];
	}
	const thin = thinHistory(result);
	if (thin) notes.push(thin);
	const rows = result.neighbours.map(
		(n) =>
			`${code(n.path)} with ${code(n.partner)}: support ${n.support}, confidence ${n.confidence}%`,
	);
	return [
		head,
		"",
		...(thin ? [`- ${thin}`] : []),
		bullets(
			rows,
			"none (no file changed with the touched files at least twice)",
		),
	];
};

const companionBlock = (model: PacketModel, notes: Notes): string[] => {
	const head =
		"Companion tests (test files named after a touched source file):";
	const rev = model.revisions?.candidate ?? model.historyRev;
	let tracked: string[];
	try {
		tracked = trackedFiles(model.located.root, rev);
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		notes.push(`companion tests not available: ${why}`);
		return [head, "", `- ${notAvailable(why)}`];
	}
	const { tests, more } = companionTests(tracked, model.touched);
	return [
		head,
		"",
		bullets(tests.map(code), "none"),
		...(more ? [`- … ${more} more`] : []),
	];
};

/** Section 5: known impact. */
export const impactSection = (model: PacketModel, notes: Notes) => {
	if (!model.touched.length) notes.push("no touched files: impact not checked");
	const body = [
		`_${IMPACT_LABEL}_`,
		"",
		...touchedBlock(model),
		"",
		...laneBlock(model, notes),
		"",
		...coChangeBlock(model, notes),
		"",
		...companionBlock(model, notes),
	].join("\n");
	return {
		title: "5. Known impact",
		body,
		status: model.touched.length ? "built" : "not-available",
		data: { touched: [...model.touched] },
	} satisfies BuiltSection;
};

const tddEvidence = (model: PacketModel, notes: Notes): string[] => {
	const body = splitFrontmatter(model.located.slice.text).body;
	const section = findSection(body, (t) => /^tdd evidence\b/i.test(t));
	const text = section
		? trimBlank(demoteHeadings(section.lines.slice(1).join("\n")).split("\n"))
		: "";
	if (!text) notes.push("the slice has no TDD Evidence");
	return [
		"TDD evidence (the implementer's record from the slice file):",
		"",
		text ||
			`- ${notAvailable("the slice has no `## TDD Evidence (implement)` section")}`,
	];
};

/** The Already rejected status: entries built; none only when nothing is missing. */
const rejectedStatus = (entries: number, gaps: readonly string[]) => {
	if (entries) return "built";
	return gaps.length ? "not-available" : "none";
};

/** Section 6: what earlier reviews and mechanism options already rejected on the
    touched files (packet-rejected.ts), and why some of it is missing. */
export const rejectedSection = (model: PacketModel, notes: Notes) => {
	const { entries, more, gaps } = alreadyRejected(model, notes);
	const lines = [
		...entries.map((e) => `- ${entryLine(e)}`),
		...(more ? [`- … ${more} more`] : []),
		...gaps.map((gap) => `- ${notAvailable(gap)}`),
	];
	const planned = model.changed === null && model.writeSet.length > 0;
	const nothing =
		model.touched.length || planned
			? "nothing rejected touches these paths"
			: "no touched files";
	const empty = gaps.length ? notAvailable(gaps.join("; ")) : nothing;
	return {
		title: "6. Already rejected",
		body: entries.length ? lines.join("\n") : empty,
		status: rejectedStatus(entries.length, gaps),
		data: { entries: [...entries], more },
	} satisfies BuiltSection;
};

/** Section 7: evidence and deterministic checks (candidate mode only). */
export const evidenceSection = (model: PacketModel, notes: Notes) => {
	const title = "7. Evidence and deterministic checks";
	const paths = model.evidence.map((e) => e.display);
	if (model.options.mode !== "candidate")
		return {
			title,
			body: "none (pre-build)",
			status: "none",
			data: { paths },
		} satisfies BuiltSection;
	if (!model.evidence.length)
		notes.push("no evidence passed: deterministic checks not shown");
	const files = model.evidence.flatMap((e) => [
		`- ${code(e.display)}: ${e.bytes} bytes, sha256 ${code(e.sha256)}`,
		...(e.preflight ?? []).map((line) => `  - ${line}`),
	]);
	const body = [
		"Evidence files:",
		"",
		files.length
			? files.join("\n")
			: `- ${notAvailable("no --evidence passed")}`,
		"",
		...tddEvidence(model, notes),
	].join("\n");
	return {
		title,
		body,
		status: model.evidence.length ? "built" : "not-available",
		data: { paths },
	} satisfies BuiltSection;
};
