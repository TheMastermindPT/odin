// facts/js.mjs: the JS/TS facts adapter. ast-grep, a real parser on the user's machine,
// reads every source it is given in one call (more only when they are
// over BATCH_BYTES) and facts/js-tests.mjs turns what it found into each file's tests.
//
// The sources are written flat (`f<n>.<ext>`) into a temporary folder that is removed
// after the call, with the rules (facts/js-rules.mjs) as a file: a rule on the command line
// cannot pass through a Windows `.cmd` shim. No code is run and the repository is not
// touched. Each file ends with a marker comment: without it in the answer, ast-grep did
// not read the file to its end, so the file is unsure, never one with fewer tests.
//
// A call that cannot run, fails, times out or prints no readable JSON makes every file of
// its batch `broken`, never one with no tests. One that prints more than the buffer (many
// tests on one line do that) is made again on each half, until the file at fault is alone.
//
// Every scan also holds one known line (`probe`): an ast-grep that reads it wrong is too old,
// and none of its answers count.
//
// Importable: extOf, isJs, runJsFacts.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { checkReadOnly, NO_IGNORE, withoutIgnores } from "../ast-grep-safe.mjs";
import { TEMP_PREFIX } from "../odin-temp.mjs";
import { spawnToolSync } from "../spawn-tool.mjs";
import { END_MARK, GRAMMARS, rulesText } from "./js-rules.mjs";
import { fileFacts } from "./js-tests.mjs";

const TIMEOUT_MS = 300_000;
const MAX_BUFFER = 384 * 1024 * 1024;
// ast-grep prints each call's text with every call around it: 14 times the source on
// Odin's own tests. A batch this size stays well under the buffer.
const BATCH_BYTES = 8 * 1024 * 1024;
const TOO_LARGE = "output too large";
const TIMED_OUT = "ast-grep timed out";
const WRONG_ANSWER = "ast-grep read a known line wrong";

const PROBE_FILE = "odin-probe.ts";

/** What a scan runs and reads for the tests: its rules, the known line of every scan and
    whether a hit reads it right (an ast-grep older than AST_GREP_MIN_VERSION answers with
    exit 0 and the comment as the first argument), and the reader of one file's hits. */
const TESTS = {
	rulesText,
	probe: 'it(/* c */ "a", () => {});\n',
	isRight: ({ rule, first }) => rule === "call" && first?.start === 11,
	read: fileFacts,
};

const EXTS = new Set(Object.values(GRAMMARS).flat());
/** The extension of `path`, lower case, without its dot. */
export const extOf = (path) => extname(path).slice(1).toLowerCase();
/** True when the adapter reads files named like `path`. */
export const isJs = (path) => EXTS.has(extOf(path));

/** `sources` in lists of at most `limit` bytes, a larger source alone in its own. */
const batchesOf = (sources, limit) => {
	const batches = [];
	let room = 0;
	for (const source of sources) {
		const size = Buffer.byteLength(source.text);
		if (batches.length === 0 || size > room) {
			batches.push([]);
			room = limit;
		}
		batches.at(-1).push(source);
		room -= size;
	}
	return batches;
};

/** Writes the rules of `reader` and the flat files of `sources` into `dir`. */
const writeScan = (dir, sources, reader) => {
	mkdirSync(join(dir, "rules"));
	mkdirSync(join(dir, "tree"));
	writeFileSync(join(dir, "rules", "facts.yml"), reader.rulesText());
	writeFileSync(join(dir, "sgconfig.yml"), "ruleDirs:\n  - rules\n");
	writeFileSync(join(dir, "tree", PROBE_FILE), reader.probe);
	for (const [n, { ext, text }] of sources.entries())
		writeFileSync(
			join(dir, "tree", `f${n}.${ext}`),
			withoutIgnores(Buffer.from(`${text}\n${END_MARK}\n`)),
		);
};

const firstLine = (text) =>
	stripVTControlCharacters(String(text ?? ""))
		.trim()
		.split(/\r?\n/)[0];

/** Why a finished call has no answer, or null when it has one. */
const failureOf = (res) => {
	if (res.error?.code === "ENOBUFS") return TOO_LARGE;
	if (res.error?.code === "ETIMEDOUT") return TIMED_OUT;
	if (res.error) return firstLine(res.error.message);
	if (res.status === 0) return null;
	return `ast-grep exited ${res.status}: ${firstLine(res.stderr) || "no message"}`;
};

