// facts/shadow.mjs: the Python facts adapter run in shadow beside the test scanner
// (test-ranges.mjs locateTest), turned on by `.odin/config.json` `facts.shadow`. The
// scanner stays the verdict: the run's result and output never change.
//
// The slice preflight hands over the Python tests it located (locatedTests: each `{ path,
// title, source }` its views noted). The shadow places each with locateTest itself, looks
// up the `.venv` from each test file's folder (facts/python.mjs findPython) and asks the
// adapter once per venv. `<git-common-dir>/odin/facts-shadow.jsonl` (shared by every
// worktree) gets one line per answer that is not agreement, then one summary line:
//
//   {"kind":"disagreement","zone":"test-range","path":"tests/test_x.py","blob":"<id>",
//    "test":"test_b","scanner":{"found":true,"lines":[1,2],"skipped":false},
//    "adapter":{"status":"ok","value":{"found":true,"lines":[1,5],"skipped":false}},"odin":"0.3.0"}
//   {"kind":"summary","zone":"test-range","status":"ok","calls":1,"sources":1,
//    "compared":1,"agreed":0,"disagreed":1,"unsure":0,"broken":0,"ms":180,
//    "venvs":[{"venv":".venv","status":"ok","calls":1,"sources":1,"compared":1,...}],...}
//
// `kind` is disagreement, unsure or broken (an answer the adapter could not give: a file
// Python cannot parse, or one the answer left out). Tests with no usable venv are an
// `unavailable` venv entry, and a call that crashed or printed no readable JSON a
// `broken` one; their tests count as compared 0 and agreed 0. The summary's status is ok
// only when every venv's is. The scanner's lines are compared without the blank and
// comment lines it keeps at a test's end (its `text` leaves them out too). A log that
// cannot be written is one `facts-shadow: broken:` line on stderr.
//
// Importable: locatedTests, runFactsShadow, compareFiles (odin facts-sweep).

import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { git } from "../repo-view.mjs";
import { locateTest } from "../test-ranges.mjs";
import { isPython } from "../test-titles.mjs";
import { findPython, pythonAnswer, runPythonFacts } from "./python.mjs";

const ZONE = "test-range";
const PLUGIN = join(
	dirname(fileURLToPath(import.meta.url)),
	"../../../.claude-plugin/plugin.json",
);

const odinVersion = () => {
	try {
		return JSON.parse(readFileSync(PLUGIN, "utf-8")).version;
	} catch {
		return "unknown";
	}
};

/** The git blob id of `text`. */
const blobOf = (text) =>
	createHash("sha1")
		.update(`blob ${Buffer.byteLength(text)}\0`)
		.update(text)
		.digest("hex");

/** What the scanner said, in the adapter's terms: its lines end at its last code line. */
const scannerValue = (at) => {
	if (!at.found) return { found: false };
	const last = at.lines[0] + at.text.split("\n").length - 1;
	return { found: true, lines: [at.lines[0], last], skipped: at.skipped };
};

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** The Python files of the located tests `asks`, each `(path, text)` once with the titles
    asked of it, in the order first met. */
const askedFiles = (asks) => {
	const byKey = new Map();
	for (const { path, title, source } of asks) {
		if (!isPython(path)) continue;
		const blob = blobOf(source);
		const key = JSON.stringify([path, blob]);
		if (!byKey.has(key)) byKey.set(key, { path, source, titles: new Set() });
		byKey.get(key).titles.add(title);
	}
	return [...byKey.values()].map(({ path, source, titles }) => ({
		path,
		source,
		titles: () => [...titles],
	}));
};

/** The tests of `file` its `titles` name, each placed by the scanner. */
const placed = (file, facts) =>
	file.titles(facts).flatMap((title) => {
		const at = locateTest(file.source, title, file.path);
		return at.ok ? [{ ...file, title, at }] : [];
	});

/** The log line of one compared test, or null when the two agree. */
const compared = (note, answer, odin) => {
	const scanner = scannerValue(note.at);
	if (answer.status === "ok" && same(answer.value, scanner)) return null;
	const kind = answer.status === "ok" ? "disagreement" : answer.status;
	const { path, blob, title } = note;
	return {
		kind,
		zone: ZONE,
		path,
		blob,
		test: title,
		scanner,
		adapter: answer,
		odin,
	};
};

const count = (lines, kind) => lines.filter((l) => l.kind === kind).length;

const MISSING = { status: "broken", why: "the answer left this file out" };

/** The files grouped by the venv each one's folder finds: `{ found, files }`, in the
    order first met. */
const byVenv = (files, venvRoot) => {
	const groups = new Map();
	for (const file of files) {
		const folder = posix.dirname(file.path).replace(/^\.$/, "");
		const found = findPython(venvRoot, folder);
		const key = found.python ?? `${found.venv}:${found.why}`;
		if (!groups.has(key)) groups.set(key, { found, files: [] });
		groups.get(key).files.push(file);
	}
	return [...groups.values()];
};

/** The lines of one file the adapter answered: one per test that does not agree, or one
    broken line for a file with no test to compare that Python could not read. */
