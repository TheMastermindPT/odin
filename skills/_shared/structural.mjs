// structural.mjs — OPTIONAL read-only structural-search runner for the odin review/research skills.
//
//   node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/structural.mjs" --tool <ast-grep|opengrep|rg> [query] <target>...
//
// A THIN GENERIC per-query runner: the orchestrator (which holds the lens-specific patterns)
// invokes it once per query. The helper runs ONE tool READ-ONLY from the repo ROOT (opengrep
// takes every <target> as a scan root; ast-grep and rg scan "."), filters hits to the
// targets (every positional one, never only the last; none means "."; a missing one is
// broken), and normalizes the tool's JSON into the uniform `---<tool>---` block grammar
// (1-based file:line) the Slop Map already parses. The `target:` header lists them,
// comma-separated. Mirrors semantic.mjs's stdout contract:
//   ---<tool>---            <relpath>:<line> \t <key=val ...> \t <verbatim>
//   ---structural-status--- unavailable: <reason>   (binary absent / no query / registry offline)
//   ---structural-status--- broken: <reason>        (the tool ran and FAILED — bad lang, bad
//                                                    rule, crash, unreadable output). NEVER
//                                                    "matches: 0": a failed run is not an answer.
//   warning: <first stderr line>   (header line; the run succeeded but the tool complained,
//                                   e.g. a pattern ast-grep parsed with an ERROR node)
//   scan-errors: <n>; first: <msg> (header line; opengrep could not parse or scan n files
//                                   in the targets, so the scan is partial, never clean)
//   unchecked: <n> file(s) not <lang>; first: <path>  (header line; n target files are
//                                   outside the ast-grep language's extensions, so they
//                                   were never scanned. With no --lang, <lang> is "an
//                                   ast-grep language": no built-in language reads them)
//   unchecked: <n> entry(ies) unreadable; first: <path>  (header line; a folder target's
//                                   walk met n entries it could not read, such as a
//                                   dangling link: never a throw, never a clean answer)
//   unchecked: <n> entry(ies) not a file (...); first: <path>  (header line; a folder
//                                   target lists n entries that are not files, such as a
//                                   submodule or a nested clone: never scanned)
//   unchecked: <dir> (no files listed)  (header line; a folder target expanded to no file)
// A folder target is expanded with `git ls-files -co --exclude-standard` inside a repo,
// else by a walk that prunes hidden folders and node_modules as it goes.
//
// Per-tool queries:
//   --tool ast-grep --pattern '<PAT>' [--lang <LANG|auto>]  (ast-grep run; structural AST
//                                                     match; LANG in any case. auto runs
//                                                     ts, tsx and js once each, per target
//                                                     extension (a directory target is
//                                                     expanded to its files), and merges
//                                                     the hits. With no --lang, all-JS/TS
//                                                     file targets run as auto; any other
//                                                     target runs once without --lang,
//                                                     so ast-grep picks each language)
//   --tool ast-grep --config <sgconfig.yml|rule.yml>  (ast-grep scan; an sgconfig with ruleDirs
//                                                     goes to --config, a single rule file to --rule)
//   --tool opengrep --config <auto|p/...|path>        (opengrep scan; rule config)
//   --tool rg       --pattern '<REGEX>'               (ripgrep; line search)
//
// READ-ONLY: builds explicit arg arrays; NEVER passes a mutate flag (rewrite / update-all /
// interactive / autofix). Always exits 0 — every failure path collapses to a status line.

import {
	existsSync,
	lstatSync,
	readdirSync,
	readFileSync,
	statSync,
} from "node:fs";
import { dirname, extname, isAbsolute, relative, resolve } from "node:path";
import { hasAstGrepLang } from "./ast-grep-langs.mjs";
import { realPosix, useRealCwd } from "./real-path.mjs";
import {
	findCommand,
	NEWLINE_THROUGH_CMD,
	spawnToolSync,
} from "./spawn-tool.mjs";

// Canonical cwd first (real-path.mjs): git prints the long form of a Windows 8.3 path.
useRealCwd();

const OUT_LINE_CAP = 200;
const OUT_BYTE_CAP = 40 * 1024;
const toPosix = (p) => p.replaceAll("\\", "/");

