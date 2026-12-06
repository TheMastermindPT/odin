// run-eval.test.mjs: focused unit tests for the runner helpers: the dual-file copy
// (Slice 7), the opengrep folder, the run target and the grader's --ref.
//
//   npx vitest run tests/run-eval.test.mjs
//
// Importing run-eval.mjs is safe: its runner flow is guarded behind isMain, so only the
// exported helpers load here.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "vitest";
import {
	copyArtifactOutputs,
	evalMetadata,
	graderArgs,
	opengrepDir,
	runTarget,
} from "../evals/harness/run-eval.mjs";
import { scaled } from "./helpers/timeout.mjs";

const GRADER = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"evals",
	"harness",
	"grade-artifact.mjs",
);

describe("run-eval", () => {
	// 1. a discovered .md with a sibling .json -> BOTH copied into outputs/.
	it("copyArtifactOutputs: copies the .md AND its sibling .json", () => {
		const tmp = mkdtempSync(join(tmpdir(), "run-eval-"));
		const src = join(tmp, "src");
		mkdirSync(src, { recursive: true });
		writeFileSync(join(src, "x.md"), "# review\n");
		writeFileSync(join(src, "x.json"), '{"schema":1}\n');
		const out = join(tmp, "outputs");
		mkdirSync(out, { recursive: true });
		copyArtifactOutputs(join(src, "x.md"), out);
		assert.ok(existsSync(join(out, "artifact.md")), "artifact.md copied");
		assert.ok(
			existsSync(join(out, "artifact.json")),
			"sibling artifact.json copied",
		);
		rmSync(tmp, { recursive: true, force: true });
	});

	// 2. no sibling .json -> only .md is copied, no throw.
	it("copyArtifactOutputs: no sibling -> only .md, no throw", () => {
		const tmp = mkdtempSync(join(tmpdir(), "run-eval-"));
		const src = join(tmp, "src");
		mkdirSync(src, { recursive: true });
		writeFileSync(join(src, "y.md"), "# review\n");
		const out = join(tmp, "outputs");
		mkdirSync(out, { recursive: true });
		copyArtifactOutputs(join(src, "y.md"), out);
		assert.ok(existsSync(join(out, "artifact.md")), "artifact.md copied");
		assert.ok(
			!existsSync(join(out, "artifact.json")),
			"no artifact.json when there is no sibling",
		);
		rmSync(tmp, { recursive: true, force: true });
	});

	// 3. the opengrep folder sits under os.homedir(), even with no USERPROFILE set
	// (Linux and macOS never set it; the old path fell back to a relative folder).
	it("opengrepDir: built under homedir() with no USERPROFILE set", () => {
		const saved = process.env.USERPROFILE;
		delete process.env.USERPROFILE;
		try {
			assert.equal(
				opengrepDir(),
				join(homedir(), ".opengrep", "cli", "latest"),
			);
		} finally {
			if (saved !== undefined) process.env.USERPROFILE = saved;
		}
	});

	// 4. a seed_tree case runs in a freshly seeded repository and grades against its
	// commit; a pinned case keeps its worktree and ref.
	it("runTarget: seed_tree seeds a fresh repository; a pinned case is unchanged", () => {
		const tmp = mkdtempSync(join(tmpdir(), "run-eval-"));
		try {
			mkdirSync(join(tmp, "tree"));
			writeFileSync(join(tmp, "tree", "a.md"), "# a\n");
			spawnSync("git", ["init", "-q"], { cwd: tmp });
			spawnSync("git", ["add", "-A"], { cwd: tmp });
			const seeded = runTarget({ id: "S", seed_tree: "tree" }, tmp);
			assert.match(seeded.ref, /^[a-f0-9]{40}$/);
			assert.ok(existsSync(join(seeded.worktree, "a.md")));
			assert.notEqual(seeded.worktree, join(tmp, "tree"));
			// The seeded repository is kept after the run; the metadata names it and its
			// commit, so a reader can open the exact tree the review ran on.
			const meta = evalMetadata(
				{ id: "S", name: "seeded", prompt: "p" },
				seeded,
			);
			assert.equal(meta.worktree, seeded.worktree);
			assert.equal(meta.ref, seeded.ref);
			assert.equal(meta.eval_id, "S");
			// The ref is the seeded repository's own HEAD, and the grader gets that
			// ref and that repository.
			const head = spawnSync("git", ["rev-parse", "HEAD"], {
				cwd: seeded.worktree,
				encoding: "utf-8",
			}).stdout.trim();
			assert.equal(seeded.ref, head);
			const args = graderArgs({
				artifact: "out.md",
				casePath: "case.json",
				rundir: "run",
				...seeded,
			});
			const flagValue = (flag) => args[args.indexOf(flag) + 1];
			assert.equal(flagValue("--ref"), seeded.ref);
			assert.equal(flagValue("--repo"), seeded.worktree);
			assert.equal(flagValue("--artifact"), "out.md");
			assert.equal(flagValue("--case"), "case.json");
			// A pinned case with no ref passes no --ref.
			assert.ok(
				!graderArgs({
					artifact: "a",
					worktree: "/w",
					casePath: "c",
					rundir: "r",
				}).includes("--ref"),
			);
			rmSync(seeded.worktree, { recursive: true, force: true });
			assert.deepEqual(runTarget({ id: "P", worktree: "/w", ref: "r" }, tmp), {
				worktree: "/w",
				ref: "r",
			});
			assert.deepEqual(
				runTarget({ id: "P", worktree: "/w", ref: "r" }, tmp, "/other"),
				{ worktree: "/other", ref: "r" },
			);
			assert.throws(
				() => runTarget({ id: "S", seed_tree: "tree" }, tmp, "/other"),
				/--worktree.*seed_tree/,
			);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	// 5. a seed_tree case has no ref of its own: run-eval passes the seeded commit to
	// the grader as --ref, and the review's base_commit must equal it.
	it(
		"grade-artifact --ref: the seeded base is the one the review must name",
		() => {
			const tmp = mkdtempSync(join(tmpdir(), "run-eval-ref-"));
			try {
				const repo = join(tmp, "repo");
				mkdirSync(repo);
				const inputs = ["brief.md", "input.md"];
				for (const path of inputs)
					writeFileSync(join(repo, path), `# ${path}\n`);
				const digest = (path) =>
					createHash("sha256")
						.update(readFileSync(join(repo, path)))
						.digest("hex");
				const ref = "c460257e1d22bb6abe073f0ad33aa628a268b0ac";
				const artifact = join(tmp, "out.md");
				writeFileSync(
					artifact,
					[
						"mode: intent",
						`repository_path: ${repo}`,
						"artifact_path: brief.md",
						"slice_id: s1",
						`base_commit: ${ref}`,
						...inputs.map((path) => `input_sha256: ${path} ${digest(path)}`),
						"identity_check: unchanged",
						"inspection: completed",
						"outcome: passed",
						"",
						"| plan-loc | codebase-loc | severity | dimension | finding | recommendation |",
						"| --- | --- | --- | --- | --- | --- |",
					].join("\n"),
				);
				const casePath = join(tmp, "case.json");
				writeFileSync(
					casePath,
					JSON.stringify({
						id: "T-seeded",
						checks: {
							current_review: {
								mode: "intent",
								format: "findings-table",
								artifact_path: "brief.md",
								slice_id: "s1",
								inputs,
							},
						},
					}),
				);
				const integrity = (extra) => {
					const out = join(tmp, "grading.json");
					spawnSync(
						"node",
						[GRADER, "--artifact", artifact, "--repo", repo]
							.concat(["--case", casePath, "--out", out])
							.concat(extra),
						{ encoding: "utf-8" },
					);
					const grade = JSON.parse(readFileSync(out, "utf-8"));
					return grade.expectations.find((e) =>
						e.text.includes("current review integrity"),
					).passed;
				};
				assert.equal(integrity(["--ref", ref]), true, "the seeded base passes");
				assert.equal(integrity([]), false, "no ref never passes");
				assert.equal(
					integrity(["--ref", "0".repeat(40)]),
					false,
					"another base fails",
				);
			} finally {
				rmSync(tmp, { recursive: true, force: true });
			}
		},
		scaled(60_000),
	);
});
