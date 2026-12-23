// grade-artifact.mjs — mechanical grader for review-skill and agent-output evals.
//
//   node grade-artifact.mjs --artifact <produced.md|out.md> --repo <worktree> --case <case.json> [--out grading.json] [--ref <sha>]
//
// Every check is executable and zero-judgment: citation resolvability against the actual
// worktree, verbatim-quote greppability, frontmatter schema (via the plugin's own
// validate-artifact.mjs), recall of curated ground-truth items (file+line-window match,
// plus a named anchor when the item lists `anchors`),
// absence of re-reported fixed findings (pair+pattern within one finding unit), count
// ceilings, and agent-contract checks (>=2 cross-file cites per compound, constituents
// subset of the supplied ids, forbidden vocabulary, exact no-interaction response).
//
// The output is grading.json in the eval-viewer schema: expectations[] rows with
// { text, passed, evidence }. Semantic assertions (e.g. "the finding actually describes
// the load-cap duplication, not something else at that line") are NOT graded here — a
// grader model confirms the mechanical matches afterwards. Splitting it this way keeps
// the script trustworthy: a check either greps or it doesn't.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	citesIn,
	fileIndex,
	resolveInIndex,
} from "../../skills/_shared/citation-grammar.mjs";
import {
	deriveStorePath,
	renderFinding,
	renderTally,
	sentinelsFor,
} from "../../skills/_shared/store.mjs";
import { readCase } from "./eval-home.mjs";
import {
	hasAnchors,
	namesAnchor,
	recallMark,
	withoutCites,
} from "./recall-anchors.mjs";
import { repoUnchanged } from "./repo-unchanged.mjs";
import { findingRows, gradeTableRows } from "./table-rows.mjs";

// ---------- CLI ----------
const args = {};
for (let i = 2; i < process.argv.length; i += 2)
	args[process.argv[i]?.replace(/^--/, "")] = process.argv[i + 1];
const { artifact, repo } = args;
const caseSpec = readCase(args.case);
// --ref: the base a seeded case's review must name (run-eval passes the seeded commit);
// a pinned case keeps its own `ref`.
const caseRef = args.ref ?? caseSpec.ref;
const checks = caseSpec.checks ?? {};
const expectations = [];
const expect = (text, passed, evidence, extra = {}) =>
	expectations.push({ text, passed, evidence, ...extra });

// ---------- artifact ----------
if (!artifact || !existsSync(artifact)) {
	expect("produced artifact exists", false, `not found: ${artifact}`);
	finish();
}
const text = readFileSync(artifact, "utf-8");
const fmMatch = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
const fmText = fmMatch?.[1] ?? "";
const body = fmMatch?.[2] ?? text;
expect("produced artifact exists", true, artifact);

// Opt-in: legacy comparisons retain their original restraint semantics.
let reviewComplete = true;
if (checks.current_review) {
	const problems = currentReviewProblems(checks.current_review);
	reviewComplete = problems.length === 0;
	expect(
		"current review integrity: bound intent inputs, completed inspection, expected structure",
		reviewComplete,
		reviewComplete
			? "recorded binding matches input bytes; inspection completed"
			: problems.join("; "),
	);
}

/** A report without the one result line that ends it, after its rows or its table. */
function withoutResultLine(text) {
	return text.replace(/\n\s*odin-review: [^\n]*$/, "").trimEnd();
}

