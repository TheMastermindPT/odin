// packet-sections.ts — `odin packet` sections 1, 2, 3 and 7: identity and bindings, the
// slice contract, the intent excerpt and the Developer Context read last. Slice and
// intent text is embedded with its headings moved two levels down, so the packet's own
// `##` sections stay the document's top level.

import { readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
	type ApprovalInspection,
	contentHashOf,
	inspectApproval,
	stampOf,
} from "../skills/_shared/approval-match.mjs";
import { splitFrontmatter } from "../skills/_shared/frontmatter.mjs";
import {
	demoteHeadings,
	dropSections,
	fencedIndexes,
	findSection,
	findSections,
	type Section,
	sectionsOf,
	trimBlank,
	unfencedLines,
} from "./markdown.ts";
import { type CitedIds, citedIds } from "./packet-cites.ts";
import {
	insidePath,
	type Located,
	pathShower,
	type TextFile,
} from "./packet-input.ts";
import {
	type LeftOut,
	type LeftOutDecision,
	leftOutData,
	leftOutNote,
	titleOf,
} from "./packet-left-out.ts";
import {
	type BuiltSection,
	bullets,
	code,
	notAvailable,
	type PacketModel,
} from "./packet-model.ts";
import type {
	AbsPath,
	ContentHash,
	Markdown,
	Notes,
	RepoPath,
} from "./packet-types.ts";

// The rendered intent excerpt's size (`excerpt_bytes`) a diagnostic flags above; the raw
// file (`bytes`) is not measured, since its Developer Context never reaches the excerpt.
const INTENT_LIMIT = 24 * 1024;

/** The `content_hash` line of a feature file, flagging a stale recorded hash. */
const hashLine = (file: TextFile, notes: Notes): string => {
	const stamp = stampOf(file.text);
	const line = `content_hash ${code(stamp.hash)}`;
	if (stamp.state !== "stale") return line;
	notes.push(
		`${file.rel}: recorded content_hash ${stamp.recorded} is stale (body is ${stamp.hash})`,
	);
	return `${line} (recorded ${code(stamp.recorded)} is stale)`;
};

/** What the newest approved copy of `file` says about it (approval-match.mjs inspectApproval).
    Read-only: it never validates or re-stamps (`odin approve check` does). */
const approvalLine = (
	show: (abs: AbsPath) => string,
	file: TextFile,
	notes: Notes,
): string => {
	let seen: ApprovalInspection;
	try {
		seen = inspectApproval(file.abs);
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		notes.push(`${file.rel}: approval broken: ${why}`);
		return `broken: ${why}`;
	}
	if (seen.state === "none") return "no approved copy";
	if (seen.state === "unknown") {
		notes.push(`${file.rel}: ${seen.reason}`);
		return `${notAvailable(seen.reason)} (run \`odin approve check\`)`;
	}
	const copy = code(show(seen.copy));
	if (seen.state === "matches")
		return `newest approved copy ${copy} matches this file`;
	if (seen.state === "append-only")
		return `newest approved copy ${copy}; only append-only additions since (\`odin approve check\` keeps it)`;
	notes.push(
		`${file.rel}: changes beyond the append-only rule since ${show(seen.copy)}`,
	);
	return `newest approved copy ${copy}; changes beyond the append-only rule since (approval reopened: ${seen.changes.length} change(s), run \`odin approve check\`)`;
};

/** The lane fields of the slice frontmatter, else the intent's. */
const laneLine = (model: PacketModel, notes: Notes): string => {
	const { slice, intent } = model.located;
	const sources = [
		["slice", slice],
		["intent", intent],
	] as const;
	for (const [name, file] of sources) {
		const fm = file ? splitFrontmatter(file.text).fm : {};
		if (fm.lane)
			return `${fm.lane} (${name} frontmatter); reasons: ${fm.lane_reasons || "none recorded"}`;
	}
	notes.push("lane not recorded in the slice or intent frontmatter");
	return `${notAvailable("no lane in the slice or intent frontmatter")} (lane signals: section 5)`;
};