// --- parse argv -------------------------------------------------------------
const argv = process.argv.slice(2);
const opt = (name) => {
	const i = argv.indexOf(name);
	return i >= 0 && i + 1 < argv.length ? argv[i + 1] : "";
};
const tool = opt("--tool");
const pattern = opt("--pattern");
// Any case: `TypeScript` is `typescript`. Empty when --lang is not given.
const lang = opt("--lang").toLowerCase();
const config = opt("--config");
const flagged = new Set();
for (const n of ["--tool", "--pattern", "--lang", "--config"]) {
	const i = argv.indexOf(n);
	if (i >= 0) {
		flagged.add(i);
		flagged.add(i + 1);
	}
}
const positional = argv.filter(
	(a, i) => !flagged.has(i) && !a.startsWith("--"),
);
// Every positional is a target, scanned together (never only the last one).
const targetArgs = positional.length > 0 ? positional : ["."];

// Run a binary WITHOUT a raw shell. On Windows an npm-installed tool is a .cmd shim, which
// needs cmd.exe; a plain `shell: true` passes the pattern unquoted, so cmd.exe reads `>` as a
// redirect (writing a file into the scanned repo) and splits on spaces. spawn-tool.mjs
// resolves the shim and escapes every argument for cmd.exe, with Node built-ins only.
// The scans run in the repository, where cmd.exe would find the `node` a shim asks for
// before PATH does; NoDefaultCurrentDirectoryInExePath turns that lookup off.
const TOOL_ENV = { ...process.env, NoDefaultCurrentDirectoryInExePath: "1" };
const spawn = (bin, args, cwd) =>
	spawnToolSync(bin, args, {
		cwd,
		env: TOOL_ENV,
		encoding: "utf-8",
		maxBuffer: 64 * 1024 * 1024,
	});
const firstLine = (text) =>
	String(text ?? "")
		.split("\n")
		.map((l) => l.trim())
		.find(Boolean) ?? "";
// A run FAILED when it could not launch, was killed, or exited outside the tool's
// success codes (ast-grep and rg: 0 = matches, 1 = no matches, >= 2 = error).
const failureOf = (res, okCodes) => {
	if (res.error) return res.error.message;
	if (res.status === null) return `killed by ${res.signal ?? "a signal"}`;
	if (okCodes.includes(res.status)) return "";
	return `exit ${res.status}: ${firstLine(res.stderr) || "(no stderr)"}`;
};
const top = spawn("git", ["rev-parse", "--show-toplevel"], process.cwd());
const root =
	top.status === 0 ? toPosix(top.stdout.trim()) : toPosix(process.cwd());
// Target resolution: try cwd-relative first (the historical contract), then
// repo-root-relative. Without the fallback, a root-relative target passed from
// a subdirectory doubles the prefix (odin/odin/...) and silently filters every
// hit — matches: 0 as a LIE, not an answer.
const resolveTarget = (arg) => {
	if (isAbsolute(arg)) return realPosix(arg);
	const fromCwd = toPosix(resolve(process.cwd(), arg));
	if (existsSync(fromCwd)) return fromCwd;
	const fromRoot = toPosix(resolve(root, arg));
	if (existsSync(fromRoot)) return fromRoot;
	return fromCwd;
};
const targetAbses = targetArgs.map(resolveTarget);
const targetRels = targetAbses.map(
	(abs) => toPosix(relative(root, abs)) || ".",
);
const run = (bin, args) => spawn(bin, args, root);
/** The first of `names` that runs `--version` (in its own folder, outside the repository)
    and, when `identity` is given, prints it: on Linux `sg` is often shadow-utils' "execute
    as group" command, not ast-grep. */
const present = (names, identity) =>
	names.find((b) => {
		const file = findCommand(b);
		if (file === "") return false;
		const r = spawn(resolve(file), ["--version"], dirname(resolve(file)));
		if (r.error || r.status !== 0) return false;
		return !identity || identity.test(`${r.stdout ?? ""}${r.stderr ?? ""}`);
	}) || "";
const requireTool = (names, absentMsg, identity) => {
	const bin = present(names, identity);
	if (bin) return bin;
	status(`unavailable: ${absentMsg}`);
	return "";
};

const status = (msg) => {
	process.stdout.write(`---structural-status---\n${msg}\n`);
	process.exit(0);
};
if (!tool)
	status("unavailable: no --tool given (expected ast-grep | opengrep | rg)");
