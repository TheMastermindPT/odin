// tests/review-signal.test.mjs — slice W4b item B: deep-review's signal mode. A passed
// signal=high|normal wins; with neither, a change over HIGH_SIGNAL_FILES reviewable files
// or HIGH_SIGNAL_LINES changed lines turns high-signal mode on. One module owns the limits.

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import {
	HIGH_SIGNAL_FILES,
	HIGH_SIGNAL_LINES,
	HYGIENE_CAP,
	reviewSignal,
} from "../skills/deep-review/_helpers/review-signal.mjs";
import { scaled } from "./helpers/timeout.mjs";

const HELPERS = fileURLToPath(
	new URL("../skills/deep-review/_helpers/", import.meta.url),
);
const SIGNAL = join(HELPERS, "review-signal.mjs");
const TIMEOUT = scaled(120_000);

describe("reviewSignal", () => {
	it("owns the limits the skill names", () => {
		expect([HIGH_SIGNAL_FILES, HIGH_SIGNAL_LINES, HYGIENE_CAP]).toEqual([
			80, 6000, 15,
		]);
	});

	it("a passed signal wins over the size of the change", () => {
		expect(
			reviewSignal({ passed: "high", reviewable: 1, lines: 1 }).signal,
		).toBe("high");
		expect(
			reviewSignal({ passed: "normal", reviewable: 500, lines: 90_000 }).signal,
		).toBe("normal");
	});

	it("turns on over either limit, and stays off at both limits", () => {
		const auto = (reviewable, lines) =>
			reviewSignal({ reviewable, lines }).signal;
		expect(auto(HIGH_SIGNAL_FILES, HIGH_SIGNAL_LINES)).toBe("normal");
		expect(auto(HIGH_SIGNAL_FILES + 1, 0)).toBe("high");
		expect(auto(1, HIGH_SIGNAL_LINES + 1)).toBe("high");
	});

	it("names its reason", () => {
		expect(reviewSignal({ reviewable: 81, lines: 10 }).reason).toBe(
			"81 reviewable files over HIGH_SIGNAL_FILES (80)",
		);
		expect(
			reviewSignal({ passed: "high", reviewable: 1, lines: 1 }).reason,
		).toBe("passed signal=high");
	});
});

describe("the signal list has one owner (G1)", () => {
	it("review-signals.mjs owns it; review-signal.mjs and store.mjs import it", async () => {
		const { REVIEW_SIGNALS } = await import(
			"../skills/_shared/review-signals.mjs"
		);
		expect(REVIEW_SIGNALS).toEqual(["high", "normal"]);
		for (const file of [
			"../skills/deep-review/_helpers/review-signal.mjs",
			"../skills/_shared/store.mjs",
		]) {
			const text = readFileSync(new URL(file, import.meta.url), "utf8");
			expect(text, file).toMatch(/import \{[^}]*\bREVIEW_SIGNALS\b[^}]*\}/);
			expect(text, file).not.toMatch(/\[\s*"high",\s*"normal"\s*\]/);
		}
	});
});

describe("review-signal CLI", () => {
	let repo = "";
	let manifest = "";
	const run = (args) =>
		spawnSync("node", [SIGNAL, ...args], { cwd: repo, encoding: "utf8" });

	beforeAll(() => {
		repo = mkdtempSync(join(tmpdir(), "review-signal-"));
		const git = (...args) =>
			execFileSync("git", args, { cwd: repo, encoding: "utf8" });
		git("init", "-q", "-b", "main");
		git("config", "user.email", "t@t.test");
		git("config", "user.name", "t");
		writeFileSync(join(repo, "a.mjs"), "export const a = 1;\n");
		git("add", ".");
		git("commit", "-q", "-m", "base");
		writeFileSync(join(repo, "a.mjs"), "export const a = 2;\n");
		git("commit", "-q", "-am", "change");
		const range = execFileSync(
			"node",
			[join(HELPERS, "review-range.mjs"), "HEAD~1..HEAD"],
			{ cwd: repo, encoding: "utf8" },
		);
		manifest = range.match(/^changed_files_manifest:\s+(.+)$/m)?.[1] ?? "";
		execFileSync(
			"node",
			[join(HELPERS, "assemble-review-patches.mjs"), manifest],
			{
				cwd: repo,
			},
		);
	}, TIMEOUT);

	it(
		"reads the size from the manifest and its patches",
		() => {
			const out = run(["--manifest", manifest]);
			expect(out.status).toBe(0);
			expect(out.stdout).toBe(
				"signal: normal\nreason: 1 reviewable file(s), 2 changed line(s): at or under both limits\n",
			);
		},
		TIMEOUT,
	);

	it(
		"prints the hygiene cap in high-signal mode",
		() => {
			const out = run(["--manifest", manifest, "--signal", "high"]);
			expect(out.stdout).toBe(
				"signal: high\nreason: passed signal=high\nhygiene_cap: 15\n",
			);
		},
		TIMEOUT,
	);

	it(
		"at light depth the mode is always normal, with reason light depth (Q2)",
		() => {
			for (const extra of [[], ["--signal", "high"], ["--signal", "normal"]]) {
				const out = run(["--manifest", manifest, "--depth", "light", ...extra]);
				expect(out.status, out.stdout).toBe(0);
				expect(out.stdout).toBe("signal: normal\nreason: light depth\n");
			}
			const full = run(["--manifest", manifest, "--depth", "full"]);
			expect(full.stdout).toMatch(/^signal: normal\nreason: 1 reviewable/);
		},
		TIMEOUT,
	);

	it(
		"a broken read or a signal it does not know is broken, never a mode",
		() => {
			for (const args of [
				["--manifest", join(repo, "missing.json")],
				["--manifest", join(repo, "missing.json"), "--depth", "light"],
				["--manifest", manifest, "--signal", "auto"],
				["--manifest", manifest, "--depth", "deep"],
			]) {
				const out = run(args);
				expect(out.status).not.toBe(0);
				expect(out.stdout).toMatch(/^signal: broken: \S/);
				expect(out.stdout).not.toMatch(/^signal: (high|normal)/m);
			}
		},
		TIMEOUT,
	);
});