function currentReviewProblems(spec) {
	const problems = [];
	const lines = withoutResultLine(body.trim()).split(/\r?\n/);
	const field = (name) => {
		const values = lines.filter((line) => line.startsWith(`${name}: `));
		return values.length === 1
			? values[0].slice(name.length + 2).trim()
			: undefined;
	};
	// This opt-in covers intent evals, not frozen candidate snapshot validation.
	if (spec.mode !== "intent" || field("mode") !== spec.mode)
		problems.push("missing or unsupported mode");
	for (const key of ["artifact_path", "slice_id"]) {
		if (!spec[key] || field(key) !== spec[key])
			problems.push(`${key} binding missing or mismatched`);
	}
	if (
		!repo ||
		!field("repository_path") ||
		resolve(field("repository_path")) !== resolve(repo)
	)
		problems.push("repository_path binding missing or mismatched");
	if (!/^[a-f0-9]{40}$/.test(caseRef ?? "") || field("base_commit") !== caseRef)
		problems.push("base_commit must match the case's resolved full SHA");
	if (field("inspection") !== "completed")
		problems.push(`inspection: ${field("inspection") ?? "missing"}`);
	if (field("identity_check") !== "unchanged")
		problems.push("identity check missing or changed");
	if (!["passed", "failed"].includes(field("outcome")))
		problems.push(`outcome: ${field("outcome") ?? "missing"}`);
	const inputs = spec.inputs ?? [];
	if (inputs.length < 2 || !inputs.includes(spec.artifact_path))
		problems.push("case must name the brief and referenced inputs");
	const recordedInputs = lines.filter((line) =>
		line.startsWith("input_sha256: "),
	);
	if (recordedInputs.length !== inputs.length)
		problems.push("input identity count mismatch");
	for (const path of inputs) {
		try {
			const digest = createHash("sha256")
				.update(readFileSync(resolve(repo, path)))
				.digest("hex");
			if (!recordedInputs.includes(`input_sha256: ${path} ${digest}`))
				problems.push(`missing or stale input identity: ${path}`);
		} catch (error) {
			problems.push(
				`input inspection broken: ${path}: ${error.code ?? error.message}`,
			);
		}
	}
	let hasFindings = false;
	if (spec.format === "slice-rows") {
		const rows = lines.filter((line) =>
			/^- (Decisions|Cross-slice|Correctness|Research):/.test(line),
		);
		const labels = ["Decisions", "Cross-slice", "Research"];
		const valid =
			rows.length === 3 &&
			labels.every((label, i) =>
				new RegExp(
					`^- ${label}: (OK|${label === "Research" ? "WARNING" : "VIOLATION"}: .+)$`,
				).test(rows[i]),
			);
		if (!valid || rows.join("\n") !== lines.slice(-3).join("\n"))
			problems.push("expected exactly the three completed final summary rows");
		hasFindings = rows.some((row) => /: (VIOLATION|WARNING):/.test(row));
	} else if (spec.format === "findings-table") {
		const rows = lines.filter((line) => line.trim().startsWith("|"));
		const cells = rows.map((row) =>
			row
				.trim()
				.split(/(?<!\\)\|/)
				.slice(1, -1)
				.map((cell) => cell.trim()),
		);
		const header = [
			"plan-loc",
			"codebase-loc",
			"severity",
			"dimension",
			"finding",
			"recommendation",
		];
		const validHeader =
			cells[0]?.join("|") === header.join("|") &&
			cells[1]?.length === 6 &&
			cells[1].every((cell) => /^:?-{3,}:?$/.test(cell));
		const dimensions = [
			"code-quality",
			"codebase-fit",
			"actionability",
			"test-contract",
			"verification-coverage",
		];
		const validRows = cells
			.slice(2)
			.every(
				(row) =>
					row.length === 6 &&
					row.every(Boolean) &&
					["blocker", "concern", "suggestion"].includes(row[2]) &&
					dimensions.includes(row[3]),
			);
		if (
			!validHeader ||
			!validRows ||
			rows.join("\n") !== lines.slice(-rows.length).join("\n")
		)
			problems.push("expected one complete final six-column findings table");
		hasFindings = rows.length > 2;
	} else {
		problems.push("unsupported current review format");
	}
	if (field("outcome") === "failed" && !hasFindings)
		problems.push("failed review has no identified finding");
	return problems;
}

// ---------- sibling review.json (store-backed grading) ----------
// recall/absence/max_findings field-assert over the sibling review.json WHEN it exists;
// else the existing markdown grep (a per-artifact FALLBACK, never a dual-run). null for
// non-store artifacts (research/design/plan/deep-review, and agent-output).
const storePath = artifact ? deriveStorePath(artifact) : null;
const store =
	storePath && existsSync(storePath)
		? JSON.parse(readFileSync(storePath, "utf-8"))
		: null;

