// facts/shadow.mjs: the text scanner (test-ranges.mjs locateTest) run in shadow beside
// the Python facts adapter, which decides (facts/python-tests.mjs), turned on by
// `.odin/config.json` `facts.shadow`. The run's result and output never change.
//
// The slice preflight hands over the Python tests it located (locatedTests: each `{ path,
// title, source }` its views noted) and its facts session (facts/session.mjs), so
// the shadow asks for facts the run already has and adds no interpreter call. It places
// each test with locateTest too. `<git-common-dir>/odin/facts-shadow.jsonl` (shared by
// every worktree) gets one line per place the scanner does not agree with ast, then one
// summary line naming each interpreter, how it was chosen and why (`verdict` names the
// engine that decides):
//
//   {"kind":"disagreement","verdict":"ast","zone":"test-range","path":"tests/test_x.py",
//    "blob":"<id>","test":"test_b","scanner":{"found":true,"lines":[1,2],"skipped":false},
//    "adapter":{"status":"ok","value":{"found":true,"lines":[1,5],"skipped":false}},"odin":"0.3.0"}
//   {"kind":"summary","verdict":"ast","zone":"test-range","status":"ok","calls":1,
//    "sources":1,"compared":1,"agreed":0,"disagreed":1,"unsure":0,"broken":0,"ms":180,
//    "venvs":[{"venv":".venv","how":"venv","chosen":".venv nearest the test file",
//    "status":"ok","calls":1,"sources":1,"compared":1,...}],...}
//
// `kind` is disagreement, unsure or broken (an answer the adapter could not give: a file
// Python cannot parse, or one the answer left out). Tests with no usable interpreter are
// an `unavailable` entry, and a call that crashed or printed no readable JSON a
// `broken` one; their tests count as compared 0 and agreed 0. The summary's status is ok
// only when every venv's is. The scanner's lines are compared without the blank and
// comment lines it keeps at a test's end (its `text` leaves them out too). A log that
// cannot be written is one `facts-shadow: broken:` line on stderr.
//
// JS/TS tests are compared too, with the syntax tree ast-grep read for the run, which
// decides (facts/js-compare.mjs): their lines hold `"lang":"js"`, and they end with their
// own summary, which names the `tool` in place of `venvs`.
//
// Importable: locatedTests, runFactsShadow, compareFiles (odin facts-sweep).

import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { git } from "../repo-view.mjs";
import { locateTest } from "../test-ranges.mjs";
import { isPython } from "../test-titles.mjs";
import { isJs } from "./js.mjs";
import { compareJsFiles } from "./js-compare.mjs";
import { odinVersion } from "./odin-version.mjs";
import { pythonAnswer } from "./python.mjs";
import { pythonFacts } from "./python-session.mjs";
import { scannerValue } from "./python-tests.mjs";
import { blobOf } from "./session.mjs";

const ZONE = "test-range";
const VERDICT = "ast";

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** The files of the located tests `asks`, each `(path, text)` once with the titles asked
    of it, in the order first met. */
