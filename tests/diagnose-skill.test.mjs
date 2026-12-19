// tests/diagnose-skill.test.mjs — /odin:diagnose (W2b S3): wording pins for its gates
// (reproduce first, competing hypotheses, no blind patch, the fast-lane gate on "fix now",
// the exits, red-before/green-after), a real validate-artifact run on a diagnosis, and
// the places that list or validate skills. Prompt regressions inspect files, not agent
// compliance.

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { readAllCycleLogs, stageName } from "../skills/_shared/cycles.mjs";
import { scaled } from "./helpers/timeout.mjs";

const repo = fileURLToPath(new URL("../", import.meta.url));
/** A file's text with whitespace runs collapsed, or "" when it does not exist yet. */
const read = (path) => {
	const file = join(repo, path);
	return existsSync(file)
		? readFileSync(file, "utf8").replace(/\s+/g, " ")
		: "";
};
const skill = read("skills/diagnose/SKILL.md");

describe("diagnose gates", () => {
	it("reproduces first and stops on no repro, never guessing", () => {
		expect(skill).toContain(
			"Reproduce first: observe the actual failure before editing any source file.",
		);
		expect(skill).toContain(
			"the exact command, input, observed error or metric, and exit code",
		);
		expect(skill).toContain(
			"If it cannot be reproduced, say so and stop, or ask for the missing input",
		);
		expect(skill).toContain("Never guess-fix.");
	});

	it("never patches blind", () => {
		expect(skill).toContain(
			"Never patch blind: no source edit before a repro and a proven root cause.",
		);
	});

	it("names competing hypotheses, each with its falsifier", () => {
		expect(skill).toContain("Name 2–3 competing hypotheses.");
		expect(skill).toContain(
			"the falsifier: the observation that would prove it wrong",
		);
		expect(skill).toMatch(
			/odin:codebase-analyzer.*odin:integration-scanner.*odin:precedent-locator/,
		);
	});

	it("proves one root cause with probes that are never committed", () => {
		expect(skill).toContain("Probes are read-only or scratch-only");
		expect(skill).toContain("never commit them");
		expect(skill).toContain(
			"one root cause is proven — `file:line` plus observed evidence that explains the repro",
		);
	});

	it("offers fix now only when the lane classifier says fast", () => {
		expect(skill).toContain(
			'node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/lane.mjs" --paths <fix files> <regression test file> --slices 1',
		);
		expect(skill).toContain(
			"**Fix now** — offered only when the lane result is `lane: fast`.",
		);
		expect(skill).toContain("A `normal` or broken result removes this option");
		expect(skill).toContain("ask_user_question");
	});

	it("routes bigger fixes to implement and escalates architectural causes", () => {
		expect(skill).toContain("**Route to implement**");
		expect(skill).toContain("then `/odin:implement` builds it");
		expect(skill).toContain("**Escalate**");
		expect(skill).toContain(
			"`/odin:discover` when the expected behavior itself is unclear",
		);
		expect(skill).toContain("**Stop** with the diagnosis only.");
	});

	it("verifies red before and green after, and the original repro", () => {
		expect(skill).toContain("show it red, failing for the proven root cause");
		expect(skill).toContain(
			"Verify after the fix: the original repro now passes, and the regression test was red before the fix and green after.",
		);
	});

	it("keeps clear of research, implement, deep-review and validate", () => {
		const description = /^description: (.*)$/m.exec(
			readFileSync(join(repo, "skills/diagnose/SKILL.md"), "utf8"),
		)?.[1];
		expect(description).toMatch(
			/NOT for .*research.*implement.*deep-review.*validate/,
		);
		expect(read("skills/research/SKILL.md")).toContain(
			"debugging a failure whose cause is unknown — broken, failing, flaky or slower than before (diagnose)",
		);
	});
});

