// validate-artifact.mjs — deterministic finalization lint for .odin artifacts.
//
//   node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/validate-artifact.mjs" <artifact.md> [more.md ...] [--root <dir>]
//        [--finalizing [--slice <id>]...] [--stamp]
//
// Runs the cheap, deterministic checks that LLM reviewers are worst at and a script is best at,
// so a skill can gate a `status: in-progress -> ready` flip on them. Any finding fails (exit 1).
// The checks here aim to be zero-false-positive on real artifacts: a lint that cries wolf gets
// disabled. (A body file-reference check was prototyped and dropped — artifacts legitimately use
// context-relative paths, globs, and illustrative placeholders, so it was ~all false alarms.) The
// lone heuristic is the unfilled-token scan (check 2), which flags any `{...}` left in prose — put
// genuine brace prose (e.g. `{a, b}`) inside a code span/fence, both of which are stripped first.
//
// Checks (all ERRORS):
//   - missing a required frontmatter field
//   - a `lane` that is not fast or normal (an older `rigorous` reads as normal), a lane without non-empty `lane_reasons`,
//     or `lane_reasons` without a lane (no lane fields at all is valid)
//   - a `later_slices` that is no one-line list of slice ids (none at all is valid)
//   - `status: ready` but body still holds unfilled `{template tokens}` in prose
//   - TODO / TBD / FIXME left in prose where a placeholder stands (a line or bullet that starts
//     with it, `TODO:`, a label's whole value, a whole table cell, alone in brackets) — not the
//     same word inside a sentence, a code span or fence, or quotes
//   - an empty code fence
//   - with --finalizing, in designs, plans, features and diagnoses only (D26): a code fence over 10 inner lines, and
//     an unterminated code fence
//   - a `parent:` that points at a file that does not exist, looked for from `--root`, else from
//     the folder that holds the artifact's `.odin/` or the top of its repository, else (an
//     artifact outside `.odin/artifacts/`) from the working folder
//   - a `content_hash:` that no longer matches the body (a ready artifact edited after finalization),
//     unless its approved copy still holds by the append-only rule (approval-match.mjs, the answer
//     `odin approve check` gives too): then it is a warning, since only the stamp is behind
//   - with --finalizing, a `Test Contract: <id>` section not yet approved that has a Test
//     clause test-contract.mjs cannot read, or a fault (contract-faults.mjs: an ID twice, an
//     unread behavior, no behavior at all; a doubt is a warning). A section whose exact text
//     is in an approved copy (.odin/evidence/<stem>/approved-*.md, or for a feature file
//     .odin/evidence/features/<slug>/<path without .md>/approved-*.md, beside the brief or in the
//     main worktree when the brief sits in a linked one) only warns: approved
//     text of an append-only brief is never edited. `--slice <id>` (repeatable) narrows the
//     errors to the sections it names. A fix round's contract (`fix<N>`) only warns. Known: a
//     draft saved inside the approved copy of another slice only warns too.
//
// An unknown flag (there is no `--dry-run`: a run without `--stamp` already never writes) or a
// `--root` / `--slice` without its value is a usage error: exit 2, nothing validated or written.
//
// `--stamp` writes `content_hash:` into an artifact's frontmatter after its checks pass; the
// finalizing skill calls it at the `ready` flip so later verify runs detect post-finalization
// edits. This is git-INDEPENDENT — it works even if .odin is gitignored. The body hash normalizes
// CRLF and trailing whitespace so formatting churn is not flagged; a `--stamp` is an explicit
// re-finalization, so it catches casual/accidental edits, not a determined editor who re-stamps.
//
// The repo-wide "CLAUDE.md Standing Decisions block is in sync" check is a sibling gate; run
// `regen-decisions-index.mjs --check` for it (it shares this module's frontmatter parser).

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

import { approvedCopies, artifactHome } from "./approval-copies.mjs";
import { contentHashOf, inspectApproval, stampOf } from "./approval-match.mjs";
import { parseFences } from "./fences.mjs";
import { splitFrontmatter } from "./frontmatter.mjs";
import { isMain } from "./is-main.mjs";
import { laneOf } from "./lane.mjs";
import { laterSlices } from "./later-slices.mjs";
import { repoRootOf } from "./main-checkout.mjs";
import { realArg, useRealCwd } from "./real-path.mjs";
import {
	contractDoubts,
	contractProblems,
	contractSections,
	isFixRound,
} from "./test-contract.mjs";

