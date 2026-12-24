// lesson-guidance-reads.test.ts: how readGuidance (src/lesson-guidance.ts) treats a read
// failure (Graduate-to-Rule S2, G3). A guidance file under a lesson folder that names a
// file is not there: POSIX says ENOTDIR, Windows ENOENT, and both read as null (the
// command's changes-required "no guidance file"), never as an unreadable file (broken).
// Any other failure still throws. node:fs readFileSync is wrapped (vi.mock): the real
// call runs, except a planted error, since Windows never reports ENOTDIR here.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readGuidance } from "../src/lesson-guidance.ts";

type NodeFs = typeof import("node:fs");

const failing = vi.hoisted(() => ({ code: null as string | null }));

vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal<NodeFs>();
	const readFileSync = ((...args: Parameters<typeof real.readFileSync>) => {
		if (failing.code !== null)
			throw Object.assign(new Error(`${failing.code}: planted`), {
				code: failing.code,
			});
		return real.readFileSync(...args);
	}) as typeof real.readFileSync;
	return { ...real, readFileSync, default: { ...real, readFileSync } };
});

const made: string[] = [];
afterEach(() => {
	failing.code = null;
	for (const dir of made.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const emptyRoot = (): string => {
	const dir = mkdtempSync(join(tmpdir(), "odin-guidance-reads-"));
	made.push(dir);
	return dir;
};

describe("readGuidance: read failures (G3)", () => {
	it.each(["ENOENT", "ENOTDIR"])("%s reads as no guidance file", (code) => {
		failing.code = code;
		expect(readGuidance(emptyRoot(), "src/handlers.ts/AGENTS.md")).toBeNull();
	});

	it("any other failure throws, naming the path and the code", () => {
		failing.code = "EACCES";
		expect(() => readGuidance(emptyRoot(), "src/AGENTS.md")).toThrow(
			"src/AGENTS.md: cannot be read (EACCES)",
		);
	});
});
