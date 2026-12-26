// packet-scout.ts — `odin packet --mode scout`: the problem a mechanism scout gets
// (agents/mechanism-scout.md), never the chosen answer. Its value is that it was not
// anchored, so what reaches it is an allow-list, not the review packet minus a few parts:
//
//   1. Problem        the intent's Intent, Problem, Goals, Non-goals, Constraints,
//                     Requirements, Success criteria and Out of scope sections, nothing
//                     else of intent.md
//   2. Outcomes       the slice's `Outcomes` section, written before its contract: what
//                     must be true, never how. With no such section, 2. Behaviours: its
//                     `Test Contract: <id>` section, each behaviour's example, with a
//                     diagnostic, because examples can give the mechanism away
//   3. Guardrails     the root CLAUDE.md standing decisions and GLOSSARY.md
//   4. Seam           each write-set source file (no test file, no folder or glob) as it
//                     is at the base revision (--base, else HEAD), quoted with
//                     `path:first-last`; a path git says is not in that revision is
//                     a new file, any other `git show` failure a broken line
//   5. This request   --trigger, --seam-fit and the --do-not-read list
//
// Never in it: an `Architecture`, `Decisions`, `Approach`, `Chosen mechanism`,
// `Developer Context`, `TDD Evidence` or `Already rejected` section, at any level (a
// subheading inside Constraints too), nor any other part of the slice body. No absolute
// path either: the packet may go to a model outside this machine, so `--for-cross` is
// accepted here and changes nothing.

import { splitFrontmatter } from "../skills/_shared/frontmatter.mjs";
import {
	type AgentModel,
	loadOdinConfig,
} from "../skills/_shared/odin-config.mjs";
import { isTest } from "../skills/_shared/source-vocab.mjs";
import { contractSections } from "../skills/_shared/test-contract.mjs";
import { gitProblem, runGit } from "./git.ts";
import {
	demoteHeadings,
	dropSections,
	findSections,
	sectionsOf,
	trimBlank,
} from "./markdown.ts";
import { glossaryBlock, readGlossary } from "./packet-glossary.ts";
import {
	type Located,
	locate,
	type PacketOptions,
	runGitHead,
	verifyCommit,
} from "./packet-input.ts";
import { bullets, code, notAvailable } from "./packet-model.ts";
import { NO_STANDING_DECISIONS, standingDecisions } from "./packet-rules.ts";
import type { Markdown, Notes, RepoPath, Rev } from "./packet-types.ts";
import {
	contractOf,
	declaredWriteSet,
	isConcrete,
	normativeOf,
	trackedAt,
} from "./packet-writeset.ts";
import { headingsHint, leftOutNote } from "./packet-writeset-text.ts";

const PROBLEM_TITLE =
	/^(?:intent|problem(?: statement)?|goals?|non-goals?|constraints?|requirements?|success criteria|out of scope)$/i;
const NEVER =
	/^(?:architecture|decisions?|approach(?:es)?|chosen mechanisms?|developer context|tdd evidence|already rejected)\b/i;
const SEAM_LINES = 120;

export type ScoutData = {
	readonly mode: "scout";
	readonly feature: string;
	readonly slice_id: string;
	readonly base: Rev | null;
	readonly seam: readonly RepoPath[];
	readonly do_not_read: readonly string[];
	/** The model to start the scout with, as the project's config says; null: its own. */
	readonly model: AgentModel | null;
};

/** `text` without any section a scout must never see, headings moved down. */
const shown = (text: Markdown): string =>
	trimBlank(
		demoteHeadings(dropSections(text, (t) => NEVER.test(t))).split("\n"),
	);

const problemPart = (located: Located, notes: Notes): string => {
	if (!located.intent) {
		notes.push(
			`intent.md not found: .odin/artifacts/features/${located.feature}/intent.md`,
		);
		return notAvailable("no intent.md");
	}
	const kept = sectionsOf(splitFrontmatter(located.intent.text).body)
		.filter((s) => PROBLEM_TITLE.test(s.title.trim()))
		.map((s) => s.lines.join("\n"));
	const text = shown(kept.join("\n\n"));
	if (!text)
		notes.push("intent.md has no intent, non-goals or constraints section");
	return (
		text ||
		notAvailable("intent.md has no intent, non-goals or constraints section")
	);
};

/** The slice's `Outcomes`, without a contract nested under it; null with no such section. */
const outcomesOf = (
	normative: Markdown,
	sliceId: string,
	notes: Notes,
): string | null => {
	const found = findSections(normative, (t) => /^outcomes:?$/i.test(t.trim()));
	if (!found.length) return null;
	if (found.length > 1)
		notes.push(
			`slice ${sliceId}: ${found.length} Outcomes sections, all shown; keep only this slice's`,
		);
	if (contractSections(normative).some((s) => s.id === sliceId))
		notes.push(
			`slice ${sliceId}: it has Outcomes and a Test Contract, and the scout sees only the Outcomes; check they are not left over from an earlier run`,
		);
	const text = found.map((s) => s.lines.slice(1).join("\n")).join("\n\n");
	return shown(dropSections(text, (t) => /^test contract\b/i.test(t)));
};

/** Part 2 with its title: the outcomes, else the contract's behaviours. */
const neededPart = (
	normative: Markdown,
	sliceId: string,
	notes: Notes,
): readonly [title: string, text: string] => {
	const outcomes = outcomesOf(normative, sliceId, notes);
	if (outcomes === null)
		return ["2. Behaviours", behavioursPart(normative, sliceId, notes)];
	if (!outcomes) notes.push(`slice ${sliceId}: the Outcomes section is empty`);
	return [
		"2. Outcomes",
		outcomes || notAvailable("the Outcomes section is empty"),
	];
};

