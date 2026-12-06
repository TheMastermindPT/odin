// hooks-speak.test.mjs — every advisory hook says its message where Claude reads it.
//
// Claude never reads the stderr of a hook that exits 0. Each hook here prints one JSON
// object on stdout whose `hookSpecificOutput.additionalContext` carries the message, with
// `hookEventName` set to the event it is registered on (PostToolUse, PreToolUse,
// SessionStart). An empty stdout is silence.
//
// validate-agent-model (SubagentStart) and subagent-output-check (SubagentStop) are not
// here: on those events additionalContext reaches only the subagent (and on SubagentStop
// keeps it running), so they stay as they are until they move to a PostToolUse hook on
// the Agent tool.
//
//   npx vitest run tests/hooks-speak.test.mjs

import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { realPath } from "../skills/_shared/real-path.mjs";
import { shortAliasOf } from "./helpers/short-alias.mjs";
import { scaled } from "./helpers/timeout.mjs";
import { toldClaude } from "./helpers/told-claude.mjs";

// Spawns node child processes; give each case room under a parallel run.
const TEST_TIMEOUT = scaled(120_000);

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const temps = [];
const tempRepo = () => {
	const dir = mkdtempSync(join(tmpdir(), "hooks-speak-"));
	temps.push(dir);
	return dir;
};
afterEach(() => {
	for (const dir of temps.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const put = (file, text) => {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text);
	return file;
};

const runHook = (script, repo, stdin = {}, env = {}) =>
	spawnSync(process.execPath, [join(ROOT, script)], {
		cwd: repo,
		input: JSON.stringify(stdin),
		encoding: "utf-8",
		env: { ...process.env, CLAUDE_PROJECT_DIR: repo, ...env },
	});

/** What a hook told Claude for `event`: the `additionalContext` of the one JSON object
    on stdout, or "" for an empty stdout. Anything else on stdout fails the test. */
const spoken = (event, { stdout, status }) => {
	expect(status).toBe(0);
	return toldClaude(event, stdout);
};

const editOf = (file) => ({
	tool_name: "Write",
	tool_input: { file_path: file },
});

describe("validate-on-write", () => {
	const validate = (validatorBody, { missingValidator = false } = {}) => {
		const repo = tempRepo();
		const artifact = put(
			join(repo, ".odin", "artifacts", "reviews", "t.md"),
			"---\nstatus: ready\n---\n",
		);
		const validator = missingValidator
			? join(repo, "no-such-validator.mjs")
			: put(join(repo, "stub-validator.mjs"), validatorBody);
		return spoken(
			"PostToolUse",
			runHook("hooks/validate-on-write.mjs", repo, editOf(artifact), {
				ODIN_VALIDATOR: validator,
			}),
		);
	};

	it(
		"reports validation findings as additionalContext",
		() => {
			const said = validate(
				'process.stderr.write("bad frontmatter\\n"); process.exit(1);\n',
			);
			expect(said).toContain("Artifact validation warnings");
			expect(said).toContain("bad frontmatter");
			expect(said).not.toContain("validator broken");
			expect(validate("process.exit(0);\n")).toBe("");
		},
		TEST_TIMEOUT,
	);

	it(
		"reports a validator that exits with another code, or is missing, as broken",
		() => {
			const usage = validate(
				'process.stderr.write("usage: ...\\n"); process.exit(2);\n',
			);
			expect(usage).toContain("validator broken");
			expect(usage).toContain("exit 2");
			expect(usage).toContain("usage: ...");
			expect(usage).not.toContain("validation warnings");
			const missing = validate("", { missingValidator: true });
			expect(missing).toContain("validator broken");
			expect(missing).toContain("no-such-validator.mjs");
			expect(missing).not.toContain("validation warnings");
		},
		TEST_TIMEOUT,
	);

	it(
		"reports a validator that crashes with exit 1 as broken",
		() => {
			// Node exits 1 on an uncaught exception, the same code as real findings.
			const crashed = validate('throw new Error("boom");\n');
			expect(crashed).toContain("validator broken");
			expect(crashed).toContain("crashed");
			expect(crashed).toContain("Error: boom");
			expect(crashed).not.toContain("validation warnings");
			// A finding whose own text mentions an error is still a finding.
			const finding = validate(
				'process.stderr.write("ERROR t.md: Error: at line 3\\n"); process.exit(1);\n',
			);
			expect(finding).toContain("Artifact validation warnings");
			expect(finding).not.toContain("validator broken");
		},
		TEST_TIMEOUT,
	);

	it(
		"reports a validator that times out as broken",
		() => {
			// The hook gives the validator 10 seconds; this one never finishes.
			const hung = validate("setInterval(() => {}, 1000);\n");
			expect(hung).toContain("validator broken");
			expect(hung).toContain("ETIMEDOUT");
			expect(hung).not.toContain("validation warnings");
		},
		TEST_TIMEOUT,
	);

	it(
		"reports a store-managed edit as additionalContext",
		() => {
			const repo = tempRepo();
			const record = put(
				join(repo, ".odin", "artifacts", "architecture-reviews", "r.json"),
				"{}",
			);
			const said = spoken(
				"PostToolUse",
				runHook("hooks/validate-on-write.mjs", repo, editOf(record)),
			);
			expect(said).toContain("store-managed");
			expect(said).toContain("store.mjs");
		},
		TEST_TIMEOUT,
	);
});

describe("fence-duplication-check", () => {
	const fenced = "# Plan\n\n```javascript\nconst a = 1;\n```\n";
	const project = () => {
		const repo = tempRepo();
		const plan = put(join(repo, ".odin", "artifacts", "plans", "p.md"), fenced);
		return { repo, plan };
	};

	/** What the hook says when a stub detector reports one clone between the fence and
	    `repoFile`, with the project folder spelled `projectDir`. */
	const cloneOf = (repo, plan, repoFile, projectDir = repo) => {
		const cpd = put(
			join(repo, "stub-cpd.js"),
			`const { mkdirSync, writeFileSync, readdirSync } = require("node:fs");
const { join } = require("node:path");
const args = process.argv.slice(2);
const fenceDir = args[0];
const out = args[args.indexOf("-o") + 1];
mkdirSync(out, { recursive: true });
const fence = join(fenceDir, readdirSync(fenceDir)[0]);
writeFileSync(join(out, "jscpd-report.json"), JSON.stringify({ duplicates: [{
  lines: 12, tokens: 80,
  firstFile: { name: fence, start: 1, end: 12 },
  secondFile: { name: ${JSON.stringify(repoFile)}, start: 3, end: 14 },
}] }));
`,
		);
		return spoken(
			"PostToolUse",
			runHook("hooks/fence-duplication-check.mjs", repo, editOf(plan), {
				ODIN_CPD_BIN: cpd,
				CLAUDE_PROJECT_DIR: projectDir,
			}),
		);
	};
	const RELATIVE_CLONE =
		"duplicates lib/existing.mjs:3-14  (80 tokens, 12 lines)";

	it(
		"reports duplicated fences as one additionalContext",
		() => {
			const { repo, plan } = project();
			const said = cloneOf(repo, plan, join(repo, "lib", "existing.mjs"));
			const lines = said.split("\n");
			expect(lines[0]).toContain(
				"Duplication: 1 code fence region(s) in p.md re-emit code that already exists",
			);
			// The fence marker is on line 3; its body's first line is line 4.
			expect(lines[1]).toContain("p.md:4 [target unknown");
			expect(lines[2]).toContain(RELATIVE_CLONE);
			expect(lines.at(-1)).toContain("Import or extract the existing code");
		},
		TEST_TIMEOUT,
	);

	it.skipIf(process.platform !== "win32")(
		"names a repo file reached by an 8.3 short alias relative to the project",
		(ctx) => {
			const { repo, plan } = project();
			const long = realPath(repo);
			const short = shortAliasOf(long);
			if (short.toLowerCase() === long.toLowerCase())
				ctx.skip("this volume makes no 8.3 short names");
			const viaShort = join(short, "lib", "existing.mjs");
			const viaLong = join(long, "lib", "existing.mjs");
			expect(cloneOf(repo, plan, viaShort, long)).toContain(RELATIVE_CLONE);
			expect(cloneOf(repo, plan, viaLong, short)).toContain(RELATIVE_CLONE);
		},
		TEST_TIMEOUT,
	);

	it(
		"names a repo file reached through a symlinked folder relative to the project",
		(ctx) => {
			const { repo, plan } = project();
			const link = join(tempRepo(), "linked-project");
			try {
				// A junction on Windows needs no admin rights; elsewhere the type is ignored.
				symlinkSync(realPath(repo), link, "junction");
			} catch (err) {
				ctx.skip(`symlinks are unavailable here: ${err.code ?? err.message}`);
			}
			const viaLink = join(link, "lib", "existing.mjs");
			const viaReal = join(realPath(repo), "lib", "existing.mjs");
			expect(cloneOf(repo, plan, viaLink, repo)).toContain(RELATIVE_CLONE);
			expect(cloneOf(repo, plan, viaReal, link)).toContain(RELATIVE_CLONE);
		},
		TEST_TIMEOUT,
	);

	it(
		"keeps a file under a symlinked folder inside the project relative",
		(ctx) => {
			// lib/ is a link to a folder outside the project: its canonical form lies
			// elsewhere, but the path as the scan reached it is inside the project.
			const { repo, plan } = project();
			const elsewhere = join(tempRepo(), "shared-lib");
			put(join(elsewhere, "existing.mjs"), "export const a = 1;\n");
			try {
				symlinkSync(elsewhere, join(repo, "lib"), "junction");
			} catch (err) {
				ctx.skip(`symlinks are unavailable here: ${err.code ?? err.message}`);
			}
			const asScanned = join(realPath(repo), "lib", "existing.mjs");
			expect(cloneOf(repo, plan, asScanned)).toContain(RELATIVE_CLONE);
		},
		TEST_TIMEOUT,
	);

	it(
		"reports a skipped check as additionalContext, and stays silent without fences",
		() => {
			const { repo, plan } = project();
			const said = spoken(
				"PostToolUse",
				runHook("hooks/fence-duplication-check.mjs", repo, editOf(plan), {
					ODIN_CPD_BIN: join(repo, "no-such-cpd"),
				}),
			);
			expect(said).toContain("Duplication check SKIPPED for p.md");
			expect(said).toContain("no-such-cpd");
			expect(said).toContain("1 code fence(s) went unchecked");

			put(plan, "# Plan\n\nProse only, no fences.\n");
			expect(
				spoken(
					"PostToolUse",
					runHook("hooks/fence-duplication-check.mjs", repo, editOf(plan)),
				),
			).toBe("");
		},
		TEST_TIMEOUT,
	);
});

describe("cache-sync-check", () => {
	it(
		"reports cache drift as additionalContext",
		() => {
			const repo = tempRepo();
			const cache = join(repo, "cache");
			put(
				join(repo, ".claude-plugin", "plugin.json"),
				JSON.stringify({ name: "odin", version: "9.9.9" }),
			);
			const skill = put(join(repo, "skills", "demo", "SKILL.md"), "same\n");
			const cached = put(join(cache, "skills", "demo", "SKILL.md"), "same\n");
			const run = () =>
				spoken(
					"PostToolUse",
					runHook("scripts/dev/cache-sync-check.mjs", repo, editOf(skill), {
						ODIN_CACHE_ROOT: cache,
					}),
				);
			expect(run()).toBe("");
			writeFileSync(cached, "OLD\n");
			expect(run()).toContain("OUT OF SYNC for skills/demo/SKILL.md");
		},
		TEST_TIMEOUT,
	);
});

describe("session-state-restore", () => {
	const writeState = (repo, text) =>
		put(join(repo, ".odin", ".claude", "session-state.json"), text);

	it(
		"reports a corrupt state file as additionalContext",
		() => {
			const repo = tempRepo();
			writeState(repo, "{not json");
			const said = spoken(
				"SessionStart",
				runHook("hooks/session-state-restore.mjs", repo),
			);
			expect(said).toContain("session state file is corrupt");
			expect(said).not.toContain("Session restored");
		},
		TEST_TIMEOUT,
	);

	it(
		"stays silent with no state file",
		() => {
			const { stdout, status } = runHook(
				"hooks/session-state-restore.mjs",
				tempRepo(),
			);
			expect(status).toBe(0);
			expect(stdout).toBe("");
		},
		TEST_TIMEOUT,
	);
});

/** A throwaway agents directory holding one agent definition. */
const agentsWith = (name, frontmatter) => {
	const repo = tempRepo();
	put(join(repo, "agents", `${name}.md`), `---\n${frontmatter}\n---\nBody.\n`);
	return { repo, env: { ODIN_AGENTS_DIR: join(repo, "agents") } };
};

describe("enforce-readonly-agent", () => {
	it(
		"reports an allowed but destructive shell command as additionalContext",
		() => {
			const { repo, env } = agentsWith("shell-agent", "tools: Read, Bash");
			const run = (command) =>
				spoken(
					"PreToolUse",
					runHook(
						"hooks/enforce-readonly-agent.mjs",
						repo,
						{
							hook_event_name: "PreToolUse",
							agent_type: "odin:shell-agent",
							tool_name: "Bash",
							tool_input: { command },
						},
						env,
					),
				);
			const said = run("rm -rf build");
			expect(said).toContain("potentially destructive Bash");
			expect(said).toContain("rm -rf build");
			expect(run("ls")).toBe("");
		},
		TEST_TIMEOUT,
	);
});