const askedFiles = (asks) => {
	const byKey = new Map();
	for (const { path, title, source } of asks) {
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
		verdict: VERDICT,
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

/** The files grouped by the interpreter run of the session `facts` each one's folder
    finds: `{ run, files }`, in the order first met. */
const byRun = (files, facts) => {
	const groups = new Map();
	for (const file of files) {
		const run = facts.runOf(file.path);
		if (!groups.has(run)) groups.set(run, { run, files: [] });
		groups.get(run).files.push(file);
	}
	return [...groups.values()];
};

/** The facts of one file as pythonAnswer reads them. */
const fileFacts = (facts, file) => {
	const got = facts.factsOf(file.path, file.source);
	return got.status === "ok" ? got.file : { status: got.status, why: got.why };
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

const testsIn = (files) =>
	files.reduce((n, f) => n + placed(f, undefined).length, 0);

/** One interpreter's lines and its summary entry. */
const askRun = ({ run, files }, { facts, crashLines }, odin) => {
	const { found } = run;
	const entry = {
		venv: found.venv ?? null,
		how: found.how ?? null,
		chosen: found.python === undefined ? null : found.why,
		files: files.length,
		sources: new Set(files.map((f) => f.blob)).size,
		compared: 0,
		agreed: 0,
	};
	if (found.python === undefined)
		return {
			lines: [],
			entry: {
				...entry,
				calls: 0,
				tests: testsIn(files),
				status: "unavailable",
				why: found.why,
			},
		};
	const answered = files.map((f) => fileLines(f, fileFacts(facts, f), odin));
	const ran = { ...entry, calls: run.calls, ms: run.ms };
	if (run.status !== "ok")
		return {
			lines: crashLines ? answered.flatMap((a) => a.lines) : [],
			entry: {
				...ran,
				tests: testsIn(files),
				status: run.status,
				why: run.why,
			},
		};
	const lines = answered.flatMap((a) => a.lines);
	const tests = sum(answered, "tests");
	const agreed = tests - lines.filter((l) => l.test !== null).length;
	const counts = { compared: tests, agreed, tests };
	return {
		lines,
		entry: { ...ran, ...counts, status: "ok", python: run.python },
	};
};

const sum = (entries, key) => entries.reduce((n, e) => n + (e[key] ?? 0), 0);

/** The run's status: ok only when every venv's is; else broken over unavailable. */
const statusOf = (entries) =>
	["broken", "unavailable"].find((s) => entries.some((e) => e.status === s)) ??
	"ok";

/** The session of `options`: its own `facts`, else a new one. */
const sessionOf = (options) =>
	options.facts ??
	pythonFacts({
		root: options.root,
		venvRoot: options.venvRoot,
		configured: options.configured,
		spawn: options.spawn,
		env: options.env,
	});

/** The adapter's answers for `files` (each `{ path, source, titles(facts) }`: the tests
    to compare in it, `facts` its adapter facts, undefined when there are none), as log
    lines with the summary last (see the header). Options as runFactsShadow's, and
    `crashLines`: a call that crashed also gives its files' broken lines (off in the
    shadow, whose log keeps one summary for it). All the files are queued first, so each
    interpreter not yet called is called once. */
export const compareFiles = (files, options) => {
	const odin = odinVersion();
	const facts = sessionOf(options);
	const withBlobs = files.map((f) => ({ ...f, blob: blobOf(f.source) }));
	facts.queue(() => withBlobs);
	const asked = byRun(withBlobs, facts).map((group) =>
		askRun(group, { facts, crashLines: options.crashLines }, odin),
	);
	const lines = asked.flatMap((a) => a.lines);
	const entries = asked.map((a) => a.entry);
	const status = statusOf(entries);
	const whys = entries.filter((e) => e.status !== "ok").map((e) => e.why);
	const summary = {
		kind: "summary",
		verdict: VERDICT,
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

/** The tests the slice preflight's views located (repo-view.mjs locateIn), each
    `{ path, title, source }` with the text of its side. */
export const locatedTests = (views) =>
	[views.base, views.candidate].flatMap((view) =>
		[...(view.located?.values() ?? [])].map(({ path, title }) => ({
			path,
			title,
			source: view.sourceOf(path) ?? "",
		})),
	);

/** The log lines of the JS/TS tests among `asks`, none when there are none or the session
    does not read them; a side that does not hold the file has nothing to compare. */
const jsLines = ({ facts }, asks) => {
	const isRead = (path) => isJs(path) && facts?.reads(path);
	const held = asks.filter(({ path, source }) => isRead(path) && source !== "");
	const files = askedFiles(held).map((file) => ({
		...file,
		titles: file.titles(),
	}));
	return files.length === 0 ? [] : compareJsFiles(files, { facts });
};

/** Appends the lines `compare()` gives to the log of the repository at `root`, writing
    nothing for none. A failure is said on stderr and never reaches the caller, so the
    comparison of one language that fails keeps the other's lines. */
const appendLines = (root, compare) => {
	try {
		const lines = compare();
		if (lines.length === 0) return;
		const path = logPath(root);
		mkdirSync(dirname(path), { recursive: true });
		appendFileSync(path, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
	} catch (error) {
		const why = String(error?.message ?? error).split("\n")[0];
		process.stderr.write(`facts-shadow: broken: ${why}\n`);
	}
};

/** Places each of the located tests `asks` (`{ path, title, source }`) with the scanner,
    compares it with the facts of its language and appends the log (see the header):
    `root` is the repository, `facts` the run's facts session (for Python alone else a new
    one, its venvs looked up under `venvRoot`, default `root`, and `spawn` standing in for
    the interpreter's launch in tests). Writes nothing when no Python or JS/TS test is
    asked. */
export const runFactsShadow = (options, asks) => {
	const python = askedFiles(asks.filter(({ path }) => isPython(path)));
	appendLines(options.root, () =>
		python.length ? compareFiles(python, options) : [],
	);
	appendLines(options.root, () => jsLines(options, asks));
};