// Universal core — every artifact template's frontmatter carries these.
const CORE_REQUIRED = [
	"date",
	"author",
	"commit",
	"branch",
	"repository",
	"status",
];

// Extra required fields per artifact kind, keyed by the directory segment under
// `artifacts/`. A kind absent here requires only CORE. Derived from
// each kind's actual template — do NOT list a field a kind's template does not emit.
// (The old flat list required `topic`/`last_updated`/`last_updated_by` of everything,
// but review/design/research/plan/annotate templates emit none of them — so every such
// artifact failed with false-positive "missing frontmatter field" errors. This surfaced
// only once validate-on-write actually began firing at save time.)
const KIND_EXTRA_REQUIRED = {
	discover: ["topic", "last_updated", "last_updated_by"],
	validation: ["topic", "last_updated", "last_updated_by"],
	diagnoses: ["topic", "last_updated", "last_updated_by"],
	"architecture-reviews": ["last_updated", "last_updated_by"],
};

/** Artifact kind = the path segment under `artifacts/`, else "". A
    feature's `diagnosis.md` is a diagnosis (/odin:diagnose). */
function artifactKind(artifactPath) {
	const p = artifactPath.replaceAll("\\", "/");
	if (/\/artifacts\/features\/[^/]+\/diagnosis\.md$/.test(p))
		return "diagnoses";
	return p.match(/\/artifacts\/([^/]+)\//)?.[1] ?? "";
}

/** An inline code span on one line: a backtick run closed by the next run of the same length. */
const CODE_SPAN = /(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/g;

/**
 * Remove closed fenced blocks and `inline code` so prose scans don't false-positive on code.
 * An unclosed fence is kept as prose, so it can never hide a TODO or token (D26).
 */
function stripCode(body, fences) {
	const fenced = new Set(
		fences.flatMap(({ start, end }) =>
			Array.from({ length: end - start + 1 }, (_, i) => start + i),
		),
	);
	return body
		.split(/\r?\n/)
		.filter((_, i) => !fenced.has(i + 1))
		.join("\n")
		.replace(CODE_SPAN, "");
}

// Leftover placeholders (check 3). TODO / TBD / FIXME count only where a placeholder stands,
// never as a word inside a sentence ("rg found no TODO markers" — #18). Code is already
// stripped; a quoted word ("TODO", 'TBD', “FIXME”) is a search term too. Every rule below
// captures the word as group 1.
const WORD = "(TODO|TBD|FIXME)";
const QUOTED_WORD =
	/"(?:TODO|TBD|FIXME)"|'(?:TODO|TBD|FIXME)'|“(?:TODO|TBD|FIXME)”|‘(?:TODO|TBD|FIXME)’/g;
const PLACEHOLDER_RULES = [
	// the first word of a line, after any quote, heading, list, checkbox or emphasis marker
	new RegExp(
		String.raw`^\s*(?:>\s*)*(?:#{1,6}\s+)?(?:(?:[-*+]|\d+[.)])\s+)?(?:\[[ xX]\]\s+)?[*_]*${WORD}\b`,
		"g",
	),
	// a marker anywhere: TODO: / TBD — / FIXME(owner):
	new RegExp(String.raw`\b${WORD}(?:\([^)]*\))?[*_]*\s*[:—]`, "g"),
	// the whole value of a label: "Owner: TBD", "**Rollback plan:** TBD."
	new RegExp(String.raw`[:—][*_]*\s*[*_]*${WORD}[*_]*\s*(?=[.,;(]|$)`, "g"),
	// alone in brackets: (TBD), [TODO]
	new RegExp(String.raw`[([]\s*[*_]*${WORD}[*_]*\s*[)\]]`, "g"),
];
const LONE_WORD = /^[*_]*(TODO|TBD|FIXME)[*_]*$/;

/** The placeholder words standing alone as a whole table cell of `line`. */
function tableCellPlaceholders(line) {
	if (!line.trimStart().startsWith("|")) return [];
	const cells = line
		.trim()
		.replace(/^\||\|$/g, "")
		.split(/(?<!\\)\|/);
	return cells.map((cell) => LONE_WORD.exec(cell.trim())?.[1]).filter(Boolean);
}

/** The placeholder words of one prose line that stand in placeholder position. */
function linePlaceholders(line) {
	const unquoted = line.replace(QUOTED_WORD, "");
	const positioned = PLACEHOLDER_RULES.flatMap((rule) =>
		[...unquoted.matchAll(rule)].map((m) => m[1]),
	);
	return [...positioned, ...tableCellPlaceholders(unquoted)];
}

/** One error per distinct placeholder word left in `prose` (code already stripped). */
function placeholderErrors(prose) {
	const words = new Set(prose.split("\n").flatMap(linePlaceholders));
	return [...words].map((word) => `placeholder left in prose: ${word}`);
}

/** Kinds whose fences are size-limited at finalization (D26), and the limit in inner lines.
    `features` holds a feature's intent, slice, design and plan files (w1 design, 1);
    `diagnoses` keeps evidence to excerpts, not whole logs (/odin:diagnose). */
const FENCE_RULE_KINDS = new Set(["designs", "plans", "features", "diagnoses"]);
const MAX_FENCE_LINES = 10;

/** Finalization fence errors for `body`, with line numbers counted in the whole file `text`. */
function fenceRuleErrors(text, body) {
	const offset =
		text.slice(0, text.length - body.length).split("\n").length - 1;
	const { fences, unterminated } = parseFences(body);
	const errors = [];
	for (const { start, lines } of fences) {
		if (lines.length > MAX_FENCE_LINES) {
			errors.push(
				`code fence over ${MAX_FENCE_LINES} lines at line ${start + offset}: ${lines.length} lines`,
			);
		}
	}
	if (unterminated)
		errors.push(
			`unterminated code fence at line ${unterminated.start + offset}`,
		);
	return errors;
}

/** One error per distinct unfilled `{token}` left in `prose` (check 2). */
const templateTokenErrors = (prose) => {
	const tokens = prose.match(/(?<![$/])\{[a-zA-Z][^{}\n]{0,50}\}(?!\/)/g) ?? [];
	return [...new Set(tokens)].map(
		(t) => `unfilled template token in prose: ${t}`,
	);
};

/** One error per fence of `fences` holding only blank lines, named by its own marker. */
const emptyFenceErrors = (fences) =>
	fences
		.filter(({ lines }) => lines.join("\n").trim() === "")
		.map(
			({ marker, info }) =>
				`empty code fence${info ? ` (${marker.repeat(3)}${info})` : ""}`,
		);

/** A Test Contract section's identity: its id and its lines, trailing spaces ignored. */
const sectionKey = ({ id, body }) =>
	[id, ...body.map(({ line }) => line.trimEnd())].join("\n").trimEnd();

/** The Test Contract sections of `text`, or the error that hides them: an unterminated
    fence, which only an artifact holding a contract heading loses anything to. */
function readContracts(text) {
	try {
		return { sections: contractSections(text), errors: [] };
	} catch (error) {
		const hasContract = /^#{2,6}\s+Test Contract:/m.test(text);
		return {
			sections: [],
			errors: hasContract
				? [`test contracts unreadable: ${error.message}`]
				: [],
		};
	}
}

/** The identities of every Test Contract section any approved copy of the artifact holds. A
    copy whose contracts cannot be read holds none, so its text is checked as new. */
const approvedKeys = (artifactPath) =>
	new Set(
		approvedCopies(artifactPath).flatMap((copy) =>
			readContracts(readFileSync(copy, "utf-8")).sections.map(sectionKey),
		),
	);

/** What one section's reader cannot check, as finalization messages. */
const sectionMessages = (section, isDuplicate) => [
	...(isDuplicate ? [`at line ${section.line}: duplicate section id`] : []),
	...contractProblems(section).map(
		({ line, problem }) => `line ${line}: ${problem}`,
	),
];

/** Which sections this finalization approves: the slices `slices` names, or without any
    all, but never one that is settled: its text stands word for word in an approved copy,
    or it is a fix round's. A draft that was saved inside the approved copy of another slice
    counts as settled too, since a copy does not say which slices were approved. */
const approvingNow = (artifactPath, slices) => {
	const approved = approvedKeys(artifactPath);
	return (section) =>
		(slices.length === 0 || slices.includes(section.id)) &&
		!approved.has(sectionKey(section)) &&
		!isFixRound(section.id);
};

/** What in the Test Contracts of `artifactPath` that are not settled `odin approve record`
    refuses, a sentence each without a line number: a session repairs these before the
    developer is asked (status-artifacts.ts). */
export function contractRefusals(artifactPath) {
	const { sections } = readContracts(readFileSync(artifactPath, "utf-8"));
	return sections
		.filter(approvingNow(artifactPath, []))
		.flatMap((section) =>
			contractProblems(section).map(
				({ said, problem }) =>
					`Test Contract ${section.id}: ${said ?? problem}`,
			),
		);
}

/** Finalization Test Contract checks: what cannot be read is an error in a section being
    approved now (approvingNow), else a warning (approved text of an append-only brief is
    never edited). What only may be a behavior is always a warning. A named slice without a
    section is an error. */
function testContractChecks(artifactPath, text, slices = []) {
	const { sections, errors } = readContracts(text);
	const warnings = [];
	const ids = sections.map((section) => section.id);
	for (const id of slices.filter((slice) => !ids.includes(slice)))
		errors.push(`no Test Contract section for --slice ${id}`);
	const isNew = approvingNow(artifactPath, slices);
	for (const section of sections) {
		const isDuplicate = ids.indexOf(section.id) !== ids.lastIndexOf(section.id);
		for (const message of sectionMessages(section, isDuplicate))
			(isNew(section) ? errors : warnings).push(
				`Test Contract ${section.id} ${message}`,
			);
		for (const { line, problem } of contractDoubts(section))
			warnings.push(`Test Contract ${section.id} line ${line}: ${problem}`);
	}
	return { errors, warnings };
}

/** Everything the finalization checks say of the Test Contracts of an artifact whose
    approval holds: told, never a reason to stop, since nothing of it is approved now. */
export function contractWarnings(artifactPath) {
	const text = readFileSync(artifactPath, "utf-8");
	const { errors, warnings } = testContractChecks(artifactPath, text);
	return [...errors, ...warnings];
}

/** Errors for the `lane` / `lane_reasons` frontmatter pair; absent fields are valid. */
function laneErrors(fm) {
	if (!Object.hasOwn(fm, "lane")) {
		return Object.hasOwn(fm, "lane_reasons")
			? ["lane_reasons without lane"]
			: [];
	}
	const lane = fm.lane.trim();
	const errors = [];
	if (laneOf(lane) === null)
		errors.push(`invalid lane: ${lane} (expected fast or normal)`);
	if (/^(?:\[\s*\])?$/.test((fm.lane_reasons ?? "").trim()))
		errors.push(`missing lane_reasons for lane: ${lane}`);
	return errors;
}

/** The error of a `later_slices` field that is no list of slice ids; absent is valid. */
function laterSliceErrors(fm) {
	try {
		laterSlices(fm.later_slices);
		return [];
	} catch (error) {
		return [error.message];
	}
}

/** Required frontmatter fields left empty: the universal core plus the artifact kind's extras. */
function missingFieldErrors(artifactPath, fm) {
	const required = [
		...CORE_REQUIRED,
		...(KIND_EXTRA_REQUIRED[artifactKind(artifactPath)] ?? []),
	];
	return required
		.filter((key) => !fm[key] || fm[key].trim() === "")
		.map((key) => `missing frontmatter field: ${key}`);
}

/** Where a relative `parent:` of `artifactPath` (absolute) may start when nobody gave a
    root: the folder that holds its `.odin/`, then the top of that repository, which is
    another folder when a package keeps an `.odin/` of its own; outside `.odin/artifacts/`
    only `fallback`. */
export function parentRootsOf(artifactPath, fallback) {
	const home = artifactHome(artifactPath);
	if (home === null) return [fallback];
	return [home, repoRootOf(home) ?? home];
}

/** A declared parent (a real path, not a token) that exists from none of `roots`. */
function parentErrors(fm, roots) {
	if (!fm.parent || /[{}]/.test(fm.parent)) return [];
	const found = roots.some((root) =>
		existsSync(isAbsolute(fm.parent) ? fm.parent : join(root, fm.parent)),
	);
	return found ? [] : [`parent artifact not found: ${fm.parent}`];
}

const EDITED = "content_hash mismatch: body edited after finalization";
const isHeld = { matches: true, "append-only": true };

/** What a stale stamp means by what the approved copy says (inspectApproval's result). */
const staleStamp = (seen) => {
	if (isHeld[seen.state])
		return {
			warning: `content_hash is out of date, but the approval holds (only additions the append-only rule allows since ${seen.copy}); \`odin approve check\` re-stamps it`,
		};
	if (seen.state === "reopens")
		return {
			error: `${EDITED}, with changes beyond the append-only rule since ${seen.copy} (\`odin approve check\` lists them)`,
		};
	if (seen.state === "unknown") return { error: `${EDITED}; ${seen.reason}` };
	return { error: `${EDITED} (re-stamp if intentional)` };
};

/** A recorded `content_hash` that no longer matches the body, judged by the approval
    (approval-match.mjs), so this and `odin approve check` never disagree: `{ errors,
    warnings }`. An approval that cannot be read is an error saying so, never a match and
    never a plain mismatch. */
function hashFindings(artifactPath, text) {
	if (stampOf(text).state !== "stale") return { errors: [], warnings: [] };
	try {
		const { error, warning } = staleStamp(inspectApproval(artifactPath));
		return { errors: error ? [error] : [], warnings: warning ? [warning] : [] };
	} catch (cause) {
		return {
			errors: [
				`content_hash is out of date and the approval could not be checked: broken: ${cause.message}`,
			],
			warnings: [],
		};
	}
}

/** The findings on `artifactPath`: `{ errors, warnings }`. `root` is the folder a relative
    `parent:` starts from, or a list of them (parentRootsOf). */
export function validateArtifact(
	artifactPath,
	root,
	{ verifyHash = true, finalizing = false, slices = [] } = {},
) {
	const errors = [];
	const warnings = [];
	if (!existsSync(artifactPath))
		return { errors: [`file not found: ${artifactPath}`] };

	const text = readFileSync(artifactPath, "utf-8");
	const { fm, body } = splitFrontmatter(text);

	// 1. Required frontmatter fields — universal core plus any extras for this artifact kind.
	errors.push(...missingFieldErrors(artifactPath, fm));

	// 1b. Lane fields (candidate-workflow.md **Lanes**): optional, but when present `lane` is one
	//     of the three lanes and carries its reasons. No lane at all reads as `normal` downstream.
	errors.push(...laneErrors(fm));

	// 1c. The slices an intent plans after the first (later-slices.mjs): optional, never torn.
	errors.push(...laterSliceErrors(fm));

	// Finalization checks apply when the artifact is already `ready` OR is being flipped to ready
	// now (--finalizing) — the flip gate must run BEFORE the status Edit, so it cannot rely on the
	// status field alone. A plain in-progress draft (no --finalizing) is exempt, so tokens are fine
	// mid-authoring.
	const finalizingOrReady = fm.status === "ready" || finalizing;
	const { fences } = parseFences(body);
	const prose = stripCode(body, fences);

	// 2. Unfilled template tokens in prose. `$`-prefixed braces are JS template-literal
	// syntax quoted from source code (a stray backtick of the span's own run length inside an
	// inline code span still breaks CODE_SPAN's pairing and leaks e.g. `${region}` into "prose") — artifact
	// placeholders are never $-prefixed, so exclude them. Slash-adjacent braces are URL /
	// route templates quoted from the code under review (`/v1/databases/{id}/query`), not
	// artifact placeholders — exclude them too (zero-false-positive beats recall here;
	// a genuinely unfilled path token is nearly always inside a code span anyway).
	if (finalizingOrReady) errors.push(...templateTokenErrors(prose));

	// 3. Leftover placeholders, in placeholder position only (placeholderErrors).
	errors.push(...placeholderErrors(prose));

	// 4. Empty code fences.
	errors.push(...emptyFenceErrors(fences));

	// 4b. Fence size at finalization (D26): designs and plans hold decisions, not code, so a
	//     fence over 10 inner lines belongs in the repository. Only under --finalizing, never
	//     because `status: ready` — older artifacts stay valid until re-finalized.
	if (finalizing && FENCE_RULE_KINDS.has(artifactKind(artifactPath))) {
		errors.push(...fenceRuleErrors(text, body));
	}

	// 4c. Test Contracts at finalization: every behavior and Test line in a section being
	//     approved now is one the slice preflight can check (test-contract-authoring.md).
	if (finalizing) {
		const contracts = testContractChecks(artifactPath, text, slices);
		errors.push(...contracts.errors);
		warnings.push(...contracts.warnings);
	}

	// 5. Parent artifact exists (only when a parent is declared and is a real path, not a token).
	errors.push(...parentErrors(fm, [root].flat()));

	// 6. Ready-artifact hash-pin: a content_hash that no longer matches the body means the artifact
	//    was edited after finalization. Git-independent, so it holds even if .odin is gitignored.
	//    An approved document may grow by the append-only rule, so its approved copy decides.
	if (verifyHash) {
		const hash = hashFindings(artifactPath, text);
		errors.push(...hash.errors);
		warnings.push(...hash.warnings);
	}

	return { errors, warnings };
}

/** Write `content_hash:` (last frontmatter field) after checks pass, so later runs detect edits. */
export function stampArtifact(artifactPath) {
	const text = readFileSync(artifactPath, "utf-8");
	const fmEnd = text.indexOf("\n---", 3);
	if (!text.startsWith("---") || fmEnd === -1)
		throw new Error(`no frontmatter to stamp: ${artifactPath}`);
	const hash = contentHashOf(text);
	const fmLines = text
		.slice(0, fmEnd)
		.split("\n")
		.filter((l) => !/^content_hash:\s*/.test(l));
	// A CRLF file keeps CRLF on the stamped line too.
	const cr = text.slice(0, fmEnd).endsWith("\r") ? "\r" : "";
	writeFileSync(
		artifactPath,
		`${fmLines.join("\n")}\ncontent_hash: ${hash}${cr}${text.slice(fmEnd)}`,
	);
	return hash;
}

// ---- CLI ---------------------------------------------------------------------------------------
const USAGE =
	"usage: validate-artifact.mjs <artifact.md> [more.md ...] [--root <dir>] [--finalizing [--slice <id>]...] [--stamp]\n" +
	"       only --stamp writes; without it the artifact is checked and never changed\n";
const VALUE_FLAGS = new Set(["--root", "--slice"]);
const SWITCH_FLAGS = new Set(["--finalizing", "--stamp"]);

const isFlagValue = (value) => value !== undefined && !value.startsWith("-");

/** Records `--root` / `--slice` and its value; returns how many extra args it used (0 or 1). */
function takeFlagValue(flag, value, opts) {
	if (!isFlagValue(value)) {
		opts.problems.push(`${flag} needs a value`);
		return 0;
	}
	if (flag === "--root") opts.root = realArg(value);
	// --slice <id> (repeatable): the slices whose Test Contracts this finalization approves.
	else opts.slices.push(value);
	return 1;
}

/** Records a switch, an artifact path, or a flag this CLI does not know. */
function readPlainArg(arg, opts) {
	if (SWITCH_FLAGS.has(arg)) opts[arg.slice(2)] = true;
	// Any leading dash is a flag, so a short `-n` (dry run in make, rsync, git) is refused too.
	else if (arg.startsWith("-")) opts.problems.push(`unknown flag ${arg}`);
	else opts.paths.push(arg);
}

/** Reads the command line; `root` stays undefined without `--root`. A flag it does not
    know, or a value flag without its value, is a usage problem: `problems` names it and
    the caller must validate and write nothing. */
function parseCliArgs(args) {
	const opts = {
		paths: [],
		root: undefined,
		slices: [],
		stamp: false,
		finalizing: false,
		problems: [],
	};
	for (let i = 0; i < args.length; i += 1) {
		if (VALUE_FLAGS.has(args[i]))
			i += takeFlagValue(args[i], args[i + 1], opts);
		else readPlainArg(args[i], opts);
	}
	if (opts.paths.length === 0) opts.problems.push("no artifact path given");
	return opts;
}

if (isMain(import.meta.url)) {
	// Canonical cwd and paths (real-path.mjs): git names worktrees in their long form.
	const cwd = useRealCwd();
	const { paths, root, slices, stamp, finalizing, problems } = parseCliArgs(
		process.argv.slice(2),
	);
	if (problems.length > 0) {
		process.stderr.write(`validate-artifact: ${problems.join("; ")}\n${USAGE}`);
		process.exit(2);
	}
	let totalErrors = 0;
	for (const p of paths) {
		const abs = realArg(p);
		const roots = root ?? parentRootsOf(abs, cwd);
		// When stamping we are about to rewrite the hash, so don't verify the old one.
		const { errors, warnings = [] } = validateArtifact(abs, roots, {
			verifyHash: !stamp,
			finalizing,
			slices,
		});
		for (const w of warnings) process.stderr.write(`WARN ${p}: ${w}\n`);
		for (const e of errors) process.stderr.write(`ERROR ${p}: ${e}\n`);
		totalErrors += errors.length;
		if (stamp && errors.length === 0) {
			const h = stampArtifact(abs);
			process.stdout.write(`stamped ${p}: content_hash ${h.slice(0, 12)}...\n`);
		}
	}
	if (totalErrors > 0) {
		process.stderr.write(
			`\nvalidate-artifact: ${totalErrors} error(s) — resolve before flipping status: ready\n`,
		);
		process.exit(1);
	}
	process.stdout.write(
		stamp ? "validate-artifact: OK (stamped)\n" : "validate-artifact: OK\n",
	);
	process.exit(0);
}
