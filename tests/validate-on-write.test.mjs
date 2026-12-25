// validate-on-write.test.mjs — golden-fixture test for validate-on-write.mjs.
// Spawns the hook with PostToolUse stdin fixtures and a stub validator
// (ODIN_VALIDATOR) and asserts scope-gating plus warning passthrough, read from what
// the hook told Claude (additionalContext; Claude never reads an exit-0 hook's stderr).
//
//   npx vitest run tests/validate-on-write.test.mjs
//

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "vitest";
import { scaled } from "./helpers/timeout.mjs";
import { toldClaude } from "./helpers/told-claude.mjs";

// Spawns node/git child processes; give each case room under a parallel run.
const TEST_TIMEOUT = scaled(120_000);

const HOOK = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"hooks",
	"validate-on-write.mjs",
);

const mkValidator = (repo, body) => {
	const p = join(repo, "stub-validator.mjs");
	writeFileSync(p, body);
	return p;
};

const runHook = (repo, stdin, validator) => {
	// Pin the project root to this test's temp repo so the containment check is
	// deterministic regardless of any ambient CLAUDE_PROJECT_DIR.
	const env = { ...process.env, CLAUDE_PROJECT_DIR: repo };
	if (validator) env.ODIN_VALIDATOR = validator;
	const { stdout, stderr, status } = spawnSync("node", [HOOK], {
		cwd: repo,
		input: typeof stdin === "string" ? stdin : JSON.stringify(stdin),
		encoding: "utf-8",
		stdio: "pipe",
		env,
	});
	return { stdout, said: toldClaude("PostToolUse", stdout), stderr, status };
};

const artifactPath = (repo) =>
	join(repo, ".odin", "artifacts", "reviews", "t.md");