const HASH = /\b[0-9a-f]{64}\b/;
const CONTRACT_REF = /`([^`\s]+\.md)`/g;

/** True for a backticked `.md` token that names a file in the repository: a relative
    path with a folder, no URL scheme, no absolute start and no `..` step. */
const isRepoRef = (token: string): boolean =>
	token.includes("/") &&
	!/^[A-Za-z][\w+.-]*:/.test(token) &&
	!/^[/\\~]/.test(token) &&
	!token.split(/[/\\]/).includes("..");

/** The other `.md` files the slice's normative text names in backticks outside code
    fences, each with the hash cited on its line (if any). */
const contractRefs = (model: PacketModel): Map<string, string | undefined> => {
	const { home, slice, intent } = model.located;
	const own = new Set(
		[slice, intent].map(
			(f) => f && relative(home, f.abs).replaceAll("\\", "/"),
		),
	);
	const refs = new Map<string, string | undefined>();
	for (const line of unfencedLines(model.normative)) {
		const paths = [...line.matchAll(CONTRACT_REF)].map((m) => m[1] ?? "");
		for (const rel of paths.filter((p) => isRepoRef(p) && !own.has(p)))
			if (!refs.has(rel)) refs.set(rel, HASH.exec(line)?.[0]);
	}
	return refs;
};

const isFile = (path: AbsPath): boolean =>
	statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

/** Where a referenced contract is read: the repository under review, else the feature's
    home (a `.odin/` file kept in the main checkout); null when neither has it. */
const contractPath = (located: Located, rel: RepoPath): AbsPath | null =>
	[join(located.root, rel), join(located.home, rel)].find(isFile) ?? null;

/** One referenced contract's line: its current hash, and whether the cited one holds. */
const contractRefLine = (
	located: Located,
	rel: RepoPath,
	cited: ContentHash | undefined,
	notes: Notes,
): string => {
	const path = contractPath(located, rel);
	if (path === null) {
		notes.push(`referenced contract not found: ${rel}`);
		return `${code(rel)}: ${notAvailable("file not found")}`;
	}
	const hash = contentHashOf(readFileSync(path, "utf-8"));
	const line = `${code(rel)}: content_hash ${code(hash)}`;
	if (cited === undefined || cited === hash) return line;
	notes.push(
		`referenced contract ${rel}: cited hash ${cited} is stale (now ${hash})`,
	);
	return `${line} (cited ${code(cited)} is stale)`;
};

/** The contracts the slice points at, each with its current hash. */
const referencedContracts = (model: PacketModel, notes: Notes): string[] =>
	[...contractRefs(model)]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([rel, cited]) => contractRefLine(model.located, rel, cited, notes));

// The binding names the reviewer agents read (agents/artifact-code-reviewer.md,
// artifact-coverage-reviewer.md, slice-verifier.md): one vocabulary, not two.
const WORKFLOW_PATH = fileURLToPath(
	new URL("../skills/_shared/candidate-workflow.md", import.meta.url),
).replaceAll("\\", "/");

/** The repository_path and workflow_path bindings; `--for-cross` shows the repository as
    `.` and the workflow only when it lies inside the repository. */
const bindingPaths = (model: PacketModel): string[] => {
	const { root } = model.located;
	if (!model.options.forCross)
		return [
			`repository_path: ${code(root)}`,
			`workflow_path: ${code(WORKFLOW_PATH)}`,
		];
	const workflow = insidePath(root, WORKFLOW_PATH);
	return [
		`repository_path: ${code(".")}`,
		...(workflow === null ? [] : [`workflow_path: ${code(workflow)}`]),
	];
};

const candidateLines = (model: PacketModel): string[] => {
	const { revisions, patch } = model;
	if (!revisions || !patch) return [];
	const evidence = model.evidence.map((e) => code(e.display));
	return [
		`base_commit: ${code(revisions.base)}`,
		`candidate_revision: ${code(revisions.candidate)} (base_commit is an ancestor)`,
		`patch_path: ${code(patch.display)}, ${patch.bytes} bytes, sha256 ${code(patch.sha256)}`,
		`evidence_paths: ${evidence.length ? evidence.join(", ") : "none"}`,
	];
};

/** The behavior ids of the slice contract, for the `requirements` binding. */
const requirementIds = (model: PacketModel): string => {
	const ids = model.contract.behaviors.map((b) => b.id);
	return ids.length ? ids.join(", ") : "none";
};

/** Section 1: identity and bindings. */
export const identitySection = (
	model: PacketModel,
	notes: Notes,
): BuiltSection => {
	const { feature, slice, intent } = model.located;
	const show = pathShower(model.located, model.options.forCross);
	const intentLines = intent
		? [
				`intent: ${code(intent.rel)}, ${hashLine(intent, notes)}`,
				`intent approval: ${approvalLine(show, intent, notes)}`,
			]
		: [
				`intent: ${notAvailable(`no intent.md in .odin/artifacts/features/${feature}/`)}`,
			];
	const lines = [
		`mode: ${model.options.mode}`,
		`feature: ${feature}`,
		`slice_id: ${model.sliceId}`,
		`lane: ${laneLine(model, notes)}`,
		...bindingPaths(model),
		`artifact_path: ${code(slice.rel)} (the slice file), ${hashLine(slice, notes)}`,
		`slice approval: ${approvalLine(show, slice, notes)}`,
		...intentLines,
		`requirements: section 2 (the slice contract) of this packet; behaviors ${requirementIds(model)}`,
		...candidateLines(model),
	];
	const refs = referencedContracts(model, notes);
	const body = `${bullets(lines, "")}\n\nReferenced contracts:\n\n${bullets(refs, "none")}`;
	return { title: "1. Identity and bindings", body, status: "built", data: {} };
};

const escapeRegExp = (text: string): string =>
	text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const isDeveloperContext = (title: string) =>
	/^developer context\b/i.test(title);

/** The `Test Contract: <slice id>` section that only the slice's Developer Context
    holds, demoted: a deep-review fix round writes its contract there to keep the
    design's approval (implement's fix-round rule). "" when the normative body has it,
    or nothing does. */
const fixRoundContract = (model: PacketModel): Markdown => {
	const heading = new RegExp(
		`^test contract:\\s*${escapeRegExp(model.sliceId)}\\s*$`,
		"i",
	);
	const isContract = (title: string) => heading.test(title);
	if (findSection(model.normative, isContract)) return "";
	const body = splitFrontmatter(model.located.slice.text).body;
	const context = findSection(body, isDeveloperContext);
	const section =
		context && findSection(context.lines.slice(1).join("\n"), isContract);
	return section
		? trimBlank(demoteHeadings(section.lines.join("\n")).split("\n"))
		: "";
};

/** The fix round's contract part of section 2, or "" for none. */
const fixRoundPart = (model: PacketModel): string => {
	const fix = fixRoundContract(model);
	return fix
		? `\n\n**Test Contract ${model.sliceId}, from the slice's \`## Developer Context\`:** a deep-review fix round's contract, normative for this fix.\n\n${fix}`
		: "";
};

/** Section 2: the slice's normative body, and a fix round's contract when the slice id
    names one only the Developer Context holds. */
export const contractSection = (model: PacketModel, notes: Notes) => {
	const { behaviors, exempt, problem } = model.contract;
	const ids = behaviors.map((b) => b.id);
	const text = trimBlank(demoteHeadings(model.normative).split("\n"));
	if (problem) notes.push(`slice ${model.sliceId}: ${problem}`);
	const summary = problem
		? `Behaviors: ${notAvailable(problem)}`
		: `Behaviors: ${ids.join(", ") || "none"}; TDD-exempt items: ${exempt}`;
	const status = text === "" ? "not-available" : "built";
	if (text === "") notes.push("the slice file has no normative body");
	const body = `${summary}\n\n${text || notAvailable("the slice file has no body outside Developer Context and TDD Evidence")}${fixRoundPart(model)}`;
	return {
		title: "2. Slice contract",
		body,
		status,
		data: { behaviors: ids, tdd_exempt: exempt },
	} satisfies BuiltSection;
};

// Anchored: a title that only mentions slices (`Cross-slice invariants`) is kept.
const LEFT_OUT =
	/^(?:deferred work|developer context|tdd evidence|follow-up|references|next slice|slices?|test contracts?)\b/i;
const DECISIONS = /^decisions\b/i;
const ITEM_START = /^(?:[-*]|\d+\.)\s|^#{3,6}\s/;
// The ID an item opens with (`- **D3**:`, `1. D3 —`, `### D3: ...`), not one its text
// merely mentions.
const DECISION_ID =
	/^(?:[-*]|\d+\.|#{3,6})\s+(?:\*\*|\[|`)?([A-Z]{1,4}-?\d+[a-z]?)\b/;

/** The decisions block's items, each the lines from one item start outside a code fence to
    the next. */
const decisionItems = (lines: readonly string[]) => {
	const fenced = fencedIndexes(lines.join("\n"));
	const intro: string[] = [];
	const items: string[][] = [];
	for (const [i, line] of lines.entries()) {
		if (ITEM_START.test(line) && !fenced.has(i)) items.push([line]);
		else (items.at(-1) ?? intro).push(line);
	}
	return { intro, items };
};

/** The level of the heading an item opens with; a list item is below every heading. */
const itemLevel = (item: readonly string[]): number =>
	/^#+/.exec(item[0] ?? "")?.[0].length ?? 7;

/** The items the slice reads, each uncited decision pushed to `dropped`. An item with an
    ID is kept when the slice cites it. One with no ID cannot be cited: it goes with the
    heading it stands under (`### D2: ...`), and is kept under none. */
const citedItems = (
	items: readonly (readonly string[])[],
	cites: CitedIds["cites"],
	dropped: LeftOutDecision[],
) => {
	const above: { readonly level: number; readonly isKept: boolean }[] = [];
	return items.filter((item) => {
		const line = item[0] ?? "";
		const level = itemLevel(item);
		while ((above.at(-1)?.level ?? 0) >= level) above.pop();
		const id = DECISION_ID.exec(line)?.[1];
		const isKept =
			id === undefined ? (above.at(-1)?.isKept ?? true) : cites(id);
		// `D1.R1`, an option that D1 rejected, is no decision beside D1.
		const isNew = !dropped.some((one) => one.id === id);
		if (id !== undefined && !isKept && isNew)
			dropped.push({ id, title: titleOf(line, id) });
		if (level < 7) above.push({ level, isKept });
		return isKept;
	});
};

/** The Decisions section without the decisions the slice does not cite, each pushed to
    `dropped`. */
const citedDecisions = (
	lines: readonly string[],
	cites: CitedIds["cites"],
	dropped: LeftOutDecision[],
): string => {
	const [heading = "", ...rest] = lines;
	const { intro, items } = decisionItems(rest);
	const before = dropped.length;
	const kept = citedItems(items, cites, dropped);
	const left = dropped.length - before;
	const note = kept.length
		? left
			? [`(${left} decision(s) this slice does not cite left out)`, ""]
			: []
		: [
				`none cited by this slice (${left} decision(s) left out; a slice cites a decision by its ID, e.g. D3)`,
				"",
			];
	return [heading, ...intro, ...kept.flat(), "", ...note].join("\n");
};

/** The body warning for an excerpt of `excerptBytes` over INTENT_LIMIT (its diagnostic
    pushed to `notes`), or "" within it; `intent.bytes` is the whole file's size. */
const sizeWarning = (
	intent: { readonly bytes: number },
	excerptBytes: number,
	notes: Notes,
): string => {
	if (excerptBytes <= INTENT_LIMIT) return "";
	const limitKb = INTENT_LIMIT / 1024;
	notes.push(
		`intent.md excerpt is ${excerptBytes} bytes, over ${limitKb} KB: keep the intent and architecture sections short`,
	);
	return `Note: this intent.md excerpt is ${excerptBytes} bytes, over ${limitKb} KB (raw file: ${intent.bytes} bytes); keep the intent and architecture sections short.\n\n`;
};

const isTestContract = (title: string) => /\btest contract:/i.test(title);

const headingLine = ({ level, title }: Section): string =>
	`${"#".repeat(level)} ${title}`;

/** The excerpt of the intent's `body` for a slice that `cites` decisions, and what it
    leaves out. */
const excerptOf = (
	body: Markdown,
	cites: CitedIds["cites"],
): { readonly excerpt: Markdown; readonly left: LeftOut } => {
	const sections = sectionsOf(body);
	const decisions: LeftOutDecision[] = [];
	const kept = sections
		.filter((s) => !LEFT_OUT.test(s.title))
		.map((s) =>
			DECISIONS.test(s.title)
				? citedDecisions(s.lines, cites, decisions)
				: s.lines.join("\n"),
		)
		.join("\n");
	const dropped = [
		...sections.filter((s) => LEFT_OUT.test(s.title)),
		...findSections(kept, isTestContract),
	];
	const excerpt = trimBlank(
		demoteHeadings(dropSections(kept, isTestContract)).split("\n"),
	);
	return { excerpt, left: { decisions, headings: dropped.map(headingLine) } };
};

/** Section 3: intent, architecture and the decisions the slice cites, then a note on
    what the excerpt leaves out (`excerpt_bytes` does not count the note). */
export const intentSection = (model: PacketModel, notes: Notes) => {
	const { intent, feature, slice } = model.located;
	const { forCross } = model.options;
	const title = "3. Intent excerpt";
	if (!intent) {
		notes.push(
			`intent.md not found: .odin/artifacts/features/${feature}/intent.md`,
		);
		return {
			title,
			body: notAvailable(
				`no intent.md in .odin/artifacts/features/${feature}/`,
			),
			status: "not-available",
			data: { bytes: null, excerpt_bytes: null, left_out: null },
		} satisfies BuiltSection;
	}
	const cited = citedIds(splitFrontmatter(slice.text).body);
	for (const range of cited.skipped)
		notes.push(
			`decision range not expanded (descending or over 100 ids): ${range}`,
		);
	const { excerpt, left } = excerptOf(
		splitFrontmatter(intent.text).body,
		cited.cites,
	);
	const excerptBytes = Buffer.byteLength(excerpt);
	const warning = sizeWarning(intent, excerptBytes, notes);
	return {
		title,
		body: `${warning}${excerpt || notAvailable("intent.md has no intent, architecture or decisions sections")}\n\n${leftOutNote(intent.rel, left, forCross)}`,
		status: excerpt ? "built" : "not-available",
		data: {
			bytes: intent.bytes,
			excerpt_bytes: excerptBytes,
			left_out: leftOutData(left, forCross),
		},
	} satisfies BuiltSection;
};

/** Section 8: the slice's Developer Context, after the reviewer's own view. */
export const developerContextSection = (model: PacketModel, notes: Notes) => {
	const body = splitFrontmatter(model.located.slice.text).body;
	const section = findSection(body, isDeveloperContext);
	const text = section
		? trimBlank(demoteHeadings(section.lines.slice(1).join("\n")).split("\n"))
		: "";
	if (!text) notes.push("the slice has no Developer Context");
	const lead = "**Read last — after forming your own view.**";
	return {
		title: "8. Developer Context",
		body: `${lead}\n\n${text || notAvailable("the slice has no `## Developer Context` section")}`,
		status: text ? "built" : "not-available",
		data: {},
	} satisfies BuiltSection;
};
