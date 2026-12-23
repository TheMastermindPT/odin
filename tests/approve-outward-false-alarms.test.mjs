// tests/approve-outward-false-alarms.test.mjs: false approval prompts of the
// outward-action hook (hooks/approve-outward-actions.mjs) taken out, each with the
// asks next to it that must stay. Seam: the hook process, event JSON on stdin,
// decision JSON on stdout ("asks": one PreToolUse ask object; "silent": empty).
// The cases are shapes seen in real sessions, with neutral paths.

import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { makeFixtures } from "./helpers/git-fixtures.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HOOK = join(ROOT, "hooks", "approve-outward-actions.mjs");
const TEST_TIMEOUT = scaled(120_000);

const FX = makeFixtures();
afterAll(() => FX.cleanup());

const ASK = "[odin-hook] ";
const BROKEN = "[odin-hook] broken input:";
const GIT_WRITE = "[odin-hook] write into .git:";
const OUTWARD = "[odin-hook] outward action:";

// The OS temp folder variables, as the hook's own environment holds them.
const TEMP_NAMES = ["TEMP", "TMP", "TMPDIR"];

/** The hook's environment with the temp folder variables set to `dir`, or
    removed when `dir` is undefined. */
function tempEnv(dir) {
	const env = { ...process.env };
	for (const key of Object.keys(env))
		if (TEMP_NAMES.includes(key.toUpperCase())) delete env[key];
	if (dir !== undefined) for (const name of TEMP_NAMES) env[name] = dir;
	return env;
}

/** The hook's decision on a Bash `command` run in the approved fixture. */
function decide(command, env = tempEnv(FX.root)) {
	const res = spawnSync(process.execPath, [HOOK], {
		input: JSON.stringify({
			tool_name: "Bash",
			tool_input: { command },
			cwd: FX.ok,
		}),
		encoding: "utf-8",
		timeout: scaled(10_000),
		env,
	});
	if (res.status !== 0) return { problem: `exit ${res.status}` };
	if (res.stdout === "") return { silent: true };
	const out = JSON.parse(res.stdout).hookSpecificOutput;
	return out?.permissionDecision === "ask"
		? { reason: out.permissionDecisionReason }
		: { problem: res.stdout };
}

// Soft assertions: one run reports every failing case, not only the first.
function expectSilent(cases, env) {
	const failures = cases
		.map((c) => [c, decide(c, env)])
		.filter(([, d]) => !d.silent)
		.map(([c, d]) => `${JSON.stringify(c)}: ${d.reason ?? d.problem}`);
	expect.soft(failures).toEqual([]);
}

function expectAsks(cases, prefix, env) {
	const failures = cases
		.map((c) => [c, decide(c, env)])
		.filter(([, d]) => !d.reason?.startsWith(prefix))
		.map(
			([c, d]) => `${JSON.stringify(c)}: ${d.reason ?? d.problem ?? "silent"}`,
		);
	expect.soft(failures).toEqual([]);
}

/** A command with a part the hook cannot read that names nothing it guards: silent as it
    is (until 0.3.0 it asked), and it asks broken once its text names a git folder. */
function expectUnread(cases, env) {
	expectSilent(cases, env);
	expectAsks(
		cases.map((c) => `${c} # .git`),
		BROKEN,
		env,
	);
}