const spanOf = (node) =>
	node === undefined
		? null
		: { start: node.range.byteOffset.start, end: node.range.byteOffset.end };

/** One match as facts/js-tests.mjs reads it; throws on one with no place. */
const hitOf = ({ ruleId, file, range, metaVariables }) => ({
	rule: ruleId.split("-")[0],
	file: file.replaceAll("\\", "/").replace(/^\.\//, ""),
	start: range.byteOffset.start,
	end: range.byteOffset.end,
	lines: [range.start.line + 1, range.end.line + 1],
	callee: spanOf(metaVariables?.single?.CALLEE),
	first: spanOf(metaVariables?.single?.FIRST),
});

/** The matches of a call's `stdout` by flat file name, or null when it is no list of
    matches. */
const hitsByFile = (stdout) => {
	const byFile = new Map();
	try {
		for (const hit of JSON.parse(stdout).map(hitOf)) {
			if (!byFile.has(hit.file)) byFile.set(hit.file, []);
			byFile.get(hit.file).push(hit);
		}
	} catch {
		return null;
	}
	return byFile;
};

/** One call over `sources` in the new folder `dir`: `{ byFile }`, or `{ why }`. */
const scan = (dir, sources, { bin, spawn, reader }) => {
	writeScan(dir, sources, reader);
	const config = join(dir, "sgconfig.yml");
	const args = ["scan", "-c", config, "--json=compact", ...NO_IGNORE, "."];
	checkReadOnly(args);
	const res = spawn(bin, args, {
		cwd: join(dir, "tree"),
		encoding: "utf-8",
		maxBuffer: MAX_BUFFER,
		timeout: TIMEOUT_MS,
		windowsHide: true,
	});
	const why = failureOf(res);
	if (why !== null) return { why };
	const byFile = hitsByFile(res.stdout);
	if (byFile === null) return { why: "ast-grep printed no readable JSON" };
	const isRight = (byFile.get(PROBE_FILE) ?? []).some(reader.isRight);
	return isRight ? { byFile } : { why: WRONG_ANSWER };
};

/** scan in a temporary folder that is removed after it (`odin clean` removes one that a
    virus scanner still holds). */
const scanInTemp = (sources, options) => {
	const dir = mkdtempSync(join(tmpdir(), TEMP_PREFIX.facts));
	try {
		return scan(dir, sources, options);
	} finally {
		try {
			rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
		} catch {}
	}
};

/** The scans of `sources`, each `{ batch, why, byFile }`: one, or, when what it prints is
    over the buffer, those of its two halves in turn, so that only the file that is too
    dense alone fails. `calls` counts the launches. */
const scansOf = (sources, options, calls) => {
	calls.push(sources.length);
	const answer = scanInTemp(sources, options);
	if (answer.why !== TOO_LARGE || sources.length === 1)
		return [{ batch: sources, ...answer }];
	const half = Math.ceil(sources.length / 2);
	return [sources.slice(0, half), sources.slice(half)].flatMap((part) =>
		scansOf(part, options, calls),
	);
};

/** The facts of every `{ key, ext, text }` source, read by the ast-grep at `bin`:
    `{ calls, ms, files: Map(key -> facts/js-tests.mjs fileFacts, or { status: "broken",
    why }), why?, fault? }`, `why` the first broken call's reason and `fault` the first that
    says nothing of the files it was given (a crash, the known line read wrong): the tool
    itself is at fault. `reader` reads something else than the tests (facts/js-imports.mjs).
    `spawn` stands in for spawnToolSync in tests. */
export const runJsFacts = ({
	bin,
	sources,
	reader = TESTS,
	spawn = spawnToolSync,
	batchBytes = BATCH_BYTES,
}) => {
	const files = new Map();
	const whys = [];
	const calls = [];
	const started = performance.now();
	const scans = batchesOf(sources, batchBytes).flatMap((batch) =>
		scansOf(batch, { bin, spawn, reader }, calls),
	);
	for (const { batch, why, byFile } of scans) {
		if (why !== undefined) whys.push(why);
		for (const [n, { key, ext, text }] of batch.entries())
			files.set(
				key,
				byFile === undefined
					? { status: "broken", why }
					: reader.read(text, byFile.get(`f${n}.${ext}`) ?? []),
			);
	}
	return {
		calls: calls.length,
		ms: Math.round(performance.now() - started),
		files,
		...(whys.length ? { why: whys[0] } : {}),
		fault: whys.find((why) => why !== TOO_LARGE && why !== TIMED_OUT),
	};
};
