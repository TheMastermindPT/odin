// tests/spawn-tool-find.test.mjs — findCommand (skills/_shared/spawn-tool.mjs) on POSIX
// names only a file the caller may run: a candidate must pass accessSync(p, X_OK), in the
// PATH search and for an explicit path (PR24 CR13). A non-executable `agy` earlier on
// PATH is skipped for the executable one after it; alone, it reads as not found.
//
// node:fs is wrapped so a chosen file fails the X_OK check on every system (Windows
// treats X_OK as F_OK), and process.platform is set to linux for each case.

import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findCommand } from "../skills/_shared/spawn-tool.mjs";

const blocked = vi.hoisted(() => new Set());

vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal();
	const accessSync = (path, mode) => {
		if (mode !== undefined && (mode & real.constants.X_OK) !== 0) {
			if (blocked.has(String(path)))
				throw Object.assign(new Error(`EACCES: '${path}'`), {
					code: "EACCES",
				});
		}
		return real.accessSync(path, mode);
	};
	const fs = { ...real, accessSync };
	return { ...fs, default: fs };
});

const platform = Object.getOwnPropertyDescriptor(process, "platform");
const dirs = [];
beforeEach(() => {
	Object.defineProperty(process, "platform", { value: "linux" });
});
afterEach(() => {
	Object.defineProperty(process, "platform", platform);
	blocked.clear();
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

/** A folder holding a `name` file (default `agy`), executable unless `runnable` is false. */
const agyIn = (runnable, name = "agy") => {
	const dir = mkdtempSync(join(tmpdir(), "spawn-tool-find-"));
	dirs.push(dir);
	const file = join(dir, name);
	writeFileSync(file, "#!/bin/sh\n");
	chmodSync(file, runnable ? 0o755 : 0o644);
	if (!runnable) blocked.add(file);
	return { dir, file };
};

describe("findCommand on POSIX: only an executable file", () => {
	it("skips a non-executable agy earlier on PATH for the executable one after it", () => {
		const first = agyIn(false);
		const second = agyIn(true);
		const env = { PATH: [first.dir, second.dir].join(delimiter) };
		expect(findCommand("agy", { env })).toBe(second.file);
	});

	it("skips a non-executable gh earlier on PATH for the executable one after it", () => {
		const first = agyIn(false, "gh");
		const second = agyIn(true, "gh");
		const env = { PATH: [first.dir, second.dir].join(delimiter) };
		expect(findCommand("gh", { env })).toBe(second.file);
	});

	it("a non-executable agy alone on PATH is not found", () => {
		const only = agyIn(false);
		expect(findCommand("agy", { env: { PATH: only.dir } })).toBe("");
	});

	it("an explicit path to a non-executable file is not found; an executable one is", () => {
		const bad = agyIn(false);
		const good = agyIn(true);
		expect(findCommand(`${bad.dir}/agy`)).toBe("");
		expect(findCommand(`${good.dir}/agy`)).toBe(join(good.dir, "agy"));
	});
});