// A target that does not exist (a typo) would filter every hit away: a failed call, not "0".
const missingTarget = targetArgs.find((_, i) => !existsSync(targetAbses[i]));
if (missingTarget !== undefined)
	status(`broken: target does not exist: ${missingTarget}`);

const isRegistryConfig = (c) =>
	c === "auto" || /^(p|r|s)\//.test(c) || /^https?:\/\//.test(c);

const underTarget = (p) => {
	const abs = toPosix(isAbsolute(p) ? p : resolve(root, p));
	return targetAbses.some(
		(target) => abs === target || abs.startsWith(`${target}/`),
	);
};
const relOf = (file) => toPosix(relative(root, resolve(root, file)));
const decode = (node) =>
	node?.text ??
	(node?.bytes ? Buffer.from(node.bytes, "base64").toString("utf-8") : "");

// ast-grep's documented extension map (reference/languages.md) for the JS/TS family it
// parses: a `--lang ts` run skips a .mjs file without a word, so a target outside the
// language's extensions is named in an `unchecked:` header line, never a clean 0.
const AST_GREP_EXTS = {
	ts: ["ts", "mts", "cts"],
	tsx: ["tsx"],
	js: ["js", "mjs", "cjs", "jsx"],
};
const AST_GREP_ALIASES = { typescript: "ts", javascript: "js", jsx: "js" };
const extOf = (file) => extname(file).slice(1).toLowerCase();
const langOfExt = (file) =>
	Object.keys(AST_GREP_EXTS).find((l) =>
		AST_GREP_EXTS[l].includes(extOf(file)),
	);
// Entries a folder walk never reads, as ast-grep skips them too: hidden ones and
// node_modules.
const isSkippedName = (name) => name.startsWith(".") || name === "node_modules";
// Repo-relative entries a folder walk could not read (a dangling link, a folder it may
// not open): named in an `unchecked:` line, never a throw.
const unreadable = [];
// Repo-relative entries a folder target lists that are not files (a gitlink submodule,
// an untracked nested clone git lists as `vendor/lib/`, a linked folder): never scanned,
// so named in an `unchecked:` line.
const notFiles = [];
// Folder targets that expand to no file at all: an `unchecked:` line each, never a clean 0.
const emptyDirs = [];

/** What the repo-relative `rel` is: "file", "dir", "other" (a linked folder, never
    followed, or a special file), or null when it cannot be read. */
const kindOf = (rel) => {
	try {
		const abs = resolve(root, rel);
		const entry = lstatSync(abs, { throwIfNoEntry: false });
		if (!entry) return null;
		if (!entry.isSymbolicLink()) {
			if (entry.isFile()) return "file";
			return entry.isDirectory() ? "dir" : "other";
		}
		const target = statSync(abs, { throwIfNoEntry: false });
		if (!target) return null;
		return target.isFile() ? "file" : "other";
	} catch {
		return null;
	}
};

/** `rels` kept when they are files; an unreadable one is added to `unreadable`, any
    other entry to `notFiles`. */
const readableFiles = (rels) =>
	rels.filter((rel) => {
		const kind = kindOf(rel);
		if (kind === null) unreadable.push(rel);
		else if (kind !== "file") notFiles.push(rel.replace(/\/$/, ""));
		return kind === "file";
	});

/** The files under `dir` by a folder walk, pruning skipped names as it goes. */
const walkFiles = (dir) => {
	let names;
	try {
		names = readdirSync(resolve(root, dir));
	} catch {
		unreadable.push(dir);
		return [];
	}
	const rels = names
		.filter((name) => !isSkippedName(name))
		.map((name) => (dir === "." ? name : `${dir}/${name}`));
	const dirs = rels.filter((rel) => kindOf(rel) === "dir");
	return [
		...readableFiles(rels.filter((rel) => !dirs.includes(rel))),
		...dirs.flatMap(walkFiles),
	];
};

/** The files under `dir` git lists (tracked and untracked, ignored ones left out);
    a folder git warns it could not open is unreadable. */
