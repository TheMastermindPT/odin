// review-yield.mjs — how much of each reviewer's output the developer acts on. Reads the
// triaged review tables under one or more roots (any `*review*.md` with a `source`
// column, plus deep-review stores `*.json` with `kind: "dr"` findings) and prints, per
// reviewer source, the findings and how their resolutions split:
//   acted      fixed / fix / applied
//   not-acted  dismissed / rejected / residual / accepted risk
//   deferred   deferred / follow-up / carried
//   pending    no decision yet (blank, a question, a proposal-only table, `open`)
//   unknown    a resolution the closed vocabulary does not cover (never folded in)
// Yield = acted / (acted + not-acted + deferred); `n/a` when nothing was triaged.
// A multi-source row counts once per source. Withdrawn deep-review findings are left out.
// A headless model of another provider (`odin cross`) is its own source,
// `cross:<provider>/<model>` (cross-source.mjs), lower case wherever it is read: as a
// table source cell, a deep-review store lens, the `source` of a lens `X` store finding,
// or a cross findings file (`odin cross` data or its envelope, under a `reviews`
// folder; each finding ingest kept is pending).
//
// CLI, run only as the entry point:
//   node review-yield.mjs --root <dir> [--root <dir>]...
// Prints `review-yield: complete` (exit 0) or `review-yield: partial` (exit 1: some file
// could not be read; each is named on stderr as `review-yield: broken: <path>[:<line>]:
// <detail>`), then the table; `records: none` when no review file exists. A bad call or an
// unreadable root prints `review-yield: broken: <detail>` on stderr and exits 2.
//
// A fixed blocker's resolution may carry its triage tag, `fixed — patch: <reason>` or
// `fixed — mechanism: <option>` (artifact-review-dispatch.md section 4): triageOf reads
// it, and each finding readReviews returns carries it (null when the row has none).
//
// Importable: classifyResolution, normalizeSources, yieldOf, triageOf, sharesLocation
// and evidenceOverlaps (two findings cite the same file within 10 lines; fold-findings.mjs),
// countBySource, storeFindings (one store or cross file's text; pure); readReviews
// (reads the files).

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileIndex, resolveInIndex } from "./citation-grammar.mjs";
// A headless model of another provider (`odin cross`): `cross:<provider>/<model>`, kept
// whole as its own source.
import { CROSS_LENS, CROSS_SOURCE, crossSource } from "./cross-source.mjs";
import { EXTERNAL_LENS, EXTERNAL_SOURCE } from "./external-source.mjs";
import { parseFences } from "./fences.mjs";
import { isMain } from "./is-main.mjs";
import { realPath } from "./real-path.mjs";

const RESOLUTIONS = [
	["acted", /^(fixed|fix|applied|apply)\b/],
	[
		"not-acted",
		/^(dismissed|dismiss|rejected|reject|residual|developer-accepted residual|accepted risk|accept)\b/,
	],
	[
		"deferred",
		/^(deferred|defer|follow-up|follow up|possible follow-up|carried|carry)\b/,
	],
	["pending", /^(to the developer|pending|open\b|\*\*)/],
];

/** The bucket a resolution cell falls in. */
export const classifyResolution = (cell) => {
	const text = String(cell ?? "")
		.trim()
		.toLowerCase();
	if (!text) return "pending";
	return (
		RESOLUTIONS.find(([, pattern]) => pattern.test(text))?.[0] ?? "unknown"
	);
};

const SOURCE_NAMES = [
	["code", /^(code|cr|artifact-code-reviewer)$/],
	["coverage", /^(coverage|cov|artifact-coverage-reviewer)$/],
	["verifier", /^(verifier|sv|slice-verifier|slice(-[a-z0-9]+)?)$/],
];
// A finding ID or count after a source (`SV 8, 11`, `SV C-3, M-7`), not a source.
const FINDING_ID = /^([a-z]{0,2}-?\d+[a-z]?|×\d+)$/;

// The triage tag artifact-review-dispatch.md section 4 records on a fixed blocker:
// `fixed — patch: <reason>` or `fixed — mechanism: switched to <option>`.
const TRIAGE = /^fixed\s+(?:—|–|--?)\s*(patch|mechanism):/;

