// cross-drivers.test.ts — the headless driver seam of `odin cross run` (src/cross-drivers.ts):
// a registry keyed by name with agy its only entry; how agy is found (PATH, else on
// Windows `%LOCALAPPDATA%\agy\bin\agy.exe`); which failures mean "unavailable" (sign-in,
// quota, billing: agy 1.5.18's captured sign-in text among them) and which are broken;
// the answer of agy 1.5.18's `--output-format json` wrapper (tests/odin-cross-agy-captures
// replays the whole captures).

import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	agyAnswerText,
	DRIVERS,
	isAgyUnavailable,
	resolveAgy,
} from "../src/cross-drivers.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

describe("the driver registry", () => {
	it("holds agy only; auto tries it", () => {
		expect(Object.keys(DRIVERS)).toEqual(["agy"]);
	});

	it.each(["review", "scout"] as const)(
		"the agy %s prompt names its files relative to the worktree only",
		(role) => {
			const prompt = DRIVERS.agy?.prompt({ role, patch: false }) ?? "";
			expect(prompt).toContain("packet file ../in/packet.md ");
			expect(prompt).toContain(`../in/${role}-answer.schema.json`);
			expect(prompt).not.toMatch(/(?:^|[\s"'`(])(?:[A-Za-z]:[\\/]|\/)/);
		},
	);
});

describe("resolveAgy", () => {
	it.runIf(process.platform === "win32")(
		"finds agy under %LOCALAPPDATA% when PATH has none",
		() => {
			const local = mkdtempSync(join(tmpdir(), "odin-agy-local-"));
			const empty = mkdtempSync(join(tmpdir(), "odin-agy-path-"));
			dirs.push(local, empty);
			mkdirSync(join(local, "agy", "bin"), { recursive: true });
			const exe = join(local, "agy", "bin", "agy.exe");
			writeFileSync(exe, "");
			expect(resolveAgy({ PATH: empty, LOCALAPPDATA: local })).toBe(exe);
			expect(resolveAgy({ PATH: empty, LOCALAPPDATA: empty })).toBeNull();
		},
	);

	it.runIf(process.platform === "win32")("prefers agy on PATH", () => {
		const local = mkdtempSync(join(tmpdir(), "odin-agy-local-"));
		const bin = mkdtempSync(join(tmpdir(), "odin-agy-path-"));
		dirs.push(local, bin);
		mkdirSync(join(local, "agy", "bin"), { recursive: true });
		writeFileSync(join(local, "agy", "bin", "agy.exe"), "");
		writeFileSync(join(bin, "agy.cmd"), "@echo off\r\n");
		expect(resolveAgy({ PATH: bin, LOCALAPPDATA: local })).toBe(
			join(bin, "agy.cmd"),
		);
	});
});

describe("resolveAgy past an unreadable PATH folder", () => {
	it.runIf(process.platform !== "win32" && process.getuid?.() !== 0)(
		"skips a folder it may not search and finds agy in the next one",
		() => {
			const shut = mkdtempSync(join(tmpdir(), "odin-agy-shut-"));
			const bin = mkdtempSync(join(tmpdir(), "odin-agy-bin-"));
			dirs.push(shut, bin);
			// Executable, as a real agy is: the POSIX lookup skips a file it cannot run.
			writeFileSync(join(shut, "agy"), "", { mode: 0o755 });
			writeFileSync(join(bin, "agy"), "", { mode: 0o755 });
			chmodSync(shut, 0o000);
			try {
				expect(resolveAgy({ PATH: [shut, bin].join(delimiter) })).toBe(
					join(bin, "agy"),
				);
				expect(resolveAgy({ PATH: shut })).toBeNull();
			} finally {
				chmodSync(shut, 0o700);
			}
		},
	);
});

describe("isAgyUnavailable", () => {
	// agy 1.5.18's captured sign-in failure first; the rest are common API wordings.
	it.each([
		"authentication failed or timed out",
		"Authentication required. Please visit the URL to log in:",
		"Error: not signed in. Run `agy login` to authenticate.",
		"error: authentication required",
		"401 Unauthorized: invalid credentials",
		"RESOURCE_EXHAUSTED: quota exceeded for this project",
		"429 Too Many Requests: rate limit reached",
		"Your billing account is inactive",
		"Insufficient credits to run this model",
	])("%s is unavailable", (message) => {
		expect(isAgyUnavailable(message)).toBe(true);
	});

	it.each([
		"panic: something unexpected happened",
		"error: cannot read file src/auth.ts",
		"",
	])("%j is not", (message) => {
		expect(isAgyUnavailable(message)).toBe(false);
	});
});

describe("agyAnswerText", () => {
	it("reads a SUCCESS wrapper's structured_output, never response nor result", () => {
		expect(
			agyAnswerText(
				'{"status":"SUCCESS","response":"x","structured_output":{"a":1}}',
			),
		).toBe('{"a":1}');
		for (const text of [
			"",
			"plain words",
			'{"a":1}',
			"[1]",
			'{"type":"result","result":"{\\"a\\":1}"}',
			'{"status":"SUCCESS","response":"{\\"a\\":1}"}',
			'{"status":"ERROR","error":"x","structured_output":{"a":1}}',
			'{"status":"SUCCESS","structured_output":[1]}',
		])
			expect(agyAnswerText(text), text).toBeNull();
	});
});
