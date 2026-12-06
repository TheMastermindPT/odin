// fence-duplication-check.mjs — PostToolUse hook: flag artifact code fences that re-emit
// code already living in the repo.
//
// Fires after Write / Edit / MultiEdit on a .md inside this project's .odin/artifacts/.
// Extracts every fenced code block whose language maps to a cpd-supported format, writes
// each to a temp file, and runs jscpd/cpd over (fences + repo source).
//
// Two filters are what make the signal usable. Measured against this repo's six real
// plan/design artifacts (81 fences, counted by the old exactly-3-backtick parser): 123 raw
// clones -> 3 true findings. Re-checked at the move to the shared parser (S6): the same six
// artifacts hold 74 cpd-language fences and the hook's output is unchanged on every one.
//
//   1. Only fence<->repo clones are a "this plan re-emits existing code" claim.
//      fence<->fence (the plan repeating itself) and repo<->repo (duplication that was
//      already there) are dropped.
//   2. A clone is dropped when the matched repo file IS the fence's declared target. A
//      refactor plan quoting the file it modifies is the format working as designed, not
//      duplication. This filter alone removed 33 of the 44 surviving false positives; the
//      worst single case was a 528-line fence headed "store.mjs — MODIFY" that matched
//      store.mjs 19 times.
//
// Declared target comes from the plan format's `**File**: <path>` line, falling back to a
// path-shaped token in the nearest heading (designs carry the path there instead of in a
// File line). A fence with NO declared target cannot be self-filtered, so it is reported
// and tagged [target unknown] rather than silently kept or silently dropped.
//
// Advisory only — always exits 0; every message is told to Claude as one additionalContext
// (Claude never reads an exit-0 hook's stderr). Per degrade-distinguishes-broken, every way this check
// can fail to RUN (no cpd binary, cpd crash, unreadable report, unterminated fence) emits
// its own diagnostic naming the cause: a skipped check must never read as a clean one.
// When the second (TypeScript-reader) pass alone fails, the first pass's findings are still
// reported, under a PARTIAL diagnostic that names what went unchecked. "No cpd binary" is
// said once per Claude session (_cpd-absent.mjs): later edits in it skip the probe too.
//
// Env:
//   ODIN_CPD_BIN     path to a cpd executable, or to jscpd's run-jscpd.js shim
//   ODIN_DUP_SRC     comma-separated project-relative source roots (default: project root)
//   ODIN_DUP_TOKENS  min-tokens (default 50 — the measured sweet spot; 25 yields 9x the
//                    repo<->repo noise for 32% more fence<->repo signal)

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";

import { parseFences } from "../skills/_shared/fences.mjs";
import { isMain } from "../skills/_shared/is-main.mjs";
import { mergeCpdReports } from "../skills/_shared/jscpd-merge.mjs";
import { TEMP_PREFIX } from "../skills/_shared/odin-temp.mjs";
import { realPath } from "../skills/_shared/real-path.mjs";
import {
	cpdAbsentFlag,
	isKnownAbsent,
	rememberAbsent,
} from "./_cpd-absent.mjs";
import { tellClaude } from "./_shared.mjs";

// ---- constants -----------------------------------------------------------------

// Fence language -> { ext, format }. Deliberately language-open: odin targets more than
// JS/TS, and cpd already tokenizes these. An unlisted language is skipped, not guessed at.
//
// TypeScript is read TWICE, because neither of cpd's readers is complete on its own
// (measured on cpd 5.0.11 and re-checked on 5.4.3, on two real Next.js repos):
//   1. The JAVASCRIPT reader (FORMAT_EXTS makes it read .ts/.tsx/.jsx on the repo side too).
//      cpd's own typescript reader counts the same code as fewer tokens, so the same clone
//      falls under min-tokens: 22 vs 48 clones on one lib/, found at the same lines when the
//      bar is lowered. This pass also lets a .ts fence match a .mjs/.tsx repo file.
//   2. The TYPESCRIPT reader (`tsFormat`), for TS fences only. In a file with type
//      annotations the javascript reader counts comment words as code, so a copy that gained
//      or lost a comment splits into halves too small to report — 24-34 real clones per repo
//      that only this pass finds. Lowering pass 1's bar instead tripled the noise and still
//      missed them.
// Both reports are merged by skills/_shared/jscpd-merge.mjs; overlapping clones count once.
const LANGS = {
	javascript: { ext: "mjs", format: "javascript" },
	js: { ext: "mjs", format: "javascript" },
	mjs: { ext: "mjs", format: "javascript" },
	cjs: { ext: "cjs", format: "javascript" },
	jsx: { ext: "jsx", format: "javascript" },
	typescript: { ext: "ts", format: "javascript", tsFormat: "typescript" },
	ts: { ext: "ts", format: "javascript", tsFormat: "typescript" },
	tsx: { ext: "tsx", format: "javascript", tsFormat: "tsx" },
	mts: { ext: "mts", format: "javascript" },
	cts: { ext: "cts", format: "javascript" },
	python: { ext: "py", format: "python" },
	py: { ext: "py", format: "python" },
	go: { ext: "go", format: "go" },
	rust: { ext: "rs", format: "rust" },
	rs: { ext: "rs", format: "rust" },
	java: { ext: "java", format: "java" },
};

