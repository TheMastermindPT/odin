// orphan-rehearsal.test.mjs: the orphan rehearsal's export (scripts/dev/
// orphan-rehearsal.mjs). The single commit it makes must hold exactly the source's
// HEAD tree: the same bytes and the same file modes, so an executable like bin/odin
// stays executable for a Linux or macOS checkout. The test suite run itself is not
// exercised here.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { seedOrphan } from "../scripts/dev/orphan-rehearsal.mjs";
import { scaled } from "./helpers/timeout.mjs";

const tmp = mkdtempSync(join(tmpdir(), "odin-orphan-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const git = (cwd, ...args) => {
	const res = spawnSync(
		"git",
		["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args],
		{ cwd, encoding: "utf-8" },
	);
	if (res.status !== 0) throw new Error(`git ${args.join(" ")}: ${res.stderr}`);
	return res.stdout.trim();
};

describe("seedOrphan", () => {
	it(
		"commits the source's HEAD tree exactly, executable modes included, with no history",
		() => {
			const source = join(tmp, "source");
			mkdirSync(join(source, "bin"), { recursive: true });
			writeFileSync(join(source, "README.md"), "# x\n");
			writeFileSync(join(source, "bin", "tool"), "#!/bin/sh\necho hi\n");
			git(source, "init", "-q");
			git(source, "add", "-A");
			git(source, "update-index", "--chmod=+x", "bin/tool");
			git(source, "commit", "-q", "--no-verify", "-m", "one");
			git(source, "commit", "-q", "--allow-empty", "--no-verify", "-m", "two");
			const work = join(tmp, "work");
			mkdirSync(work);

			const { repo, commit } = seedOrphan(source, work);

			expect(git(repo, "rev-parse", "HEAD")).toBe(commit);
			expect(git(repo, "rev-list", "--count", "HEAD")).toBe("1");
			expect(git(repo, "ls-files", "-s", "bin/tool")).toMatch(/^100755 /);
			expect(git(repo, "rev-parse", "HEAD^{tree}")).toBe(
				git(source, "rev-parse", "HEAD^{tree}"),
			);
		},
		scaled(60_000),
	);
});