/** `patch` or `mechanism` for a resolution cell that records the triage tag, else null. */
export const triageOf = (cell) =>
	TRIAGE.exec(
		String(cell ?? "")
			.trim()
			.toLowerCase(),
	)?.[1] ?? null;

/** The reviewer sources a `source` cell names, each once. */
const ALL_THREE = /^\s*all\b|\ball three\b/;

/** The reviewer a single source word names, or `other`. */
const sourceName = (part) =>
	CROSS_SOURCE.test(part) || EXTERNAL_SOURCE.test(part)
		? part
		: (SOURCE_NAMES.find(([, re]) => re.test(part))?.[0] ?? "other");

export const normalizeSources = (cell) => {
	const raw = String(cell ?? "").toLowerCase();
	if (ALL_THREE.test(raw)) return ["code", "coverage", "verifier"];
	const parts = raw
		.replace(/\([^)]*\)/g, " ")
		.split(/[,;]|\band\b/)
		.map((part) => part.trim().split(/\s+/)[0] ?? "")
		.filter((part) => part && !FINDING_ID.test(part));
	const names = parts.map(sourceName);
	return [...new Set(names.length ? names : ["other"])];
};

/** `acted / (acted + not-acted + deferred)` as a whole percent, or `n/a`. */
export const yieldOf = (counts) => {
	const triaged = counts.acted + counts["not-acted"] + counts.deferred;
	return triaged ? `${Math.round((counts.acted / triaged) * 100)}%` : "n/a";
};

/** A table row's cells, honouring `\|` inside code spans. */
const cellsOf = (line) =>
	line
		.split(/(?<!\\)\|/)
		.slice(1, -1)
		.map((cell) => cell.trim());

const SEPARATOR = /^\|[\s:|-]+\|$/;

/** True when line `i` opens a table: a `|` row followed by a separator row. */
const opensTable = (lines, i) =>
	lines[i].startsWith("|") && SEPARATOR.test(lines[i + 1]?.trim() ?? "");

/** Findings of one table whose header is at line `i`; rows with the wrong cell count go to `broken`. */
const tableFindings = (path, lines, i, broken) => {
	const header = cellsOf(lines[i]).map((h) => h.toLowerCase());
	const source = header.indexOf("source");
	if (source === -1) return [];
	const resolution = header.indexOf("resolution");
	const findings = [];
	for (let j = i + 2; j < lines.length && lines[j].startsWith("|"); j++) {
		const cells = cellsOf(lines[j]);
		if (cells.length !== header.length) {
			broken.push(
				`${path}:${j + 1}: ${cells.length} cells, header has ${header.length}`,
			);
			continue;
		}
		const cell = resolution === -1 ? "" : cells[resolution];
		findings.push({
			sources: normalizeSources(cells[source]),
			bucket: classifyResolution(cell),
			triage: triageOf(cell),
		});
	}
	return findings;
};

/** The lines of `text`, trimmed so indented tables count, with fenced code blanked so
    example tables do not (fences.mjs owns fence parsing). Line numbers are kept. */
const tableLines = (path, text, broken) => {
	// Left-trimmed so a fence nested in a list item is still a fence.
	const { fences, unterminated } = parseFences(
		text
			.split(/\r?\n/)
			.map((line) => line.trimStart())
			.join("\n"),
	);
	const spans = fences.map((f) => [f.start, f.end]);
	if (unterminated) {
		broken.push(`${path}:${unterminated.start}: unterminated code fence`);
		spans.push([unterminated.start, Number.POSITIVE_INFINITY]);
	}
	const fenced = (no) => spans.some(([start, end]) => no >= start && no <= end);
	return text
		.split(/\r?\n/)
		.map((line, i) => (fenced(i + 1) ? "" : line.trim()));
};

/** Findings `[{ sources, bucket }]` of a review markdown file; broken rows go to `broken`. */
const markdownFindings = (path, text, broken) => {
	const lines = tableLines(path, text, broken);
	return lines.flatMap((_, i) =>
		opensTable(lines, i) ? tableFindings(path, lines, i, broken) : [],
	);
};

const STORE_BUCKETS = {
	accepted: "acted",
	rejected: "not-acted",
	deferred: "deferred",
	open: "pending",
};