describe("review-signal counts the net change, never summed per-commit churn (I7, Q16)", () => {
	let repo = "";
	const git = (...args) =>
		execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
	const manifestOf = (scope) => {
		const out = execFileSync(
			"node",
			[join(HELPERS, "review-range.mjs"), scope],
			{
				cwd: repo,
				encoding: "utf8",
			},
		);
		const path = out.match(/^changed_files_manifest:\s+(.+)$/m)?.[1] ?? "";
		execFileSync("node", [join(HELPERS, "assemble-review-patches.mjs"), path], {
			cwd: repo,
		});
		return path;
	};
	const reasonOf = (scope) => {
		const out = spawnSync("node", [SIGNAL, "--manifest", manifestOf(scope)], {
			cwd: repo,
			encoding: "utf8",
		});
		expect(out.status, out.stdout).toBe(0);
		return out.stdout.split("\n")[1];
	};
	const lines = (n, tag) =>
		Array.from({ length: n }, (_, i) => `export const ${tag}${i} = ${i};`)
			.concat("")
			.join("\n");

	beforeAll(() => {
		repo = mkdtempSync(join(tmpdir(), "review-signal-net-"));
		git("init", "-q", "-b", "main");
		git("config", "user.email", "t@t.test");
		git("config", "user.name", "t");
		git("config", "core.autocrlf", "false");
		writeFileSync(join(repo, "a.mjs"), "export const a = 1;\n");
		git("add", ".");
		git("commit", "-q", "-m", "base");
		// A fixup-heavy branch: 4000 lines added, then all but one taken back.
		writeFileSync(join(repo, "b.mjs"), lines(4000, "x"));
		git("add", ".");
		git("commit", "-q", "-m", "big");
		writeFileSync(join(repo, "b.mjs"), lines(1, "y"));
		git("commit", "-q", "-am", "fixup");
	}, TIMEOUT);

	it(
		"A..B: a range whose churn is over HIGH_SIGNAL_LINES but whose net change is 1 line",
		() => {
			expect(reasonOf("HEAD~2..HEAD")).toBe(
				"reason: 1 reviewable file(s), 1 changed line(s): at or under both limits",
			);
		},
		TIMEOUT,
	);

	it(
		"a single commit, the last commit, staged, working and modified each read their own net diff",
		() => {
			// The fixup alone: 4000 lines removed, 1 added.
			expect(reasonOf(git("rev-parse", "HEAD"))).toBe(
				"reason: 1 reviewable file(s), 4001 changed line(s): at or under both limits",
			);
			expect(reasonOf("commit")).toBe(
				"reason: 1 reviewable file(s), 4001 changed line(s): at or under both limits",
			);
			writeFileSync(join(repo, "a.mjs"), "export const a = 1;\n// s\n");
			git("add", "a.mjs");
			writeFileSync(
				join(repo, "a.mjs"),
				"export const a = 1;\n// s\n// w1\n// w2\n",
			);
			const reason = (n) =>
				`reason: 1 reviewable file(s), ${n} changed line(s): at or under both limits`;
			expect(reasonOf("staged")).toBe(reason(1));
			expect(reasonOf("working")).toBe(reason(2));
			expect(reasonOf("modified")).toBe(reason(3));
			git("checkout", "--", ".");
			git("reset", "-q", "--hard");
		},
		TIMEOUT,
	);
});