describe("approve-outward-actions false alarms", () => {
	it(
		"reads a literal variable past a for loop, a chained value and a quoted heredoc body",
		() => {
			expectSilent([
				"L=/tmp/x/green.log; for b in chromium msedge; do grep x $L; done; E=out/s3; cp report.md $E/proofs.md",
				"E=out/s3; R=$E/reviews; git diff A B > $R/candidate-1.patch",
				"F=docs; A=$F/a; B=$A/b; echo hi > $B/c.md",
				"S=/tmp/sp; python - <<'EOF'\nS='x'\nprint(S)\nEOF\ncp a $S/b",
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"keeps asking for a variable assigned in an if or loop body, or held for a nested shell",
		() => {
			expectAsks(
				[
					"if false; then\nE=x\nfi\necho hi > ${E}.git/hooks/pre-commit",
					"for f in a; do\nE=x\ndone\necho hi > ${E}.git/hooks/pre-commit",
					"E=x; bash -c 'echo hi > ${E}.git/hooks/pre-commit'",
					'E=x; bash -c "echo hi > \\${E}.git/hooks/pre-commit"',
					"false || E=x; echo hi > ${E}.git/hooks/pre-commit",
					"E=a; X${E}=safe; echo hi > ${Xa}.git/hooks/pre-commit",
					"E=x; for E in a b; do :; done; echo hi > ${E}.git/hooks/x",
				],
				ASK,
			);
			expectAsks(
				[
					"E=.git; R=$E/hooks; echo hi > $R/pre-commit",
					"E=.git; R=$E; S=$R/hooks; echo hi > $S/pre-commit",
				],
				GIT_WRITE,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"judges a variable set in an && chain both ways after the chain",
		() => {
			expectSilent([
				"cd sub && E=out && pytest > $E/red.log; tail $E/red.log > $E/tail.log",
				"cd sub && E=out && pytest | tee $E/a.log; tail $E/b.log | tee $E/c.log",
			]);
			expectAsks(
				[
					"cd sub && E=x && true; echo hi > ${E}.git/hooks/pre-commit",
					"cd sub && E=.git && true; echo hi > $E/hooks/pre-commit",
				],
				GIT_WRITE,
			);
			// A use other than a write target is still unread after the chain.
			expectUnread(["cd sub && S=/tmp/sp; $S/a.sh > $S/out.log"]);
		},
		TEST_TIMEOUT,
	);

	it(
		"judges a for loop over literal words once per word, inside its body only",
		() => {
			expectSilent([
				"for f in a.md b.md; do sed -i 's/x/y/' $f; done",
				"F=docs; for f in $F/a.md $F/b.md; do sed -i 's/x/y/' $f; done",
				"for f in a b; do for g in c d; do echo hi > $f/$g; done; done",
			]);
			expectAsks(
				[
					"for f in a .git; do echo hi > $f/hooks/x; done",
					"for f in x y; do echo hi > ${f}.git/hooks/x; done",
				],
				GIT_WRITE,
			);
			expectAsks(
				[
					"for f in a b; do :; done; echo hi > ${f}.git/hooks/x",
					"for f in a b; do :; done | cat; echo hi > ${f}.git/hooks/x",
					"for f in a b; do echo hi; done > ${f}.git/hooks/x",
					"for x in a; do x+=/../.git; echo hi > $x/hooks/pre-commit; done",
					"for x in a; do x[0]=.git; echo hi > $x/hooks/pre-commit; done",
					"for x in a; do printf -v x .git; echo hi > $x/hooks/pre-commit; done",
					"E=odin; E+=/../.git; echo hi > $E/hooks/pre-commit",
				],
				ASK,
			);
			expectUnread([
				"echo $f; for f in a; do echo hi > $f/x; done",
				"for f in a $X; do echo hi > $f/x; done",
				"for f in a *.md; do echo hi > $f/x; done",
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"reads $TEMP, $TMP and $TMPDIR from the hook's environment",
		() => {
			expectSilent([
				'echo hi > "$TEMP/p32.txt"; wc -l "$TEMP/p32.txt"',
				"cat > $TMP/fix.py <<'EOF'\nprint(1)\nEOF",
				'echo hi > "${TMPDIR}/p.json"',
			]);
			expectAsks(
				[
					"true && TEMP=x; echo hi > ${TEMP}.git/hooks/pre-commit",
					"export TEMP=x; echo hi > ${TEMP}.git/hooks/pre-commit",
					"read TEMP; echo hi > ${TEMP}/hooks/pre-commit",
					"bash -c 'TEMP=x; echo hi > ${TEMP}.git/hooks/pre-commit'",
					"echo hi > ${TEMP:-.git}/hooks/pre-commit",
					'printf -v "TE""MP" %s .git; echo hi > $TEMP/hooks/pre-commit',
				],
				ASK,
			);
			expectAsks(
				["echo hi > $TEMP/.git/hooks/pre-commit"],
				GIT_WRITE,
				tempEnv(FX.ok),
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"places a write below a temp folder variable the hook cannot read outside the repository",
		() => {
			// Windows always passes TEMP to a child process; TMPDIR it can drop.
			const unread = tempEnv(undefined);
			expectSilent(
				[
					"cat > \"$CLAUDE_JOB_DIR/tmp/x\" <<'EOF'\nprint(1)\nEOF",
					"echo hi > ${CLAUDE_JOB_DIR}/a.txt",
					"echo hi > $TMPDIR/x.txt",
					'echo hi > "${TMPDIR}/sub/p.json"',
				],
				unread,
			);
			expectUnread(
				[
					"echo hi > $CLAUDE_JOB_DIR/../x.txt",
					"echo hi > $CLAUDE_JOB_DIR/a/../../x.txt",
					"echo hi > ${CLAUDE_JOB_DIR}x/a.txt",
					"echo hi > $CLAUDE_JOB_DIR/a/$X",
					"echo hi > $X/$CLAUDE_JOB_DIR/a.txt",
					"echo hi > ${CLAUDE_JOB_DIR:-.}/a.txt",
					"echo hi > $OTHER_DIR/a.txt",
				],
				unread,
			);
			expectAsks(
				[
					"CLAUDE_JOB_DIR=.git; echo hi > $CLAUDE_JOB_DIR/hooks/pre-commit",
					"read CLAUDE_JOB_DIR; echo hi > $CLAUDE_JOB_DIR/hooks/pre-commit",
					"export CLAUDE_JOB_DIR=.git; echo hi > ${CLAUDE_JOB_DIR}/hooks/pre-commit",
					'printf -v "CLAUDE_JOB""_DIR" %s .git; echo hi > $CLAUDE_JOB_DIR/hooks/pre-commit',
					"bash -c 'CLAUDE_JOB_DIR=.git; echo hi > $CLAUDE_JOB_DIR/hooks/pre-commit'",
				],
				ASK,
				unread,
			);
			expectAsks(
				["echo hi > $CLAUDE_JOB_DIR/.git/hooks/pre-commit"],
				GIT_WRITE,
				unread,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"reads a quoted glob character as itself, so a sed script is no git folder",
		() => {
			expectSilent([
				"sed -i '1s/.*/x/' f.txt",
				"grep x f.txt | sed -E 's/.*\\] - //' | sort",
				'T=$(date); sed -i "13s/.*/at: $T/" f.txt',
				"rm '.gi?/x'",
			]);
			expectAsks(
				[
					"rm .gi?/x",
					'rm ".g"*/hooks/x',
					"sed -i 's/x/y/' .git/config",
					"sed -i '1s/.*/x/' .g*/config",
				],
				GIT_WRITE,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"reads odin's second word as its command only after map or cross",
		() => {
			expectSilent([
				"odin accept $X/s1.md --commit abc",
				"odin packet $COMMON",
			]);
			expectAsks(
				[
					"odin $CMD",
					"odin map $S roadmap",
					"odin cross $X",
					"odin $(echo cross) run",
				],
				`${BROKEN} odin runs a computed subcommand`,
			);
			expectAsks(["odin cross run --rev $R"], `${OUTWARD} odin cross run`);
		},
		TEST_TIMEOUT,
	);

	it(
		"places a write below a git folder query by its literal tail, so odin's own state is not asked",
		() => {
			const spike = 'cd "$(git rev-parse --git-common-dir)/odin/spikes/a"';
			expectSilent([
				'node tool.mjs --evidence "$(git rev-parse --git-path odin/evidence-card.md)"',
				`${spike} && cat > bind.py <<'EOF'\nprint(1)\nEOF`,
				`${spike}; echo hi > out.txt`,
			]);
			expectAsks(
				[
					'cp x "$(git rev-parse --git-path hooks)/pre-commit"',
					'cp x "$(git rev-parse --git-path odin/../hooks/pre-commit)"',
				],
				GIT_WRITE,
			);
			expectAsks(
				[
					`${spike} && echo hi > ../../../hooks/pre-commit`,
					'cd "$(git rev-parse --git-dir)" && echo hi > config',
					`${spike} && ln -s x y`,
					`${spike} && cd ../../.. && echo hi > hooks/pre-commit`,
					`${spike} && builtin cd ../../.. && echo hi > hooks/pre-commit`,
					`${spike}; if true; then cd ../../..; fi; echo hi > hooks/pre-commit`,
					'cd "$(git rev-parse --git-common-dir | sed s/x/y/)/odin" && echo hi > pre-commit',
				],
				BROKEN,
			);
			// A shell or interpreter running inline code may change directory
			// where the hook cannot see it: the place below the folder is dropped.
			const deep = 'cd "$(git rev-parse --git-dir)/odin/x"';
			expectAsks(
				[
					`${deep} && sh -c 'cd ../..; echo hi > config'`,
					`${deep} && bash -c 'cd ../../hooks; cp /tmp/x pre-commit'`,
					`${deep}; sh -c 'cd ../..; echo hi > config'`,
					`${deep}\nbash -c 'cd ../../hooks; cp /tmp/x pre-commit'`,
				],
				ASK,
			);
			// `/config` is no git folder: the text leads nowhere out of odin's state.
			expectUnread([`${deep} && bash -c 'cd /; echo hi > config'`]);
			expectAsks(
				[
					'echo hi > "$(git rev-parse --git-path odin/x | sed s/odin.x/hooks/)/pre-commit"',
					`${spike} && echo hi > y/.git/hooks/pre-commit`,
				],
				GIT_WRITE,
			);
		},
		TEST_TIMEOUT,
	);
});