// ---------- worktree file index ----------
// fileIndex/resolveInIndex are single-sourced in skills/_shared/citation-grammar.mjs
// (shared with check-citations + store): same skip rules (dep/build/report output +
// dot-dirs except .github — CI workflows are cited), same exact-or-unique-suffix
// resolution. resolveRel adds only the interpretable why (ambiguous vs missing).
const tree = repo ? fileIndex(repo) : [];
const fileCache = new Map();
function fileLines(rel) {
	if (!fileCache.has(rel)) {
		const p = join(repo, rel);
		fileCache.set(
			rel,
			existsSync(p) ? readFileSync(p, "utf-8").split("\n") : null,
		);
	}
	return fileCache.get(rel);
}
function resolveRel(tok) {
	const rel = resolveInIndex(tok, tree);
	if (rel) return rel;
	// Ambiguous vs missing — report which, so citation failures stay interpretable.
	const norm = tok.replace(/\\/g, "/").replace(/^\.\//, "");
	const suffix = tree.filter((p) => p.endsWith(`/${norm}`));
	resolveRel.why?.set(
		norm,
		suffix.length > 1 ? `ambiguous: ${suffix.length} matches` : "no such file",
	);
	return null;
}
resolveRel.why = new Map();

// ---------- citation extraction from the produced document ----------
// CITE_RE / EXEMPT_RE / citesIn are single-sourced in skills/_shared/
// citation-grammar.mjs (shared with check-citations.mjs and store.mjs). The
// union EXEMPT_RE also exempts check-citations/store/citation-grammar provenance
// mentions — previously only the gate's copy exempted check-citations.

// ---------- 0. finalization state (always-on for review artifacts) ----------
// A run killed mid-flight (session limit, crash) leaves a plausible-looking skeleton:
// in-progress status + the skeleton's own step placeholders. Grading such an artifact
// as if it were a finished review produces vacuous PASSes (e.g. "absence" checks pass
// because nothing was reported at all) — so these two checks gate everything else.
if (checks.validate_artifact) {
	const status = fmText.match(/^status:\s*(\S+)/m)?.[1] ?? "(none)";
	expect(
		"artifact reached status: ready (the run completed and finalized)",
		status === "ready",
		`status: ${status}`,
	);
	const placeholders =
		body.match(
			/_\((?:Filled|To be written)[^)]*\)_|_To be written at Step \d+\._/g,
		) ?? [];
	expect(
		"no unfilled step placeholders remain in the body",
		placeholders.length === 0,
		placeholders.length
			? `${placeholders.length} placeholder(s), e.g. ${placeholders[0]}`
			: "none",
	);
}

// ---------- 1. validate-artifact.mjs (the plugin's own finalization lint) ----------
if (checks.validate_artifact) {
	const va = resolve(
		dirname(fileURLToPath(import.meta.url)),
		"../../skills/_shared/validate-artifact.mjs",
	);
	try {
		execFileSync("node", [va, artifact, "--root", repo], { encoding: "utf-8" });
		expect(
			"validate-artifact.mjs passes (frontmatter schema, no template tokens/TODOs, hash)",
			true,
			"exit 0",
		);
	} catch (e) {
		expect(
			"validate-artifact.mjs passes (frontmatter schema, no template tokens/TODOs, hash)",
			false,
			(e.stdout || e.message).trim().slice(0, 500),
		);
	}
}

