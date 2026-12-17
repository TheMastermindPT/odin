// facts/shadow.mjs: the Python facts adapter run in shadow beside the test scanner
// (test-ranges.mjs locateTest), turned on by `.odin/config.json` `facts.shadow`. The
// scanner stays the verdict: the run's result and output never change.
//
// While the run goes, every Python test the scanner places is noted. After it, the
// adapter answers for all of them in one interpreter call (facts/python.mjs), and
// `<git-common-dir>/odin/facts-shadow.jsonl` (shared by every worktree) gets one line per
// answer that is not agreement, then one summary line:
//
//   {"kind":"disagreement","zone":"test-range","path":"tests/test_x.py","blob":"<id>",
//    "test":"test_b","scanner":{"found":true,"lines":[1,2],"skipped":false},
//    "adapter":{"status":"ok","value":{"found":true,"lines":[1,5],"skipped":false}},"odin":"0.3.0"}
//   {"kind":"summary","zone":"test-range","status":"ok","calls":1,"sources":1,
//    "compared":1,"agreed":0,"disagreed":1,"unsure":0,"broken":0,"ms":180,...}
//
// `kind` is disagreement, unsure or broken (an answer the adapter could not give, such as
// a file Python cannot parse). A run with no `.venv` python has an `unavailable` summary,
// and one whose interpreter crashed or printed no readable JSON a `broken` one: either
// way nothing counts as agreed. The scanner's lines are compared without the blank and
// comment lines it keeps at a test's end (its `text` leaves them out too). A log that
// cannot be written is one `facts-shadow: broken:` line on stderr.
//
// Importable: withFactsShadow.

import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { git } from "../repo-view.mjs";
import { observeLocate } from "../test-ranges.mjs";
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

/** The noted Python tests, each `(path, text, title)` once, with its blob. */
const notedOnce = (seen) => {
	const byKey = new Map();
	for (const { source, title, path, at } of seen) {
		if (!isPython(path) || !at.ok) continue;
		const blob = blobOf(source);
		byKey.set(JSON.stringify([path, blob, title]), {
			path,
			blob,
			title,
			source,
			at,
		});
	}
	return [...byKey.values()];
};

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

/** The adapter's answers for `notes`, as log lines with the summary last. */
const shadowLines = (notes, options) => {
	const odin = odinVersion();
	const sources = new Map(notes.map((n) => [n.blob, n.source]));
	const summary = {
		kind: "summary",
		zone: ZONE,
		calls: 0,
		sources: sources.size,
		compared: notes.length,
		agreed: 0,
		odin,
		at: new Date().toISOString(),
	};
	const folder = dirname(notes[0].path).replace(/^\.$/, "");
	const found = findPython(options.venvRoot ?? options.root, folder);
	if (found.python === undefined)
		return [{ ...summary, status: "unavailable", why: found.why }];
	const started = performance.now();
	const facts = runPythonFacts({
		python: found.python,
		cwd: options.root,
		sources: [...sources].map(([key, text]) => ({ key, text })),
		spawn: options.spawn,
	});
	const ms = Math.round(performance.now() - started);
	const ran = { ...summary, calls: 1, ms };
	if (facts.status !== "ok") return [{ ...ran, ...facts }];
	const lines = notes
		.map((n) =>
			compared(n, pythonAnswer(facts.files.get(n.blob), n.title), odin),
		)
		.filter(Boolean);
	return [
		...lines,
		{
			...ran,
			status: "ok",
			python: facts.python,
			agreed: notes.length - lines.length,
			disagreed: count(lines, "disagreement"),
			unsure: count(lines, "unsure"),
			broken: count(lines, "broken"),
		},
	];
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

/** Asks the adapter about the noted tests and appends the log lines. */
const flush = (seen, options) => {
	const notes = notedOnce(seen);
	if (notes.length === 0) return;
	try {
		const lines = shadowLines(notes, options);
		const path = logPath(options.root);
		mkdirSync(dirname(path), { recursive: true });
		appendFileSync(path, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
	} catch (error) {
		const why = String(error?.message ?? error).split("\n")[0];
		process.stderr.write(`facts-shadow: broken: ${why}\n`);
	}
};

/** `run()`'s result. With `enabled`, the Python tests it places are asked of the facts
    adapter after it returns, and the log is written (see the header): `root` is the
    repository, `venvRoot` where its `.venv` is looked for (default `root`), `spawn` stands
    in for spawnSync in tests. Off, it is `run()` alone. */
export const withFactsShadow = ({ enabled, ...options }, run) => {
	if (!enabled) return run();
	const seen = [];
	const result = observeLocate((noted) => seen.push(noted), run);
	flush(seen, options);
	return result;
};
