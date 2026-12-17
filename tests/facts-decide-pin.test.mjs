// tests/facts-decide-pin.test.mjs: B7, byte identity. On a Python slice where the ast facts
// and the text scanner place every test alike (tests/helpers/python-slice.mjs), the
// preflight prints exactly what it printed before ast decided: the CLI's text and `odin
// preflight`'s JSON, captured from origin/main (tests/fixtures/preflight-python-pin.json,
// the temporary folder written `<dir>`). The printed pins run a real Python and skip,
// naming why, without one; the in-process pin answers from the scanner and needs none.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { realPath } from "../skills/_shared/real-path.mjs";
import { runPreflight } from "../skills/_shared/slice-preflight.mjs";
import { pythonSlice, SLICE_FILE } from "./helpers/python-slice.mjs";
import { itPython, REAL_PYTHON } from "./helpers/real-python.mjs";
import { scannerFacts } from "./helpers/scanner-facts.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PIN = JSON.parse(
	readFileSync(join(ROOT, "tests/fixtures/preflight-python-pin.json"), "utf-8"),
);
const TIMEOUT = scaled(120_000);

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

/** The pinned slice in a new folder: `{ dir, base, candidate }`. */
const slice = () => {
	const top = realPath(mkdtempSync(join(tmpdir(), "odin-pin-")));
	dirs.push(top);
	const dir = join(top, "app");
	return { dir, ...pythonSlice(dir) };
};

/** `text` with the folder `dir` written `<dir>` and the slice file's separators `/`, as
    the pin holds it on any platform. */
const normal = (text, dir) =>
	text
		.split(JSON.stringify(dir).slice(1, -1))
		.join("<dir>")
		.split(dir)
		.join("<dir>")
		.replaceAll(String.raw`<dir>\\.odin\\brief.md`, "<dir>/.odin/brief.md");

const run = (dir, args) => {
	const res = spawnSync(process.execPath, args, {
		cwd: dir,
		encoding: "utf-8",
	});
	return {
		status: res.status,
		stdout: normal(res.stdout, dir),
		stderr: res.stderr,
	};
};

describe("B7: the printed preflight of a slice both engines agree on is unchanged", () => {
	it("the fixture's commits are the pinned ones", () => {
		const s = slice();
		expect([s.base, s.candidate]).toEqual([PIN.base, PIN.candidate]);
	});

	itPython(
		"the CLI's text and odin preflight's JSON, byte for byte, with ast deciding",
		() => {
			const s = slice();
			writeFileSync(
				join(s.dir, ".odin/config.json"),
				JSON.stringify({ version: 1, facts: { python: REAL_PYTHON } }),
			);
			const range = ["--base", s.base, "--candidate", s.candidate];
			const text = run(s.dir, [
				join(ROOT, "skills/_shared/slice-preflight.mjs"),
				"--artifact",
				SLICE_FILE,
				"--slice",
				"s1",
				...range,
			]);
			expect(text).toEqual({ ...PIN.text, stderr: "" });
			const json = run(s.dir, [
				join(ROOT, "bin/odin"),
				"preflight",
				"--slice-file",
				SLICE_FILE,
				"--slice",
				"s1",
				...range,
			]);
			expect(json).toEqual({ ...PIN.json, stderr: "" });
		},
		TIMEOUT,
	);

	it("in process, answered by an agreeing facts session: the pinned data", () => {
		const s = slice();
		const scanner = scannerFacts(s.dir);
		try {
			const r = runPreflight({
				artifact: SLICE_FILE,
				slice: "s1",
				base: s.base,
				candidate: s.candidate,
				cwd: s.dir,
				facts: scanner.facts,
			});
			const data = JSON.parse(PIN.json.stdout).data;
			expect(r).toMatchObject({
				outcome: data.outcome,
				findings: data.findings,
				unchecked: data.unchecked,
				reprove: data.reprove,
				reprovePin: data.reprove_pin,
				rerunPin: data.rerun_pin,
			});
			expect(scanner.calls).toHaveLength(1);
		} finally {
			scanner.remove();
		}
	});
});
