// tests/helpers/scanner-facts.mjs: a Python facts session for tests that must not depend
// on whether the machine has Python. Its interpreter is a fake binary outside the
// repository and its one "call" is answered from the text scanner (test-titles.mjs
// pythonDefIds, test-ranges.mjs locateTest), so both engines agree and every answer is
// the scanner's own: the outcome such a test pins is the same with or without Python.
// `calls` records each call's source texts.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pythonFacts } from "../../skills/_shared/facts/python-session.mjs";
import { scannerValue } from "../../skills/_shared/facts/python-tests.mjs";
import { locateTest } from "../../skills/_shared/test-ranges.mjs";
import { pythonDefIds } from "../../skills/_shared/test-titles.mjs";

const MARK = { unconditional: ["skip"], conditional: ["skipif"], false: [] };

/** The facts the adapter would give `text`, read by the scanner. */
const scannedFacts = (text) => ({
	status: "ok",
	defs: pythonDefIds(text).map((id) => {
		const value = scannerValue(locateTest(text, id, "t.py"));
		const chain = id.split("::");
		const name = chain.pop();
		return {
			chain,
			name,
			start: value.lines[0],
			end: value.lines[1],
			marks: MARK[value.skipped],
			aliased: false,
		};
	}),
	classes: [],
	module_marks: [],
});

/** A spawn answering every source with its scanned facts, recording each call. */
const scannerSpawn = (calls) => (_python, _args, options) => {
	const { sources } = JSON.parse(options.input);
	calls.push(sources.map(({ text }) => text));
	const files = Object.fromEntries(
		sources.map(({ key, text }) => [key, scannedFacts(text)]),
	);
	return {
		status: 0,
		stdout: `${JSON.stringify({ status: "ok", python: "3.12.0", files })}\n`,
		stderr: "",
	};
};

/** A facts session over the repository at `root` answered by the scanner, its fake
    interpreter in `dir` (a new temporary folder when left out, outside the repository):
    `{ facts, calls, remove() }`. */
export const scannerFacts = (
	root,
	dir = mkdtempSync(join(tmpdir(), "odin-fake-python-")),
) => {
	const python = join(dir, "python.exe");
	writeFileSync(python, Buffer.from([0x4d, 0x5a, 0x90, 0]));
	const calls = [];
	const facts = pythonFacts({
		root,
		configured: python,
		spawn: scannerSpawn(calls),
	});
	return {
		facts,
		calls,
		remove: () => rmSync(dir, { recursive: true, force: true }),
	};
};
