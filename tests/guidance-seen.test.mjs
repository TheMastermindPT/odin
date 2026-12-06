// guidance-seen.test.mjs — markSeen (hooks/_guidance-seen.mjs) when the sweep of old
// sessions fails after the markers were written: the problem says the markers were
// written and the sweep failed, never "not written" (degrade-distinguishes-broken,
// W3 F1 Q38). node:fs is wrapped only to fail the chosen call.

import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { markSeen, seenMarker } from "../hooks/_guidance-seen.mjs";

const failing = vi.hoisted(() => ({ readdir: "", utimes: "" }));

vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal();
	const denied = (path) =>
		Object.assign(new Error(`EACCES: permission denied, '${String(path)}'`), {
			code: "EACCES",
		});
	const hits = (wanted, path) =>
		wanted !== "" && String(path).replaceAll("\\", "/").endsWith(wanted);
	return {
		...real,
		readdirSync: (path, ...rest) => {
			if (hits(failing.readdir, path)) throw denied(path);
			return real.readdirSync(path, ...rest);
		},
		utimesSync: (path, ...rest) => {
			if (hits(failing.utimes, path)) throw denied(path);
			return real.utimesSync(path, ...rest);
		},
	};
});

const dirs = [];
afterEach(() => {
	failing.readdir = "";
	failing.utimes = "";
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

/** A folder that looks like a git common dir (it holds a HEAD file). */
const commonDir = () => {
	const dir = mkdtempSync(join(tmpdir(), "odin-seen-"));
	dirs.push(dir);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "HEAD"), "ref: refs/heads/main\n");
	return dir;
};

const who = { sessionId: "s1", agentId: "" };

describe("markSeen: a failed sweep after the markers were written", () => {
	it.each([
		["readdirSync", "readdir", "odin/guidance-seen"],
		["utimesSync", "utimes", ""],
	])(
		"a %s failure says the markers were written and the sweep failed",
		(_, call, end) => {
			const common = commonDir();
			const marker = seenMarker(common, who, "a.ts");
			failing[call] = end === "" ? marker.split(/[\\/]/).at(-3) : end;
			const problem = markSeen(common, "s1", [marker]);
			expect(existsSync(marker)).toBe(true);
			expect(problem).toMatch(/seen-marks written, but the sweep .*failed/);
			expect(problem).not.toMatch(/not written/);
		},
	);
});

describe("markSeen: a link below the session folder is never followed (W3 F6 B5)", () => {
	/** A folder outside the common dir that a planted link points at. */
	const outsideDir = () => {
		const dir = mkdtempSync(join(tmpdir(), "odin-seen-outside-"));
		dirs.push(dir);
		return dir;
	};

	/** Makes `path` a link to `target`, or skips where the OS refuses one. */
	const plant = (ctx, target, path, type) => {
		mkdirSync(dirname(path), { recursive: true });
		try {
			symlinkSync(target, path, type);
		} catch (error) {
			if (error?.code === "EPERM" || error?.code === "EACCES")
				return ctx.skip(`cannot create a link here (${error.code})`);
			throw error;
		}
	};

	it.for([
		["an agent folder", ["a.ts"], (markers) => dirname(markers[0])],
		["a marker", ["a.ts"], (markers) => markers[0]],
		["the second of two markers", ["a.ts", "b.ts"], (markers) => markers[1]],
	])(
		"%s that is a link to a folder is refused, no marker is written, and the folder gains no entries",
		([, files, linkAt], ctx) => {
			const common = commonDir();
			const target = outsideDir();
			const markers = files.map((file) => seenMarker(common, who, file));
			const linked = linkAt(markers);
			plant(ctx, target, linked, "junction");
			const problem = markSeen(common, "s1", markers);
			expect(problem).toBe(
				`seen-marks not written: ${linked} is a link, never followed`,
			);
			const written = markers.filter((m) => m !== linked && existsSync(m));
			expect(written).toEqual([]);
			expect(readdirSync(target)).toEqual([]);
		},
	);

	it.for([
		["an existing file", true],
		["a missing file", false],
	])(
		"a marker that is a link to %s is refused, and the target is unchanged",
		([, exists], ctx) => {
			const common = commonDir();
			const target = join(outsideDir(), "victim.txt");
			if (exists) writeFileSync(target, "keep me\n");
			const marker = seenMarker(common, who, "a.ts");
			plant(ctx, target, marker, "file");
			const problem = markSeen(common, "s1", [marker]);
			expect(problem).toBe(
				`seen-marks not written: ${marker} is a link, never followed`,
			);
			if (exists) expect(readFileSync(target, "utf-8")).toBe("keep me\n");
			else expect(existsSync(target)).toBe(false);
		},
	);
});
