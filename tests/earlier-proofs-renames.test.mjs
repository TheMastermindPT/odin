// tests/earlier-proofs-renames.test.mjs — an earlier slice's test file renamed by a later
// approved slice is still tracked (earlier-proofs.mjs): when its path is missing at the
// base, the base's rename history is replayed old → new, oldest first, to the name the
// base holds, with a diagnostic; a file really deleted keeps the `already absent at base`
// diagnostic, and a history git cannot read is a diagnostic too, never a silent drop.
// The history is read once per preflight. Real temporary git repositories; the child
// process module is wrapped only to count (or fail) the history call.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { recordApproval } from "../skills/_shared/approval.mjs";
import { realPath } from "../skills/_shared/real-path.mjs";
import { runPreflight } from "../skills/_shared/slice-preflight.mjs";
import { scaled } from "./helpers/timeout.mjs";

const history = vi.hoisted(() => ({ calls: 0, fail: false }));

vi.mock("node:child_process", async (importOriginal) => {
	const real = await importOriginal();
	const isHistory = (args) =>
		Array.isArray(args) &&
		args.includes("log") &&
		args.includes("--diff-filter=R");
	return {
		...real,
		spawnSync: (command, args, options) => {
			if (command !== "git" || !isHistory(args))
				return real.spawnSync(command, args, options);
			history.calls++;
			return history.fail
				? { status: 128, stdout: "", stderr: "fatal: history unreadable\n" }
				: real.spawnSync(command, args, options);
		},
	};
});

const TIMEOUT = scaled(120_000);
const FEATURE = ".odin/artifacts/features/demo/slices";