describe("diagnosis artifact", () => {
	const root = mkdtempSync(join(tmpdir(), "diagnose-artifact-"));
	const dir = join(root, ".odin", "artifacts", "diagnoses");
	mkdirSync(dir, { recursive: true });
	afterAll(() => rmSync(root, { recursive: true, force: true }));
	const validator = join(repo, "skills/_shared/validate-artifact.mjs");

	const FM =
		"date: 2026-11-26T10:00:00+00:00\nauthor: a\ncommit: c\nbranch: b\nrepository: r\nstatus: ready\n";
	const FULL = `${FM}topic: "login test fails"\nlast_updated: 2026-11-26T10:00:00+00:00\nlast_updated_by: a\n`;
	const BODY =
		"\n# Diagnosis: login test fails\n\n## Repro\n\n```text\n$ pnpm vitest run tests/login.test.mjs\nexit 1\n```\n\n## Root Cause\n\n`src/login.ts:12` — the token is read before it is set.\n";
	const validate = (name, frontmatter, body = BODY) => {
		const file = join(dir, `${name}.md`);
		writeFileSync(file, `---\n${frontmatter}---\n${body}`);
		return spawnSync(
			"node",
			[validator, file, "--root", root, "--finalizing"],
			{ encoding: "utf8" },
		);
	};

	it("accepts a complete diagnosis", () => {
		const run = validate("ok", FULL);
		expect(run.stderr).toBe("");
		expect(run.status).toBe(0);
	});

	it("requires topic and last_updated fields", () => {
		const run = validate("bare", FM);
		expect(run.status).toBe(1);
		expect(run.stderr).toContain("missing frontmatter field: topic");
		expect(run.stderr).toContain("missing frontmatter field: last_updated_by");
	});

	it("keeps evidence excerpts short: a fence over 10 lines fails at finalization", () => {
		const log = Array.from({ length: 11 }, (_, i) => `line ${i}`).join("\n");
		const run = validate("long", FULL, `\n# D\n\n\`\`\`text\n${log}\n\`\`\`\n`);
		expect(run.status).toBe(1);
		expect(run.stderr).toContain("code fence over 10 lines");
	});

	it("ships a template the skill points to", () => {
		expect(skill).toContain("`templates/diagnosis.md`");
		expect(skill).toContain("`.odin/artifacts/diagnoses/<slug>.md`");
		expect(skill).toContain(
			"`.odin/artifacts/features/<slug>/diagnosis.md` only when the diagnosis belongs to an existing feature",
		);
		expect(skill).toContain(
			"Fenced excerpts stay at 10 lines or fewer: signal lines only.",
		);
		expect(skill).toContain(
			'validate-artifact.mjs" <path> --root <repo> --finalizing --stamp',
		);
		expect(skill).toContain(
			"Leave `status: in-progress` only on an unresolved stop.",
		);
	});

	it("reads a feature's diagnosis.md as a diagnosis", () => {
		const featureDir = join(root, ".odin", "artifacts", "features", "f1");
		mkdirSync(featureDir, { recursive: true });
		const file = join(featureDir, "diagnosis.md");
		writeFileSync(file, `---\n${FM}---\n${BODY}`);
		const run = spawnSync(
			"node",
			[validator, file, "--root", root, "--finalizing"],
			{ encoding: "utf8" },
		);
		expect(run.status).toBe(1);
		expect(run.stderr).toContain("missing frontmatter field: topic");
	});

	it("has a template with all nine required frontmatter fields", () => {
		const template = readFileSync(
			join(repo, "skills/diagnose/templates/diagnosis.md"),
			"utf8",
		);
		const frontmatter = template.split(/^---$/m)[1];
		for (const field of [
			"date",
			"author",
			"commit",
			"branch",
			"repository",
			"status",
			"topic",
			"last_updated",
			"last_updated_by",
		])
			expect(frontmatter, field).toMatch(new RegExp(`^${field}: `, "m"));
		expect(
			existsSync(join(repo, "skills/diagnose/templates/diagnosis.md")),
		).toBe(true);
	});
});

describe("diagnose is listed and validated", () => {
	it("appears in the workflow table of docs/reference.md", () => {
		const rows = readFileSync(join(repo, "docs/reference.md"), "utf8")
			.split(/\r?\n/)
			.filter(
				(line) => line.startsWith("|") && line.includes("`/odin:diagnose`"),
			);
		expect(rows).toHaveLength(1);
	});

	it("design accepts a diagnosis as input", () => {
		expect(read("skills/design/SKILL.md")).toContain(
			"Accept a brief, user request, research, diagnosis, or solutions artifact directly",
		);
	});

	it("passes validate-skills on the plugin tree", () => {
		const run = spawnSync(
			"node",
			[join(repo, "skills/_shared/validate-skills.mjs"), "--root", repo],
			{ encoding: "utf8" },
		);
		expect(run.stderr).toBe("");
		expect(run.status).toBe(0);
	});
});