const fileLines = (file, facts, odin) => {
	const notes = placed(file, facts);
	if (notes.length === 0 && facts.status !== "ok")
		return {
			tests: 0,
			lines: [
				compared({ ...file, title: null, at: { found: false } }, facts, odin),
			],
		};
	const lines = notes
		.map((n) => compared(n, pythonAnswer(facts, n.title), odin))
		.filter(Boolean);
	return { tests: notes.length, lines };
};

/** One venv's lines and its summary entry. */
const askVenv = ({ found, files }, options, odin) => {
	const sources = new Map(files.map((f) => [f.blob, f.source]));
	const entry = {
		venv: found.venv ?? null,
		calls: 0,
		files: files.length,
		sources: sources.size,
		compared: 0,
		agreed: 0,
	};
	if (found.python === undefined) {
		const tests = files.reduce((n, f) => n + placed(f, undefined).length, 0);
		return {
			lines: [],
			entry: { ...entry, tests, status: "unavailable", why: found.why },
		};
	}
	const started = performance.now();
	const facts = runPythonFacts({
		python: found.python,
		cwd: options.root,
		sources: [...sources].map(([key, text]) => ({ key, text })),
		spawn: options.spawn,
	});
	const ran = {
		...entry,
		calls: 1,
		ms: Math.round(performance.now() - started),
	};
	if (facts.status !== "ok") {
		const tests = files.reduce((n, f) => n + placed(f, undefined).length, 0);
		const lines = options.crashLines
			? files.flatMap((f) => fileLines(f, facts, odin).lines)
			: [];
		return { lines, entry: { ...ran, tests, ...facts } };
	}
	const answered = files.map((f) =>
		fileLines(f, facts.files.get(f.blob) ?? MISSING, odin),
	);
	const lines = answered.flatMap((a) => a.lines);
	const tests = sum(answered, "tests");
	const agreed = tests - lines.filter((l) => l.test !== null).length;
	const counts = { compared: tests, agreed, tests };
	return {
		lines,
		entry: { ...ran, ...counts, status: "ok", python: facts.python },
	};
};

const sum = (entries, key) => entries.reduce((n, e) => n + (e[key] ?? 0), 0);

/** The run's status: ok only when every venv's is; else broken over unavailable. */
const statusOf = (entries) =>
	["broken", "unavailable"].find((s) => entries.some((e) => e.status === s)) ??
	"ok";

/** The adapter's answers for `files` (each `{ path, source, titles(facts) }`: the tests
    to compare in it, `facts` its adapter facts, undefined when there are none), as log
    lines with the summary last (see the header). Options as runFactsShadow's, and
    `crashLines`: a call that crashed also gives its files' broken lines (off in the
    shadow, whose log keeps one summary for it). */
export const compareFiles = (files, options) => {
	const odin = odinVersion();
	const withBlobs = files.map((f) => ({ ...f, blob: blobOf(f.source) }));
	const asked = byVenv(withBlobs, options.venvRoot ?? options.root).map(
		(group) => askVenv(group, options, odin),
	);
	const lines = asked.flatMap((a) => a.lines);
	const entries = asked.map((a) => a.entry);
	const status = statusOf(entries);
	const whys = entries.filter((e) => e.status !== "ok").map((e) => e.why);
	const summary = {
		kind: "summary",
		zone: ZONE,
		status,
		...(whys.length ? { why: whys.join("; ") } : {}),
		calls: sum(entries, "calls"),
		sources: sum(entries, "sources"),
		compared: sum(entries, "compared"),
		agreed: sum(entries, "agreed"),
		disagreed: count(lines, "disagreement"),
		unsure: count(lines, "unsure"),
		broken: count(lines, "broken"),
		ms: sum(entries, "ms"),
		venvs: entries,
		odin,
		at: new Date().toISOString(),
	};
	return [...lines, summary];
};

/** `<git-common-dir>/odin/facts-shadow.jsonl` of the repository at `root`. */
const logPath = (root) => {
	const res = git(root, [
		"rev-parse",
		"--path-format=absolute",
		"--git-common-dir",
	]);
	if (res.status !== 0)
		throw new Error(`git rev-parse failed: ${String(res.stderr).trim()}`);
	return resolve(res.stdout.trim(), "odin", "facts-shadow.jsonl");
};

/** The Python tests the slice preflight's views located (repo-view.mjs locateIn), each
    `{ path, title, source }` with the text of its side. */
export const locatedTests = (views) =>
	[views.base, views.candidate].flatMap((view) =>
		[...(view.located?.values() ?? [])].map(({ path, title }) => ({
			path,
			title,
			source: view.sourceOf(path) ?? "",
		})),
	);

/** Places each of the located tests `asks` (`{ path, title, source }`) with the scanner,
    asks the facts adapter about the Python ones and appends the log (see the header):
    `root` is the repository, `venvRoot` where `.venv`s are looked up (default `root`),
    `spawn` stands in for spawnSync in tests. Writes nothing when no Python test is asked. */
export const runFactsShadow = (options, asks) => {
	const files = askedFiles(asks);
	if (files.length === 0) return;
	try {
		const lines = compareFiles(files, options);
		const path = logPath(options.root);
		mkdirSync(dirname(path), { recursive: true });
		appendFileSync(path, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
	} catch (error) {
		const why = String(error?.message ?? error).split("\n")[0];
		process.stderr.write(`facts-shadow: broken: ${why}\n`);
	}
};