/** The source of a deep-review store lens: a cross lens (`cross:<provider>/<model>`) is
    that model, in lower case; any other is `deep-review:<lens>`. */
const lensSource = (lens) =>
	CROSS_SOURCE.test(String(lens))
		? String(lens).toLowerCase()
		: `deep-review:${lens}`;

/** The source of a deep-review store finding: a lens `X` (cross-model) or lens `E`
    (external bot) finding's own `source`, in lower case; else its lens's (lensSource). */
const drSource = (f) => {
	if (f.lens === CROSS_LENS && CROSS_SOURCE.test(String(f.source ?? "")))
		return String(f.source).toLowerCase();
	if (f.lens === EXTERNAL_LENS && EXTERNAL_SOURCE.test(String(f.source ?? "")))
		return String(f.source).toLowerCase();
	return lensSource(f.lens);
};

const UNIQUE_LINE_WINDOW = 10;
const SUBSUMED_BY = /\[subsumed-by\s+([^\s\]]+)\]/i;

const normRepoPath = (p) =>
	String(p ?? "")
		.trim()
		.replaceAll("\\", "/")
		.replace(/^(?:\.\/)+/, "");

const normClaimRoot = (v) =>
	typeof v === "string" ? v.trim().toLowerCase() : "";

const sameCitedPath = (aRaw, bRaw, index) => {
	const a = normRepoPath(aRaw);
	const b = normRepoPath(bRaw);
	if (!a || !b) return false;
	if (a === b) return true;
	// Without an index nothing proves a suffix names the same file: root `a.ts` and
	// `lib/x/a.ts` can both exist, so different strings stay different files.
	if (!Array.isArray(index)) return false;
	const resolved = resolveInIndex(a, index);
	// Only an index that resolves both to one file merges them. One or neither in the
	// index proves nothing (a moved or deleted file): resolving historical citations
	// against the reviewed tree is the deferred CodeRabbit follow-up from PR 22.
	return resolved !== null && resolved === resolveInIndex(b, index);
};

export const evidenceOverlaps = (ev, oev, index) => {
	if (!sameCitedPath(ev?.path, oev?.path, index)) return false;
	if (!Number.isInteger(ev?.startLine) || !Number.isInteger(oev?.startLine))
		return false;
	const aStart = ev.startLine - UNIQUE_LINE_WINDOW;
	const aEnd = (ev.endLine ?? ev.startLine) + UNIQUE_LINE_WINDOW;
	const bStart = oev.startLine;
	const bEnd = oev.endLine ?? oev.startLine;
	return aStart <= bEnd && bStart <= aEnd;
};

export const sharesLocation = (f, odin, index) =>
	Array.isArray(f.evidence) &&
	Array.isArray(odin.evidence) &&
	f.evidence.some((ev) =>
		odin.evidence.some((oev) => evidenceOverlaps(ev, oev, index)),
	);

const isSubsumedByOdin = (f, odinIds) => {
	const match = SUBSUMED_BY.exec(String(f.title ?? ""));
	return match !== null && odinIds.has(match[1].toUpperCase());
};

const isUniqueExternalCatch = (f, odinActive, odinIds, odinRoots, index) => {
	if (
		f.lens !== EXTERNAL_LENS ||
		f.status !== "accepted" ||
		f.verify !== "Verified"
	) {
		return false;
	}
	const root = normClaimRoot(f.claimRoot);
	if (root && odinRoots.has(root)) return false;
	if (isSubsumedByOdin(f, odinIds)) return false;
	return !odinActive.some((o) => sharesLocation(f, o, index));
};

/** The cross result a cross findings file holds (`odin cross` data, or its whole
    envelope), or null when it is none. */
const crossResultOf = (parsed) => {
	const data = parsed?.command === "cross" ? parsed.data : parsed;
	return data?.schema_version === 1 && data.role === "review" ? data : null;
};

/** Findings of a cross result, pending until triaged; those ingest rejected left out. */
const crossFindings = (cross) =>
	(cross.findings ?? [])
		.filter((f) => f.ingest_status === "ok")
		.map(() => ({
			sources: [crossSource(cross.provider, cross.model)],
			bucket: "pending",
			triage: null,
		}));

/** Findings of a deep-review store (one source per lens; withdrawn findings left out
    except Falsified external bot claims which count as not-acted), or of a cross
    findings file; throws on text that is not JSON. */
