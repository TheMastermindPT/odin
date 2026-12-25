// hook-project-folder.test.mjs: whose `.odin/` a hook answers for (projectRoot in
// hooks/_shared.mjs) and where the real validator looks for a `parent:`, in the layouts
// that have more than one candidate: a package with an `.odin/` of its own, a linked
// worktree, and a repository inside another.
//
//   npx vitest run tests/hook-project-folder.test.mjs

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { scaled } from "./helpers/timeout.mjs";
import { toldClaude } from "./helpers/told-claude.mjs";

const TIMEOUT = scaled(60_000);
const HOOKS = join(dirname(fileURLToPath(import.meta.url)), "..", "hooks");
const FIELDS =
	"date: x\nauthor: x\ncommit: x\nbranch: x\nrepository: x\ntopic: x\nstatus: ready\nlast_updated: x\nlast_updated_by: x\n";
const REVIEWS = ".odin/artifacts/reviews";

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const git = (cwd, ...args) => {
	const id = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
	const run = spawnSync("git", [...id, ...args], { cwd, encoding: "utf-8" });
	expect(run.status, run.stderr).toBe(0);
};

/** A repository in a folder of its own. */
const repository = () => {
	const top = mkdtempSync(join(tmpdir(), "odin-hook-folder-"));
	dirs.push(top);
	const root = join(top, "repo");
	mkdirSync(join(root, "src"), { recursive: true });
	git(root, "init", "-q");
	return root;
};

/** An artifact at `rel` in `root`, naming `parent` when one is given. */
const artifact = (root, rel, parent) => {
	const file = join(root, rel);
	mkdirSync(dirname(file), { recursive: true });
	const line = parent === undefined ? "" : `parent: ${parent}\n`;
	writeFileSync(file, `---\n${FIELDS}${line}---\n# T\n\nClean prose.\n`);
	return file;
};

const runHook = (hook, project, input) => {
	const run = spawnSync(process.execPath, [join(HOOKS, hook)], {
		cwd: project,
		input: JSON.stringify(input),
		encoding: "utf-8",
		env: { ...process.env, CLAUDE_PROJECT_DIR: project },
	});
	expect(run.status, run.stderr).toBe(0);
	return run.stdout;
};

/** What the validation hook says of `file` in a session that started in `project`. */
const saidOf = (project, file) =>
	toldClaude(
		"PostToolUse",
		runHook("validate-on-write.mjs", project, {
			tool_name: "Edit",
			tool_input: { file_path: file },
		}),
	);

describe("a package with an .odin of its own", () => {
	const packaged = () => {
		const root = repository();
		mkdirSync(join(root, "pkg", "src"), { recursive: true });
		artifact(root, `pkg/${REVIEWS}/parent.md`);
		return root;
	};

	it.each([
		["the package", `${REVIEWS}/parent.md`],
		["the repository's top", `pkg/${REVIEWS}/parent.md`],
	])(
		"a parent written from %s is found",
		(_from, parent) => {
			const root = packaged();
			const child = artifact(root, `pkg/${REVIEWS}/child.md`, parent);
			expect(saidOf(join(root, "pkg", "src"), child)).toBe("");
		},
		TIMEOUT,
	);

	it(
		"a parent in neither place is named",
		() => {
			const root = packaged();
			const child = artifact(
				root,
				`pkg/${REVIEWS}/child.md`,
				`${REVIEWS}/gone.md`,
			);
			expect(saidOf(join(root, "pkg", "src"), child)).toContain(
				"parent artifact not found",
			);
		},
		TIMEOUT,
	);

	it(
		"a session inside it keeps its snapshot there",
		() => {
			const root = packaged();
			runHook("session-state-preserve.mjs", join(root, "pkg", "src"), {});
			const state = ".odin/.claude/session-state.json";
			expect(existsSync(join(root, "pkg", state))).toBe(true);
			expect(existsSync(join(root, state))).toBe(false);
		},
		TIMEOUT,
	);
});

it(
	"a linked worktree: a session in its subfolder answers for its own .odin, not the main checkout's",
	() => {
		const root = repository();
		git(root, "commit", "-q", "--allow-empty", "-m", "first");
		const linked = join(dirname(root), "linked");
		git(root, "worktree", "add", "-q", linked);
		mkdirSync(join(linked, "src"));
		const gone = `${REVIEWS}/gone.md`;
		const own = artifact(linked, `${REVIEWS}/a.md`, gone);
		const mains = artifact(root, `${REVIEWS}/a.md`, gone);
		expect(saidOf(join(linked, "src"), own)).toContain(
			"parent artifact not found",
		);
		expect(saidOf(join(linked, "src"), mains)).toBe("");
	},
	TIMEOUT,
);

it(
	"a repository inside another: each answers for its own .odin",
	() => {
		const root = repository();
		const inner = join(root, "inner");
		mkdirSync(join(inner, "src"), { recursive: true });
		git(inner, "init", "-q");
		const gone = `${REVIEWS}/gone.md`;
		const outerFile = artifact(root, `${REVIEWS}/a.md`, gone);
		expect(saidOf(join(inner, "src"), outerFile)).toBe("");
		const innerFile = artifact(inner, `${REVIEWS}/a.md`, gone);
		expect(saidOf(join(inner, "src"), innerFile)).toContain(
			"parent artifact not found",
		);
		expect(saidOf(join(root, "src"), innerFile)).toBe("");
	},
	TIMEOUT,
);