const gitFiles = (dir) => {
	const res = spawn(
		"git",
		["ls-files", "-co", "--exclude-standard", "-z", "--", dir],
		root,
	);
	const failed = failureOf(res, [0]);
	if (failed) status(`broken: git ls-files ${failed}`);
	for (const line of String(res.stderr ?? "").split("\n")) {
		const text = line.trim();
		if (text) unreadable.push(text.match(/'([^']+?)\/?'/)?.[1] ?? text);
	}
	const prefix = dir === "." ? "" : `${dir}/`;
	const rels = res.stdout
		.split("\0")
		.filter(Boolean)
		.filter((rel) => !rel.slice(prefix.length).split("/").some(isSkippedName));
	return readableFiles(rels);
};

/** The files under the repo-relative directory `dir`, repo-relative and sorted: git's
    list inside a repository, else a folder walk. A folder with none is in `emptyDirs`. */
const filesUnder = (dir) => {
	const files = (top.status === 0 ? gitFiles(dir) : walkFiles(dir)).sort();
	if (files.length === 0) emptyDirs.push(dir);
	return files;
};

/** The --lang runs of an explicit language, and the target files it skips. */
const namedLangPlan = (requested, fileTargets) => {
	const name = AST_GREP_ALIASES[requested] ?? requested;
	const known = AST_GREP_EXTS[name];
	// A language outside the JS/TS family keeps its own extensions: not checked here.
	const skipped = known
		? fileTargets.filter((f) => !known.includes(extOf(f)))
		: [];
	return { langs: [name], skipped, skippedLabel: name };
};

/** The --lang runs a pattern needs, and the target files none of them parses. With no
    --lang, only targets that are all JS/TS files run as `auto`; any directory or other
    file runs ast-grep once without --lang, so it picks each file's language itself,
    and the files (a directory expanded) with no ast-grep language are unchecked.
    Under an explicit `auto` a file target picks its group and a directory target is
    expanded to its files: their groups run, and the rest are named as unchecked. */
const astGrepPlan = (requested) => {
	const isFile = targetAbses.map((abs) => statSync(abs).isFile());
	const fileTargets = targetRels.filter((_, i) => isFile[i]);
	const dirTargets = targetRels.filter((_, i) => !isFile[i]);
	const allScript = dirTargets.length === 0 && fileTargets.every(langOfExt);
	const expanded = () => [...fileTargets, ...dirTargets.flatMap(filesUnder)];
	if (requested === "" && !allScript)
		return {
			langs: [""],
			skipped: expanded().filter((f) => !hasAstGrepLang(f)),
			skippedLabel: "an ast-grep language",
		};
	if (requested !== "" && requested !== "auto")
		return namedLangPlan(requested, fileTargets);
	const files = expanded();
	const langs = [...new Set(files.map(langOfExt).filter(Boolean))];
	const skipped = files.filter((f) => !langOfExt(f));
	return { langs, skipped, skippedLabel: Object.keys(AST_GREP_EXTS).join("/") };
};

const rows = [];
const warnings = [];
let label = "";
let scanErrors = "";
let unchecked = "";
let unparsed = 0;
let nonJson = 0;
// JSON-lines output: a line that starts like JSON but does not parse is a DROPPED
// candidate, counted so it surfaces as a warning instead of vanishing. A non-blank line
// that is not JSON at all is counted too: it means the tool never got its --json flag
// (e.g. cmd.exe cut a multi-line pattern at the newline and dropped the rest).
const jsonLines = (stdout) => {
	const out = [];
	for (const line of (stdout || "").split("\n")) {
		const s = line.trim();
		if (!s) continue;
		if (!s.startsWith("{")) {
			nonJson += 1;
			continue;
		}
		try {
			out.push(JSON.parse(s));
		} catch {
			unparsed += 1;
		}
	}
	return out;
};
const warnFromStderr = (res) => {
	const w = firstLine(res.stderr);
	if (w) warnings.push(w);
};

// `--config` takes an sgconfig file (with `ruleDirs:`); a single RULE file passed there
// loads zero rules and silently matches nothing, so a rule file goes through `--rule`.
const configArgs = (c) => {
	const abs = resolveTarget(c);
	const isRuleFile =
		existsSync(abs) &&
		statSync(abs).isFile() &&
		!/^ruleDirs\s*:/m.test(readFileSync(abs, "utf-8"));
	return isRuleFile ? ["--rule", abs] : ["--config", c];
};
const SCAN_SUMMARY =
	/^\s*(Error: \d+ error\(s\) found in code\.|Warning: \d+ warning\(s\) found in code\.|Help: Scan succeeded.*)\s*$/;