// The Tech Lead's situations and repo seams (W2b S3 review): one short rule each.
describe("diagnose situations", () => {
	it.each([
		[
			"flaky: a passing run is no 'cannot reproduce'",
			'A single passing run never counts as "can\'t reproduce".',
		],
		[
			"flaky: amplify and record the rate",
			"Amplify: a repeat loop of N runs, parallel runs, pinned RNG seed, time and locale, narrowed timing windows. Record the rate (`fails 7/20`).",
		],
		[
			"flaky: 0/N stops as unreproduced",
			"Bounded amplification at 0/N: stop as unreproduced, list every attempt, and ask for logs, environment access, or permission for temporary instrumentation. No hypotheses, no fix.",
		],
		[
			"flaky: verify with the amplified loop",
			"Verify a fix with the same amplified loop at 0/N, never a single run.",
		],
		[
			"perf: a harness is the repro",
			"The repro is a repeatable benchmark or timing harness: command, input, warm or cold state, N samples with median and p95, or a profiler or query plan, against a baseline commit or target.",
		],
		[
			"perf: no debug logs",
			"No scattered debug logs: they distort the timing.",
		],
		[
			"perf: before and after numbers, no wall-clock test",
			"Verify a fix with the same harness and report the before→after numbers. Add a deterministic count or structural regression test (queries, calls, allocations) where a seam exists; never a wall-clock timeout test.",
		],
		[
			"environment: proven from outside evidence",
			"Prove it with outside or environment evidence: versions, an isolated repro, or `odin doctor`.",
		],
		[
			"environment: no fix now, no global change",
			"(a) is not offered for machine or environment fixes. Never change the global environment unasked; give exact remediation steps under (d).",
		],
		[
			"environment: a repo-side pin is normal",
			"A repo-side pin, manifest, CI, container or env-file change reads `normal` in the lane: route it to (b).",
		],
		[
			"test-only: prove the test is the bug",
			'Show spec or contract evidence that production behavior is correct and the test or fixture is the bug. Label the checkpoint "test/fixture-only fix (no production change)" for the developer to confirm.',
		],
		[
			"test-only: verify without a fabricated regression test",
			"Verify: watch the bad test fail (or the flake reproduce) before the edit, apply the minimal fix, go green, run the suite. No fabricated production regression test, and no red re-proof expected when production code is unchanged.",
		],
		[
			"skip: marked static analysis only",
			"Mark the session `static analysis only — repro skipped by developer`.",
		],
		[
			"skip: every explanation unproven",
			"Label every explanation `unproven hypothesis`, with the command that would prove or falsify it.",
		],
		[
			"skip: fix now disabled",
			"(a) is disabled. Offer only: run the repro next, (b) or (c) with the hypotheses flagged unproven, or (d).",
		],
		[
			"dirty: record the start state",
			"Record `git status --porcelain` before the first command.",
		],
		[
			"dirty: no checkout, reset, stash or bisect",
			"Never run checkout, reset, stash or bisect on a dirty tree. Compare against HEAD in a temporary worktree or scratch copy, and remove it afterwards.",
		],
		[
			"dirty: tagged probes, only your own removed",
			"Tag every debug probe `[DEBUG-<id>]` and remove only your own probes; never `git checkout -- .`.",
		],
		[
			"dirty: no unrelated edits in the fix",
			"(a) never sweeps unrelated dirty edits into the fix. A planned fix file with unrelated dirty hunks is flagged at the checkpoint: isolate the fix, or route to (b).",
		],
		[
			"several causes: each proven and listed",
			"Prove each separately (`file:line` plus evidence) and list them separately at the checkpoint.",
		],
		[
			"several causes: lane over the union",
			"Run the lane check on the union of the planned paths of the causes chosen for (a). Past fast, or more than one slice, disables (a) for that bundle: fix one fast cause and route the rest, or route all to (b).",
		],
		[
			"several causes: the original repro",
			"Verify by rerunning the ORIGINAL un-minimised repro, so a masking second cause cannot slip past.",
		],
	])("%s", (_, sentence) => {
		expect(skill).toContain(sentence);
	});
});