const dirs = [];
afterEach(() => {
	history.calls = 0;
	history.fail = false;
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const put = (dir, path, text) => {
	mkdirSync(dirname(join(dir, path)), { recursive: true });
	writeFileSync(join(dir, path), text);
};

const sliceFile = (id, contract) => `---
date: d
author: a
commit: c
branch: b
repository: r
status: in-progress
---
# Slice ${id}

## Next Slice

${id} does its part.

### Test Contract: ${id}
${contract}
## Developer Context

- 2026-11-24: the developer approved ${id}.

## TDD Evidence (implement)

- ${id}: red, then green.
`;

const S1 = sliceFile(
	"S1",
	[
		"- **Behavior B1**: s1 does a thing.",
		"  - Test: `B1: s1 thing` -> `tests/old.test.mjs`",
		"  - Expected red: none — pin",
		"- **Behavior B2**: s1 does another.",
		"  - Test: `B2: s1 other` -> `tests/two.test.mjs`",
		"  - Expected red: none — pin",
		"",
	].join("\n"),
);
const S3 = sliceFile(
	"S3",
	"- **Behavior B1**: s3 thing.\n  - Test: `B1: s3 thing` -> `tests/s3.test.mjs`\n  - Expected red: none — pin\n",
);

/** A repository whose first commit holds S1's tests, `history` (git calls) run as the
    later approved slices up to the base, then the candidate after `mutate(repo)`. */
const feature = ({ history: steps, mutate }) => {
	const repo = realPath(mkdtempSync(join(tmpdir(), "odin-renames-")));
	dirs.push(repo);
	const git = (...args) =>
		execFileSync("git", args, { cwd: repo, encoding: "utf-8" }).trim();
	git("init", "-q", "-b", "main");
	git("config", "user.email", "p@example.invalid");
	git("config", "user.name", "p");
	git("config", "core.autocrlf", "false");
	put(repo, ".git/info/exclude", ".odin/\n");
	put(
		repo,
		"tests/old.test.mjs",
		'it("B1: s1 thing", () => {\n\texpect(1).toBe(1);\n});\n',
	);
	put(
		repo,
		"tests/two.test.mjs",
		'it("B2: s1 other", () => {\n\texpect(2).toBe(2);\n});\n',
	);
	git("add", "-A");
	git("commit", "-q", "-m", "S1");
	for (const step of steps) {
		git(...step);
		git("commit", "-q", "-m", `S2: ${step.join(" ")}`);
	}
	const base = git("rev-parse", "HEAD");
	put(repo, "tests/s3.test.mjs", 'it("B1: s3 thing", () => {});\n');
	mutate(repo);
	git("add", "-A");
	git("commit", "-q", "-m", "S3");
	const candidate = git("rev-parse", "HEAD");
	put(repo, `${FEATURE}/01-s1.md`, S1);
	put(repo, `${FEATURE}/03-s3.md`, S3);
	const approved = recordApproval(
		join(repo, FEATURE, "01-s1.md"),
		["S1"],
		repo,
	);
	if (approved.decision !== "recorded")
		throw new Error("fixture: S1 not approved");
	return runPreflight({
		artifact: join(repo, FEATURE, "03-s3.md"),
		slice: "S3",
		base,
		candidate,
		cwd: repo,
	});
};

const drop = (path) => (repo) => rmSync(join(repo, path));
const skip = (path) => (repo) =>
	put(
		repo,
		path,
		'it.skip("B1: s1 thing", () => {\n\texpect(1).toBe(1);\n});\n',
	);
const RENAME = ["mv", "tests/old.test.mjs", "tests/new.test.mjs"];

describe("earlier proofs follow a rename the base's history made", () => {
	it.each([
		["deletes", drop("tests/new.test.mjs")],
		["skips the test in", skip("tests/new.test.mjs")],
	])(
		"slice 02 renames old → new, slice 03 %s new: lost",
		(_name, mutate) => {
			const r = feature({ history: [RENAME], mutate });
			expect(r.earlierProofs).toEqual([
				{
					slice: "S1",
					file: "tests/new.test.mjs",
					test: "B1: s1 thing",
					state: "lost",
				},
			]);
			expect(r.findings).toContain(
				"earlier-proof-lost: S1 tests/new.test.mjs :: B1: s1 thing",
			);
			expect(r.diagnostics).toContain(
				"earlier proof followed rename: tests/old.test.mjs → tests/new.test.mjs",
			);
		},
		TIMEOUT,
	);

	it(
		"a two-step rename old → mid → new is followed to new",
		() => {
			const r = feature({
				history: [
					["mv", "tests/old.test.mjs", "tests/mid.test.mjs"],
					["mv", "tests/mid.test.mjs", "tests/new.test.mjs"],
				],
				mutate: drop("tests/new.test.mjs"),
			});
			expect(r.earlierProofs).toEqual([
				expect.objectContaining({ file: "tests/new.test.mjs", state: "lost" }),
			]);
			expect(r.diagnostics).toContain(
				"earlier proof followed rename: tests/old.test.mjs → tests/new.test.mjs",
			);
		},
		TIMEOUT,
	);

	it(
		"a file an earlier slice really deleted keeps the already-absent diagnostic",
		() => {
			const r = feature({
				history: [["rm", "-q", "tests/old.test.mjs"]],
				mutate: () => {},
			});
			expect(r.earlierProofs).toEqual([]);
			expect(r.diagnostics).toContain(
				"earlier proof already absent at base: S1 tests/old.test.mjs",
			);
			expect(r.diagnostics.join("\n")).not.toContain("followed rename");
		},
		TIMEOUT,
	);

	it(
		"the rename history is read once for two missing paths",
		() => {
			const r = feature({
				history: [
					RENAME,
					["mv", "tests/two.test.mjs", "tests/second.test.mjs"],
				],
				mutate: () => {},
			});
			expect(history.calls).toBe(1);
			expect(r.diagnostics).toEqual(
				expect.arrayContaining([
					"earlier proof followed rename: tests/old.test.mjs → tests/new.test.mjs",
					"earlier proof followed rename: tests/two.test.mjs → tests/second.test.mjs",
				]),
			);
		},
		TIMEOUT,
	);

	it(
		"a history git cannot read is a diagnostic, never a silent drop",
		() => {
			history.fail = true;
			const r = feature({
				history: [RENAME],
				mutate: drop("tests/new.test.mjs"),
			});
			expect(r.diagnostics).toEqual(
				expect.arrayContaining([
					"earlier proof rename history cannot be read: git log failed: fatal: history unreadable",
					"earlier proof already absent at base: S1 tests/old.test.mjs",
				]),
			);
		},
		TIMEOUT,
	);
});