const withoutScanSummary = (stderr) =>
	String(stderr ?? "")
		.split("\n")
		.filter((l) => !SCAN_SUMMARY.test(l))
		.join("\n");

/** One ast-grep run's matches; any failed run ends the call as broken. */
const astGrepMatches = (bin, args) => {
	const res = run(bin, args);
	// cmd.exe ends a command line at the first newline, so a multi-line pattern sent to the
	// npm .cmd shim would lose the rest of the pattern AND every later flag; spawn-tool.mjs
	// refuses that launch instead of letting the leftover read as an answer.
	if (res.error?.code === NEWLINE_THROUGH_CMD)
		status(
			"broken: a multi-line --pattern cannot pass through the Windows .cmd shim (cmd.exe cuts it at the newline) — use a single-line pattern or a --config rule file",
		);
	const failed = failureOf(res, [0, 1]);
	if (failed) status(`broken: ast-grep ${failed}`);
	// `scan` reports error-severity hits on stderr ("Error: N error(s) found in code.") and
	// exits 1 even on success; that summary is the answer, not a complaint about the query.
	warnFromStderr({ ...res, stderr: withoutScanSummary(res.stderr) });
	const before = nonJson;
	const matches = jsonLines(res.stdout);
	if (nonJson > before && matches.length === 0)
		status(
			"broken: ast-grep printed non-JSON output, so its arguments were cut (a multi-line pattern through the Windows .cmd shim?) — use a single-line pattern or a --config rule file",
		);
	return matches;
};