export const storeFindings = (text, { index } = {}) => {
	const store = JSON.parse(text);
	const cross = crossResultOf(store);
	if (cross) return crossFindings(cross);
	const drFindings = (store.findings ?? []).filter((f) => f.kind === "dr");
	const odinActive = drFindings.filter(
		(f) => f.lens !== EXTERNAL_LENS && f.status !== "withdrawn",
	);
	const odinIds = new Set(
		odinActive.map((f) => String(f.id ?? "").toUpperCase()).filter(Boolean),
	);
	const odinRoots = new Set(
		odinActive.map((f) => normClaimRoot(f.claimRoot)).filter(Boolean),
	);
	const out = [];
	for (const f of drFindings) {
		const isExternal = f.lens === EXTERNAL_LENS;
		let bucket;
		if (f.status === "withdrawn") {
			if (isExternal && f.verify === "Falsified") bucket = "not-acted";
			else continue;
		} else {
			bucket = STORE_BUCKETS[f.status] ?? "unknown";
		}
		const finding = {
			sources: [drSource(f)],
			bucket,
			triage: null,
		};
		if (
			isExternal &&
			isUniqueExternalCatch(f, odinActive, odinIds, odinRoots, index)
		) {
			finding.uniqueCatch = true;
		}
		out.push(finding);
	}
	return out;
};

/** Review files under `root`: `*review*.md` anywhere, `*.json` under a `reviews` folder. */
const isReviewFile = (dir, name) =>
	(/review/i.test(name) && name.endsWith(".md")) ||
	(name.endsWith(".json") && basename(resolve(dir)) === "reviews");

const firstLine = (error) => String(error?.message ?? error).split(/\r?\n/)[0];

/** True when `root` is a readable folder; else why goes to `broken`. */
const isReadableRoot = (root, broken) => {
	let stats;
	try {
		stats = statSync(root);
	} catch (error) {
		broken.push(`${root}: ${firstLine(error)}`);
		return false;
	}
	if (stats.isDirectory()) return true;
	broken.push(`${root}: not a readable folder`);
	return false;
};

/** The entries of `dir`; one that cannot be read goes to `broken` (thrown when null). */
const entriesOf = (dir, broken) => {
	try {
		return readdirSync(dir, { withFileTypes: true });
	} catch (error) {
		if (broken === null) throw error;
		broken.push(`${dir}: ${firstLine(error)}`);
		return [];
	}
};

/** The files under `root` that `keep(dir, name)` keeps, sorted; a folder that cannot be
    read goes to `broken` (thrown when `broken` is null). */
const filesUnder = (root, keep, broken = null) => {
	if (broken !== null && !isReadableRoot(root, broken)) return [];
	const out = [];
	const walk = (dir) => {
		for (const entry of entriesOf(dir, broken)) {
			const path = join(dir, entry.name);
			if (entry.isDirectory()) walk(path);
			else if (keep(dir, entry.name)) out.push(path);
		}
	};
	walk(root);
	return out.sort();
};

const reviewFiles = (root, broken = null) =>
	filesUnder(root, isReviewFile, broken);

const BUCKETS = ["acted", "not-acted", "deferred", "pending", "unknown"];

/** The root after `--root`; throws on any other flag or a missing value. */
const rootAt = (argv, i) => {
	if (argv[i] !== "--root") throw new Error(`unknown option: ${argv[i]}`);
	if (argv[i + 1] === undefined) throw new Error("--root needs a value");
	return argv[i + 1];
};

const parseArgs = (argv) => {
	const roots = [];
	for (let i = 0; i < argv.length; i += 2) roots.push(rootAt(argv, i));
	if (!roots.length) throw new Error("--root is required");
	return roots;
};

const repoRootFor = (filePath) => {
	let dir = dirname(resolve(filePath));
	for (;;) {
		if (basename(dir) === ".odin") {
			const parent = dirname(dir);
			return parent !== dir ? parent : null;
		}
		const parent = dirname(dir);
		if (parent === dir) return null;
		dir = parent;
	}
};

/** Findings and deduplicated file count across `{ root, path }` entries; a file that
    cannot be read goes to `broken` and is still counted. When scanning multiple roots,
    a later root's file with the same root-relative path and sha256 content as an
    earlier root's file is skipped so shared worktree files are not double-counted. */