const FORMAT_EXTS = "javascript:ts,tsx,mts,cts,jsx";

// Build output, vendored deps and generated code, across the stacks odin gets pointed at
// (this hook ships with the plugin, so it runs in every project — a Next.js app's .next/
// or a Rust target/ would otherwise dwarf the real source and blow the time budget).
const IGNORE_GLOBS = [
	"**/node_modules/**",
	"**/.odin/**",
	// A project that ran rpiv before switching keeps its artifacts here.
	"**/.rpiv/**",
	"**/.git/**",
	"**/dist/**",
	"**/build/**",
	"**/out/**",
	"**/coverage/**",
	"**/reports/**",
	"**/.stryker-tmp/**",
	"**/.next/**",
	"**/.astro/**",
	"**/.svelte-kit/**",
	"**/.nuxt/**",
	"**/.turbo/**",
	"**/.vercel/**",
	"**/.venv/**",
	"**/venv/**",
	"**/__pycache__/**",
	"**/vendor/**",
	"**/target/**",
	"**/*.min.js",
	"**/*.generated.*",
].join(",");

const MAX_REPORTED = 10;
const DEFAULT_MIN_TOKENS = 50;
const CPD_TIMEOUT_MS = 12000; // first pass
// Both passes share one budget that stays under the 25s hook timeout in hooks.json; the
// second pass gets whatever the first left, and is skipped (PARTIAL) below MIN_PASS_MS.
const TOTAL_BUDGET_MS = 21000;
const MIN_PASS_MS = 2000;
const PATH_IN_TEXT = /([\w.@-]+(?:\/[\w.@-]+)+\.\w+)/;

// Every line this hook has to say, told to Claude once at exit as additionalContext:
// Claude never reads the stderr of a hook that exits 0.
const said = [];
const warn = (msg) => said.push(`[odin-hook] ${msg}`);

// ---- input ---------------------------------------------------------------------

/** The hook event on stdin, or null when there is none or it is not JSON. */
function readEvent() {
	let raw;
	try {
		raw = readFileSync(0, "utf-8").trim();
	} catch {
		return null;
	}
	if (!raw) return null;
	try {
		return JSON.parse(raw);
	} catch {
		return null;
	}
}

// ---- fence extraction ----------------------------------------------------------