if (tool === "ast-grep") {
	if (!pattern && !config)
		status("unavailable: ast-grep needs --pattern (+ --lang) or --config");
	label = "ast-grep";
	const bin = requireTool(
		["ast-grep", "sg"],
		"ast-grep not on PATH (install ast-grep)",
		/ast-grep/i,
	);
	const plan = pattern
		? astGrepPlan(lang)
		: { langs: [""], skipped: [], skippedLabel: "" };
	if (plan.skipped.length)
		unchecked = `${plan.skipped.length} file(s) not ${plan.skippedLabel}; first: ${plan.skipped[0]}`;
	const matches = plan.langs.flatMap((l) =>
		astGrepMatches(
			bin,
			pattern
				? [
						"run",
						"--pattern",
						pattern,
						...(l ? ["--lang", l] : []),
						"--json=stream",
						".",
					]
				: ["scan", ...configArgs(config), "--json=stream", "."],
		),
	);
	for (const m of matches) {
		const file = m.file ?? "";
		if (!file || !underTarget(file)) continue;
		const lineNo = (m.range?.start?.line ?? 0) + 1; // ast-grep offsets are ZERO-based
		const text = String(m.text ?? m.lines ?? "")
			.split("\n")[0]
			.trim();
		rows.push(`${relOf(file)}:${lineNo}\t${text}`);
	}
} else if (tool === "opengrep") {
	if (!config)
		status(
			"unavailable: opengrep needs --config (e.g. auto, p/security-audit, or a local path)",
		);
	label = "opengrep";
	const bin = requireTool(
		["opengrep", "semgrep"],
		"opengrep not on PATH (install opengrep)",
	);
	// The target is the scan root: scanning "." and filtering afterwards made every
	// call pay for the whole repo and carried unrelated files' parse errors and
	// timeouts into every target's warnings. cwd stays the repo root, so the rule
	// config and .semgrepignore still resolve as before.
	const res = run(bin, ["scan", "--config", config, "--json", ...targetRels]);
	const raw = res.stdout || "";
	const i = raw.indexOf("{");
	let parsed;
	try {
		parsed = JSON.parse(i >= 0 ? raw.slice(i) : raw);
	} catch {
		// A registry config (auto, p/..., r/..., a URL) needs the network: no JSON there
		// is an absent registry. A LOCAL config that yields no JSON is a failed run.
		if (isRegistryConfig(config))
			status(
				`unavailable: opengrep produced no JSON (config=${config}; registry configs need network)`,
			);
		status(
			`broken: opengrep produced no JSON (config=${config}; ${failureOf(res, [0, 1]) || firstLine(res.stderr) || "empty output"})`,
		);
	}
	const results = parsed.results ?? [];
	// An error tied to a file outside the target is not this target's problem; a
	// pathless one (a bad rule, a crash) still is.
	const errors = (parsed.errors ?? []).filter(
		(e) => !e?.path || underTarget(e.path),
	);
	const failed = failureOf(res, [0, 1]);
	if (failed && results.length === 0) {
		const first = errors.length
			? ` (first error: ${firstLine(errors[0]?.message)})`
			: "";
		status(`broken: opengrep ${failed}${first}`);
	}
	if (errors.length) {
		const first = firstLine(errors[0]?.message) || "?";
		warnings.push(`${errors.length} opengrep scan error(s); first: ${first}`);
		// A file that did not parse was not scanned: a header line of its own, so a
		// partial scan never reads as a clean one.
		scanErrors = `${errors.length}; first: ${first}`;
	}
	for (const r of results) {
		const file = r.path ?? "";
		if (!file || !underTarget(file)) continue;
		const lineNo = r.start?.line ?? 0; // opengrep lines are 1-based
		const sev = r.extra?.severity ?? "";
		const msg = String(r.extra?.message ?? "")
			.split("\n")[0]
			.trim();
		rows.push(
			`${relOf(file)}:${lineNo}\tcheck=${r.check_id ?? "?"}\tseverity=${sev}\t${msg}`,
		);
	}
} else if (tool === "rg") {
	if (!pattern) status("unavailable: rg needs --pattern");
	label = "rg";
	requireTool(["rg"], "rg not on PATH (install ripgrep)");
	// `-e` keeps a pattern that starts with "-" from being read as an rg flag.
	const res = run("rg", ["--json", "-e", pattern, "--", "."]);
	// rg exits 2 for ANY error, including one unreadable file in an otherwise good scan:
	// keep the matches it did find and warn; with no match at all, the run is broken.
	const failed = failureOf(res, [0, 1, 2]);
	if (failed) status(`broken: rg ${failed}`);
	const events = jsonLines(res.stdout).filter((ev) => ev.type === "match");
	if (res.status === 2) {
		if (events.length === 0)
			status(`broken: rg exit 2: ${firstLine(res.stderr) || "(no stderr)"}`);
		warnings.push(
			`rg exit 2 (partial scan): ${firstLine(res.stderr) || "(no stderr)"}`,
		);
	} else warnFromStderr(res);
	for (const ev of events) {
		const d = ev.data ?? {};
		const file = decode(d.path); // handles {text} and {bytes} (base64)
		if (!file || !underTarget(file)) continue;
		const lineNo = d.line_number ?? 0; // rg line numbers are 1-based
		const text = decode(d.lines)
			.replace(/\r?\n$/, "")
			.trim();
		rows.push(`${relOf(file)}:${lineNo}\t${text}`);
	}
} else {
	status(
		`unavailable: unknown --tool "${tool}" (expected ast-grep | opengrep | rg)`,
	);
}

// --- emit (bounded) ---------------------------------------------------------
const head = [
	`target:  ${targetRels.join(", ")}`,
	`tool:    ${tool}`,
	`query:   ${pattern || config || "(none)"}`,
	`matches: ${rows.length}`,
	...(scanErrors ? [`scan-errors: ${scanErrors}`] : []),
	...(unchecked ? [`unchecked: ${unchecked}`] : []),
	...(unreadable.length
		? [
				`unchecked: ${unreadable.length} entry(ies) unreadable; first: ${unreadable[0]}`,
			]
		: []),
	...(notFiles.length
		? [
				`unchecked: ${notFiles.length} entry(ies) not a file (a submodule, nested repository or link); first: ${notFiles[0]}`,
			]
		: []),
	...emptyDirs.map((dir) => `unchecked: ${dir} (no files listed)`),
	...warnings.map((w) => `warning: ${w}`),
	...(unparsed
		? [`warning: ${unparsed} output line(s) could not be parsed (dropped)`]
		: []),
];
let body = `${head.join("\n")}\n---${label}---\n`;
let count = 0;
for (const r of rows) {
	const next = `${r}\n`;
	if (body.length + next.length > OUT_BYTE_CAP || count >= OUT_LINE_CAP) break;
	body += next;
	count += 1;
}
if (count < rows.length)
	body += `(... ${rows.length - count} more truncated ...)\n`;
process.stdout.write(body);
process.exit(0);
