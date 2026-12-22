// tests/helpers/status.mjs — fixtures shared by the `odin status` mode tests
// (odin-status-home, odin-status-all, odin-status-brief, odin-verdicts): throwaway
// repositories, feature files and an in-process `odin status` call.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { realPosix } from "../../skills/_shared/real-path.mjs";
import { runCli } from "../../src/cli.ts";
import { git, initRepo } from "./git-fixtures.mjs";
import { repoCopy } from "./repo-copy.ts";

export const FEATURES = ".odin/artifacts/features";

/** A temp-folder factory and its cleanup (call `clean` in afterEach). */
export const temps = (prefix) => {
	const dirs = [];
	return {
		temp: () => {
			const dir = realPosix(mkdtempSync(join(tmpdir(), prefix)));
			dirs.push(dir);
			return dir;
		},
		clean: () => {
			// A process that just ended may still hold its folder on Windows.
			for (const dir of dirs.splice(0))
				rmSync(dir, { recursive: true, force: true, maxRetries: 20 });
		},
	};
};

/** Writes `text` at `rel` under `dir`, making its folders; returns the path. */
export const put = (dir, rel, text) => {
	const path = join(dir, ...rel.split("/"));
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
	return path;
};

/** A feature document: frontmatter naming `branch` (and `buildBranch`, when given, as
    its `build_branch`), a title and one Test Contract, plus a `Write set` section
    listing `writes`. */
export const docText = ({
	id,
	status = "in-progress",
	branch = "main",
	buildBranch = "",
	writes = [],
}) => `---
date: d
author: a
commit: c
branch: ${branch}
repository: r
${buildBranch && `build_branch: ${buildBranch}\n`}status: ${status}
---

# Slice ${id}

### Test Contract: ${id}

- **Behavior B1**: At capacity, an item is rejected.
  - Example: capacity 2, [A, B], add C -> failure; [A, B] kept.

## Write set

${writes.map((w) => `- \`${w}\``).join("\n")}

## Developer Context

- 2026-11-20: intent agreed.
`;

/** Writes a feature file `rel` (`intent.md`, `slices/01-s1.md`) of `slug`. */
export const featureFile = (dir, slug, rel, doc) =>
	put(dir, `${FEATURES}/${slug}/${rel}`, docText(doc));

/** `odin status ...args` run in-process in `cwd`. */
export const status = (cwd, args = []) => {
	const { text, exitCode } = runCli(["status", ...args], { cwd });
	return { exitCode, envelope: JSON.parse(text) };
};

/** A repository at `<dir>/main` on `main` whose `.odin/` is gitignored (committed). */
export const ignoredOdinRepo = (dir) => {
	const main = `${dir}/main`;
	repoCopy("ignored .odin", main, (at) => {
		initRepo(at);
		writeFileSync(join(at, ".gitignore"), ".odin/\n");
		git(at, "add", ".gitignore");
		git(at, "commit", "-q", "-m", "ignore .odin");
	});
	return main;
};

export const gitDirOf = (dir) =>
	realPosix(git(dir, "rev-parse", "--path-format=absolute", "--git-dir"));

export const commonDirOf = (dir) =>
	realPosix(
		git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir"),
	);

export { git, initRepo };