/** Strip backticks/bold/prose off a declared path, returning the path token or null. */
function cleanPath(s) {
	const m = s.replace(/[`*]/g, "").trim().match(PATH_IN_TEXT);
	return m ? m[1] : null;
}

/**
 * Walk the markdown once, pairing each code fence with the file it claims to target.
 * Fences come from the shared parser (skills/_shared/fences.mjs, D26), so 4-backtick and
 * `~~~` fences, info strings with attributes and CRLF read the same as everywhere else in odin.
 * `start` is the 1-based line of the fence's opening marker.
 * Returns { fences, unterminated } where unterminated is that marker's line, or 0.
 */
function extractFences(text) {
	const { fences: parsed, unterminated } = parseFences(text);
	const byStart = new Map(parsed.map((f) => [f.start, f]));
	const lines = text.split(/\r?\n/);
	// Lines from an unclosed opener on are all fence content: no heading or File line there.
	const stop = unterminated ? unterminated.start - 1 : lines.length;
	const fences = [];
	let declaredFile = null; // from `**File**: <path>`
	let heading = ""; // nearest heading, used as fallback

	for (let i = 0; i < stop; i++) {
		const fence = byStart.get(i + 1);
		if (fence) {
			if (Object.hasOwn(LANGS, fence.lang)) {
				fences.push({
					lang: fence.lang,
					start: fence.start,
					target: declaredFile || cleanPath(heading),
					spec: LANGS[fence.lang],
					code: fence.lines.join("\n"),
				});
			}
			i = fence.end - 1;
			continue;
		}

		// A new heading starts a new section: the previous section's File line no longer
		// applies. Designs carry the path in the heading itself, hence the fallback.
		const line = lines[i];
		if (/^#{1,6}\s/.test(line)) {
			heading = line.replace(/^#+\s*/, "").trim();
			declaredFile = null;
		} else if (/^\s*\*\*File\*\*\s*:/i.test(line)) {
			declaredFile = cleanPath(line.slice(line.indexOf(":") + 1));
		}
	}

	return { fences, unterminated: unterminated ? unterminated.start : 0 };
}

// ---- cpd discovery -------------------------------------------------------------

/**
 * Resolve a runnable cpd. Returns { cmd, pre } where `pre` are args prepended to the real
 * ones (jscpd ships a Node shim that dispatches to a platform binary), or null.
 */
function findCpd(projectDir) {
	const override = process.env.ODIN_CPD_BIN;
	if (override) {
		if (existsSync(override)) {
			return override.endsWith(".js")
				? { cmd: process.execPath, pre: [override] }
				: { cmd: override, pre: [] };
		}
		// Not a path on disk — a bare command name is still legitimate, so probe it before
		// giving up. Returning null here (rather than spawning a path we know is missing)
		// is what lets a misconfigured ODIN_CPD_BIN report as SKIPPED-with-a-cause instead
		// of surfacing as an opaque cpd exit code.
		const probe = spawnSync(override, ["--version"], {
			encoding: "utf-8",
			timeout: 5000,
		});
		return !probe.error && probe.status === 0
			? { cmd: override, pre: [] }
			: null;
	}

	// A real executable on PATH (typical on Linux/macOS). Node refuses to spawn .cmd shims
	// without a shell, so this probe only succeeds for genuine binaries.
	for (const cmd of ["cpd", "jscpd"]) {
		const r = spawnSync(cmd, ["--version"], {
			encoding: "utf-8",
			timeout: 5000,
		});
		if (!r.error && r.status === 0) return { cmd, pre: [] };
	}

	// npm-installed jscpd: run its Node shim directly; the shim dispatches per platform.
	const shims = [
		join(projectDir, "node_modules", "jscpd", "run-jscpd.js"),
		...(process.env.APPDATA
			? [
					join(
						process.env.APPDATA,
						"npm",
						"node_modules",
						"jscpd",
						"run-jscpd.js",
					),
				]
			: []),
		join(dirname(process.execPath), "node_modules", "jscpd", "run-jscpd.js"),
		join(
			homedir(),
			".npm-global",
			"lib",
			"node_modules",
			"jscpd",
			"run-jscpd.js",
		),
		"/usr/local/lib/node_modules/jscpd/run-jscpd.js",
		"/usr/lib/node_modules/jscpd/run-jscpd.js",
	];
	for (const shim of shims) {
		if (existsSync(shim)) return { cmd: process.execPath, pre: [shim] };
	}
	return null;
}

// ---- analysis ------------------------------------------------------------------

// Backslashes -> "/", and strip Windows extended-length prefixes: cpd --absolute reports
// `\\?\C:\...`, which no plain project/temp path ever starts with, so without this every
// fence<->repo comparison silently found nothing.
const norm = (p) =>
	String(p)
		.split("\\")
		.join("/")
		.replace(/^\/\/\?\//, "");

/** True when `declared` and `repoRel` name the same file (suffix match on a / boundary). */
function sameFile(declared, repoRel) {
	if (!declared) return false;
	const a = declared.replace(/^\.\//, "").toLowerCase();
	const b = repoRel.toLowerCase();
	return a === b || b.endsWith(`/${a}`) || a.endsWith(`/${b}`);
}

// cpd names a file the way the scan reached it. A project behind a symlink or a Windows
// 8.3 alias can then be spelled differently from projectDir, and every repo file read as
// outside the project (an absolute path in the report). A report path is tested as
// given first, then in canonical form (real-path.mjs), like projectDir and fenceDir
// already are. As given first, so a file under a symlinked folder inside the project,
// whose canonical form lies elsewhere, stays project-relative.
const canonical = (p) => norm(realPath(norm(p)));

/** `p` relative to `root` (canonical, with a trailing "/"), or null when it lies
    outside it in both its reported and its canonical spelling. */
function relativeTo(root, p) {
	for (const form of [norm(p), canonical(p)]) {
		if (form.startsWith(root)) return form.slice(root.length);
	}
	return null;
}

/** Reduce a cpd report to the fence<->repo clones that survive the self-target filter. */
function collectFindings(report, { fenceDir, projectDir, byTmpName }) {
	const fenceRoot = `${canonical(fenceDir)}/`;
	const isFence = (p) => relativeTo(fenceRoot, p) !== null;
	const root = `${canonical(projectDir)}/`;
	const projectRel = (p) => relativeTo(root, p) ?? norm(p);

	const findings = [];
	for (const d of report.duplicates || []) {
		const aIsFence = isFence(d.firstFile.name);
		if (aIsFence === isFence(d.secondFile.name)) continue; // fence<->fence or repo<->repo

		const fenceSide = aIsFence ? d.firstFile : d.secondFile;
		const repoSide = aIsFence ? d.secondFile : d.firstFile;
		const fence = byTmpName.get(basename(norm(fenceSide.name)));
		if (!fence) continue;

		const repoRel = projectRel(repoSide.name);
		if (sameFile(fence.target, repoRel)) continue; // plan quoting the file it modifies

		findings.push({
			tokens: d.tokens,
			lines: d.lines,
			// fence.start is the opening marker's line; fenceSide.start is 1-based within the
			// extracted body, whose line 1 sits one below the marker.
			artifactLine: fence.start + fenceSide.start,
			target: fence.target,
			repo: `${repoRel}:${repoSide.start}-${repoSide.end}`,
		});
	}
	return findings;
}

function report(artifact, findings, minTokens) {
	findings.sort((a, b) => b.tokens - a.tokens);
	const shown = findings.slice(0, MAX_REPORTED);
	const name = basename(artifact);

	warn(
		`Duplication: ${findings.length} code fence region(s) in ${name} re-emit code that already exists ` +
			`(cpd, min-tokens=${minTokens}; fence-vs-its-own-target matches already excluded):`,
	);
	for (const f of shown) {
		const label = f.target
			? `for ${f.target}`
			: "[target unknown — could not self-filter]";
		said.push(
			`  ${name}:${f.artifactLine} ${label}`,
			`    duplicates ${f.repo}  (${f.tokens} tokens, ${f.lines} lines)`,
		);
	}
	if (findings.length > shown.length) {
		warn(
			`  ... and ${findings.length - shown.length} more (showing the ${MAX_REPORTED} largest).`,
		);
	}
	warn(
		"Import or extract the existing code instead of re-emitting it — see the shared-vocab-union standing decision.",
	);
}

// ---- cpd passes ----------------------------------------------------------------

/**
 * Run cpd once and read its JSON report. Returns { report } on success, or
 * { failure, timedOut } with a cause worded to follow "the check ..." in a diagnostic.
 */
function runPass(
	cpd,
	{ scanRoots, formatArgs, minTokens, reportDir, timeoutMs },
) {
	const run = spawnSync(
		cpd.cmd,
		[
			...cpd.pre,
			...scanRoots,
			...formatArgs,
			"--min-tokens",
			String(minTokens),
			"--reporters",
			"json,silent",
			"-o",
			reportDir,
			"--absolute",
			"--ignore",
			IGNORE_GLOBS,
		],
		{ encoding: "utf-8", timeout: timeoutMs },
	);
	if (run.error?.code === "ETIMEDOUT") {
		return { failure: `timed out after ${timeoutMs}ms`, timedOut: true };
	}
	if (run.error || run.status !== 0) {
		return {
			failure: `cpd exited ${run.status ?? run.error?.code}. ${(run.stderr || "").trim().slice(0, 200)}`,
		};
	}
	const reportFile = join(reportDir, "jscpd-report.json");
	if (!existsSync(reportFile))
		return { failure: `cpd wrote no report to ${reportDir}` };
	try {
		return { report: JSON.parse(readFileSync(reportFile, "utf-8")) };
	} catch (err) {
		return { failure: `cpd report is unreadable (${err.message})` };
	}
}

/** The first pass failing means nothing was checked — each cause keeps its own wording. */
function warnFirstPassFailed(artifact, fences, roots, result) {
	const unchecked = `${fences.length} code fence(s) went unchecked.`;
	if (result.timedOut) {
		warn(
			`Duplication check TIMED OUT for ${basename(artifact)} after ${CPD_TIMEOUT_MS}ms scanning ` +
				`${roots.map((r) => basename(r)).join(", ")}. ${unchecked} ` +
				`Narrow the scan with ODIN_DUP_SRC (e.g. ODIN_DUP_SRC=src,lib).`,
		);
		return;
	}
	warn(
		`Duplication check FAILED for ${basename(artifact)}: ${result.failure.trim()} ${unchecked}`,
	);
}

/**
 * The TypeScript-reader pass over the TS fences. Returns its cpd report, or null after a
 * PARTIAL diagnostic when it could not run — the first pass's report still stands.
 */
function runTypeScriptPass(cpd, ctx, tsFences, startedAt) {
	const name = basename(ctx.artifact);
	const partial = (cause) =>
		warn(
			`Duplication check PARTIAL for ${name}: the TypeScript-reader pass ${cause}. ` +
				`${tsFences.length} TypeScript fence(s) were checked by the javascript reader only — ` +
				"clones split by a comment inside a copy may be missing.",
		);
	const timeoutMs = TOTAL_BUDGET_MS - (Date.now() - startedAt);
	if (timeoutMs < MIN_PASS_MS) {
		partial(
			`was skipped: the first pass used the time budget (${TOTAL_BUDGET_MS}ms)`,
		);
		return null;
	}
	const formats = [...new Set(tsFences.map((f) => f.spec.tsFormat))];
	const result = runPass(cpd, {
		...ctx.scan,
		formatArgs: ["--format", formats.join(",")],
		reportDir: join(ctx.tmp, "report-ts"),
		timeoutMs,
	});
	if (!result.report) {
		partial(result.failure.trim());
		return null;
	}
	return result.report;
}

// ---- main ----------------------------------------------------------------------

/** Write each fence to its own temp file; returns the cpd formats used and the name map. */
function writeFences(fences, fenceDir) {
	const formats = new Set();
	const byTmpName = new Map();
	fences.forEach((f, i) => {
		const tmpName = `f${String(i).padStart(3, "0")}.${f.spec.ext}`;
		writeFileSync(join(fenceDir, tmpName), `${f.code}\n`);
		formats.add(f.spec.format);
		byTmpName.set(tmpName, f);
	});
	return { formats, byTmpName };
}

/** ODIN_DUP_SRC's roots resolved against the project, or the project root itself. */
function sourceRoots(projectDir) {
	const configured = (process.env.ODIN_DUP_SRC || "")
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean)
		.map((s) => resolve(projectDir, s));
	return configured.length ? configured : [projectDir];
}

/** Says cpd is absent: SKIPPED with its cause. Without an ODIN_CPD_BIN override it also
    remembers that for the session (`flag`, from cpdAbsentFlag), or says why it cannot. */
function warnNoCpd(artifact, fences, flag) {
	// Two different causes, two different messages — "you configured a bad path" and
	// "nothing is installed" need different fixes.
	const cause = process.env.ODIN_CPD_BIN
		? `ODIN_CPD_BIN="${process.env.ODIN_CPD_BIN}" is not an existing file and did not run as a command`
		: "no jscpd/cpd binary found (install with `npm i -g jscpd`, or set ODIN_CPD_BIN)";
	warn(
		`Duplication check SKIPPED for ${basename(artifact)}: ${cause}. ` +
			`${fences.length} code fence(s) went unchecked.`,
	);
	if (flag === null) return;
	const problem = flag.problem ?? rememberAbsent(flag.file);
	if (problem)
		warn(
			`cpd-absent not remembered for this session (${problem}); the next artifact edit probes and warns again.`,
		);
}

/** The cpd to run, or null when there is none: SKIPPED is said the first time in a
    session, and later edits in it neither probe nor warn. */
function cpdToRun(artifact, fences, projectDir, deps) {
	// An ODIN_CPD_BIN override is always probed: only "nothing is installed" is cached.
	const flag = process.env.ODIN_CPD_BIN
		? null
		: cpdAbsentFlag(projectDir, deps.sessionId);
	if (flag?.file && isKnownAbsent(flag.file)) return null; // said once this session
	const cpd = deps.findCpd(projectDir);
	if (!cpd) warnNoCpd(artifact, fences, flag);
	return cpd;
}

/** Runs the check. Returns nothing; all output goes through `warn`. Never throws past its caller. */
function check(artifact, fences, projectDir, deps) {
	const cpd = cpdToRun(artifact, fences, projectDir, deps);
	if (!cpd) return;

	// Cleanup runs via finally — so nothing below may call process.exit(), which would
	// terminate before finally and leak the temp tree.
	// Canonical (real-path.mjs): the scanner reports long paths under an 8.3 short TEMP.
	const tmp = realPath(mkdtempSync(join(tmpdir(), TEMP_PREFIX.fenceDup)));
	try {
		const fenceDir = join(tmp, "fences");
		const reportDir = join(tmp, "report");
		mkdirSync(fenceDir, { recursive: true });

		const { formats, byTmpName } = writeFences(fences, fenceDir);
		const roots = sourceRoots(projectDir);
		const minTokens = Number(process.env.ODIN_DUP_TOKENS) || DEFAULT_MIN_TOKENS;
		const scan = { scanRoots: [fenceDir, ...roots], minTokens };
		const startedAt = Date.now();

		const first = runPass(cpd, {
			...scan,
			formatArgs: [
				"--format",
				[...formats].join(","),
				"--formats-exts",
				FORMAT_EXTS,
			],
			reportDir,
			timeoutMs: CPD_TIMEOUT_MS,
		});
		if (!first.report) {
			warnFirstPassFailed(artifact, fences, roots, first);
			return;
		}

		const reports = [first.report];
		const tsFences = fences.filter((f) => f.spec.tsFormat);
		if (tsFences.length > 0) {
			const second = runTypeScriptPass(
				cpd,
				{ artifact, tmp, scan },
				tsFences,
				startedAt,
			);
			if (second) reports.push(second);
		}

		const merged = mergeCpdReports(reports);
		const findings = collectFindings(merged, {
			fenceDir,
			projectDir,
			byTmpName,
		});
		if (findings.length > 0) report(artifact, findings, minTokens);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
}

const DEFAULT_DEPS = { findCpd };

/** The canonical path of the artifact `filePath` names inside `projectDir`'s
    .odin/artifacts/, or null for any other file. */
function artifactIn(projectDir, filePath) {
	if (typeof filePath !== "string" || filePath === "") return null;
	// Only artifacts genuinely inside THIS project's .odin/artifacts/ tree. Containment is
	// tested against a resolved root, not by substring: `.includes(".odin/artifacts/")`
	// would also match /tmp/.odin/artifacts/x.md from an unrelated project.
	// Both sides canonical (real-path.mjs), so a Windows 8.3 short spelling on either one
	// still compares inside.
	const artifactsDir = realPath(resolve(projectDir, ".odin", "artifacts"));
	const artifact = realPath(filePath);
	const inside = artifact.startsWith(artifactsDir + sep);
	return inside && artifact.endsWith(".md") && existsSync(artifact)
		? artifact
		: null;
}

/** Checks the artifact one PostToolUse `event` wrote. Returns nothing; all output goes
    through `warn`. `deps.findCpd` is the seam for finding cpd. */
function checkEvent(event, deps) {
	const projectDir = realPath(process.env.CLAUDE_PROJECT_DIR || process.cwd());
	const artifact = artifactIn(projectDir, event?.tool_input?.file_path);
	if (artifact === null) return;

	const { fences, unterminated } = extractFences(
		readFileSync(artifact, "utf-8"),
	);
	if (unterminated) {
		warn(
			`Duplication check INCOMPLETE for ${basename(artifact)}: unterminated code fence opened at ` +
				`line ${unterminated}. Fences after it were not checked — close the fence and re-save.`,
		);
	}
	if (fences.length === 0) return; // no code to compare — genuinely nothing to do

	check(artifact, fences, projectDir, deps);
}

/** What the hook says for one PostToolUse `event` ("" for nothing). Importable, for
    tests that replace `deps.findCpd`. */
export function runFenceCheck(event, deps = DEFAULT_DEPS) {
	said.length = 0;
	const sessionId = event?.session_id;
	checkEvent(event, { ...DEFAULT_DEPS, ...deps, sessionId });
	return said.join("\n");
}

if (isMain(import.meta.url)) {
	tellClaude("PostToolUse", runFenceCheck(readEvent()));
	process.exit(0);
}