const collect = (entries, multiRoot, broken) => {
	const seenCanonical = new Set();
	const seenContent = new Set();
	const indexCache = new Map();
	const indexFor = (filePath) => {
		const repoRoot = repoRootFor(filePath);
		if (repoRoot === null) return undefined;
		if (!indexCache.has(repoRoot))
			indexCache.set(repoRoot, fileIndex(repoRoot));
		return indexCache.get(repoRoot);
	};
	const findings = [];
	let files = 0;
	for (const { root, path } of entries) {
		const canonical = realPath(path);
		if (seenCanonical.has(canonical)) continue;
		seenCanonical.add(canonical);
		let text;
		try {
			text = readFileSync(path, "utf-8");
		} catch (error) {
			files++;
			broken.push(`${path}: ${firstLine(error)}`);
			continue;
		}
		if (multiRoot) {
			const rel =
				sep === "\\"
					? relative(root, path).replaceAll("\\", "/")
					: relative(root, path);
			// Normalize CRLF so identical committed files checked out with different
			// line endings across worktrees on Windows hash identically.
			const hash = createHash("sha256")
				.update(text.replaceAll("\r\n", "\n"))
				.digest("hex");
			const key = `${rel}\0${hash}`;
			if (seenContent.has(key)) continue;
			seenContent.add(key);
		}
		files++;
		try {
			findings.push(
				...(path.endsWith(".json")
					? storeFindings(text, { index: indexFor(path) })
					: markdownFindings(path, text, broken)),
			);
		} catch (error) {
			broken.push(`${path}: ${firstLine(error)}`);
		}
	}
	return { files, findings };
};

/** Bucket counts per source, sorted by source; a multi-source finding counts once per
    source. External sources also track mechanical unique_catches. */
export const countBySource = (findings) => {
	const bySource = new Map();
	for (const { sources, bucket, uniqueCatch } of findings)
		for (const source of sources) {
			if (!bySource.has(source)) {
				const counts = Object.fromEntries(BUCKETS.map((b) => [b, 0]));
				if (EXTERNAL_SOURCE.test(source)) counts.unique_catches = 0;
				bySource.set(source, counts);
			}
			const entry = bySource.get(source);
			entry[bucket]++;
			if (uniqueCatch === true && Object.hasOwn(entry, "unique_catches"))
				entry.unique_catches++;
		}
	return [...bySource].sort(([a], [b]) => a.localeCompare(b));
};

const tableRow = ([source, c]) => {
	const total = BUCKETS.reduce((sum, b) => sum + c[b], 0);
	return `${source} | ${total} | ${BUCKETS.map((b) => c[b]).join(" | ")} | ${yieldOf(c)}`;
};

const assertRoots = (roots) => {
	for (const root of roots)
		if (!statSync(root, { throwIfNoEntry: false })?.isDirectory())
			throw new Error(`root is not a readable folder: ${root}`);
};

/** Every review file under `roots`: `{ files, unreadable, findings }`, `files` their
    count, `unreadable` the `<path>[:<line>]: <detail>` of each root, folder, file or row
    that could not be read, each finding `{ sources, bucket, triage }`. Throws when a root
    is not a readable folder unless `tolerateUnreadableRoots` is true. */
export const readReviews = (
	roots,
	{ tolerateUnreadableRoots = false } = {},
) => {
	if (!tolerateUnreadableRoots) assertRoots(roots);
	const unreadable = [];
	const entries = roots.flatMap((root) =>
		reviewFiles(root, tolerateUnreadableRoots ? unreadable : null).map(
			(path) => ({ root, path }),
		),
	);
	const { files, findings } = collect(entries, roots.length > 1, unreadable);
	return { files, unreadable, findings };
};

// ---- Escapes: late findings on the files of a reduced review run -----------------------

// A reduced run's record, saved in a slice's evidence folder: `odin drift`'s envelope
// (`drift-<round>.json`, reduced when it said `verifier: skip`) or `odin fix-packet`'s
// (`fix-packet-<mode>-<round>.json`, reduced when it built a fix packet).
const REDUCED_FILE = /^(?:drift|fix-packet)-.*\.json$/;
const SLICE_DIR =
	/evidence[\\/]features[\\/]([^\\/]+)[\\/]slices[\\/]([^\\/]+)[\\/]/;
