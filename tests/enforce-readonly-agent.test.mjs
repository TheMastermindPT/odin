// enforce-readonly-agent.test.mjs — golden-fixture test for enforce-readonly-agent.mjs.
// Builds a throwaway plugin root with agent .md files in various permission states and
// asserts the hook's deny/allow decisions in stdout JSON and the warnings it tells Claude
// (additionalContext in the same stdout JSON).
//
//   npx vitest run tests/enforce-readonly-agent.test.mjs
//

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { bashAllowlistViolation } from "../hooks/_shared.mjs";
import { scaled } from "./helpers/timeout.mjs";

// Spawns node/git child processes; give each case room under a parallel run.
const TEST_TIMEOUT = scaled(120_000);

const HOOK = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"hooks",
	"enforce-readonly-agent.mjs",
);

const runHook = (repo, stdin) => {
	const { stdout } = spawnSync("node", [HOOK], {
		cwd: repo,
		input: JSON.stringify(stdin),
		encoding: "utf-8",
		stdio: "pipe",
		env: { ...process.env, ODIN_AGENTS_DIR: join(repo, "agents") },
	});
	// One JSON object at most: a deny decision, or (on an allowed call) a warning told to
	// Claude as additionalContext. Claude never reads an exit-0 hook's stderr.
	const output = stdout.trim() ? JSON.parse(stdout.trim()) : null;
	const decision = output?.hookSpecificOutput?.permissionDecision
		? output
		: null;
	const said = output?.hookSpecificOutput?.additionalContext ?? "";
	return { decision, said };
};

const mkAgent = (repo, name, tools) => {
	mkdirSync(join(repo, "agents"), { recursive: true });
	writeFileSync(
		join(repo, "agents", `${name}.md`),
		`---\ntools: ${tools}\n---\n`,
	);
};