describe("validate-on-write", () => {
	// --- Test 1: non-artifact Write — silent exit --------------------------------
	it(
		"non-artifact path: silent, validator not invoked",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "vow-scope-"));
			try {
				const explode = mkValidator(
					repo,
					`process.stderr.write("must not run\\n"); process.exit(1);\n`,
				);
				const { said, status } = runHook(
					repo,
					{
						tool_name: "Write",
						tool_input: { file_path: join(repo, "src", "notes.md") },
					},
					explode,
				);
				assert.equal(status, 0, "non-artifact: exit 0");
				assert.equal(said.trim(), "", "non-artifact: validator must not run");
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 2: artifact Write, validation passes — silent ----------------------
	it(
		"artifact validated clean: silent",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "vow-pass-"));
			try {
				mkdirSync(dirname(artifactPath(repo)), { recursive: true });
				writeFileSync(artifactPath(repo), "---\nstatus: ready\n---\n");
				const ok = mkValidator(repo, `process.exit(0);\n`);
				const { said, status } = runHook(
					repo,
					{
						tool_name: "Write",
						tool_input: { file_path: artifactPath(repo) },
					},
					ok,
				);
				assert.equal(status, 0, "pass: exit 0");
				assert.equal(said.trim(), "", "pass: no warnings");
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 2b: artifact Edit (not Write) is validated too ---------------------
	it(
		"artifact Edit is validated (matcher covers Edit, not just Write)",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "vow-edit-"));
			try {
				mkdirSync(dirname(artifactPath(repo)), { recursive: true });
				writeFileSync(artifactPath(repo), "no frontmatter\n");
				const bad = mkValidator(
					repo,
					`process.stderr.write("lint: bad\\n"); process.exit(1);\n`,
				);
				// An Edit tool call carries tool_input.file_path just like Write; the hook must
				// validate it (the finalization status flip is an Edit, not a Write).
				const { said, status } = runHook(
					repo,
					{
						tool_name: "Edit",
						tool_input: {
							file_path: artifactPath(repo),
							old_string: "x",
							new_string: "y",
						},
					},
					bad,
				);
				assert.equal(status, 0, "edit: exit 0");
				assert.match(
					said,
					/\[odin-hook\] Artifact validation warnings/,
					"edit: hook validated the artifact",
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 3: artifact Write, validation fails — tells Claude, exit 0 ---------
	it(
		"artifact validation warnings reach Claude, non-blocking",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "vow-warn-"));
			try {
				mkdirSync(dirname(artifactPath(repo)), { recursive: true });
				writeFileSync(artifactPath(repo), "no frontmatter\n");
				const bad = mkValidator(
					repo,
					`process.stderr.write("lint: missing frontmatter\\n"); process.exit(1);\n`,
				);
				const { said, status } = runHook(
					repo,
					{
						tool_name: "Write",
						tool_input: { file_path: artifactPath(repo) },
					},
					bad,
				);
				assert.equal(status, 0, "warn: still exit 0 (advisory)");
				assert.match(
					said,
					/\[odin-hook\] Artifact validation warnings/,
					"warn: hook banner",
				);
				assert.match(
					said,
					/lint: missing frontmatter/,
					"warn: validator stderr passed through",
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 4: artifact path but not .md — silent ------------------------------
	it(
		"non-.md artifact: silent",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "vow-ext-"));
			try {
				const explode = mkValidator(
					repo,
					`process.stderr.write("must not run\\n"); process.exit(1);\n`,
				);
				const { said, status } = runHook(
					repo,
					{
						tool_name: "Write",
						tool_input: {
							file_path: join(repo, ".odin", "artifacts", "data.json"),
						},
					},
					explode,
				);
				assert.equal(status, 0, "non-md: exit 0");
				assert.equal(said.trim(), "", "non-md: validator must not run");
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 5: stdin without tool_input.file_path — silent ---------------------
	it(
		"missing tool_input.file_path: silent exit",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "vow-nopath-"));
			try {
				const { said, status } = runHook(repo, {
					tool_name: "Write",
					tool_input: {},
				});
				assert.equal(status, 0, "no path: exit 0");
				assert.equal(said.trim(), "", "no path: silent");
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 7: artifact path OUTSIDE the project — rejected (no substring bypass) ---
	it(
		"path outside project .odin/artifacts: rejected (containment check)",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "vow-outside-"));
			const foreign = mkdtempSync(join(tmpdir(), "vow-foreign-"));
			try {
				const explode = mkValidator(
					repo,
					`process.stderr.write("must not run\\n"); process.exit(1);\n`,
				);
				// A path that CONTAINS ".odin/artifacts/" but lives outside the project root.
				const outside = join(
					foreign,
					".odin",
					"artifacts",
					"reviews",
					"evil.md",
				);
				mkdirSync(dirname(outside), { recursive: true });
				writeFileSync(outside, "---\nstatus: ready\n---\n");
				const env = {
					...process.env,
					ODIN_VALIDATOR: explode,
					CLAUDE_PROJECT_DIR: repo,
				};
				const { stdout, status } = spawnSync("node", [HOOK], {
					cwd: repo,
					input: JSON.stringify({
						tool_name: "Write",
						tool_input: { file_path: outside },
					}),
					encoding: "utf-8",
					stdio: "pipe",
					env,
				});
				assert.equal(status, 0, "outside project: exit 0");
				const said = toldClaude("PostToolUse", stdout);
				assert.equal(
					said.trim(),
					"",
					"outside project: validator must not run",
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
				rmSync(foreign, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 6: empty stdin — silent exit ----------------------------------------
	it(
		"empty stdin: silent exit",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "vow-empty-"));
			try {
				const { stdout, stderr, status } = runHook(repo, "");
				assert.equal(status, 0, "empty stdin: exit 0");
				assert.equal(stdout.trim(), "", "empty stdin: no stdout");
				assert.equal(stderr.trim(), "", "empty stdin: no stderr");
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 8: store-managed review.json — warns (never blocks), validator not run ---
	it(
		"store-managed review.json: warns with the store-CLI pointer, validator not invoked",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "vow-storejson-"));
			try {
				const explode = mkValidator(
					repo,
					`process.stderr.write("must not run\\n"); process.exit(1);\n`,
				);
				const { said, status } = runHook(
					repo,
					{
						tool_name: "Edit",
						tool_input: {
							file_path: join(
								repo,
								".odin",
								"artifacts",
								"architecture-reviews",
								"2026-07-19_x.json",
							),
						},
					},
					explode,
				);
				assert.equal(status, 0, "store json: exit 0 (never blocks)");
				assert.match(
					said,
					/store-managed/,
					"store json: warns it is store-managed",
				);
				assert.match(
					said,
					/store\.mjs \(add\/render\/finalize\)/,
					"store json: points at the store CLI",
				);
				assert.doesNotMatch(
					said,
					/must not run/,
					"store json: the .md validator is never spawned",
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 9: JSON in a sibling artifacts dir — stays silent (guard scoped to AR) ---
	it(
		"sibling-dir JSON: silent (store guard does not over-match)",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "vow-plansjson-"));
			try {
				const explode = mkValidator(
					repo,
					`process.stderr.write("must not run\\n"); process.exit(1);\n`,
				);
				const { said, status } = runHook(
					repo,
					{
						tool_name: "Write",
						tool_input: {
							file_path: join(repo, ".odin", "artifacts", "plans", "x.json"),
						},
					},
					explode,
				);
				assert.equal(status, 0, "plans json: exit 0");
				assert.equal(
					said,
					"",
					"plans json: says nothing (guard scoped to architecture-reviews/)",
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test: the validator runs on this hook's own node, not PATH's -------------
	it(
		"runs the validator with its own node when PATH has none",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "vow-nopath-"));
			try {
				mkdirSync(dirname(artifactPath(repo)), { recursive: true });
				writeFileSync(artifactPath(repo), "---\nstatus: ready\n---\n");
				const ran = mkValidator(
					repo,
					`process.stderr.write("validator ran\\n"); process.exit(1);\n`,
				);
				const env = Object.fromEntries(
					Object.entries(process.env).filter(
						([key]) => key.toUpperCase() !== "PATH",
					),
				);
				const { stdout, status } = spawnSync(process.execPath, [HOOK], {
					cwd: repo,
					input: JSON.stringify({
						tool_name: "Write",
						tool_input: { file_path: artifactPath(repo) },
					}),
					encoding: "utf-8",
					stdio: "pipe",
					env: {
						...env,
						PATH: "",
						CLAUDE_PROJECT_DIR: repo,
						ODIN_VALIDATOR: ran,
					},
				});
				assert.equal(status, 0, "no PATH: exit 0");
				const said = toldClaude("PostToolUse", stdout);
				assert.match(said, /validator ran/, "no PATH: validator still runs");
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);
});

describe("validate-on-write from a subfolder of the repository", () => {
	const FIELDS =
		"date: x\nauthor: x\ncommit: x\nbranch: x\nrepository: x\ntopic: x\nstatus: ready\nlast_updated: x\nlast_updated_by: x\n";
	const PARENT = ".odin/artifacts/reviews/parent.md";

	/** What the real validator says of an artifact with the parent `parent`, for a session
	    that stands in `src/` and whose project folder is `project` ("" for the top). */
	const saidFor = (parent, project) => {
		const repo = mkdtempSync(join(tmpdir(), "vow-sub-"));
		try {
			mkdirSync(join(repo, ".git"));
			mkdirSync(join(repo, "src"));
			mkdirSync(dirname(artifactPath(repo)), { recursive: true });
			writeFileSync(join(repo, PARENT), `---\n${FIELDS}---\n# P\n`);
			writeFileSync(
				artifactPath(repo),
				`---\n${FIELDS}parent: ${parent}\n---\n# T\n\nClean prose.\n`,
			);
			const { stdout, status } = spawnSync(process.execPath, [HOOK], {
				cwd: join(repo, "src"),
				input: JSON.stringify({
					tool_name: "Edit",
					tool_input: { file_path: artifactPath(repo) },
				}),
				encoding: "utf-8",
				env: { ...process.env, CLAUDE_PROJECT_DIR: join(repo, project) },
			});
			assert.equal(status, 0);
			return toldClaude("PostToolUse", stdout);
		} finally {
			rmSync(repo, { recursive: true, force: true });
		}
	};

	it.each([
		["the session moved into it", ""],
		["the session started in it", "src"],
	])(
		"%s: a parent from the repository's root is found, a missing one is named",
		(_name, project) => {
			assert.equal(saidFor(PARENT, project), "");
			assert.match(
				saidFor(".odin/artifacts/reviews/gone.md", project),
				/parent artifact not found: \.odin\/artifacts\/reviews\/gone\.md/,
			);
		},
		TEST_TIMEOUT,
	);
});