const LATE = new Set(["critical", "important"]);
const TABLE_LATE = {
	blocker: "critical",
	critical: "critical",
	concern: "important",
	important: "important",
};
const CITED_PATH = /([\w./-]+\.[A-Za-z0-9]+)(?::\d+)?/g;

const isEscapeFile = (dir, name) =>
	REDUCED_FILE.test(name) ||
	isReviewFile(dir, name) ||
	(name.endsWith(".md") && basename(resolve(dir)) === "validation");

/** The kind of reduced run an `odin drift` or `odin fix-packet` envelope records, or
    null when it ran the full review. */
const reducedKind = (envelope) => {
	const data = envelope?.data ?? {};
	if (envelope?.command === "drift" && data.verifier === "skip")
		return "verifier-skipped";
	if (envelope?.command === "fix-packet" && data.packet === "fix")
		return "fix-packet";
	return null;
};

/** The feature and slice of a record: its evidence folder's, else what it says. */
const placeOf = (path, data) => {
	const at = SLICE_DIR.exec(path);
	if (at) return { feature: at[1], slice: at[2] };
	return {
		feature: String(data.feature ?? "unknown"),
		slice: String(data.slice_id ?? "unknown"),
	};
};

/** What a reduced-run record says, or null when it ran the full review. */
const reducedOf = (path, text) => {
	const envelope = JSON.parse(text);
	const kind = reducedKind(envelope);
	if (kind === null) return null;
	const { data } = envelope;
	return {
		kind,
		...placeOf(path, data),
		paths: (data.changed ?? []).map(normRepoPath),
		ratio: typeof data.ratio === "number" ? data.ratio : null,
	};
};

/** The important and critical findings a deep-review store holds (external bot and
    cross-model findings included), withdrawn ones left out. */
const storeLate = (text) => {
	const store = JSON.parse(text);
	if (crossResultOf(store)) return [];
	return (store.findings ?? [])
		.filter((f) => f.kind === "dr" && f.status !== "withdrawn")
		.filter((f) => LATE.has(f.severity))
		.map((f) => ({
			severity: f.severity,
			source: drSource(f),
			paths: (Array.isArray(f.evidence) ? f.evidence : [])
				.map((ev) => normRepoPath(ev?.path))
				.filter(Boolean),
		}));
};

/** The `validate` rows rated blocker or concern (critical or important) of the table
    whose header is at line `i`. */
const validateRows = (lines, i) => {
	const header = cellsOf(lines[i]).map((h) => h.toLowerCase());
	const [source, severity, loc] = ["source", "severity", "codebase-loc"].map(
		(name) => header.indexOf(name),
	);
	if (Math.min(source, severity, loc) === -1) return [];
	const out = [];
	for (let j = i + 2; j < lines.length && lines[j].startsWith("|"); j++) {
		const cells = cellsOf(lines[j]);
		const rated = TABLE_LATE[String(cells[severity] ?? "").toLowerCase()];
		if (!rated || !/^validate\b/i.test(cells[source] ?? "")) continue;
		const paths = [...String(cells[loc]).matchAll(CITED_PATH)];
		out.push({
			severity: rated,
			source: "validate",
			paths: paths.map((m) => normRepoPath(m[1])),
		});
	}
	return out;
};

/** Adds what one file under a root says to `found`. Throws on text it cannot parse. */
const readEscapeFile = (path, text, found) => {
	const name = basename(path);
	if (REDUCED_FILE.test(name)) {
		const reduced = reducedOf(path, text);
		if (reduced) found.reduced.push(reduced);
	} else if (name.endsWith(".json")) found.late.push(...storeLate(text));
	else {
		const lines = tableLines(path, text, found.unreadable);
		found.late.push(
			...lines.flatMap((_, i) =>
				opensTable(lines, i) ? validateRows(lines, i) : [],
			),
		);
	}
};