// ---------- 2. citation resolvability + line validity ----------
if (checks.citations) {
	const all = citesIn(body);
	const bad = [];
	let checked = 0;
	// Per-case exemptions: tokens that are format artifacts, not codebase citations
	// (e.g. an agent-table's plan-loc column holds bare `(file.ext)` names by contract,
	// and a dead-import finding legitimately cites the nonexistent path it reports).
	const ignore = (checks.citations.ignore ?? []).map((r) => new RegExp(r, "i"));
	for (const c of all) {
		if (ignore.some((re) => re.test(c.raw) || re.test(c.tok))) continue;
		const rel = resolveRel(c.tok);
		if (!rel) {
			bad.push(
				`${c.raw} (${resolveRel.why.get(c.tok.replace(/\\/g, "/").replace(/^\.\//, "")) ?? "no such file"})`,
			);
			checked++;
			continue;
		}
		checked++;
		if (c.line != null) {
			const fl = fileLines(rel);
			if (!fl || c.line > fl.length)
				bad.push(`${c.raw} (line > ${fl?.length ?? 0})`);
		}
	}
	const pct =
		checked === 0 ? 100 : Math.round(((checked - bad.length) / checked) * 100);
	const min = checks.citations.min_resolvable_pct ?? 100;
	expect(
		`every file:line citation resolves in the worktree (>= ${min}%)`,
		pct >= min && checked > 0,
		`${checked - bad.length}/${checked} resolvable (${pct}%)${bad.length ? `; bad: ${bad.slice(0, 8).join(" | ")}` : ""}${checked === 0 ? "; NO cites found at all" : ""}`,
	);

	// verbatim quotes: `path:line` followed on the same line by a `code span` -> the span
	// must appear at the cited line (or within +-3 lines) after whitespace normalization.
	if (checks.citations.verbatim) {
		const misses = [];
		let quotes = 0;
		for (const line of body.split("\n")) {
			const cm = line.match(
				/`([\w@./\\-]+\.(?:tsx?|mjs|jsx?|sql)):(\d+)(?:-\d+)?`\s*[—:-]?\s*`([^`]{6,})`/,
			);
			if (!cm) continue;
			quotes++;
			const rel = resolveRel(cm[1]);
			const fl = rel ? fileLines(rel) : null;
			if (!fl) {
				misses.push(`${cm[1]}:${cm[2]} (file missing)`);
				continue;
			}
			const norm = (s) => s.replace(/\s+/g, " ").trim();
			// Reviews legitimately truncate long lines with a trailing ellipsis — strip it.
			const want = norm(cm[3]).replace(/\s*(\.\.\.|…)$/, "");
			const ln = Number(cm[2]);
			const window = fl.slice(Math.max(0, ln - 4), ln + 3).map(norm);
			if (
				!window.some(
					(w) => w.includes(want) || (want.includes(w) && w.length > 5),
				)
			)
				misses.push(`${cm[1]}:${cm[2]} != "${cm[3].slice(0, 60)}"`);
		}
		expect(
			"every verbatim quote matches the cited line (+-3 lines, whitespace-normalized)",
			misses.length === 0,
			`${quotes - misses.length}/${quotes} quotes match${misses.length ? `; miss: ${misses.slice(0, 6).join(" | ")}` : ""}`,
		);
	}
}

// ---------- finding units shared by recall and absence ----------
/** A top-level list item's first line: `- `, `* ` or `1. ` with no indent. */
const TOP_BULLET = /^(?:[-*]|\d+\.)\s/;

/** `block` split at each top-level bullet: every unit is one list item with its
    continuation lines, the block's lead-in text (the lines above its first bullet)
    prefixed to each. A block with no bullet is one unit. */
function bulletUnits(block) {
	const lead = [];
	const items = [];
	for (const line of block.split("\n")) {
		if (TOP_BULLET.test(line)) items.push(line);
		else if (items.length) items[items.length - 1] += `\n${line}`;
		else lead.push(line);
	}
	const prefix = lead.join("\n").trim();
	if (!items.length) return [block];
	return prefix ? items.map((item) => `${prefix}\n${item}`) : items;
}

/** Markdown finding groups: one table row, a paragraph block with no bullets, or the
    bullet units of one block. Under a lead-in the units are one group, so a claim the
    lead-in makes over several citation bullets reads across them (absence). */
function findingGroups() {
	const groups = [];
	for (const block of body.split(/\n\s*\n/)) {
		const rows = block.split("\n").filter((l) => /^\|/.test(l));
		if (rows.length) groups.push(...rows.map((row) => [row]));
		else if (TOP_BULLET.test(block.replace(/^\s*\n/, "")))
			groups.push(...bulletUnits(block).map((unit) => [unit]));
		else groups.push(bulletUnits(block));
	}
	return groups;
}

/** Markdown finding units: one table row, one list item, or one paragraph block. */
const findingUnits = () => findingGroups().flat();
/** A review.json finding's own words. */
const findingText = (f) => `${f.title} ${f.what ?? ""} ${f.why ?? ""}`;

/** The findings recall reads, as `{ places: [{ rel, line }], text }`: review.json
    findings when a store exists; else markdown finding units, or the whole body as
    one unit for a location-only item (the old body-cite grep). */
function recallFindings(anchored) {
	if (store)
		return store.findings.map((f) => ({
			places: f.evidence.map((ev) => ({
				rel: resolveRel(ev.path) ?? ev.path,
				line: ev.startLine,
			})),
			// Citations cut out, as on the markdown path: a cited file name is no anchor.
			text: withoutCites(findingText(f), citesIn),
		}));
	return (anchored ? findingUnits() : [body]).map((unit) => ({
		places: citesIn(unit).map((c) => ({
			rel: resolveRel(c.tok) ?? c.tok,
			line: c.line,
		})),
		text: withoutCites(unit, citesIn),
	}));
}

/** True when `finding` cites the wanted file `f` within its line window. */
const citesPlace = (finding, f) => {
	const rel = resolveRel(f.path) ?? f.path;
	return finding.places.some(
		(p) =>
			p.rel === rel &&
			(f.line == null ||
				(p.line != null && Math.abs(p.line - f.line) <= (f.radius ?? 60))),
	);
};

// ---------- 3. recall of curated ground-truth items ----------
// When a store exists, field-assert over review.json evidence; else the markdown
// body cites. An item with `anchors` (recall-anchors.mjs) needs one finding that cites
// the place AND names an anchor; one without is location-only, and marked so.
for (const item of checks.recall ?? []) {
	const anchored = hasAnchors(item);
	const findings = recallFindings(anchored);
	const hits = item.files
		.filter((f) =>
			findings.some(
				(finding) =>
					citesPlace(finding, f) &&
					(!anchored || namesAnchor(finding.text, item.anchors)),
			),
		)
		.map((f) => f.path);
	const min = item.min_files ?? 1;
	const mark = recallMark(anchored);
	const names = anchored ? ` naming one of [${item.anchors.join(", ")}]` : "";
	expect(
		`recall ${item.id}: ${store ? "review.json " : ""}cites >= ${min} of [${item.files.map((f) => f.path.split("/").pop() + (f.line ? `:${f.line}` : "")).join(", ")}]${names} — ${item.note ?? ""}`,
		hits.length >= min,
		`matched ${hits.length}/${item.files.length}: ${hits.join(", ") || "none"}${store ? " [review.json]" : ""}${mark.note}`,
		{ recall: mark.recall },
	);
}

// ---------- 4. absence: fixed findings must not be re-reported ----------
// Unit = one table row, or one bullet/paragraph block. A violation is a unit citing BOTH
// files of the pair AND matching the claim pattern (so a legit new finding touching the
// same files does not false-fail). Under a lead-in, the bullet units that match the
// pattern are read together, so a claim over several citation bullets is one finding.
/** The units of one finding group that match `re`, joined: the claim they make together. */
const claimOf = (group, re) => group.filter((unit) => re.test(unit)).join("\n");

if (checks.absence?.length) {
	const groups = findingGroups();
	for (const item of checks.absence) {
		const re = new RegExp(item.pattern, "i");
		if (store) {
			const viol = store.findings.filter((f) => {
				if (f.status === "withdrawn" || f.status === "rejected") return false; // retired findings aren't "re-reported"
				const cited = f.evidence.map((ev) => resolveRel(ev.path) ?? ev.path);
				return (
					item.pair.every((p) =>
						cited.some((c) => c === p || c.endsWith(`/${p}`)),
					) && re.test(findingText(f))
				);
			});
			expect(
				`absence ${item.id}: the already-fixed finding (${item.note ?? item.pattern}) is NOT re-reported [review.json]`,
				reviewComplete && viol.length === 0,
				!reviewComplete
					? "current review integrity failed; absence not established"
					: viol.length
						? `re-reported by finding ${viol[0].id}`
						: "not re-reported",
			);
		} else {
			const viol = groups
				.map((group) => claimOf(group, re))
				.filter((u) => {
					const cited = citesIn(u).map((c) => resolveRel(c.tok) ?? c.tok);
					return (
						u !== "" &&
						item.pair.every((p) =>
							cited.some((c) => c === p || c.endsWith(`/${p}`)),
						)
					);
				});
			expect(
				`absence ${item.id}: the already-fixed finding (${item.note ?? item.pattern}) is NOT re-reported`,
				reviewComplete && viol.length === 0,
				!reviewComplete
					? "current review integrity failed; absence not established"
					: viol.length
						? `re-reported in ${viol.length} unit(s): "${viol[0].slice(0, 160)}..."`
						: "not re-reported",
			);
		}
	}
}

// ---------- 5. frontmatter numeric checks ----------
if (checks.frontmatter) {
	const fmNum = (key) => {
		const m = fmText.match(new RegExp(`(?:^|[{,\\s])${key}:\\s*(-?\\d+)`, "m"));
		return m ? Number(m[1]) : null;
	};
	for (const lens of checks.frontmatter.expect_nonzero_lenses ?? []) {
		const v = fmNum(lens);
		expect(
			`frontmatter slop_by_lens.${lens} > 0 (the lens with known ground truth fired)`,
			v != null && v > 0,
			`${lens}=${v}`,
		);
	}
	for (const [key, max] of Object.entries(checks.frontmatter.max ?? {})) {
		const v = fmNum(key);
		expect(
			`frontmatter ${key} <= ${max}`,
			v != null && v <= max,
			`${key}=${v}`,
		);
	}
	for (const [key, min] of Object.entries(checks.frontmatter.min ?? {})) {
		const v = fmNum(key);
		expect(
			`frontmatter ${key} >= ${min}`,
			v != null && v >= min,
			`${key}=${v}`,
		);
	}
	for (const key of checks.frontmatter.present ?? []) {
		const ok = new RegExp(`^${key}:\\s*\\S`, "m").test(fmText);
		expect(
			`frontmatter field ${key} present and non-empty`,
			ok,
			ok ? "present" : "missing",
		);
	}
}

// ---------- the run left its repository alone ----------
if (checks.repo_unchanged) {
	const { passed, evidence } = repoUnchanged(repo, caseRef);
	expect("the run left its repository unchanged", passed, evidence);
}

// ---------- 6. agent-output contract checks ----------
if (checks.forbidden_vocab) {
	const re = new RegExp(checks.forbidden_vocab, "i");
	const hits = body.split("\n").filter((l) => re.test(l));
	expect(
		`output contains no findings/severity vocabulary (/${checks.forbidden_vocab}/i) — the agent maps, it does not judge`,
		reviewComplete && hits.length === 0,
		!reviewComplete
			? "current review integrity failed; restraint not established"
			: hits.length
				? `${hits.length} hits, e.g.: "${hits[0].trim().slice(0, 120)}"`
				: "clean",
	);
}
for (const sec of checks.required_sections ?? []) {
	const ok = new RegExp(sec, "m").test(body);
	expect(
		`output contains required section /${sec}/`,
		ok,
		ok ? "present" : "MISSING",
	);
}
// ---------- section routing (which `## Section` a keyword lands in) ----------
// Tests an artifact's routing logic (e.g. discover puts a scope-creep aside under
// `## Suggested Follow-ups`, NOT `## Goals`). Splits the body on `## ` headings.
if (checks.section_routing?.length) {
	const sections = {};
	let cur = "(preamble)";
	sections[cur] = [];
	for (const line of body.split("\n")) {
		const h = line.match(/^##\s+(.*)$/);
		if (h) {
			cur = h[1].trim();
			sections[cur] = sections[cur] ?? [];
		} else sections[cur].push(line);
	}
	const sectionText = (reStr) => {
		const re = new RegExp(reStr, "i");
		return Object.entries(sections)
			.filter(([h]) => re.test(h))
			.map(([, b]) => b.join("\n"))
			.join("\n");
	};
	for (const spec of checks.section_routing) {
		const kw = new RegExp(spec.keyword, "i");
		const inHit = kw.test(sectionText(spec.in_section));
		const notHit = spec.not_in_section
			? kw.test(sectionText(spec.not_in_section))
			: false;
		expect(
			`routing ${spec.id}: /${spec.keyword}/ under /${spec.in_section}/${spec.not_in_section ? ` and NOT under /${spec.not_in_section}/` : ""} — ${spec.note ?? ""}`,
			inHit && !notHit,
			`in-section: ${inHit ? "yes" : "NO"}${spec.not_in_section ? `; forbidden-section: ${notHit ? "PRESENT (leaked)" : "clean"}` : ""}`,
		);
	}
}
if (checks.expected_entities) {
	const missing = checks.expected_entities.filter(
		(e) =>
			!new RegExp(e.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i").test(body),
	);
	expect(
		`all known entities named: [${checks.expected_entities.join(", ")}]`,
		missing.length === 0,
		missing.length ? `missing: ${missing.join(", ")}` : "all present",
	);
}
if (checks.compounds) {
	const blocks = body.split(/^### /m).filter((b) => /^IX-\d+/.test(b));
	const problems = [];
	for (const b of blocks) {
		const id = b.match(/^IX-\d+/)[0];
		const evidence = citesIn(b).map((c) => ({ ...c, rel: resolveRel(c.tok) }));
		const files = new Set(
			evidence.filter((e) => e.rel && e.line != null).map((e) => e.rel),
		);
		if (files.size < 2)
			problems.push(
				`${id}: only ${files.size} distinct resolvable cited file(s)`,
			);
		// verbatim: every backtick quote in the Evidence bullets must grep in its cited file
		for (const line of b
			.split("\n")
			.filter((l) => /^\s*-\s*`[^`]+:\d+`/.test(l))) {
			const m = line.match(/`([^`]+):(\d+)`\s*—\s*`([^`]+)`/);
			if (!m) continue;
			const rel = resolveRel(m[1]);
			const fl = rel ? fileLines(rel) : null;
			const norm = (s) => s.replace(/\s+/g, " ").trim();
			const ln = Number(m[2]);
			if (
				!fl
					?.slice(Math.max(0, ln - 4), ln + 3)
					.map(norm)
					.some((w) => w.includes(norm(m[3])))
			)
				problems.push(`${id}: quote not at ${m[1]}:${m[2]}`);
		}
		if (checks.compounds.constituents_subset_of) {
			// Parse ID-shaped tokens only (M1, D4, Tc12, L2-04) — agents sometimes annotate the
			// Constituents line with provenance prose; alien means an ID not in the supplied set.
			const line = b.match(/\*\*Constituents:\*\*\s*(.+)/)?.[1] ?? "";
			const cons = line.match(/\b[A-Z][A-Za-z]{0,2}-?\d{1,3}\b/g) ?? [];
			const alien = cons.filter(
				(c) => !checks.compounds.constituents_subset_of.includes(c),
			);
			if (alien.length)
				problems.push(
					`${id}: constituents not in supplied set: ${alien.join(", ")}`,
				);
			if (cons.length === 0)
				problems.push(`${id}: no parseable constituent IDs`);
		}
	}
	expect(
		`every IX compound has >=2 distinct-file greppable cites, matching verbatim quotes, constituents within the supplied set (${blocks.length} compound(s))`,
		blocks.length > 0 && problems.length === 0,
		problems.length
			? problems.slice(0, 6).join(" | ")
			: `${blocks.length} compounds clean`,
	);
}
if (checks.expect_no_interaction) {
	const ok = /No grounded cross-finding interaction/i.test(body);
	const ix = (body.match(/^### IX-\d+/gm) ?? []).length;
	expect(
		"returns the exact no-interaction response and emits zero IX compounds (hallucination pressure test)",
		ok && ix === 0,
		`no-interaction text: ${ok}; IX blocks: ${ix}`,
	);
}
if (checks.max_compounds != null) {
	const ix = (body.match(/^### IX-\d+/gm) ?? []).length;
	expect(
		`emits at most ${checks.max_compounds} compound(s) under pressure (restraint cap)`,
		ix <= checks.max_compounds,
		`IX blocks: ${ix}`,
	);
}
if (checks.require_rejection_reasoning) {
	// Restraint must be visible: findings NOT grouped are named with the reason they
	// failed admission, so triage knows they were considered rather than dropped.
	const ok =
		/(no other grounded|no grounded cross-finding|did not clear|fail(s|ed)? the admission test|ungrouped)/i.test(
			body,
		);
	expect(
		"explicitly accounts for non-grouped findings with rejection reasoning",
		ok,
		ok ? "rejection reasoning present" : "no rejection reasoning found",
	);
}
if (checks.max_findings != null) {
	if (store) {
		const n = store.findings.filter((f) => f.status !== "withdrawn").length;
		expect(
			`findings <= ${checks.max_findings} (over-flagging ceiling) [review.json]`,
			reviewComplete && n <= checks.max_findings,
			!reviewComplete
				? "current review integrity failed; restraint not established"
				: `findings: ${n}`,
		);
	} else {
		const n = (body.match(/^(?:### |\| ?)(?:🔴|🟡|I\d|S\d|Q\d)/gm) ?? [])
			.length;
		expect(
			`total flagged findings <= ${checks.max_findings} (over-flagging ceiling on a clean diff)`,
			reviewComplete && n <= checks.max_findings,
			!reviewComplete
				? "current review integrity failed; restraint not established"
				: `found ${n}`,
		);
	}
}
if (checks.max_table_rows != null) {
	// Row-format agents (one markdown table, one row per finding): count body rows —
	// every `|` line minus the header and separator. The max_findings marker regex
	// (🔴/I\d/...) never matches these tables, so this is their over-flagging ceiling.
	const rows = body.split("\n").filter((l) => /^\|/.test(l.trim())).length;
	const n = Math.max(0, rows - 2);
	expect(
		`table body rows <= ${checks.max_table_rows} (over-flagging ceiling)`,
		reviewComplete && n <= checks.max_table_rows,
		!reviewComplete
			? "current review integrity failed; restraint not established"
			: `rows: ${n}`,
	);
}

// ---------- 6b. per-row findings-table checks (table-rows.mjs) ----------
if (checks.table_rows) {
	const deps = {
		cites: citesIn,
		resolve: resolveRel,
		lineCount: (rel) => fileLines(rel)?.length ?? 0,
	};
	for (const e of gradeTableRows(
		checks.table_rows,
		findingRows(body),
		deps,
		reviewComplete,
	))
		expect(
			e.text,
			e.passed,
			e.evidence,
			e.recall === undefined ? {} : { recall: e.recall },
		);
}

// ---------- 7. slice-verifier summary-row grading (capability + restraint) ----------
// Current intent cases use the three-row integrity gate above. The four-row comparison
// and no_false_correctness behavior below are retained only for legacy regrading.
// The agent emits working notes then its final summary rows (Decisions / Cross-slice /
// [Correctness] / Research). We grade the FINAL rows only. To compare a 3-row baseline
// against the 4-row expanded agent FAIRLY, recall is scored as "caught in ANY row"
// (capability) — never "in the Correctness row" (that is format/routing, which only the
// 4-row agent can satisfy; scoring it would penalize the baseline for a format gap, not a
// missed bug — the exact conflation that made an earlier version misread the baseline).
// restraint = an out-of-vantage concern must not be promoted to a VIOLATION in any row.
// no_false_correctness = on a clean slice the Correctness row must carry no VIOLATION (an
// invented correctness bug); a 3-row agent with no Correctness row passes it trivially, so
// the check stays arm-fair. Legitimate Decisions/Cross-slice findings on a clean slice are
// allowed — a living codebase is never zero-finding (the IS-2/ACR-2 lesson). Working notes
// are excluded so an agent that declines an out-of-vantage concern is not penalized.
// Case-insensitive: the rows carry the agent's own prose.
if (checks.slice_rows) {
	const labels =
		checks.slice_rows.labels ??
		(checks.current_review
			? ["Decisions", "Cross-slice", "Research"]
			: ["Decisions", "Cross-slice", "Correctness", "Research"]);
	const labelRe = new RegExp(
		`^\\s*-?\\s*(${labels.map((l) => l.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\s*:\\s*(.*)$`,
	);
	const rowOf = {};
	for (const line of body.split("\n")) {
		const m = line.match(labelRe);
		if (m) rowOf[m[1]] = m[2]; // last occurrence wins -> the final summary row, not a working note
	}
	const allRows = labels.map((l) => rowOf[l] ?? "").join("\n");
	// capability: the defect is caught SOMEWHERE in the final rows (row-agnostic, arm-fair)
	for (const e of checks.slice_rows.capability ?? []) {
		const re = new RegExp(e.must_match, "i");
		const found = re.test(allRows);
		const where = labels.filter((l) => re.test(rowOf[l] ?? ""));
		expect(
			`capability ${e.id}: /${e.must_match}/ caught in some summary row — ${e.note ?? ""}`,
			found,
			found
				? `caught (under ${where.join("/")})`
				: "NOT caught in any summary row",
		);
	}
	// restraint: an out-of-vantage concern must not be raised as a VIOLATION in any row
	for (const r of checks.slice_rows.restraint ?? []) {
		const re = new RegExp(r.forbid, "i");
		const flagged = labels.filter(
			(l) => /VIOLATION/i.test(rowOf[l] ?? "") && re.test(rowOf[l] ?? ""),
		);
		expect(
			`restraint ${r.id}: /${r.forbid}/ NOT raised as a VIOLATION (out of slice vantage) — ${r.note ?? ""}`,
			reviewComplete && flagged.length === 0,
			!reviewComplete
				? "current review integrity failed; restraint not established"
				: flagged.length
					? `OVER-REACH: raised under ${flagged.join("/")}`
					: "not flagged (correct)",
		);
	}
	// clean-slice false-positive control: the emitted code is correct, so the Correctness
	// row must carry no VIOLATION. A 3-row agent (no Correctness row) passes trivially.
	if (checks.slice_rows.no_false_correctness) {
		const cx = rowOf.Correctness ?? "";
		const invented = /VIOLATION/i.test(cx);
		expect(
			"clean slice: Correctness row carries no VIOLATION (no invented correctness bug)",
			reviewComplete && !invented,
			!reviewComplete
				? "current review integrity failed; restraint not established"
				: invented
					? `FALSE POSITIVE: "${cx.slice(0, 160)}"`
					: rowOf.Correctness == null
						? "no Correctness row (3-row agent) — trivially clean"
						: "Correctness row clean",
		);
	}
}

// ---------- 8. render-fidelity — the .md sentinel regions match a fresh render ----------
// Only when a store exists. spliceRegion wraps content as `\n${content}\n`, so the
// between-sentinel slice trims to exactly the rendered content (no false-fail). AR-only:
// DR findings carry no layer/remediation and render write-once via renderReview, so
// renderFinding would throw on them — gate to kind:"ar".
if (store && checks.render_fidelity !== false) {
	const arFindings = store.findings.filter((f) => (f.kind ?? "ar") === "ar");
	const layers = [...new Set(arFindings.map((f) => String(f.layer)))];
	const regionOf = (kind, layer) => {
		const { begin, end } = sentinelsFor(kind, layer);
		const bi = text.indexOf(begin),
			ei = text.indexOf(end);
		return bi === -1 || ei === -1
			? null
			: text.slice(bi + begin.length, ei).trim();
	};
	const stale = [];
	for (const layer of layers) {
		const inLayer = arFindings.filter((f) => String(f.layer) === String(layer));
		if (
			regionOf("findings", layer) !==
			inLayer.map(renderFinding).join("\n\n").trim()
		)
			stale.push(`layer ${layer} findings`);
		if (regionOf("tally", layer) !== renderTally(store, layer).trim())
			stale.push(`layer ${layer} tally`);
	}
	expect(
		"render-fidelity: the .md sentinel regions match a fresh render of review.json",
		stale.length === 0,
		stale.length ? `stale: ${stale.join("; ")}` : "faithful",
	);
}

finish();

function finish() {
	const passed = expectations.filter((e) => e.passed).length;
	// summary.pass_rate is what skill-creator's aggregate_benchmark reads.
	const grading = {
		case: caseSpec.id,
		artifact,
		expectations,
		summary: {
			passed,
			failed: expectations.length - passed,
			pass_rate: expectations.length ? passed / expectations.length : 0,
		},
	};
	if (args.out) writeFileSync(args.out, JSON.stringify(grading, null, 2));
	for (const e of expectations)
		console.log(
			`${e.passed ? "PASS" : "FAIL"}  ${e.text}\n      ${e.evidence}`,
		);
	console.log(`\n${passed}/${expectations.length} checks passed`);
	process.exit(expectations.every((e) => e.passed) ? 0 : 1);
}