describe("enforce-readonly-agent", () => {
	// --- Test 1: main session (no agent_type) — allow everything -----------------
	it(
		"main session: allows everything",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "era-main-"));
			try {
				const { decision, said } = runHook(repo, { tool_name: "Write" });
				assert.equal(decision, null, "main session: no deny decision");
				assert.equal(said.trim(), "", "main session: says nothing");
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 2: Write allowed — agent has Write in tools ------------------------
	it(
		"Write allowed: agent has Write tool",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "era-write-ok-"));
			try {
				mkAgent(repo, "test-agent", "Read, Write");
				const { decision } = runHook(repo, {
					agent_type: "test-agent",
					tool_name: "Write",
				});
				assert.equal(decision, null, "write-allowed: no deny");
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 3: Write blocked — agent is read-only -----------------------------
	it(
		"Write blocked: agent is read-only",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "era-write-deny-"));
			try {
				mkAgent(repo, "test-agent", "Read");
				const { decision } = runHook(repo, {
					agent_type: "test-agent",
					tool_name: "Write",
				});
				assert.ok(decision, "write-blocked: must return a decision");
				assert.equal(decision.hookSpecificOutput.permissionDecision, "deny");
				assert.match(
					decision.hookSpecificOutput.permissionDecisionReason,
					/"Write" blocked: agent "test-agent" is read-only/,
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 4: Edit blocked — agent is read-only ------------------------------
	it(
		"Edit blocked: agent is read-only",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "era-edit-deny-"));
			try {
				mkAgent(repo, "test-agent", "Read, Glob");
				const { decision } = runHook(repo, {
					agent_type: "test-agent",
					tool_name: "Edit",
				});
				assert.ok(decision, "edit-blocked: must return a decision");
				assert.equal(decision.hookSpecificOutput.permissionDecision, "deny");
				assert.match(
					decision.hookSpecificOutput.permissionDecisionReason,
					/"Edit" blocked: agent "test-agent" is read-only/,
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 5: Bash blocked — agent doesn't allow Bash ------------------------
	it(
		"Bash blocked: agent has no Bash tool",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "era-bash-deny-"));
			try {
				mkAgent(repo, "test-agent", "Read");
				const { decision } = runHook(repo, {
					agent_type: "test-agent",
					tool_name: "Bash",
					tool_input: { command: "ls" },
				});
				assert.ok(decision, "bash-blocked: must return a decision");
				assert.equal(decision.hookSpecificOutput.permissionDecision, "deny");
				assert.match(
					decision.hookSpecificOutput.permissionDecisionReason,
					/Bash blocked: agent "test-agent" does not allow Bash/,
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 6: Bash allowed, destructive command — warns, no deny --------------
	it(
		"Bash allowed, destructive: warns, no deny",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "era-bash-warn-"));
			try {
				mkAgent(repo, "test-agent", "Read, Bash");
				const { decision, said } = runHook(repo, {
					agent_type: "test-agent",
					tool_name: "Bash",
					tool_input: { command: "rm -rf /tmp/scratch" },
				});
				assert.equal(
					decision,
					null,
					"destructive command: no deny — agent has Bash",
				);
				assert.match(
					said,
					/WARNING: agent "test-agent" running potentially destructive Bash/,
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 7: Bash allowed, safe command — silent ----------------------------
	it(
		"Bash allowed, safe command: silent",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "era-bash-ok-"));
			try {
				mkAgent(repo, "test-agent", "Read, Bash");
				const { decision, said } = runHook(repo, {
					agent_type: "test-agent",
					tool_name: "Bash",
					tool_input: { command: "ls -la" },
				});
				assert.equal(decision, null, "safe bash: no deny");
				assert.equal(said.trim(), "", `safe bash: no warning, got: ${said}`);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 8: non-odin agent — allow everything ------------------------------
	it(
		"non-odin agent: allows everything",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "era-ext-"));
			try {
				const { decision, said } = runHook(repo, {
					agent_type: "external-agent",
					tool_name: "Write",
				});
				assert.equal(decision, null, "external agent: no deny");
				assert.equal(said.trim(), "", "external agent: silent");
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 9: empty stdin — silent exit --------------------------------------
	it(
		"empty stdin: silent exit",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "era-empty-"));
			try {
				const { stdout, stderr } = spawnSync("node", [HOOK], {
					cwd: repo,
					input: "",
					encoding: "utf-8",
					stdio: "pipe",
				});
				assert.equal(stdout.trim(), "", "empty stdin: no stdout");
				assert.equal(stderr.trim(), "", "empty stdin: no stderr");
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 10: tools field empty — treated as no tools -----------------------
	it(
		"no tools field: Write denied",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "era-notools-"));
			try {
				mkdirSync(join(repo, "agents"), { recursive: true });
				writeFileSync(join(repo, "agents", "test-agent.md"), `---\n---\n`); // no tools field
				const { decision } = runHook(repo, {
					agent_type: "test-agent",
					tool_name: "Write",
				});
				assert.ok(decision, "no tools: must deny Write");
				assert.equal(decision.hookSpecificOutput.permissionDecision, "deny");
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 12: allowlisted agent, allowed command — silent --------------------
	it(
		"allowlisted agent, allowed command: silent",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "era-al-ok-"));
			try {
				mkAgent(repo, "claim-verifier", "Read, Grep, Glob, Bash");
				const { decision, said } = runHook(repo, {
					agent_type: "claim-verifier",
					tool_name: "Bash",
					tool_input: {
						command: "git show 3a2b1c8 -- src/services/OrderService.ts",
					},
				});
				assert.equal(decision, null, "allowed git show: no deny");
				assert.equal(said.trim(), "", `allowed git show: silent, got: ${said}`);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 13: allowlisted agent, out-of-contract command — denied -------------
	it(
		"allowlisted agent, out-of-contract command: denied",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "era-al-deny-"));
			try {
				mkAgent(repo, "claim-verifier", "Read, Grep, Glob, Bash");
				const { decision } = runHook(repo, {
					agent_type: "claim-verifier",
					tool_name: "Bash",
					tool_input: { command: "git log --oneline --all" },
				});
				assert.ok(decision, "out-of-contract command: must deny");
				assert.equal(decision.hookSpecificOutput.permissionDecision, "deny");
				assert.match(
					decision.hookSpecificOutput.permissionDecisionReason,
					/contract allows/,
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 14: allowlisted agent, chained smuggle — denied ---------------------
	it(
		"allowlisted agent, chained smuggle: denied (per-segment check)",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "era-al-chain-"));
			try {
				mkAgent(repo, "claim-verifier", "Read, Grep, Glob, Bash");
				const { decision } = runHook(repo, {
					agent_type: "claim-verifier",
					tool_name: "Bash",
					tool_input: { command: "git show abc123 && rm -rf /tmp/x" },
				});
				assert.ok(decision, "chained smuggle: must deny");
				assert.equal(decision.hookSpecificOutput.permissionDecision, "deny");
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 15: precedent-locator — read-only git allowed, fetch denied ---------
	it(
		"precedent-locator: read-only git allowed, fetch denied",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "era-pl-"));
			try {
				mkAgent(repo, "precedent-locator", "Read, Grep, Glob, Bash");
				const ok = runHook(repo, {
					agent_type: "precedent-locator",
					tool_name: "Bash",
					tool_input: {
						command: 'git log --oneline --all --grep="rate limit"',
					},
				});
				assert.equal(ok.decision, null, "git log: no deny");
				const denied = runHook(repo, {
					agent_type: "precedent-locator",
					tool_name: "Bash",
					tool_input: { command: "git fetch origin" },
				});
				assert.ok(denied.decision, "git fetch: must deny");
				assert.equal(
					denied.decision.hookSpecificOutput.permissionDecision,
					"deny",
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 16: non-allowlisted agent, newly-covered destructive git — warns only
	it(
		"git reset now covered by destructive scan: warns",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "era-gitgap-"));
			try {
				mkAgent(repo, "test-agent", "Read, Bash");
				const { decision, said } = runHook(repo, {
					agent_type: "test-agent",
					tool_name: "Bash",
					tool_input: { command: "git reset --hard HEAD~1" },
				});
				assert.equal(
					decision,
					null,
					"non-allowlisted destructive git: no deny",
				);
				assert.match(
					said,
					/WARNING: agent "test-agent" running potentially destructive Bash/,
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 20: every file-writing tool is governed, not only Edit and Write -------
	it(
		"MultiEdit and NotebookEdit: denied for a read-only agent, allowed when listed",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "era-multi-"));
			try {
				mkAgent(repo, "ro-agent", "Read, Grep, Glob, Bash");
				mkAgent(repo, "rw-agent", "Read, MultiEdit, NotebookEdit");
				for (const tool of ["MultiEdit", "NotebookEdit"]) {
					const denied = runHook(repo, {
						agent_type: "ro-agent",
						tool_name: tool,
						tool_input: { file_path: "src/a.ts" },
					}).decision;
					assert.ok(denied, `${tool}: must deny a read-only agent`);
					assert.equal(denied.hookSpecificOutput.permissionDecision, "deny");
					assert.match(
						denied.hookSpecificOutput.permissionDecisionReason,
						new RegExp(`"${tool}" blocked: agent "ro-agent" is read-only`),
					);
					const allowed = runHook(repo, {
						agent_type: "rw-agent",
						tool_name: tool,
					}).decision;
					assert.equal(allowed, null, `${tool}: listed, no deny`);
				}
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 21: PowerShell is a shell like Bash -----------------------------------
	it(
		"PowerShell: denied unless listed; when listed the allowlist and destructive scan apply",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "era-pwsh-"));
			try {
				mkAgent(repo, "bash-only", "Read, Bash");
				mkAgent(repo, "pwsh-agent", "Read, PowerShell");
				mkAgent(repo, "claim-verifier", "Read, Grep, Glob, PowerShell");
				const verdict = (agent, command) =>
					runHook(repo, {
						agent_type: agent,
						tool_name: "PowerShell",
						tool_input: { command },
					});

				const unlisted = verdict("bash-only", "Get-ChildItem").decision;
				assert.ok(unlisted, "PowerShell not listed: must deny");
				assert.equal(unlisted.hookSpecificOutput.permissionDecision, "deny");
				assert.match(
					unlisted.hookSpecificOutput.permissionDecisionReason,
					/PowerShell blocked: agent "bash-only" does not allow PowerShell/,
				);

				const outOfContract = verdict(
					"claim-verifier",
					"Remove-Item -Recurse x",
				).decision;
				assert.ok(outOfContract, "allowlisted agent: out-of-contract denied");
				assert.match(
					outOfContract.hookSpecificOutput.permissionDecisionReason,
					/PowerShell command blocked: agent "claim-verifier"'s contract allows/,
				);
				assert.equal(
					verdict("claim-verifier", "git show abc123 > out.txt").decision
						?.hookSpecificOutput.permissionDecision,
					"deny",
					"allowlisted agent: redirection denied",
				);
				assert.equal(
					verdict("claim-verifier", "git show abc123 -- src/a.ts").decision,
					null,
					"allowlisted agent: in-contract command allowed",
				);

				const destructive = verdict("pwsh-agent", "git push origin main");
				assert.equal(
					destructive.decision,
					null,
					"listed, no allowlist: no deny",
				);
				assert.match(
					destructive.said,
					/WARNING: agent "pwsh-agent" running potentially destructive PowerShell/,
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 11: traversal agent_type — no fs probe, defers (no deny) -----------
	it(
		"traversal agent_type: no fs probe, defers to normal flow",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "era-traversal-"));
			try {
				mkAgent(repo, "test-agent", "Read"); // read-only agent exists in agents/
				// A permissive sibling one level up that a traversal from agents/ would hit.
				writeFileSync(
					join(repo, "sibling.md"),
					`---\ntools: Read, Write, Bash\n---\n`,
				);
				const { decision, said } = runHook(repo, {
					agent_type: "../sibling",
					tool_name: "Write",
				});
				// Unsafe agent_type is not a recognized odin agent → defer to normal permission
				// flow (no deny), and crucially the sibling's permissive tools are never read.
				assert.equal(decision, null, "traversal agent_type: no deny decision");
				assert.equal(said.trim(), "", "traversal agent_type: silent");
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 17: review agents read git history and diffs, never write -------------
	it(
		"review agents: read-only git and rg allowed; writes, redirections and other commands denied",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "era-reviewer-"));
			try {
				for (const name of [
					"artifact-code-reviewer",
					"artifact-coverage-reviewer",
					"slice-verifier",
				]) {
					mkAgent(repo, name, "Read, Grep, Glob, Bash");
					for (const command of [
						"git diff d490024..65a10bb -- apps/harness/src",
						"git show d490024:apps/harness/src/storage/permit-lock.ts",
						"git log --oneline -5 -- src/lock.ts",
						"git merge-base main HEAD",
						"git ls-files src",
						"git blame -L 10,20 src/lock.ts",
						"git rev-parse HEAD",
						"rg -n withPermits apps",
					]) {
						const { decision } = runHook(repo, {
							agent_type: name,
							tool_name: "Bash",
							tool_input: { command },
						});
						assert.equal(decision, null, `${name}: read allowed: ${command}`);
					}
					for (const command of [
						"git diff > out.patch",
						"git diff --output=out.patch",
						"git show --ext-diff HEAD",
						"git log -p --textconv",
						"git -c core.pager=sh show HEAD",
						"git checkout main",
						"git diff && git commit -m x",
						"node scripts/anything.mjs",
						"rg --pre sh pattern .",
						"rg --pre=sh pattern .",
						"rg --search-zip pattern .",
						"rg -z pattern .",
						"git diff & touch pwned",
						"git diff &touch pwned",
						"git diff --no-index f <(touch pwned)",
						"git show HEAD\nrm -rf x",
						"git show $(rm -rf x)",
						"git show `rm -rf x`",
					]) {
						const { decision } = runHook(repo, {
							agent_type: name,
							tool_name: "Bash",
							tool_input: { command },
						});
						assert.ok(decision, `${name}: must deny: ${command}`);
						assert.equal(
							decision.hookSpecificOutput.permissionDecision,
							"deny",
						);
					}
				}
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Reading files: what reviewers were refused most, and the writes next door ------
	it.each([
		'P="docs/a b.md"; wc -c "$P"; wc -l "$P"; rg -n "^## " "$P"',
		"P=docs/packet.md && cat $P | head -40",
		"cd C:/repo && P=docs/reviews; ls $P; tail -n 5 ${P}/one.md",
		"cd \"C:/my repo\" && sed -n '10,40p;90p' src/a.ts 2>/dev/null",
		"sed -n 100,175p src/a.ts || git show HEAD:src/a.ts | cut -c1-200",
		"git status --short 2>&1 | head -5",
		"cat -n a.sql | head -45; echo ---; ls -la tests",
		"rg -o name src | sort -rn | uniq -c",
		'rg -n "codes|= .*$" src | head',
	])("a reviewer may read: %s", (command) => {
		expect(bashAllowlistViolation("odin:slice-verifier", command)).toBeNull();
	});

	it.each([
		"cat a.txt > b.txt",
		"cat a.txt 2>errors.txt",
		"cat a.txt >/dev/nullx",
		"cat a.txt 2>&1 > b.txt",
		"sed -i s/a/b/ a.txt",
		"sed -n '1,5w out.txt' a.txt",
		"sed -n '1e touch x' a.txt",
		"sed -n 1p -i a.txt",
		"sed -n '1p\nw out.txt' a.txt",
		"sed -n '1p\n1e touch x' a.txt",
		"sort a.txt -o b.txt",
		"sort -uo b.txt a.txt",
		"sort --compress-program=sh a.txt",
		"uniq a.txt b.txt",
		"P=re; rg --p$P=sh x .",
		'P="x --pre=sh"; rg $P .',
		"PATH=./evil; git status",
		"P=a; Q=$(id); cat $Q",
		"P=a rm b",
		"cat a.txt; rm a.txt",
		"git branch new-name",
		"catalog-tool a.txt",
	])("a reviewer may not run: %s", (command) => {
		expect(bashAllowlistViolation("slice-verifier", command)).toMatch(
			/read-only git/,
		);
	});

	// --- Test 18: an allowed prefix never smuggles a write through a redirection ----
	it(
		"allowlisted agents: redirection, --output and --ext-diff denied",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "era-redirect-"));
			try {
				mkAgent(repo, "precedent-locator", "Read, Grep, Glob, Bash");
				mkAgent(repo, "claim-verifier", "Read, Grep, Glob, Bash");
				for (const [agent, command] of [
					["precedent-locator", "git diff HEAD~1 > notes.txt"],
					["precedent-locator", "git log --output=log.txt"],
					["claim-verifier", "git show abc123 --ext-diff"],
				]) {
					const { decision } = runHook(repo, {
						agent_type: agent,
						tool_name: "Bash",
						tool_input: { command },
					});
					assert.ok(decision, `${agent}: must deny: ${command}`);
					assert.equal(decision.hookSpecificOutput.permissionDecision, "deny");
				}
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 19: round-2 bypasses — the shell's reading, not the raw text, decides ----
	it(
		"round-2 bypasses denied; quoted searches and the structural helper still allowed",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "era-r2-"));
			try {
				for (const name of [
					"artifact-code-reviewer",
					"slice-verifier",
					"precedent-locator",
					"claim-verifier",
				])
					mkAgent(repo, name, "Read, Grep, Glob, Bash");
				const verdict = (agent, command) =>
					runHook(repo, {
						agent_type: agent,
						tool_name: "Bash",
						tool_input: { command },
					}).decision;
				for (const command of [
					"git diff HEAD -- ->victim.txt",
					"git log HEAD x=>out.txt",
					"rg PWNED a.sh -->w.txt",
					"rg --'pre'=sh x .",
					"rg -'z' x .",
					'rg --"search-zip" x',
					"git diff --'output'=out HEAD",
					"rg --pr\\e=sh x .",
					"rg --p${x}re=sh x .",
					"rg -iz x .",
					'git log --format="$(id)"',
				]) {
					const decision = verdict("slice-verifier", command);
					assert.ok(decision, `must deny: ${command}`);
					assert.equal(decision.hookSpecificOutput.permissionDecision, "deny");
				}
				for (const command of [
					"node -e \"require('child_process').execSync('calc')\" structural.mjs",
					"node evil.mjs structural.mjs",
					"node --import=./evil.mjs structural.mjs",
				]) {
					const decision = verdict("claim-verifier", command);
					assert.ok(decision, `claim-verifier must deny: ${command}`);
				}
				for (const [agent, command] of [
					["slice-verifier", 'rg -n "=>" src'],
					["slice-verifier", "rg -n 'a|b' src"],
					["slice-verifier", "git log --format='%h %s' -3"],
					[
						"claim-verifier",
						"node /plugin/skills/_shared/structural.mjs --tool ast-grep --pattern '$A => $B'",
					],
				]) {
					assert.equal(
						verdict(agent, command),
						null,
						`${agent}: still allowed: ${command}`,
					);
				}
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);
});