/** Each late finding on a file of a reduced run, once per feature. */
const escapesOf = ({ reduced, late }) =>
	late.flatMap((f) => {
		const seen = new Set();
		return reduced.flatMap((r) => {
			const path = f.paths.find((p) => r.paths.includes(p));
			if (path === undefined || seen.has(r.feature)) return [];
			seen.add(r.feature);
			return [
				{
					feature: r.feature,
					slice: r.slice,
					reduced: r.kind,
					path,
					severity: f.severity,
					source: f.source,
				},
			];
		});
	});

const perFeature = (escapes) =>
	[...new Set(escapes.map((e) => e.feature))].sort().map((feature) => {
		const of = escapes.filter((e) => e.feature === feature);
		const count = (severity) =>
			of.filter((e) => e.severity === severity).length;
		return {
			feature,
			critical: count("critical"),
			important: count("important"),
		};
	});

const averageRatio = (reduced) => {
	const ratios = reduced.map((r) => r.ratio).filter((r) => r !== null);
	if (!ratios.length) return null;
	const sum = ratios.reduce((a, b) => a + b, 0);
	return Math.round((sum / ratios.length) * 100) / 100;
};

/** The escapes under `roots`: `{ verifier_skipped, fix_packets, fix_packet_ratio,
    features, escapes, unreadable }`. An escape is a deep-review, validate or external
    bot finding rated important or critical that cites a file a reduced run covered; it
    is a lead to judge (did the skipped lens own its cause?), not a verdict. A record or
    file that cannot be read is named in `unreadable`, never counted as none. */
export const readEscapes = (roots) => {
	const found = { reduced: [], late: [], unreadable: [] };
	const seen = new Set();
	for (const root of roots)
		for (const path of filesUnder(root, isEscapeFile, found.unreadable)) {
			const canonical = realPath(path);
			if (seen.has(canonical)) continue;
			seen.add(canonical);
			try {
				readEscapeFile(path, readFileSync(path, "utf-8"), found);
			} catch (error) {
				found.unreadable.push(`${path}: ${firstLine(error)}`);
			}
		}
	const escapes = escapesOf(found);
	return {
		verifier_skipped: found.reduced.filter((r) => r.kind === "verifier-skipped")
			.length,
		fix_packets: found.reduced.filter((r) => r.kind === "fix-packet").length,
		fix_packet_ratio: averageRatio(
			found.reduced.filter((r) => r.kind === "fix-packet"),
		),
		features: perFeature(escapes),
		escapes,
		unreadable: found.unreadable,
	};
};

/** The escape lines the CLI prints after the yield table; none without a reduced run. */
const escapeLines = (read) => {
	if (read.verifier_skipped + read.fix_packets === 0) return [];
	const ratio = read.fix_packet_ratio ?? "n/a";
	return [
		`reduced runs: ${read.verifier_skipped} verifier skipped, ${read.fix_packets} fix packets (average ${ratio} of full)`,
		...read.features.map(
			(f) =>
				`escapes: ${f.feature} | critical ${f.critical} | important ${f.important}`,
		),
	];
};

/** The CLI's stdout, stderr lines and exit code for `argv`; throws on a broken call. */
const runCli = (argv) => {
	const roots = parseArgs(argv);
	const { files, unreadable, findings } = readReviews(roots);
	if (!files) return { text: "records: none\n", errors: [], exitCode: 0 };
	const escapes = readEscapes(roots);
	const broken = [...new Set([...unreadable, ...escapes.unreadable])];
	const rows = countBySource(findings).map(tableRow);
	const lines = [
		`review-yield: ${broken.length ? "partial" : "complete"}`,
		"source | findings | acted | not-acted | deferred | pending | unknown | yield",
		...rows,
		...escapeLines(escapes),
	];
	return {
		text: lines.map((l) => `${l}\n`).join(""),
		errors: broken,
		exitCode: broken.length ? 1 : 0,
	};
};

if (isMain(import.meta.url)) {
	try {
		const { text, errors, exitCode } = runCli(process.argv.slice(2));
		process.stdout.write(text);
		for (const error of errors)
			process.stderr.write(`review-yield: broken: ${error}\n`);
		process.exitCode = exitCode;
	} catch (error) {
		// A broken call never prints a result (degrade-distinguishes-broken).
		const detail = String(error?.message ?? error).split("\n")[0];
		process.stderr.write(`review-yield: broken: ${detail}\n`);
		process.exitCode = 2;
	}
}