describe("diagnose repo seams", () => {
	it.each([
		[
			"re-checks the lane after the edit",
			'node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/lane.mjs" --working --slices 1',
		],
		[
			"a grown fix stops and routes",
			"More than 150 lines, an unplanned file, or a not-fast kind: stop and route to (b). A normal-lane change never finishes through (a).",
		],
		[
			"redacts secrets",
			"Redact secrets (tokens, auth headers, passwords) as `<REDACTED>` in output and in the artifact; build repro commands from environment variables, never literal secrets.",
		],
		[
			"no shallow mock test without a seam",
			"report `no test seam` — never a shallow mock test — and route to (c), or to (b) with a prep seam refactor.",
		],
		[
			"verifies probe cleanup",
			'`rg -n "\\[DEBUG-" <touched paths>` finds nothing',
		],
		[
			"never auto-commits",
			"Commit only on the developer's explicit confirmation (`/odin:commit`); never auto-commit.",
		],
		[
			"handoff only on a routed exit",
			"Write the handoff only after (b) or (c) with a finalized artifact; never after (d) or an unresolved stop.",
		],
	])("%s", (_, sentence) => {
		expect(skill).toContain(sentence);
	});
});

describe("diagnose and the hooks", () => {
	const TIMEOUT = scaled(60_000);
	const tmp = mkdtempSync(join(tmpdir(), "diagnose-hooks-"));
	afterAll(() => rmSync(tmp, { recursive: true, force: true }));
	const env = { ...process.env, GIT_CEILING_DIRECTORIES: tmp };
	const run = (cmd, args, cwd, input) =>
		spawnSync(cmd, args, { cwd, input, env, encoding: "utf8" });
	const newRepo = (name) => {
		const dir = join(tmp, name);
		mkdirSync(dir);
		run("git", ["init", "-q", "-b", "feat/x"], dir);
		run(
			"git",
			[
				"-c",
				"user.name=t",
				"-c",
				"user.email=t@t",
				"commit",
				"-q",
				"--allow-empty",
				"-m",
				"init",
			],
			dir,
		);
		return dir;
	};
	const typed = (cwd) =>
		JSON.stringify({
			hook_event_name: "UserPromptExpansion",
			command_name: "odin:diagnose",
			session_id: "s1",
			cwd,
		});

	it(
		"the cycle hook records a typed /odin:diagnose as stage diagnose",
		() => {
			const dir = newRepo("cycle");
			const hook = run(
				"node",
				[join(repo, "hooks/record-cycle-event.mjs")],
				dir,
				typed(dir),
			);
			expect(hook.status).toBe(0);
			// The hook appends to this worktree's shard (W3c P2).
			const [record] = readAllCycleLogs(join(dir, ".git")).records;
			expect(record).toMatchObject({
				event: "stage",
				stage: "diagnose",
				via: "command",
			});
			expect(stageName("odin:diagnose")).toBe("diagnose");
		},
		TIMEOUT,
	);

	it(
		"starting diagnose keeps a pending feature handoff (not a chain stage)",
		() => {
			const dir = newRepo("handoff");
			const write = run(
				"node",
				[
					join(repo, "skills/_shared/handoff.mjs"),
					"write",
					"--next",
					"/odin:implement x",
				],
				dir,
			);
			expect(write.status, write.stderr).toBe(0);
			const pending = join(dir, ".git", "odin", "handoff.json");
			const before = readFileSync(pending, "utf8");
			const hook = run(
				"node",
				[join(repo, "hooks/chain-handoff-retire.mjs")],
				dir,
				typed(dir),
			);
			expect(hook).toMatchObject({ status: 0, stdout: "", stderr: "" });
			expect(readFileSync(pending, "utf8")).toBe(before);
		},
		TIMEOUT,
	);
});