const behavioursPart = (normative: Markdown, sliceId: string, notes: Notes) => {
	const section = contractSections(normative).find((s) => s.id === sliceId);
	if (!section) {
		notes.push(`slice ${sliceId}: no Outcomes or Test Contract section`);
		return notAvailable(
			`no \`Outcomes\` or \`Test Contract: ${sliceId}\` section`,
		);
	}
	notes.push(
		`slice ${sliceId}: no Outcomes section, so the scout sees the Test Contract, which can give the mechanism away`,
	);
	const body = section.body.map((entry) => entry.line).join("\n");
	return shown(body) || notAvailable("the Test Contract section is empty");
};

const guardrailsPart = (located: Located, notes: Notes): string => {
	const decisions = standingDecisions(located.root);
	return [
		"Standing decisions:",
		"",
		decisions?.length ? decisions.join("\n") : NO_STANDING_DECISIONS,
		"",
		...glossaryBlock(readGlossary(located.root), notes),
	]
		.join("\n")
		.trimEnd();
};

/** A code fence long enough for `text`. */
const fenceFor = (text: string): string => {
	const longest = Math.max(
		0,
		...[...text.matchAll(/`+/g)].map((m) => m[0].length),
	);
	return "`".repeat(Math.max(3, longest + 1));
};

/** What git prints when a path is not in a revision (`path '<p>' does not exist in
    '<rev>'`, or `exists on disk, but not in '<rev>'`): the only failure that means a
    new file. Any other `git show` failure is a broken seam line. */
const NOT_IN_REVISION = /does not exist in|exists on disk, but not in/;

/** One source file as it is at `base`, quoted with its `path:first-last`. */
const seamQuote = (root: string, base: Rev, path: RepoPath, notes: Notes) => {
	const run = runGit(root, ["show", `${base}:${path}`]);
	if (!run.ok) {
		if (NOT_IN_REVISION.test(run.stderr))
			return `- ${code(path)}: not at the base revision (a new file)`;
		const why = `git show failed: ${gitProblem(run)}`;
		notes.push(`seam ${path}: ${why}`);
		return `- ${code(path)}: broken: ${why}`;
	}
	const lines = run.stdout
		.replace(/\r\n/g, "\n")
		.replace(/\n$/, "")
		.split("\n");
	const kept = lines.slice(0, SEAM_LINES);
	const more = lines.length - kept.length;
	const fence = fenceFor(kept.join("\n"));
	return [
		`- ${code(`${path}:1-${kept.length}`)}${more ? ` (first ${kept.length} of ${lines.length} lines)` : ""}:`,
		"",
		`${fence}text`,
		...kept,
		fence,
	].join("\n");
};

const seamPart = (
	root: string,
	base: Rev | null,
	slice: { readonly sources: readonly RepoPath[]; readonly text: Markdown },
	notes: Notes,
): string => {
	const { sources } = slice;
	if (base === null) {
		notes.push("no base revision: the seam is not quoted");
		return notAvailable("no base revision (a repository with no commit)");
	}
	const head = `At the base revision ${code(base)}:`;
	if (!sources.length) {
		notes.push(
			`the write-set names no source file: no seam quoted; ${headingsHint(slice.text)}`,
		);
		return `${head}\n\n- ${notAvailable("the write-set names no source file")}`;
	}
	return [head, ...sources.map((p) => seamQuote(root, base, p, notes))].join(
		"\n\n",
	);
};

const requestPart = (options: PacketOptions): string =>
	bullets(
		[
			`trigger: ${options.trigger ?? "not given"}`,
			`seam-fit: ${options.seamFit ?? "not given"}`,
			`do not read: ${options.doNotRead.length ? options.doNotRead.map(code).join(", ") : "none"}`,
		],
		"",
	);

/** The scout packet of `options` (from `cwd`) and what `data` says of it; throws on a
    broken call. */
export const scoutPacket = (
	options: PacketOptions,
	cwd: string,
	notes: Notes,
): { readonly rendered: Markdown; readonly data: ScoutData } => {
	const located = locate(options.sliceFile, cwd);
	const { root } = located;
	const sliceId = options.slice ?? located.fileSliceId;
	const base = options.base
		? verifyCommit(root, options.base, "base")
		: runGitHead(root);
	const normative = normativeOf(located.slice.text);
	const writeSet = declaredWriteSet(
		normative,
		contractOf(located.slice.text, sliceId).behaviors,
		trackedAt(root, [base], notes),
	);
	const sources = writeSet.paths.filter((p) => isConcrete(p) && !isTest(p));
	// A diagnostic only: the scout must not read the slice's own words.
	const left = leftOutNote(writeSet);
	if (left) notes.push(`write-set: ${left}`);
	const parts = [
		["1. Problem", problemPart(located, notes)],
		neededPart(normative, sliceId, notes),
		["3. Guardrails", guardrailsPart(located, notes)],
		["4. Seam", seamPart(root, base, { sources, text: normative }, notes)],
		["5. This request", requestPart(options)],
	];
	const head = `# Scout packet: ${located.feature} / ${sliceId}`;
	const body = parts
		.map(([title, text]) => `## ${title}\n\n${text}\n`)
		.join("\n");
	return {
		rendered: `${head}\n\n${body}`,
		data: {
			mode: "scout",
			feature: located.feature,
			slice_id: sliceId,
			base,
			seam: sources,
			do_not_read: [...options.doNotRead],
			model: loadOdinConfig(root).models.mechanism_scout,
		},
	};
};
