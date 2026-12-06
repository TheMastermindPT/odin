// pre-commit.mjs — fast checks on what is staged (target: under 2 s). Called by
// scripts/git-hooks/pre-commit; installed by `pnpm install` (package.json "prepare" sets
// core.hooksPath=scripts/git-hooks). Git Bash, PowerShell and GitHub Desktop all run git
// hooks through git's own sh, so this works from each.
//
// Checks, each only when it applies to the staged files:
//   - Biome (format + lint) on the staged files that Biome handles;
//   - tsc --noEmit when a .ts file is staged (added, changed or deleted);
//   - validate-skills when skills/ or agents/ are staged (deletions included).
// Tests do not run here; CI runs everything. Exit 1 blocks the commit.
// A tool that cannot be started blocks it too (exit 1 with the reason): a check that did
// not run is never reported as passed.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const bin = (...parts) => join(ROOT, "node_modules", ...parts);

/** The checks the staged `files` need, in order: `{ name, args }` with args for `node`. */
export function checksFor(files) {
	const checks = [];
	if (files.length > 0) {
		checks.push({
			name: "biome",
			args: [
				bin("@biomejs", "biome", "bin", "biome"),
				"check",
				"--staged",
				"--no-errors-on-unmatched",
				"--files-ignore-unknown=true",
			],
		});
	}
	if (files.some((f) => /\.(c|m)?ts$/.test(f))) {
		checks.push({
			name: "tsc",
			args: [bin("typescript", "bin", "tsc"), "-p", "tsconfig.json"],
		});
	}
	if (files.some((f) => /^(skills|agents)\//.test(f))) {
		checks.push({
			name: "validate-skills",
			args: [join(ROOT, "skills", "_shared", "validate-skills.mjs")],
		});
	}
	return checks;
}

/** Every path the staged change touches in the repository at `cwd`: added, copied,
    modified and deleted. Renames count as the deleted old path plus the added new one
    (--no-renames), so moving an agent or a .ts module out of place still triggers the
    checks that catch what now dangles. Biome itself only reads files that exist. */
export const stagedFiles = (cwd = ROOT) => {
	const res = spawnSync(
		"git",
		[
			"diff",
			"--cached",
			"--name-only",
			"--no-renames",
			"--diff-filter=ACMD",
			"-z",
		],
		{ cwd, encoding: "utf-8" },
	);
	if (res.status !== 0)
		throw new Error(`git diff --cached failed: ${res.stderr.trim()}`);
	return res.stdout.split("\0").filter(Boolean);
};

function main() {
	const checks = checksFor(stagedFiles());
	for (const { name, args } of checks) {
		if (!existsSync(args[0])) {
			process.stderr.write(
				`[pre-commit] ${name} cannot run: ${args[0]} is missing (run pnpm install) — commit blocked\n`,
			);
			return 1;
		}
		const res = spawnSync(process.execPath, args, {
			cwd: ROOT,
			stdio: "inherit",
		});
		if (res.status !== 0) {
			process.stderr.write(`[pre-commit] ${name} failed — commit blocked\n`);
			return 1;
		}
	}
	return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	process.exitCode = main();
}
