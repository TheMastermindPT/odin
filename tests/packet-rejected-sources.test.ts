// packet-rejected-sources.test.ts — readSources (packet-rejected-sources.ts) when a
// folder under the stores cannot be listed or read: that folder is corrupt, with a
// diagnostic, and the readable stores beside it are still read; never a throw
// (degrade-distinguishes-broken). node:fs is wrapped only to fail the chosen folder.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { readSources } from "../src/packet-rejected-sources.ts";
import type { AbsPath } from "../src/packet-types.ts";

type NodeFs = typeof import("node:fs");

const failing = vi.hoisted(() => ({ readdir: "", stat: "" }));

vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal<NodeFs>();
	const denied = (path: unknown) => {
		const error = new Error(
			`EACCES: permission denied, scandir '${String(path)}'`,
		);
		return Object.assign(error, { code: "EACCES" });
	};
	const hits = (wanted: string, path: unknown) =>
		wanted !== "" && String(path).replaceAll("\\", "/").endsWith(wanted);
	return {
		...real,
		readdirSync: ((path: unknown, ...rest: unknown[]) => {
			if (hits(failing.readdir, path)) throw denied(path);
			return (real.readdirSync as (...a: unknown[]) => unknown)(path, ...rest);
		}) as typeof real.readdirSync,
		statSync: ((path: unknown, ...rest: unknown[]) => {
			if (hits(failing.stat, path)) throw denied(path);
			return (real.statSync as (...a: unknown[]) => unknown)(path, ...rest);
		}) as typeof real.statSync,
	};
});

const dirs: string[] = [];
afterEach(() => {
	failing.readdir = "";
	failing.stat = "";
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const STORE = JSON.stringify({
	findings: [
		{
			id: "F1",
			title: "missing guard",
			status: "rejected",
			statusNote: "checked first",
			evidence: [{ path: "src/a.ts", startLine: 1, quoted: ["x"] }],
		},
	],
});

/** A base folder with a readable store and one in `.odin/artifacts/reviews/locked/`. */
const base = (): AbsPath => {
	const dir = realPosix(
		mkdtempSync(join(tmpdir(), "odin-sources-")),
	) as AbsPath;
	dirs.push(dir);
	const reviews = join(dir, ".odin", "artifacts", "reviews");
	mkdirSync(join(reviews, "locked"), { recursive: true });
	writeFileSync(join(reviews, "ok.json"), STORE);
	writeFileSync(join(reviews, "locked", "hidden.json"), STORE);
	return dir;
};

describe("readSources: a folder that cannot be read is corrupt, never a throw", () => {
	it.each([
		["listed (readdirSync)", "readdir", ".odin/artifacts/reviews/locked"],
		["checked (statSync)", "stat", ".odin/artifacts/architecture-reviews"],
	] as const)(
		"a folder that cannot be %s is corrupt with a note, the rest still read",
		(_name, call, folder) => {
			const dir = base();
			mkdirSync(join(dir, ...folder.split("/")), { recursive: true });
			failing[call] = folder;
			const notes: string[] = [];
			const sources = readSources([dir], notes);
			expect(sources.corrupt).toEqual([folder]);
			expect(notes).toEqual([
				expect.stringMatching(
					new RegExp(
						`^already rejected: ${folder} skipped: unreadable \\(EACCES: `,
					),
				),
			]);
			expect(sources.items.map((i) => i.source)).toContain(
				".odin/artifacts/reviews/ok.json",
			);
		},
	);

	it("each item carries its store's canonical path", () => {
		const dir = base();
		const sources = readSources([dir], []);
		expect(sources.items.map((i) => i.store).sort()).toEqual([
			`${dir}/.odin/artifacts/reviews/locked/hidden.json`,
			`${dir}/.odin/artifacts/reviews/ok.json`,
		]);
	});
});
