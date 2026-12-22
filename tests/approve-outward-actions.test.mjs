// tests/approve-outward-actions.test.mjs — contract tests for the outward-action
// approval hook (hooks/approve-outward-actions.mjs), slice S1-outward-ask
// of .odin/artifacts/designs/2026-10-04_19-05-47_risk-lanes-short-cycles.md.
// Seam: the hook process — event JSON on stdin, decision JSON on stdout.
//   "asks"       — exit 0, stdout is exactly one PreToolUse ask object
//   "no opinion" — exit 0, empty stdout

import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	readFileSync,
	renameSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { limitGitTime } from "../hooks/_git-branch.mjs";
import { FLAGS, VALUE_OPTIONS } from "../hooks/_git-config-modes.mjs";
import { safeDecide } from "../hooks/approve-outward-actions.mjs";
import { git, initRepo, makeFixtures } from "./helpers/git-fixtures.mjs";
import { printedDuring } from "./helpers/printed.ts";
import {
	SCRATCHPAD,
	skillHelperCalls,
	skillShellSnippets,
	snippetsNewlyAsking,
} from "./helpers/skill-commands.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HOOK = join(ROOT, "hooks", "approve-outward-actions.mjs");
// Some behaviors spawn over a hundred hook processes.
const TEST_TIMEOUT = scaled(120_000);

// Every event runs in a fixture repository (S2): by default on the approved
// branch `feat/ok`, so commit gating stays out of the S1 oracles.
const FX = makeFixtures();
afterAll(() => FX.cleanup());

function runHook(stdin, nodeArgs = [], spawnOptions = {}) {
	const res = spawnSync(process.execPath, [...nodeArgs, HOOK], {
		input: stdin,
		encoding: "utf-8",
		timeout: scaled(10_000),
		...spawnOptions,
	});
	return { status: res.status, stdout: res.stdout ?? "" };
}

/** What `runHook(stdin)` returns, from the hook's own decision function in this process:
    the hook's main only reads the event and writes this one object. A long list of
    commands asks here, where a process for each would be nearly all of its time. */
function decideHere(stdin) {
	// A new process starts with no git time spent; an earlier decision here may have.
	limitGitTime(Number.POSITIVE_INFINITY);
	const started = Date.now();
	// Anything the decision prints would sit in front of the hook's JSON.
	const { value: reason, printed } = printedDuring(() =>
		safeDecide(JSON.parse(stdin)),
	);
	// runHook stops a hook at 10 s, which leaves no exit status.
	const status = Date.now() - started > scaled(10_000) ? null : 0;
	if (!reason) return { status, stdout: printed };
	const hookSpecificOutput = {
		hookEventName: "PreToolUse",
		permissionDecision: "ask",
		permissionDecisionReason: `[odin-hook] ${reason}`,
	};
	return {
		status,
		stdout: `${printed}${JSON.stringify({ hookSpecificOutput })}`,
	};
}

const isJson = (text) => {
	try {
		JSON.parse(text);
		return true;
	} catch {
		return false;
	}
};

/** The answer for case `i` of a list: the first case goes through the real hook process,
    and so does an event the hook cannot read (its main reads it); the others are decided
    here. */
const listAnswer = (stdin, i) =>
	i === 0 || !isJson(stdin) ? runHook(stdin) : decideHere(stdin);

const bashEvent = (command, extra = {}) =>
	JSON.stringify({
		tool_name: "Bash",
		tool_input: { command },
		cwd: FX.ok,
		...extra,
	});
const psEvent = (command, extra = {}) =>
	JSON.stringify({
		tool_name: "PowerShell",
		tool_input: { command },
		cwd: FX.ok,
		...extra,
	});
const mcpEvent = (toolName) =>
	JSON.stringify({ tool_name: toolName, tool_input: {} });

/** Returns a failure description, or null when the hook asked with `prefix`. */
const askFailure = (label, stdin, prefix, spawnOptions = {}) =>
	askProblem(label, runHook(stdin, [], spawnOptions), prefix);

function askProblem(label, { status, stdout }, prefix) {
	if (status !== 0) return `${label}: exit ${status}`;
	const out = parseAskObject(stdout);
	if (typeof out === "string") return `${label}: ${out}`;
	const problem = reasonProblem(out.permissionDecisionReason, prefix);
	return problem ? `${label}: ${problem}` : null;
}

const ASK_KEYS = "hookEventName,permissionDecision,permissionDecisionReason";

/** The `hookSpecificOutput` of exactly one PreToolUse ask object, or a problem. */
function parseAskObject(stdout) {
	let parsed;
	try {
		parsed = JSON.parse(stdout);
	} catch {
		return `stdout is not one JSON object: ${JSON.stringify(stdout)}`;
	}
	const out = parsed?.hookSpecificOutput;
	const keys = Object.keys(parsed ?? {});
	if (keys.join(",") !== "hookSpecificOutput" || !out)
		return `unexpected shape ${stdout}`;
	if (Object.keys(out).sort().join(",") !== ASK_KEYS)
		return `unexpected keys ${stdout}`;
	const isAsk =
		out.hookEventName === "PreToolUse" && out.permissionDecision === "ask";
	return isAsk ? out : `not a PreToolUse ask ${stdout}`;
}

/** A reason must start with `prefix`; an outward reason never carries the
    broken prefix. */
function reasonProblem(reason, prefix) {
	if (typeof reason !== "string" || !reason.startsWith(prefix))
		return `reason ${JSON.stringify(reason)} lacks prefix ${prefix}`;
	const outwardAsk = prefix.startsWith("[odin-hook] outward action:");
	if (outwardAsk && reason.includes("[odin-hook] broken input:"))
		return "outward ask carries the broken prefix";
	return null;
}

const silentFailure = (label, stdin, spawnOptions = {}) =>
	silentProblem(label, runHook(stdin, [], spawnOptions));

function silentProblem(label, { status, stdout }) {
	if (status !== 0) return `${label}: exit ${status}`;
	if (stdout !== "") return `${label}: expected no opinion, got ${stdout}`;
	return null;
}

// Soft assertions: one run reports every failing case group, not only the first.
function expectAsks(cases, prefix, toEvent = bashEvent) {
	const failures = cases
		.map((c, i) =>
			askProblem(JSON.stringify(c), listAnswer(toEvent(c), i), prefix),
		)
		.filter(Boolean);
	expect.soft(failures).toEqual([]);
}

function expectSilent(cases, toEvent = bashEvent) {
	const failures = cases
		.map((c, i) => silentProblem(JSON.stringify(c), listAnswer(toEvent(c), i)))
		.filter(Boolean);
	expect.soft(failures).toEqual([]);
}

const rawEvent = (s) => s;

const OUTWARD = "[odin-hook] outward action: ";
const BROKEN = "[odin-hook] broken input:";
const COMMIT_GATE = "[odin-hook] commit off an approved branch:";
const MARKER = "[odin-hook] approval marker:";

// S2 events run in a named fixture: `in_(FX.main)` builds Bash events there.
const in_ = (cwd) => (command) => bashEvent(command, { cwd });
const psIn = (cwd) => (command) => psEvent(command, { cwd });
const quoted = (path) => `"${path}"`;

/** One soft assertion for `command` run in each fixture, labelled by fixture. */
function expectAsksInEach(repos, command, prefix) {
	const failures = repos
		.map((cwd, i) =>
			askProblem(
				`${JSON.stringify(command)} in ${cwd.split("/").pop()}`,
				listAnswer(bashEvent(command, { cwd }), i),
				prefix,
			),
		)
		.filter(Boolean);
	expect.soft(failures).toEqual([]);
}

/** The hook asks broken and its reason contains `text` (S2 revision 1). */
function brokenWithFailure(label, stdin, text, spawnOptions) {
	const { status, stdout } = runHook(stdin, [], spawnOptions);
	if (status !== 0) return `${label}: exit ${status}`;
	const out = parseAskObject(stdout);
	if (typeof out === "string") return `${label}: ${out}`;
	const reason = out.permissionDecisionReason;
	if (!reason.startsWith(BROKEN) || !reason.includes(text))
		return `${label}: reason ${JSON.stringify(reason)} lacks ${BROKEN} … ${text}`;
	return null;
}

/** Milliseconds one hook decision takes. */
function decisionMs(stdin) {
	const started = Date.now();
	runHook(stdin);
	return Date.now() - started;
}

// S2 revision-1 cases (D14 "S2 revision 1"), kept here so test bodies stay short.
const S2_REV1 = (() => {
	const ok = quoted(FX.ok);
	const main = quoted(FX.main);
	const root = quoted(FX.root);
	return {
		gateAtOk: ["git symbolic-ref HEAD refs/heads/main && git commit -m x"],
		gateAtMain: ["git-commit -m x", 'bash -c "git commit -m x"'],
		silentAtMain: ["git merge feat/x", "git revert HEAD", "git rebase main"],
		brokenAtMain: [
			`cd ${ok} & git commit -m x`,
			`cd ${ok} | cat; git commit -m x`,
			`env cd ${ok}; git commit -m x`,
			`nohup cd ${ok}; git commit -m x`,
			`function cd { :; }; cd ${ok} && git commit -m x`,
			`git commit -m "$(cd ${ok}; echo m)"`,
			`(cd ${ok}) && git commit -m x`,
			`pushd ${ok} && popd && git commit -m x`,
		],
		brokenAtOk: [
			`eval 'cd ${main}'; git commit -m x`,
			`builtin cd ${main} && git commit -m x`,
			`CDPATH=${FX.root}/cdp cd sub && git commit -m x`,
			"GIT_WORK_TREE=x git commit -m x",
			"git --work-tree=x commit -m x",
			"export GIT_DIR=x; git commit -m x",
		],
		brokenPsAtOk: [
			"[Environment]::SetEnvironmentVariable('GIT_DIR', 'x'); git commit -m x",
			"$env:GIT_WORK_TREE='x'; git commit -m x",
		],
		gateFollowed: [`cd ${root} && cd main && git commit -m x`],
		silentFollowed: [`cd ${root} && git -C ok commit -m x`],
		silentPsAtPlain: [
			`sl ${ok}; git commit -m x`,
			`chdir ${ok}; git commit -m x`,
			`Push-Location ${ok}; git commit -m x`,
		],
		markerSpellings: [
			"git config branch.main.odin''Approved true",
			"git config branch.main.odin\\Approved true",
			"git config branch.main.odinApp'roved' true",
		],
		markerComputed: ["K=odinApp; git config branch.main.${K}roved true"],
		manyCommits: "git commit -m x; ".repeat(2000),
		nineDirs: FX.nine
			.map((dir) => `cd ${quoted(dir)} && git commit -m x`)
			.join("; "),
	};
})();

// S2 revision-2 cases (D14 "S2 revision 2").
const S2_REV2 = (() => {
	const ok = quoted(FX.ok);
	const main = quoted(FX.main);
	const execPath = git(FX.ok, "--exec-path").replaceAll("\\", "/");
	return {
		refusedCd: [`cd ${ok} extra; git commit -m x`],
		wholeWordSilent: [
			'git commit -m "Set up CI/CD"',
			"git add ci/cd && git commit -m x",
		],
		brokenAtMain: [`echo x | cd ${ok}; git commit -m x`],
		brokenPsAtMain: [`Push-Location ${ok} | Out-Null; git commit -m x`],
		brokenAtOk: [
			"source x.sh && git commit -m x",
			". x.sh && git commit -m x",
			"alias c=cd; git commit -m x",
		],
		brokenPsAtOk: [
			"Pop-Location; git commit -m x",
			`iex 'cd ${main}'; git commit -m x`,
			"Set-Item env:GIT_DIR x; git commit -m x",
			"New-Item env:GIT_WORK_TREE -Value x; git commit -m x",
		],
		silentAtOk: ["git add . && git commit -m x"],
		silentAtMain: [
			`pushd ${ok} && git commit -m x && popd`,
			`cd ${ok} && git commit -m "$(cat <<'EOF'\nmsg\nEOF\n)"`,
		],
		markerThroughAlias: [
			"K=odinApp; git -c alias.cf=config cf branch.main.${K}roved true",
			`K=odinApp; "${execPath}/git-config" branch.main.\${K}roved true`,
		],
		crowded: `git commit -m x ${"git ".repeat(65)}`,
	};
})();

// W4 fix 1 B: every git config call that can write asks; reads stay unasked
// (git-config(1): its subcommands and DEPRECATED MODES).
const CONFIG_WRITE = "[odin-hook] git config write:";
const CONFIG_CALLS = {
	writes: [
		// I1/S1/CR6: a key renamed into place never names it.
		"git config --local scratch.maturity prototype",
		"git config --rename-section scratch odin",
		"git config --local --rename-section scratch odin",
		// The marker reached the same way.
		"git config --rename-section branch.tmp branch.main",
		"git config --rename scratch odin",
		"git config --remove-section odin",
		"git config --add a.b c",
		"git config --replace-all a.b c",
		"git config --unset a.b",
		"git config --unset-all a.b",
		"git config --unset-a a.b",
		"git config -e",
		"git config --edit",
		"git config --file .git/config a.b c",
		"git config -f .git/config a.b c",
		"git config -f.git/config a.b c",
		"git config --file=.git/config a.b c",
		"git config --blob HEAD:x a.b c",
		"git config a.b c",
		"git config user.name x && git status",
		"git config --type=bool a.b true",
		"git config set a.b c",
		"git config set --append a.b c",
		"git config unset a.b",
		"git config rename-section scratch odin",
		"git config remove-section odin",
		"git config edit",
		"git config --frobnicate a.b",
		"git config -x a.b",
		"git -C . config a.b c",
		"git-config a.b c",
		"git -c alias.cf=config cf --rename-section scratch odin",
		'bash -c "git config --rename-section scratch odin"',
		"sh -c 'git config a.b c'",
		"eval 'git config --rename-section branch.tmp branch.main'",
		"echo git config a.b c",
		// W4 CR2 G1: after `--` every word is positional, so `--get` is a value
		// pattern and git sets the key (checked with git 2.53).
		"git config -- core.hooksPath x --get",
		"git config -- a.b -- --list",
		"git config -- a.b c -l",
		"git config --comment -- a.b c",
	],
	reads: [
		"git config --get user.name",
		"git config --get-all a.b",
		"git config --get-regexp '^branch\\.'",
		"git config --get-urlmatch http.proxy https://example.invalid",
		"git config --get-color color.diff.old red",
		"git config --list",
		"git config -l",
		"git config --show-origin --list",
		"git config --show-scope --get user.name",
		"git config --name-only --list",
		"git config --null --list",
		"git config -z -l",
		"git config user.name",
		"git config --global user.email",
		"git config --type=bool core.bare",
		"git config get user.name",
		"git config get --all --show-names --regexp '^a'",
		"git config list",
		"git config list --show-origin",
		"git config --file .gitmodules --get-regexp path",
		"git config -f .gitmodules --list",
		"git config --blob HEAD:.gitmodules --list",
		"git config",
		'bash -c "git config --get user.name"',
		"git config -- a.b",
		"git config --get -- a.b",
	],
	psWrites: [
		"git config --rename-section scratch odin",
		"git config a.b c",
		"git config set a.b c",
	],
	psReads: ["git config --get user.name", "git config list"],
	// A computed argument may assemble any mode or key at run time.
	computed: ["bash -c 'git config $K v'", "sh -c 'git config --get $K'"],
	// xargs supplies git's arguments at run time: asks broken, as before.
	runtime: ["echo scratch odin | xargs git config --rename-section"],
};

// W4 fix 1 C and D: writes into a git folder. `sep` keeps its git folder apart
// (`git init --separate-git-dir`), so only the resolved git dir names it; `wt` is
// a linked worktree of FX.main, whose gitdir is under FX.main/.git/worktrees/.
const GIT_WRITE = "[odin-hook] write into .git:";
const GIT_FOLDERS = {
	sep: `${FX.root}/sep`,
	sepGit: `${FX.root}/sep-gitdir`,
	sepWt: `${FX.root}/sep-wt`,
	wt: `${FX.root}/wt`,
	wtGit: `${FX.main}/.git/worktrees/wt`,
};
git(
	FX.root,
	"init",
	"-q",
	"-b",
	"main",
	"--separate-git-dir",
	GIT_FOLDERS.sepGit,
	GIT_FOLDERS.sep,
);
git(FX.main, "worktree", "add", "-q", "--detach", GIT_FOLDERS.wt);
// Round 2 CV4: a linked worktree of the separate-git-dir clone, whose gitdir and
// common dir both lack a `.git` part.
git(
	GIT_FOLDERS.sep,
	"-c",
	"user.name=f",
	"-c",
	"user.email=f@example.invalid",
	"commit",
	"-q",
	"--allow-empty",
	"-m",
	"init",
);
git(GIT_FOLDERS.sep, "worktree", "add", "-q", "--detach", "../sep-wt");
// Round 2 R5: `jx` reaches its git folder through a `.git` junction (a directory
// symlink off Windows) whose target has no `.git` part.
const JUNCTION = {
	repo: initRepo(`${FX.root}/jx`),
	store: `${FX.root}/jx-store`,
};
renameSync(`${JUNCTION.repo}/.git`, JUNCTION.store);
symlinkSync(JUNCTION.store, `${JUNCTION.repo}/.git`, "junction");

// W4 CR2 G2: a `cd` before `;`, a newline or `||` may fail and leave the
// shell where it was, so a write is judged in both places; `&&` runs the next
// command only after a change that worked. `prefix` null: silent.
const FAILED_CD = [
	{
		cases: [
			"cd nonexistent ; echo x >> .git/config",
			"cd nonexistent\necho x >> .git/config",
		],
		prefix: GIT_WRITE,
		event: in_(FX.ok),
	},
	{
		cases: [
			"cd ../nonexistent ; echo x >> config",
			"cd ../nonexistent\necho x >> config",
			"cd ../nonexistent || true ; echo x >> config",
			"cd ../nonexistent ; cd .. ; echo x >> .git/config",
			// W4 CR4 H1: a failed change skips its `&&` list; what runs after
			// that list runs where the shell was.
			"cd ../nonexistent && true ; echo x >> config",
			"cd ../nonexistent && true\necho x >> config",
			"cd ../nonexistent && true && true ; echo x >> config",
			"cd ../nonexistent && true || echo x >> config",
		],
		prefix: GIT_WRITE,
		event: in_(`${FX.ok}/.git`),
	},
	{
		cases: [
			"Set-Location ../nonexistent; Set-Content config x",
			"Set-Location ../nonexistent\nSet-Content config x",
			"Set-Location ../nonexistent && Write-Output x; Set-Content config x",
		],
		prefix: GIT_WRITE,
		event: psIn(`${FX.ok}/.git`),
	},
	{
		// After `;` only the first change may have worked.
		cases: [
			"Set-Location .git; Set-Location ..; Set-Location -; Set-Content config x",
			"Push-Location .git; Pop-Location; Set-Content config x",
		],
		prefix: GIT_WRITE,
		event: psIn(FX.ok),
	},
	{
		cases: [
			"cd sub && echo x >> out.txt",
			"cd sub ; echo x >> out.txt",
			"cd sub || exit 1 ; echo x >> out.txt",
			"cd sub && true ; echo x >> out.txt",
		],
		prefix: null,
		event: in_(FX.ok),
	},
	{
		cases: [
			"cd .. && echo x >> out.txt",
			// The command right after `&&` runs only where the change worked.
			"cd ../nonexistent && echo x >> config",
		],
		prefix: null,
		event: in_(`${FX.ok}/.git`),
	},
	{
		cases: ["Set-Location sub; Set-Content out.txt x"],
		prefix: null,
		event: psIn(FX.ok),
	},
	// W4 CR4 H2: a commit is gated in every place it may run. From the
	// unapproved `main`, a failed change commits there.
	{
		cases: [
			`cd ${quoted(FX.ok)} ; git commit -m x`,
			`cd ${quoted(FX.ok)}\ngit commit -m x`,
			`cd ${quoted(FX.ok)} && true ; git commit -m x`,
		],
		prefix: COMMIT_GATE,
		event: in_(FX.main),
	},
	{
		cases: [`Set-Location ${quoted(FX.ok)}; git commit -m x`],
		prefix: COMMIT_GATE,
		event: psIn(FX.main),
	},
	{
		cases: [`cd ${quoted(FX.ok)} && git commit -m x`],
		prefix: null,
		event: in_(FX.main),
	},
	// Outside any repository a commit cannot run, so that place is skipped;
	// unless the command makes a repository first.
	{
		cases: [`cd ${quoted(FX.ok)} ; git commit -m x`],
		prefix: null,
		event: in_(FX.plain),
	},
	{
		cases: [`git init -q ; cd ${quoted(FX.ok)} ; git commit -m x`],
		prefix: BROKEN,
		event: in_(FX.plain),
	},
	{
		cases: [`cd ${quoted(FX.ok)} ; git commit -m x`],
		prefix: BROKEN,
		event: in_(FX.missing),
	},
];

// Round 2 R2: a command that is not a known reader writes every argument that
// points into a git folder; cp and install only their destination, unless they
// make links. Readers, and PowerShell content positions, stay silent.
const ARGUMENT_WRITES = {
	asks: [
		"cp -t.git/hooks x",
		"cp -vt .git/hooks x",
		"cp --target=.git/hooks x",
		"cp --target .git/hooks x",
		"mv -t.git/hooks x",
		"install -t.git/hooks x",
		"ln -s -t.git/hooks /abs/evil",
		"sed -i -e's/a/b/' .git/config",
		"sed -i --expression=x .git/config",
		"sed -i -fs.sed .git/config",
		"perl -i -pe's/a/b/' .git/config",
		"sed 's/a/b/' .git/config",
		"patch .git/config < d",
		"rsync x .git/hooks/",
		"curl -o .git/hooks/pre-commit URL",
		"wget -O .git/hooks/x URL",
		"sort -o .git/config f",
		"tar -xf a -C .git",
		"unzip -d .git a.zip",
		"awk -i inplace 1 .git/config",
		"find .git -name x -delete",
		"find .git -fprint0 out",
		"cp -l .git/config cfg",
		"cp -s /abs/.git/config .git/odin/c",
		"cp -al .git/config cfg",
		"cp --link .git/config cfg",
		"ln .git/config cfg",
		"ln -s /abs/x .git/odin/l",
		"fsutil hardlink create cfg .git/config",
		"rm .git/config",
		"rm -rf .git",
		"rm -rf .git/*",
		"rmdir .git/hooks",
		"node helper.mjs .git/config",
		"/usr/bin/CP.EXE x .git/config",
		"Cp.cmd -t.git/hooks x",
		"cp --frobnicate .git/config x",
		"dd if=x of=.git/config",
	],
	broken: [
		// Round 3 T7: find is a reader; the writer it runs gets run-time operands.
		"find .git -name config -exec sed -i 1d {} +",
		"find . -path ./.git/hooks -exec cp x {} \\;",
		"echo .git/config | xargs sed -i -e s/a/b/",
		"ls | xargs rm",
		"find . -name x -exec rm {} +",
		"parallel rm ::: a b",
	],
	psAsks: [
		"cp -Destination .git\\config x",
		"Copy-Item x -Dest .git\\config",
		"Copy-Item -Path x -Destination .git\\hooks\\pre-commit",
		"Set-Content -Lit .git\\config x",
		"Set-Content -Path:.git\\config -Value x",
		"Remove-Item .git\\config",
		"rm .git\\config",
		"[IO.File]::AppendAllText('.git\\config', 'x')",
		"cmd /c mklink /H cfg .git\\config",
		"New-Item -ItemType SymbolicLink -Path l -Target .git\\config",
		"New-Item -ItemType Junction -Path .git\\odin\\l -Target x",
		"New-Item -ItemType HardLink -Path .git\\odin\\l -Value x",
		"New-Item -ItemType $t -Path .git\\odin\\l -Value x",
		"node helper.mjs .git\\config",
	],
	psBroken: ["Set-Content $p x", "Copy-Item x -Destination $d"],
	silent: [
		"cat .git/config",
		"git log > out.txt",
		"rg maturity .git/config",
		"ls .git/hooks",
		"cp .git/config backup.txt",
		"cp -r .git/hooks backup",
		"install -m 644 .git/config backup.txt",
		"> .github/x.yml",
		"> .gitignore",
		"less .git/config",
		"head -n 3 .git/config",
		"tail .git/config",
		"grep -r x .git",
		"egrep x .git/config",
		"find .git -name config",
		"find . -name '*.ts' -exec rg x {} +",
		"diff .git/config x",
		"cmp .git/config x",
		"wc -l .git/config",
		"file .git/config",
		"stat .git",
		"test -f .git/config",
		"[ -d .git ]",
		"echo .git/config",
		"printf '%s\\n' .git/config",
		"node script.mjs src/x.ts",
		"rm -rf dist",
		"rm .git/odin/pr-body.md",
		"ls | xargs wc -l",
		"cd .git && echo x >&2",
	],
	psSilent: [
		"Set-Content out.txt $t",
		'Add-Content log.txt "n $i"',
		"Copy-Item $src out\\",
		"Get-Content .git\\config",
		"Copy-Item .git\\config backup.txt",
		"Copy-Item -Path .git\\config -Destination backup.txt",
		"New-Item -ItemType File .git\\odin\\x",
		"Test-Path .git\\config",
		"gci .git",
		"Select-String x .git\\config",
		"Resolve-Path .git",
		"type .git\\config",
	],
};

// Round 3 T1: the two tiers. A firm position (a redirection, a copy or move
// destination, an in-place editor's file, a link maker, a PowerShell path) asks
// broken when computed or unplaced; any other argument of a non-reader is judged
// by its literal and glob parts only, so an unknown place alone never asks.
const TWO_TIERS = {
	silent: [
		"(cd sub && pnpm build)",
		"DIR=$(cd sub && pwd); pnpm test",
		'cd "$X" && pnpm test',
	],
	psSilent: [
		"Push-Location sub; npm test; Pop-Location; npm run lint",
		"Start-Process -Wait -FilePath npm -ArgumentList test",
		"Start-Process -WindowStyle Hidden -FilePath npm -ArgumentList test",
	],
	// The inner analysis starts where the launcher starts the shell.
	asks: ["env -C .git bash -c 'echo x>>config'"],
	broken: [
		'sed -i 1d "$F"',
		'sed -i -e 1d -- "$F"',
		'perl -pi -e x "$F"',
		'awk -i inplace 1 "$F"',
		'cd "$X" && sed -i 1d config',
		'cd "$X" && perl -i.bak -pe x config',
	],
	// Not in place: the operands are only read.
	sedReads: ['sed 1d "$F"', 'cd "$X" && sed 1d config', "sed -n 1p config"],
};

// Round 3 T2: a glob or brace part that can match `.git` or `git~N`, and a
// substitution naming git's own folder, point into it.
const GLOB_WRITES = {
	asks: [
		"sed -i 1d .gi?/config",
		'sed -i 1d "$(git rev-parse --git-dir)/config"',
		"perl -pi -e x .gi[t]/config",
		"curl -o .gi?/config URL",
		"rm -rf .gi?",
		"rm -rf .g*t",
		"rm {.git,x}/config",
		"rm -rf .*",
		"echo x > .gi?/config",
		"echo x >> GIT~?/config",
		'rm "$(git rev-parse --git-common-dir)/config"',
		'rm "$(git rev-parse --absolute-git-dir)/config"',
		'echo x > "$(git rev-parse --git-path hooks)/pre-commit"',
		'cd "$X" && rm "$(git rev-parse --git-dir)/config"',
	],
	silent: [
		"rm -rf .github",
		"rm .gitignore",
		"rm .github/*.yml",
		"rm -rf dist/*",
		"rm *.ts",
		"rm -rf *",
		"rm {a,b}/x",
		'rm "$(git rev-parse --git-dir)/odin/pr-body.md"',
		'rm -rf "$(git rev-parse --show-toplevel)/dist"',
	],
	psAsks: [
		"Remove-Item .gi?\\config",
		'Remove-Item "$(git rev-parse --git-dir)\\config"',
	],
};

// Round 3 T4: git stays a reader, except where its own options name a path it
// writes.
const GIT_PATH_OPTIONS = {
	asks: [
		"git checkout-index -f --prefix=.git/ config",
		"git checkout-index -a --prefix .git/x/",
		"git --work-tree=.git checkout -- config",
		"git --work-tree .git checkout -- config",
		"git -C . --work-tree=.git restore config",
		"git diff --output=.git/config",
		"git format-patch -o .git/hooks HEAD~1",
		"git format-patch -o.git/hooks HEAD~1",
		"git archive -o .git/x.tar HEAD",
		"git clone https://example.invalid/r.git .git/x",
		"git clone -b main https://example.invalid/r.git .git/x",
		"git clone --separate-git-dir=.git/y https://example.invalid/r.git z",
	],
	// Only `.git`-pointing values count: a computed one stays a read.
	silent: [
		'git --work-tree="$W" checkout -- config',
		'git diff --output="$O"',
		'cd "$X" && git diff --output=out.patch',
		"git checkout-index -a --prefix=build/",
		"git diff --output=out.patch",
		"git format-patch -o patches HEAD~1",
		"git ls-files -o .git",
		"git log -o .git",
		"git clone https://example.invalid/r.git dir",
		"git clone https://example.invalid/.git/r.git dir",
		"git status",
	],
};

// Round 3 T7: more known readers, and pins for forms that already ask.
const READERS_AND_PINS = {
	silent: [
		"find . -path ./.git -prune -o -name '*.ts' -exec wc -l {} +",
		"du -sh .git",
		"realpath .git",
		"readlink -f .git/HEAD",
		"dirname .git/config",
		"basename .git/config",
		"cygpath -w .git",
		"sha256sum .git/config",
		"md5sum .git/config",
		"CAT.EXE .git/config",
		"cp.exe .git/config backup.txt",
	],
	psSilent: [
		"gci -Recurse | Where-Object { $_.FullName -notlike '*\\.git\\*' }",
		"Test-Path (Join-Path $PWD '.git')",
		"Split-Path .git\\config",
		"Convert-Path .git",
		"[IO.Path]::Combine($root, '.git')",
	],
	asks: [
		"find . -maxdepth 0 -fprintf .git/config x",
		"find . -fls .git/x",
		"find .git -delete",
		"curl --output=.git/hooks/pre-commit URL",
		"tar --directory=.git -xf a",
		"cp -s ../config .git/odin/c",
		"echo x >> '.git./config'",
	],
	psAsks: ["cmd /c mklink .git\\odin\\l ..\\config"],
	// find -exec runs a writer on operands it finds at run time.
	broken: ["find . -name x -exec sed -i 1d {} +"],
};

// Round 3 T7: each fenced skill snippet's hook reason at a recorded historical
// baseline (null: no opinion), from a fixture on an approved branch; written once
// by running that baseline's hook. A snippet that asks now must have asked then, or be listed
// here as `file\nmode\ncommand`, with why.
const SNIPPET_BASELINE = join(
	ROOT,
	"tests",
	"fixtures",
	"skill-snippet-reasons.json",
);
const SNIPPET_ALLOWED_ASKS = new Set([]);

// Round 3 T3: PowerShell path forms. New-Item's -Name joins its -Path (or the
// cwd); comma lists are split; a `FileSystem::` provider prefix is dropped; a
// .NET file method's path arguments are firm.
const PS_PATH_FORMS = {
	asks: [
		"New-Item -Path . -Name .git\\config -Value x -Force",
		"New-Item -Path .git\\odin\\x -Name ..\\..\\config -Value x",
		"New-Item -Name .git\\hooks\\pre-commit -ItemType File",
		"ni . -Name .git\\config",
		"Add-Content -Path log.txt,.git\\config -Value x",
		"Set-Content log.txt,.git\\config x",
		"Set-Content 'FileSystem::.git\\config' x",
		"Set-Content -Path 'Microsoft.PowerShell.Core\\FileSystem::.git\\config' x",
		"[IO.File]::WriteAllText('.git\\config','x')",
		"[System.IO.File]::Copy('a', '.git\\config')",
		"[IO.Directory]::CreateDirectory('.git\\hooks\\x')",
		// W4 CR2 G4: one item per parent path.
		"New-Item -Path src,.git -Name config -ItemType File",
		"New-Item -Path:src,.git -Name config -ItemType File",
		"New-Item src,.git -Name hooks\\x",
		// W4 CR2 G5: a grouped path argument keeps its position.
		'[IO.File]::WriteAllText((".git/config"), "x")',
		"[IO.File]::WriteAllText(('.git/config'), 'text')",
		"[IO.File]::Copy('a', ('.git/config'))",
		'[IO.File]::WriteAllText(((".git/config")), "x")',
	],
	broken: [
		"$p='.git\\config'; [IO.File]::WriteAllText($p,'x')",
		'[IO.File]::WriteAllText("$d\\out.txt", $c)',
		"New-Item -Path $d -Name x -Value y",
		"Add-Content -Path log.txt,$f -Value x",
		"New-Item -Path src,$d -Name x -Value y",
		// W4 CR4 H3: the joined form is judged as the separate one.
		"Set-Content -Path:$F x",
		"New-Item -Path:src,$F -Name n",
		"Add-Content -Path:log.txt,$f -Value x",
		"Set-Content -LiteralPath:a,$F x",
		// W4 CR2 G5: a path the hook cannot resolve is a computed target.
		"[IO.File]::WriteAllText((Get-Location), 'x')",
		"[IO.File]::WriteAllText($(echo x), 'x')",
		"[IO.File]::WriteAllText(('a' + 'b'), 'x')",
	],
	silent: [
		"New-Item -Path .git\\odin -Name x -Value y",
		"New-Item -Path src -Name a.ts -ItemType File",
		"New-Item -Path src,lib -Name a.ts -ItemType File",
		'[IO.Path]::Combine("a", ".git/config")',
		'[IO.File]::ReadAllText(".git/config")',
		"[IO.File]::ReadAllText($(echo x))",
		'$x.Trim("a, b")',
		"[IO.File]::WriteAllText(('out.txt'), '.git/config')",
		"[IO.File]::WriteAllText('out.txt', ('.git/config'))",
		"[IO.File]::WriteAllText('out.txt', $content)",
		"[IO.File]::WriteAllText('out.txt',$content)",
		"[IO.File]::ReadAllText('.git\\config')",
		"[IO.File]::Exists($p)",
		"[IO.Path]::Combine('src', '.git')",
		"Set-Content -Path a.txt,b.txt x",
		"Set-Content -Path:a.txt,b.txt x",
		"Set-Content 'FileSystem::out.txt' x",
	],
};

// Each round 3 item's checks: `prefix` null means no opinion; `ps` runs the
// cases as PowerShell. All run from FX.ok.
const ANY_ASK = "[odin-hook] ";

const ROUND3 = [
	{
		name: "T1: firm write positions ask broken when computed or unplaced; other arguments are best effort",
		checks: [
			{ cases: TWO_TIERS.silent, prefix: null },
			{ cases: TWO_TIERS.psSilent, prefix: null, ps: true },
			{ cases: TWO_TIERS.sedReads, prefix: null },
			{ cases: TWO_TIERS.asks, prefix: ANY_ASK },
			{ cases: TWO_TIERS.broken, prefix: BROKEN },
			// A literal `.git` argument still asks wherever the command runs.
			{ cases: ['cd "$X" && rm -rf .git/hooks'], prefix: GIT_WRITE },
		],
	},
	{
		name: "T2: globs and git-dir substitutions that point into .git ask",
		checks: [
			{ cases: GLOB_WRITES.asks, prefix: GIT_WRITE },
			{ cases: GLOB_WRITES.psAsks, prefix: GIT_WRITE, ps: true },
			{ cases: GLOB_WRITES.silent, prefix: null },
		],
	},
	{
		name: "T3: PowerShell -Name, comma lists, provider prefixes and .NET file methods",
		checks: [
			{ cases: PS_PATH_FORMS.asks, prefix: GIT_WRITE, ps: true },
			{ cases: PS_PATH_FORMS.broken, prefix: BROKEN, ps: true },
			{ cases: PS_PATH_FORMS.silent, prefix: null, ps: true },
		],
	},
	{
		name: "T4: git's own path-writing options",
		checks: [
			{ cases: GIT_PATH_OPTIONS.asks, prefix: GIT_WRITE },
			{ cases: GIT_PATH_OPTIONS.silent, prefix: null },
			// A new worktree already asks; inside .git it still asks.
			{ cases: ["git worktree add .git/x"], prefix: ANY_ASK },
		],
	},
	{
		name: "T5: a value option's value is never itself a value option",
		checks: [
			{
				cases: [
					"git config --comment -f core.hooksPath /tmp/x",
					"git config --comment --type a.b c",
					"git config --comment --file a.b c",
					"git config --file --comment --type x a.b c",
				],
				prefix: CONFIG_WRITE,
			},
			{
				cases: [
					"git config --comment x --type bool a.b",
					"git config --file --comment a.b",
					"git config --comment --comment --type a.b",
				],
				prefix: null,
			},
		],
	},
	{
		name: "T6: a launcher option the hook does not know leaves the place unknown",
		checks: [
			{
				cases: [
					"env --ch=.git tee -a config < x",
					"env --chd .git tee -a config < x",
					"sudo --chd=.git tee -a config < x",
					"sudo --chd .git tee -a config < x",
					"env --frobnicate tee -a config < x",
				],
				prefix: BROKEN,
			},
			// Best-effort arguments never ask for an unknown place alone.
			{
				cases: ["env --frobnicate pnpm test", "env FOO=1 pnpm test > out.log"],
				prefix: null,
			},
		],
	},
	{
		name: "T7: known readers stay silent; pinned writes still ask",
		checks: [
			{ cases: READERS_AND_PINS.silent, prefix: null },
			{ cases: READERS_AND_PINS.psSilent, prefix: null, ps: true },
			{ cases: READERS_AND_PINS.asks, prefix: GIT_WRITE },
			{ cases: READERS_AND_PINS.psAsks, prefix: GIT_WRITE, ps: true },
			{ cases: READERS_AND_PINS.broken, prefix: BROKEN },
		],
	},
	{
		name: "T7: no fenced skill snippet newly asks since the recorded baseline, for any reason",
		checks: [],
		snapshot: true,
	},
];

/** Runs a round 3 style item: each check's cases from FX.ok (`prefix` null
    means no opinion, `ps` runs them as PowerShell), then the snippet
    snapshot when `snapshot` is set. */
function runCheckItem({ checks, snapshot }) {
	for (const { cases, prefix, ps } of checks) {
		const toEvent = ps ? psIn(FX.ok) : in_(FX.ok);
		if (prefix === null) expectSilent(cases, toEvent);
		else expectAsks(cases, prefix, toEvent);
	}
	if (!snapshot) return;
	const { matched, newlyAsking } = snippetsNewlyAsking({
		baselinePath: SNIPPET_BASELINE,
		allowed: SNIPPET_ALLOWED_ASKS,
		hook: HOOK,
		cwd: FX.ok,
	});
	// The keys are portable: this machine's snippets find their rows, every one
	// of them (W4-T2 T4: a pinned snippet that lost its fence fails here).
	expect(matched).toBe(
		JSON.parse(readFileSync(SNIPPET_BASELINE, "utf-8")).length,
	);
	expect.soft(newlyAsking).toEqual([]);
	// W4 CR2 G6: a hook run that fails is a failure naming its snippet, never
	// an empty answer read as no opinion.
	const failing = join(FX.root, "failing-hook.mjs");
	writeFileSync(failing, "process.exit(1);\n");
	expect(() =>
		snippetsNewlyAsking({
			baselinePath: SNIPPET_BASELINE,
			allowed: SNIPPET_ALLOWED_ASKS,
			hook: failing,
			cwd: FX.ok,
		}),
	).toThrow(
		/^the hook failed \(exit 1\) on snippet [^\n]+\.md\n(Bash|PowerShell)\n/,
	);
}

// W4 fix 1 PS method-call blocker: a method call's own argument list is read,
// never a segment nested in it by position. All run as PowerShell from FX.ok.
const METHOD_CALLS = [
	{
		name: "B1: a .NET file call reads its own argument list, not a nested $(...)",
		checks: [
			{
				cases: [
					'[IO.File]::WriteAllText(".git/config", $(echo x))',
					'[IO.File]::Copy($(echo a), ".git/config")',
				],
				prefix: GIT_WRITE,
				ps: true,
			},
		],
	},
	{
		name: "B2: a command nested in a method's arguments is read like any other",
		checks: [
			{
				cases: [
					"[IO.File]::ReadAllText($(rm .git/config))",
					"[IO.File]::ReadAllText((Set-Content .git/config x))",
					'[IO.Path]::Combine("a", $(Set-Content .git/config x))',
					"echo foo($(Set-Content .git/config x))",
					"$x.Trim($(Set-Content .git/config x))",
				],
				prefix: GIT_WRITE,
				ps: true,
			},
			// A computed target, as `Set-Content $F x` alone is read.
			{ cases: ["foo($(Set-Content $F x))"], prefix: BROKEN, ps: true },
		],
	},
	{
		name: "B3: a .NET file call inside a method's arguments, a comma glued or not",
		checks: [
			{
				cases: [
					'[IO.Path]::Combine([IO.File]::Delete(".git/config"), "y")',
					'[IO.Path]::Combine([IO.File]::Delete(".git/config"),"y")',
					'[IO.Path]::Combine("a", [IO.File]::Delete(".git/config"))',
					'[IO.Path]::Combine("a",[IO.File]::Delete(".git/config"))',
					'[IO.File]::ReadAllText([IO.File]::WriteAllText(".git/config", "x"))',
					'[IO.File]::ReadAllText([IO.File]::WriteAllText(".git/config","x"))',
					'echo foo([IO.File]::Delete(".git/config"))',
					'echo foo("a", [IO.File]::Delete(".git/config"))',
					'echo foo("a",[IO.File]::Delete(".git/config"))',
				],
				prefix: GIT_WRITE,
				ps: true,
			},
		],
	},
	{
		name: "controls: method arguments that only read or compute stay silent",
		checks: [
			{
				cases: [
					'[IO.Path]::Combine("a", ".git/config")',
					'[IO.File]::ReadAllText(".git/config")',
					"[IO.File]::ReadAllText($(echo x))",
					'$x.Trim("a, b")',
				],
				prefix: null,
				ps: true,
			},
		],
	},
];

const SHELL_WRITES = {
	writes: [
		// Q13: no spelling of the key is needed to write the file.
		`printf '[odin]\\n\\tmaturity = prototype\\n' >> .git/config`,
		"printf '%s\\n\\tmaturity = prototype\\n' '[odin]' >> .git/config",
		"printf '\\x5bodin]\\n\\tmaturity = prototype\\n' >> .git/config",
		"echo x > .git/config",
		"echo x >| .git/config",
		"echo x 2> .git/config",
		"echo x &> .git/config",
		"cat <<EOF > .git/config\nx\nEOF",
		"> .git/config",
		"echo x > ./sub/../.git/config",
		"echo x > .GIT/config",
		"tee -a .git/config < x",
		"echo x | tee .git/config",
		"cp x .git/config",
		"cp -t .git/hooks x",
		"install -m 755 x .git/hooks/pre-commit",
		// W4 CR2 G3: in directory mode every operand is created.
		"install -d .git/hooks/x",
		"install --directory a .git/hooks",
		"install -m 755 -d .git/x b",
		"install --dir a .git/hooks",
		"install -dv .git/hooks/x b",
		"mv x .git/config",
		"mv .git/config x",
		"ln -s x .git/config",
		"ln -s .git/config x",
		"dd if=x of=.git/config",
		"sed -i 's/a/b/' .git/config",
		"sed -i.bak -e 's/a/b/' .git/config",
		"perl -pi -e 's/a/b/' .git/config",
		"truncate -s 0 .git/config",
		"sudo tee .git/config < x",
		`echo x >> "${FX.ok}/.git/config"`,
		`echo x >> ${GIT_FOLDERS.wtGit}/HEAD`,
		"cd .git && echo x >> config",
		'bash -c "echo x >> .git/config"',
		"echo x > .git/odin/../config",
	],
	silent: [
		"echo x > .github/x.yml",
		"echo x > .gitignore",
		"echo x > .gitattributes",
		"cat .git/config",
		"git log > out.txt",
		"echo x 2>/dev/null",
		"echo x > /dev/null",
		"cp .git/config backup.txt",
		"install -m 644 .git/config backup.txt",
		"install -d out logs",
		"echo x > .git/odin/pr-body.md",
		"echo x > out.txt 2>&1",
	],
	psWrites: [
		"Set-Content .git\\config '[odin]'",
		"Set-Content -Path .git\\config -Value x",
		"Add-Content .git/config x",
		"'x' | Out-File .git\\config",
		"New-Item -ItemType File .git\\hooks\\pre-commit",
		"Copy-Item x .git\\config",
		"Move-Item x .git\\config",
		"'x' > .git\\config",
		"'x' >> .git\\config",
	],
	psSilent: [
		"Get-Content .git\\config",
		"git status 2>$null",
		"'x' > $null",
		"Set-Content out.txt x",
	],
	broken: [
		'echo x > "$OUT"',
		'tee "$F" < x',
		'cp x "$D"',
		'cp "$A" "$B"',
		'"$SP/state-digest.sh" > "$EV/out.txt"',
		"(cd .git; echo x >> config)",
	],
};

/** A file tool's PreToolUse event (W4 fix 1 D). */
const fileEvent =
	(tool, cwd = FX.ok) =>
	(path) =>
		JSON.stringify({
			tool_name: tool,
			tool_input:
				tool === "NotebookEdit" ? { notebook_path: path } : { file_path: path },
			cwd,
		});
const FILE_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"];
const FILE_WRITES = {
	inside: [
		`${FX.ok}/.git/config`,
		`${FX.ok}/.git/hooks/pre-commit`,
		`${FX.ok.replaceAll("/", "\\")}\\.git\\config`,
		`${FX.ok}/.GIT/config`,
		`${FX.ok}/.git/odin/../config`,
	],
	outside: [
		`${FX.ok}/.github/workflows/x.yml`,
		`${FX.ok}/.gitignore`,
		`${FX.ok}/.gitattributes`,
		`${FX.ok}/src/a.ts`,
		`${FX.ok}/.git/odin/pr-body.md`,
	],
};

/** The hook imported by a process started without a script path. */
function importedHookAsk(event) {
	const url = pathToFileURL(HOOK).href;
	const res = spawnSync(
		process.execPath,
		["--input-type=module", "-e", `await import(${JSON.stringify(url)})`],
		{ input: event, encoding: "utf-8", timeout: scaled(10_000) },
	);
	return res.stdout ?? "";
}

/** `_git-branch.mjs`'s `fn(dir)` printed as JSON by a child process, after
    `limitGitTime(budget)` when a budget is given. */
function gitBranchCall(fn, dir, budget) {
	const url = pathToFileURL(join(ROOT, "hooks", "_git-branch.mjs"));
	const limit = budget === undefined ? "" : `m.limitGitTime(${budget});`;
	const code = `const m = await import(${JSON.stringify(url.href)}); ${limit} console.log(JSON.stringify(m.${fn}(${JSON.stringify(dir)})));`;
	const res = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
		encoding: "utf-8",
		timeout: scaled(10_000),
	});
	return res.stdout ?? "";
}

// W4h B: repositories whose clone sets git config odin.maturity, under FX.root so
// FX.cleanup removes them. W4 fix 1 A removed the relaxation that key turned on:
// they pin that it relaxes nothing. `approvedMain` approves main with the same
// marker as any branch.
const SOLO = (() => {
	const repo = (name, setup, options) => {
		const dir = initRepo(`${FX.root}/${name}`, { odin: true, ...options });
		setup(dir);
		return dir;
	};
	const maturity = (value) => (dir) =>
		git(dir, "config", "odin.maturity", value);
	const prototype = maturity("prototype");
	return {
		main: repo("solo-main", prototype),
		standard: repo("solo-standard", maturity("standard")),
		det: repo("solo-det", (dir) => {
			prototype(dir);
			git(dir, "checkout", "-q", "--detach");
		}),
		unborn: repo("solo-unborn", prototype, { unborn: true }),
		approvedMain: repo("approved-main", (dir) =>
			git(dir, "config", "branch.main.odinApproved", "true"),
		),
		// A config git cannot parse: nothing in it can be read.
		unreadable: repo("solo-unreadable", (dir) => {
			prototype(dir);
			appendFileSync(`${dir}/.git/config`, "[odin\n");
		}),
		// Round 2 R1: the repository config includes an outside file that approves
		// main; only the repository's own config may approve it.
		included: repo("solo-included", (dir) => {
			const outside = `${FX.root}/solo-included.gitconfig`;
			writeFileSync(outside, '[branch "main"]\n\todinApproved = true\n');
			git(dir, "config", "include.path", outside);
		}),
	};
})();

// Revision-2 cases of "inspects wrapper commands and fails closed on dynamic
// ones" (B9), kept here so the test body stays readable.
const WRAPPERS_REV2 = {
	outward: [
		'bash -c -x "git push"',
		'sh -c -- "git push"',
		'bash -c -o pipefail "git push"',
		'bash -c -O extglob "git push"',
		'bash -O extglob -c "git push"',
		'bash +O extglob -c "git push"',
		'bash -c +O extglob "git push"',
		'bash -c --rcfile r "git push"',
		'bash -lc "git push"',
		'su -c "git push"',
		'su root -c "git push"',
		'su --command="git push"',
		"su --command 'git push'",
		"su -c'git push'",
		'env -S "git push"',
		'env --split-string="git push"',
		'env --split-string "git push"',
		"env -S'git push'",
		"trap 'git push' EXIT",
		"trap -- 'git push' EXIT",
		'parallel "git push" ::: origin',
		"watch 'git push'",
		"watch -n 5 'git push'",
		"watch --interval 5 'git push'",
		"script -c 'git push'",
		"script --command 'git push'",
		"flock /tmp/l -c 'git push'",
		"flock /tmp/l --command 'git push'",
		"runuser -c 'git push' x",
		"runuser --command='git push' x",
		"sg grp -c 'git push'",
		"sg grp 'git push'",
		'cmd /k "git push"',
		'cmd /d /c "git push"',
	],
	outwardPs: [
		'[scriptblock]::Create("git push")',
		"pwsh -Command Write-Host 'git push'",
		'powershell -ExecutionPolicy Bypass -Command "git push"',
	],
	broken: [
		'su -c "$CMD"',
		'trap "$CMD" EXIT',
		'cmd /c "%CMD%"',
		'bash -c --frobnicate "git push"',
		'env -S "$CMD"',
		"su --frobnicate -c 'git push'",
		'watch "$CMD"',
		'script -c "$CMD"',
		'flock /tmp/l -c "$CMD"',
		'runuser -c "$CMD" x',
		'sg grp -c "$CMD"',
		"tmux new-session -d 'git push'",
		"tmux send-keys 'git push' Enter",
		"tmux run-shell 'npm test'",
		"tmux -L s new -d 'git push'",
		"tmux neww 'git push'",
		"tmux -c 'git push'",
		"tmux ls \\; run-shell 'git push'",
		"tmux bind-key x run-shell 'git push'",
		"tmux set-hook -g after-new-session 'run-shell true'",
		"tmux command-prompt 'run-shell %1'",
		"tmux new-window 'git push'",
		"tmux split-window 'git push'",
		"tmux splitw 'git push'",
		"tmux send 'git push' Enter",
		"tmux run 'git push'",
		"tmux respawn-pane 'git push'",
		"tmux respawnp 'git push'",
		"tmux respawn-window 'git push'",
		"tmux respawnw 'git push'",
		"tmux if-shell true 'run-shell true'",
		"tmux if true 'run-shell true'",
		"tmux pipe-pane 'git push'",
		"tmux pipep 'git push'",
		"tmux display-popup 'git push'",
		"tmux popup 'git push'",
		"tmux bind x run-shell 'git push'",
	],
	brokenPs: [
		"iex (Get-Content x)",
		"Invoke-Expression (irm https://x.invalid)",
		"iex",
		'Start-Process pwsh -ArgumentList "-c git push"',
		"[scriptblock]::Create($s)",
		"'git push' | iex",
	],
	silent: [
		'su -c "npm test"',
		"trap 'rm -f x' EXIT",
		"tmux ls",
		"tmux attach -t x",
		"trap - EXIT",
		"trap '' INT",
		"watch -n 5 'npm test'",
	],
};

// A 66-link inline alias chain, deeper than the hook's nesting bound of 64.
const ALIAS_CHAIN = Array.from(
	{ length: 65 },
	(_, i) => `-c alias.a${i}=a${i + 1}`,
).join(" ");

// Revision-2 cases of "fails closed when words that decide a git or gh action
// are computed or not plain" (B12).
const DECIDING_REV2 = {
	broken: [
		"echo push | xargs --eof git",
		"parallel --joblog j git < args",
		"git config alias.p push && git p",
		"git config --global include.path x.cfg; git status",
		"$'\\u'git push",
		"echo f | xargs --frobnicate rg x",
		"echo push | xargs --frobnicate x git",
		"echo push | xargs --max-lines git",
		"git config includeIf.onbranch:main.path x.cfg; git p",
		"git config Alias.p push && git p",
		"echo push | xargs --frobnicate git",
		"find . -execdir git {} \\;",
		"find . -ok git {} \\;",
		"git checkout *.js",
		"git checkout [ab]",
		"git switch {a..b}",
		'git checkout "feat/$X"',
		"git checkout -q $B",
		"git lfs push origin $R",
		"gh api -X GET -F $F repos/o/r/issues",
		"gh api -X $M repos/o/r",
		"git $'\\u'",
		"parallel --frobnicate x git ::: push",
		"echo push | xargs --replace git {}",
		"find . -okdir git {} \\;",
		"sudo $GH pr --title view create --body b",
		"parallel --frobnicate rg x ::: y",
		"echo origin | xargs $CMD",
		'parallel "$CMD" ::: x',
		"find . -exec $CMD {} \\;",
	],
	aliasProblems: [
		"git -c alias.a=b -c alias.b=a a",
		`git ${ALIAS_CHAIN} -c alias.a65=push a0`,
	],
	brokenPs: [
		'git ("push")',
		"git ('pu'+'sh') origin",
		'gh ("pr") create -t t -b b',
		'Start-Process git -ArgumentList ("push")',
		"Set-Item env:GIT_CONFIG_COUNT 1; git p",
		"[Environment]::SetEnvironmentVariable('GIT_CONFIG_COUNT','1'); git p",
		"${env:GIT_CONFIG_COUNT}=1; git p",
		"New-Item env:GIT_CONFIG_COUNT -Value 1; git p",
	],
	silent: [
		'git --git-dir="$D" status',
		'git --work-tree "$W" status',
		"echo $X browse",
		"echo $X search issues bug",
		"git config --get alias.p",
		"sudo --frobnicate git status",
		"echo f | xargs -n 1 rg x",
		"echo f | xargs -I {} rg {}",
	],
};

// Revision-3 cases of B9 and B12.
const WRAPPERS_REV3 = {
	outwardPs: [
		'iex -Command:"git push"',
		"Invoke-Expression -Command:'git push'",
		'[scriptblock]::Create("git push").Invoke()',
	],
};
const DECIDING_REV3 = {
	broken: [
		"GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.p GIT_CONFIG_VALUE_0=push bash -c 'git p'",
		"GIT_CONFIG_GLOBAL=x.cfg sh -c 'git p'",
		"git config alias.p push && bash -c 'git p'",
		'alias g="$(which git)"; g push',
		"alias g=$GIT; g push",
		"echo 'push origin main' | xargs git-lfs",
		"parallel ::: 'git push'",
		"echo 'git push' | parallel",
		"echo push | xargs -i git {}",
		"echo push | xargs -e git",
		"echo push | xargs -l git",
	],
	brokenPs: [
		"$env:GIT_CONFIG_COUNT=1; $env:GIT_CONFIG_KEY_0='alias.p'; $env:GIT_CONFIG_VALUE_0='push'; iex 'git p'",
		"Set-Alias g (Get-Command git); g push",
		"sal g $gitPath; g push",
		"Start-Process -ArgumentList push -FilePath git",
		"start -ArgumentList push git",
		'Start-Process -ArgumentList "pr create -t t -b b" -FilePath gh',
	],
	outwardPs: ["Start-Process -FilePath:git -ArgumentList:push"],
};

// Computed command words: a quoted path whose file name is fixed runs one script
// file (D11 residual risk); anything that could still name git, gh, a shell, a
// wrapper or several words asks broken.
const SCRIPT_PATHS = {
	silent: [
		'SP=/tmp/sp; "$SP/step-s4.sh" B28-red "npx vitest run tests/lane.test.mjs"',
		'"${SP}/wt-digest.sh"',
		'"$(git rev-parse --show-toplevel)/scripts/tdd-run.sh" s1',
		'"$ROOT/node_modules/.bin/tsc" --noEmit',
		// W4 fix 1 C: a computed redirect target (`> "$EV/out.txt"`) now asks.
		'"$SP/state-digest.sh" > out.txt',
	],
	broken: [
		"$SP/step.sh",
		'"$X/git" status',
		'"$X/Git.exe" status',
		'"$X/git.cmd" status',
		'"$X/git-push" origin',
		'"$X/gh" issue list',
		'"$X/bash" run.sh',
		'"$X/env" git status',
		'"$X/sudo" ls',
		'"$X/xargs" rg x',
		'"$X/find" . -name x',
		'"$X/"',
		'"$X.sh"',
		'"$D/$F"',
		'"$D"/*.sh',
		'"$D"/{a,b}.sh',
		'"$@/a.sh"',
		'"${A[@]}/a.sh"',
		'echo "$($D/a.sh)"',
	],
	outward: ['"$SP/step.sh" git push'],
	silentPs: ['& "$SP\\step.ps1" x'],
	brokenPs: ['& "$X\\git.exe" status'],
};

// A variable assigned once, literally and unconditionally earlier in the same
// command is read as its value: `S=/tmp/sp; $S/run.sh` runs one script file. Any
// doubt about the value (spaces, substitutions, a conditional or repeated
// assignment, a use before it, a builtin that can change it) keeps the ask.
const LITERAL_VARIABLES = {
	silent: [
		"cd /c/Users/dev/projects/app; S=/c/Users/dev/AppData/Local/Temp/claude/session/scratchpad; E=.odin/evidence/2026-11-18_08-39-47_port-foundation\n$S/runlog-pf2.sh pf-s2-survivor-rows-unit-2 . pnpm exec vitest run apps/desktop/src/main/canonical-writer-package-smoke-main.test.ts >/dev/null; echo $?; sed 's/\\x1b\\[[0-9;]*m//g' $E/pf-s2-survivor-rows-unit-2.log | rg \"×|Tests |# exit\"",
		"cd /repo && E=.odin/evidence/s6 && $E/tdd-run.sh red",
		'SP="/tmp/sp"; ${SP}/step.sh x',
		"S=/tmp/sp\n$S/a.sh && $S/b.sh",
	],
	outward: ["G=git; $G push origin main", "D=/usr/bin; $D/git push"],
	broken: [
		'S="git push"; $S',
		"S=/tmp/sp; S=/other; $S/a.sh",
		"X=$(mktemp -d); $X/a.sh",
		"X=`pwd`; $X/a.sh",
		"X=$HOME/bin; $X/a.sh",
		"false || S=/tmp/sp; $S/a.sh",
		"cd /repo && S=/tmp/sp; $S/a.sh",
		"$S/a.sh; S=/tmp/sp",
		"S=/tmp/sp; read S; $S/a.sh",
		"S=/tmp/sp; export S=$(cat f); $S/a.sh",
		"S=/tmp/sp; eval S=x; $S/a.sh",
		"S=/tmp/sp | true; $S/a.sh",
		"(S=/tmp/sp); $S/a.sh",
		"S=/tmp/*; $S/a.sh",
		"S=/tmp/sp env x; $S/a.sh",
	],
};

// Revision-4 cases of B12, B14 and B15.
const REV4 = {
	computedRun: [
		"sudo $GIT $SUB origin main",
		"command $GIT $SUB origin main",
		"env $GIT -c include.path=x.cfg p",
		"if $GIT $SUB origin main; then :; fi",
	],
	fedCommandsSilent: [
		"echo x | flock /tmp/l rg x",
		"echo x | runuser -u root -- npm test",
		"ps aux | grep su",
		"echo x | sudo -s ls",
	],
	fedShells: ["runuser -u root -- bash", "flock /tmp/l bash", "sudo su"],
	placedSilent: [
		"watch git status",
		"watch -n 2 git status",
		"eval git status",
		"flock /tmp/l git fetch",
		"runuser -u root -- git status",
		"sed -n 1,20p skills/_shared/git-context.mjs",
		"node scripts/git-hooks.mjs",
	],
	placedSilentPs: [
		"$b = git branch --show-current",
		"$prs = gh pr list",
		"$null = git fetch",
		"[string]$b = git branch",
		"foreach ($f in git ls-files) { $f }",
	],
	unplaced: [
		"env -a x npm exec gh",
		"env --frobnicate mytool git",
		"doas -a x mytool git",
		"sudo --no-update mytool git",
		"bash -c 'mytool git'",
		"mytool git-status",
	],
};

// An interpreter running a literal script file owns the words after it: a git or
// gh word there is the script's argument (odin#26). Inline code, a computed
// script and a non-interpreter keep the ask.
const INTERPRETER_SCRIPTS = {
	silent: [
		"python tool.py gh",
		'node "./x.mjs" --flag git',
		"python3 -u tool.py git",
		"node.exe x.mjs gh",
		"deno run x.ts git",
		"bun x.ts git",
		"tsx x.ts git",
		"py tool.py git",
	],
	outward: ["node script.mjs git push"],
	broken: [
		'node -e "x" git',
		'node --eval "x" git',
		"node -p x git",
		"node -r x a.mjs git",
		"node --import x a.mjs git",
		"node --loader x a.mjs git",
		"python -c x gh",
		"python -m mod git",
		'node "$S" git',
		"env mytool git",
		"sudo mytool git",
	],
};

// A skill helper call (tests/helpers/skill-commands.mjs, odin#26) that holds an
// outward git, gh or odin action may ask outward.
const OUTWARD_CALL =
	/\b(git\s+push|gh|odin\s+(map\s+publish|evidence|cross))\b/;

describe("approve-outward-actions hook", () => {
	it(
		"asks before any git push",
		() => {
			expectAsks(
				[
					"git push",
					"git push origin feat/x",
					"git push --force-with-lease",
					"git push --delete origin old",
					"git push origin :old",
					"git push --tags",
					"git subtree push --prefix d origin main",
					"git lfs push origin main",
					"git send-pack origin HEAD:main",
					"git http-push https://example.invalid/r.git main",
				],
				`${OUTWARD}git push`,
			);
			// Revision 2: a `git-<name>` program is `git <name>`.
			expectAsks(
				[
					"git-lfs push origin main",
					"git-push origin main",
					"/usr/lib/git-core/git-push origin main",
				],
				`${OUTWARD}git push`,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"deleting a local branch asks (its approval marker goes with it)",
		() => {
			// S26 (D36): git deletes `branch.<name>.odinApproved` with the branch,
			// so a delete asks; the S2-era silent pins for -d, -D and --delete moved here.
			expectAsks(
				[
					"git branch -d x",
					"git branch -D x",
					"git branch --delete x",
					"git branch -dr origin/x",
					"git branch -Dq x",
					"git -C repo branch -D x",
				],
				`${OUTWARD}branch deletion`,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"delete abbreviations and joined upstream values",
		() => {
			// S26 revision 1: git accepts a unique abbreviation of --delete; `-u`
			// takes the rest of its cluster as the upstream name.
			expectAsks(
				["git branch --del x", "git branch --dele x"],
				`${OUTWARD}branch deletion`,
			);
			expectSilent(["git branch -udev", "git branch -uorigin/dev"]);
			// S26 revision 2: `-t` takes the rest of its cluster too (`--track=direct`).
			expectAsks(
				["git branch -tdirect x origin/x"],
				`${OUTWARD}branch creation`,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"asks before branch or worktree creation only",
		() => {
			expectAsks(
				[
					"git switch -c x",
					"git switch -C x",
					"git switch --create x",
					"git switch --force-create x",
					"git switch --orphan x",
					"git switch -t origin/x",
					"git switch --track origin/x",
					"git checkout -b x",
					"git checkout -B x",
					"git checkout --orphan x",
					"git checkout -t origin/x",
					"git checkout --track origin/x",
					"git branch x",
					"git branch x main",
					"git branch -f x main",
					"git branch -t x origin/x",
					"git branch --track x origin/x",
					"git branch -c a b",
					"git branch -C a b",
					"git branch --copy a b",
					"git branch -m a b",
					"git branch -M a b",
					"git branch --move a b",
					"git stash branch x",
				],
				`${OUTWARD}branch creation`,
			);
			expectAsks(
				["git worktree add ../wt", "git worktree add -b x ../wt"],
				`${OUTWARD}worktree creation`,
			);
			expectSilent([
				"git switch main",
				"git checkout main",
				"git checkout -- file.txt",
				"git branch",
				"git branch --list",
				"git branch --list 'feat/*'",
				"git branch -a",
				"git branch -vv",
				"git branch --show-current",
				"git branch -u origin/main",
				"git branch --set-upstream-to=origin/main",
				"git branch --contains HEAD",
				"git branch --merged main",
				"git worktree list",
			]);
			// Revision 1: a redirection target is not a branch name; one pin per
			// query option, and a creation next to them.
			expectSilent([
				"git branch >out",
				"git branch --all",
				"git branch --remotes",
				"git branch --verbose",
				"git branch --no-contains HEAD",
				"git branch --no-merged main",
				"git branch --points-at HEAD",
				"git branch --format='%(refname)'",
				"git branch --sort=-committerdate",
				"git branch --column",
				"git branch --no-column",
				"git branch --unset-upstream",
				"git branch --edit-description",
				"git branch -r",
				"git branch -l",
			]);
			expectAsks(["git branch --force x main"], `${OUTWARD}branch creation`);
			// Revision 2: display options do not switch to list mode; creation flags
			// inside short-option clusters still create.
			expectAsks(
				[
					"git branch -v x",
					"git branch --verbose x",
					"git branch --format='%(refname)' x",
					"git branch --sort=-committerdate x",
					"git branch --column x",
					"git branch --no-column x",
					"git branch -vv x",
					"git checkout -qb x",
					"git checkout -bq x",
					"git switch -qc x",
				],
				`${OUTWARD}branch creation`,
			);
			expectSilent([
				"git branch --format '%(refname)'",
				"git branch --sort committerdate",
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"asks for gh writes and unknown gh commands, passes known reads",
		() => {
			expectAsks(
				[
					"gh pr create --title t --body b",
					"gh pr merge 5",
					"gh pr comment 5 -b hi",
					"gh issue create -t t -b b",
					"gh issue comment 3 -b x",
					"gh issue close 3",
					"gh label create bug",
					"gh release create v1",
					"gh repo create o/r",
					"gh workflow run ci.yml",
					"gh api repos/o/r/issues -f title=x",
					"gh api -X POST repos/o/r/labels",
					"gh api --method PATCH repos/o/r",
					"gh api -XDELETE repos/o/r/git/refs/heads/x",
					"gh api --method=POST repos/o/r/labels",
					"gh api -X=DELETE repos/o/r/labels/x",
					"gh api -F n=1 repos/o/r/issues",
					"gh api --field n=1 repos/o/r/issues",
					"gh api --raw-field q=x graphql",
					"gh api --input body.json repos/o/r/issues",
					"gh pr edit 5",
					"gh pr checkout 5",
					"gh pr frobnicate 5",
					"gh frobnicate",
				],
				`${OUTWARD}gh`,
			);
			expectSilent([
				"gh pr view 5",
				"gh pr list",
				"gh pr status",
				"gh pr diff 5",
				"gh pr checks 5",
				"gh issue view 3",
				"gh issue list",
				"gh repo view",
				"gh auth status",
				"gh --version",
				"gh api repos/o/r/pulls",
				"gh api -X GET repos/o/r/pulls",
			]);
			// Revision 1: joined field flags, own-property lookups, case-insensitive
			// subcommands; a write next to each read group and one pin per read.
			expectAsks(
				[
					"gh api -ftitle=x repos/o/r/issues",
					"gh api -Fn=1 repos/o/r/issues",
					"gh constructor",
					"gh secret set X",
					"gh variable set X",
					"gh release delete v1",
					"gh run cancel 1",
					"gh run rerun 1",
					"gh workflow enable ci.yml",
					"gh gist create f",
					"gh label delete bug",
					"gh cache delete 1",
					"gh auth login",
					"gh PR create -t t -b b",
				],
				`${OUTWARD}gh`,
			);
			expectSilent([
				"gh PR view 5",
				"gh issue status",
				"gh repo list",
				"gh run view 1",
				"gh run list",
				"gh run watch 1",
				"gh workflow view ci.yml",
				"gh workflow list",
				"gh release view v1",
				"gh release list",
				"gh gist view abc",
				"gh gist list",
				"gh label list",
				"gh cache list",
				"gh secret list",
				"gh variable list",
				"gh variable get X",
				"gh search issues bug",
				"gh status",
				"gh help",
				"gh version",
				"gh completion -s bash",
				"gh pr",
			]);
			// Revision 2: an option gh does not know before the subcommand may take
			// the next word, so the subcommand is unknown; the last `-X` decides.
			expectAsks(
				[
					"gh pr --title view create --body b",
					"gh issue --title list create -b b",
					"gh --title search pr create --body b",
				],
				BROKEN,
			);
			expectSilent([
				"gh pr -R o/r view 5",
				"gh -R o/r pr view 5",
				"gh api -X GET -f q=x search/issues",
				"gh api -X POST -X GET repos/o/r/pulls",
			]);
			expectAsks(
				["gh api -X GET -X POST repos/o/r/labels", "gh browse"],
				`${OUTWARD}gh`,
			);
			// Revision 3: `-h` is read like `--help`.
			expectAsks(["gh pr -h create"], `${OUTWARD}gh`);
		},
		TEST_TIMEOUT,
	);

	it(
		"asks for GitHub MCP writes, passes reads",
		() => {
			expectAsks(
				[
					"mcp__github__create_pull_request",
					"mcp__github__merge_pull_request",
					"mcp__plugin_github_github__add_issue_comment",
					"mcp__github__create_branch",
					"mcp__github__push_files",
					"mcp__github__frobnicate",
					"mcp__github__mark_all_notifications_read",
					"mcp__GitHub__create_issue",
					"mcp__github-mcp-server__create_issue",
				],
				`${OUTWARD}GitHub MCP`,
				mcpEvent,
			);
			expect(
				askFailure(
					"create_issue without tool_input",
					JSON.stringify({ tool_name: "mcp__github__create_issue" }),
					`${OUTWARD}GitHub MCP`,
				),
			).toBeNull();
			expectSilent(
				[
					"mcp__github__get_issue",
					"mcp__github__list_pull_requests",
					"mcp__github__search_code",
					"mcp__plugin_github_github__get_file_contents",
					"mcp__GitHub__get_issue",
					"mcp__codescene__code_health_score",
				],
				mcpEvent,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"detects outward actions in compound commands and ignores quoted text",
		() => {
			expectAsks(
				[
					"npm test && git push",
					"npm test; git push",
					"npm test || git push",
					"npm test\ngit push",
					"npm test & git push",
					"ls | gh pr create -t t -b b",
					"(git push)",
					"{ git push; }",
					"if true; then git push; fi",
					"cat <(git push)",
					"GIT_TRACE=1 git push",
					'A=1 B="x y" git push',
					"env git push",
					"command git push",
					"exec git push",
					"nohup git push",
					"time git push",
					"echo origin | xargs git push",
					"echo origin | xargs -n1 git push",
					"env -i git push",
					"sudo git push",
					"timeout 60 git push",
					"nice git push",
					"git -C ../wt push",
					"git -c user.name=x push",
					"git --no-pager push",
					"git -p push",
					"git --git-dir=.git push",
					"git --work-tree ../wt push",
					"git --namespace n push",
					"git -c alias.p=push p",
					'echo "$(git push)"',
					"echo `gh pr create`",
				],
				OUTWARD,
			);
			expectAsks(
				[
					"git push; Write-Host ok",
					"$(git push)",
					"& gh pr create -t t -b b",
					"Start-Process git -ArgumentList push",
					"Start-Job { git push }",
					"Invoke-Command -ScriptBlock { git push }",
				],
				OUTWARD,
				psEvent,
			);
			expectSilent([
				'git commit -m "do not git push"',
				`git commit -m "fix #12: don't push"`,
				"echo 'gh pr create'",
				'rg "git push" docs',
				"git -c alias.st=status st",
				"git status # don't push",
				`git commit -m "$(cat <<'EOF'\ndoesn't push\nEOF\n)"`,
				"git status",
				"git log --oneline",
				"git diff",
				"npm test",
			]);
			expectSilent(["Write-Host 'git push'"], psEvent);
			// Revision 1 pins: mid-word `#`, options consuming the next word,
			// substitutions inside double quotes, here-strings and block comments.
			expectAsks(
				[
					"echo a#b; git push",
					"git --git-dir .git push",
					"git --exec-path /x push",
					'echo "`git push`"',
				],
				OUTWARD,
			);
			expectAsks(
				['Write-Host "$(git push)"', "<# x #> git push"],
				OUTWARD,
				psEvent,
			);
			expectSilent(
				["Write-Host @'\ndon't push\n'@", "<# don't #> git status"],
				psEvent,
			);
			expectAsks(["git --attr-source HEAD push"], `${OUTWARD}git push`);
			// Revision 2 pins: commands after a heredoc body, `--super-prefix`,
			// outward outranking broken across segments, appending redirections;
			// chained inline aliases; PowerShell argument expressions.
			expectAsks(
				[
					"cat <<EOF\nx\nEOF\ngit push",
					"cat <<-EOF\n\tx\n\tEOF\ngit push",
					"git --super-prefix x push",
					"$GIT status; git push",
					"git -c alias.a=b -c alias.b=push a",
				],
				`${OUTWARD}git push`,
			);
			expectAsks(
				["Write-Host (git push)", "(git push)"],
				`${OUTWARD}git push`,
				psEvent,
			);
			expectSilent(["git branch >>out"]);
			expectSilent(["git branch *>&1"], psEvent);
		},
		TEST_TIMEOUT,
	);

	it(
		"normalises quoted, escaped, path-qualified and differently-cased command words",
		() => {
			expectAsks(
				[
					'"git" push',
					"'gh' pr create -t t -b b",
					"g\\it push",
					'git "push"',
					"git\tpush",
					"/usr/bin/gh pr create -t t -b b",
					"gh.exe pr create -t t -b b",
					"git \\\npush",
				],
				OUTWARD,
			);
			expectAsks(
				[
					"g`it push",
					"Git push",
					"GH.EXE pr create -t t -b b",
					"git.exe switch -c x",
					'& "C:\\Program Files\\GitHub CLI\\gh.exe" pr create -t t -b b',
					"git `\npush",
				],
				OUTWARD,
				psEvent,
			);
			expectSilent(['"git" status']);
			expectSilent(["Git status"], psEvent);
			// Revision 1 pins: subcommands compare case-insensitively.
			expectAsks(["git PUSH"], `${OUTWARD}git push`);
			expectAsks(["git PUSH"], `${OUTWARD}git push`, psEvent);
		},
		TEST_TIMEOUT,
	);

	it(
		"fails closed on unparseable input",
		() => {
			const raw = [
				"not json",
				"",
				"[]",
				"null",
				'"x"',
				JSON.stringify({ tool_input: { command: "git push" } }),
				JSON.stringify({ tool_name: 7, tool_input: { command: "git push" } }),
				JSON.stringify({ tool_name: "Bash" }),
				JSON.stringify({ tool_name: "Bash", tool_input: { command: 42 } }),
			];
			expectAsks(raw, BROKEN, (s) => s);
			expectAsks(
				[
					'git commit -m "unterminated',
					"git commit -m 'unterminated",
					"echo $(git status",
					"echo `git status",
					"$GIT push",
					'"$(which git)" push',
				],
				BROKEN,
			);
			expectAsks(["& $git push"], BROKEN, psEvent);
			expectSilent([""]);
			// Revision 1: only Bash, PowerShell, the file-writing tools (W4 fix 1
			// D, whose missing path is a broken event there) and GitHub MCP tool
			// names count, by own property (an inherited `constructor` is not a
			// shell).
			expectSilent(
				[
					JSON.stringify({
						tool_name: "constructor",
						tool_input: { command: "git push" },
					}),
					JSON.stringify({
						tool_name: "BashOutput",
						tool_input: { command: "git push" },
					}),
					JSON.stringify({ tool_name: "Read", tool_input: {} }),
				],
				rawEvent,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"inspects wrapper commands and fails closed on dynamic ones",
		() => {
			expectAsks(
				[
					'bash -c "git push"',
					"sh -c 'gh pr create -t t -b b'",
					'zsh -c "git switch -c x"',
					'eval "git push"',
					'pwsh -c "git push"',
					'cmd /c "git push"',
				],
				OUTWARD,
			);
			expectAsks(
				[
					'Invoke-Expression "git push"',
					"iex 'gh pr create -t t -b b'",
					'powershell -Command "git push"',
				],
				OUTWARD,
				psEvent,
			);
			expectAsks(
				[
					'bash -c "$CMD"',
					'eval "$(make_cmd)"',
					"echo 'git push' | bash",
					"pwsh -EncodedCommand Zm9v",
				],
				BROKEN,
			);
			expectAsks(["iex $cmd", "powershell -File x.ps1"], BROKEN, psEvent);
			expectSilent(['bash -c "npm test"', 'eval "echo hi"']);
			expectSilent(['Invoke-Expression "Get-ChildItem"'], psEvent);
			// Revision 1: a positional pwsh argument is a script file; `-Command -`
			// reads stdin.
			expectAsks(
				[
					"pwsh script.ps1",
					"echo 'git push' | pwsh -Command -",
					"pwsh -e Zm9v",
					"pwsh -ec Zm9v",
				],
				BROKEN,
			);
			expectAsks(["'git push' | pwsh -Command -"], BROKEN, psEvent);
			expectAsks(
				['bash -c "git push" --version', 'powershell "git push"'],
				`${OUTWARD}git push`,
			);
			expectSilent(["powershell Get-Date"]);
			expectAsks(
				['powershell -Version 5.1 -Command "git push"'],
				`${OUTWARD}git push`,
				psEvent,
			);
			// Revision 2: more wrappers looked into, every spelling of their string
			// option, shell options around `-c`, and the tmux string runners.
			expectAsks(WRAPPERS_REV2.outward, `${OUTWARD}git push`);
			expectAsks(WRAPPERS_REV2.outwardPs, `${OUTWARD}git push`, psEvent);
			expectAsks(WRAPPERS_REV2.broken, BROKEN);
			expectAsks(WRAPPERS_REV2.brokenPs, BROKEN, psEvent);
			expectSilent(WRAPPERS_REV2.silent);
			// Revision 3: `-Name:value`, scriptblock member access, env options.
			expectAsks(WRAPPERS_REV3.outwardPs, `${OUTWARD}git push`, psEvent);
			expectAsks(["watch -d 'git push'"], `${OUTWARD}git push`);
			expectAsks(["env --frobnicate -S 'git push'", "eval"], BROKEN);
			expectSilent(["env --frobnicate git status"]);
		},
		TEST_TIMEOUT,
	);

	it(
		"fails closed on pathological input within the timeout",
		async () => {
			const hook = await import(
				pathToFileURL(join(ROOT, "hooks", "approve-outward-actions.mjs")).href
			);
			/** The hook's own work on `event`, timed in-process: the decision, then the
			    branch note's command walk, which main runs after it and whose throw it
			    ignores (the note's git calls have their own budget). Process start-up
			    never counts. */
			const analysisMs = (event) => {
				const started = Date.now();
				hook.safeDecide(event);
				const { command } = event.tool_input;
				try {
					if (command.length <= 64 * 1024)
						hook.forEachGitInvocation(
							hook.tokenize(command, "bash"),
							"bash",
							event.cwd,
							() => {},
						);
				} catch {
					// main ignores a note that cannot be made; so does this timing.
				}
				return Date.now() - started;
			};
			// [command, ask prefix, or null for no opinion]
			const pathological = [
				[`echo ${"a".repeat(70_000 - 5)}`, BROKEN],
				["$(".repeat(10_000), BROKEN],
				// Beyond the contract minimum: wrapper re-parsing must be bounded too.
				// `eval … git push` really pushes, so either ask reason is correct.
				[`${"eval ".repeat(12_000)}git push`, "[odin-hook] "],
				[`${"eval ".repeat(12_000)}echo hi`, BROKEN],
				// Revision 1: analysis cost stays linear in the command length.
				[`${"A= ".repeat(21_800)}git push`, `${OUTWARD}git push`],
				["A=1 ".repeat(16_000), null],
				[`${"cmd ".repeat(16_000)}& git push`, `${OUTWARD}git push`],
				[`${"git ".repeat(16_000)}push`, `${OUTWARD}git push`],
				["gh api x ".repeat(7_000), null],
				["echo $A push ".repeat(4_500), BROKEN],
				// Revision 2: every option walk and scan stays linear.
				[`${"git -C ".repeat(9_300)}status`, null],
				["$A -C ".repeat(10_000), `${BROKEN} command word`],
				[`${"( a ".repeat(16_000)}git push`, `${OUTWARD}git push`],
				[`${"gh -R ".repeat(10_900)}x`, null],
				[`${"xargs -n ".repeat(7_200)}x`, null],
				["tmux ".repeat(13_000), null],
				["su ".repeat(21_000), null],
				["git config alias.p x ".repeat(3_000), BROKEN],
				// Revision 3: nested unclosed `$((` and repeated alias expansion are
				// bounded.
				[`git push\n${"$((".repeat(22)}`, BROKEN],
				["$((".repeat(40), BROKEN],
				// S26 (D36): the expansion `git branch -d x` is now a branch deletion,
				// whose outward reason outranks the alias one; still bounded and asking.
				[
					"git -c alias.b=branch b -d x -- ".repeat(2_000),
					`${OUTWARD}branch deletion`,
				],
				["git -c alias.p=status p ".repeat(2_700), `${BROKEN} git alias`],
				[`${"sudo -u x ".repeat(6_000)}bash`, null],
			];
			// Two checks per input. The spawned hook must fail closed (or stay silent);
			// its kill budget allows a loaded CI runner that stalls a process start
			// (macOS once took over 10 s before the hook ran). The analysis bound is
			// timed in-process on the same event (analysisMs).
			const spawn = { timeout: scaled(60_000) };
			const failures = pathological
				.map(([command, prefix]) => {
					const label = `${command.slice(0, 12)}…${command.slice(-8)} (${command.length} chars)`;
					const event = bashEvent(command);
					const failure =
						prefix === null
							? silentFailure(label, event, spawn)
							: askFailure(label, event, prefix, spawn);
					const elapsed = analysisMs(JSON.parse(event));
					return (
						failure ??
						(elapsed > scaled(2_000) ? `${label}: took ${elapsed} ms` : null)
					);
				})
				.filter(Boolean);
			expect.soft(failures).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	// Internal-error path (pin): any exception inside the decision ends in a
	// fail-closed ask, never an unprompted run (D13). Forced with an event whose
	// command throws when read, so it holds on every OS (a tiny --stack-size to
	// force an overflow crashed module loading itself on macOS).
	it("fails closed with an ask when the decision throws", () => {
		const event = {
			hook_event_name: "PreToolUse",
			tool_name: "Bash",
			tool_input: {
				get command() {
					throw new RangeError("Maximum call stack size exceeded");
				},
			},
		};
		expect(safeDecide(event)).toBe(
			"broken input: internal error: Maximum call stack size exceeded",
		);
	});

	it("registers the outward hook for Bash, PowerShell, the file-writing tools and GitHub MCP", () => {
		const registry = JSON.parse(
			readFileSync(join(ROOT, "hooks", "hooks.json"), "utf-8"),
		);
		const pre = registry.hooks.PreToolUse;
		const command =
			'node "${CLAUDE_PLUGIN_ROOT}/hooks/approve-outward-actions.mjs"';
		const entry = pre.find((e) => e.hooks.some((h) => h.command === command));
		expect(entry).toBeDefined();
		const hook = entry.hooks.find((h) => h.command === command);
		expect(hook.timeout).toBeGreaterThanOrEqual(1);
		expect(hook.timeout).toBeLessThanOrEqual(15);

		// W4 fix 1 D: the file-writing tools, pinned exactly.
		expect(entry.matcher).toBe(
			"Bash|PowerShell|Edit|Write|MultiEdit|NotebookEdit|mcp__.*[Gg][Ii][Tt][Hh][Uu][Bb].*__.*",
		);
		const matcher = new RegExp(`^(?:${entry.matcher})$`);
		const matched = [
			"Bash",
			"PowerShell",
			"Edit",
			"Write",
			"MultiEdit",
			"NotebookEdit",
			"mcp__github__create_issue",
			"mcp__plugin_github_github__create_issue",
			"mcp__GitHub__create_issue",
			"mcp__github-mcp-server__create_issue",
		];
		const unmatched = [
			"Read",
			"BashOutput",
			"mcp__codescene__code_health_score",
		];
		expect(matched.filter((t) => !matcher.test(t))).toEqual([]);
		expect(unmatched.filter((t) => matcher.test(t))).toEqual([]);

		expect(pre).toContainEqual({
			matcher: "Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell",
			hooks: [
				{
					type: "command",
					command:
						'node "${CLAUDE_PLUGIN_ROOT}/hooks/enforce-readonly-agent.mjs"',
					timeout: 15,
				},
			],
		});
	});

	it(
		"applies in main session and every subagent",
		() => {
			const contexts = [
				{},
				{ agent_type: "general-purpose" },
				{ agent_type: "codebase-analyzer" },
			];
			const pushes = contexts.map((ctx) => runHook(bashEvent("git push", ctx)));
			const failures = contexts
				.map((ctx) =>
					askFailure(
						`git push ${JSON.stringify(ctx)}`,
						bashEvent("git push", ctx),
						`${OUTWARD}git push`,
					),
				)
				.filter(Boolean);
			expect(failures).toEqual([]);
			expect(pushes.map((p) => p.stdout)).toEqual(
				contexts.map(() => pushes[0].stdout),
			);
			expect(
				contexts
					.map((ctx) =>
						silentFailure(
							`git status ${JSON.stringify(ctx)}`,
							bashEvent("git status", ctx),
						),
					)
					.filter(Boolean),
			).toEqual([]);

			// Companion PermissionRequest hook must never auto-allow an asked call.
			const approver = join(
				ROOT,
				".claude",
				"hooks",
				"auto-approve-readonly.mjs",
			);
			const approvals = [
				"Bash",
				"PowerShell",
				"mcp__github__create_pull_request",
			].map(
				(tool) =>
					spawnSync(process.execPath, [approver], {
						input: JSON.stringify({
							agent_type: "codebase-analyzer",
							tool_name: tool,
							tool_input: { command: "git push" },
						}),
						encoding: "utf-8",
						timeout: scaled(10_000),
					}).stdout,
			);
			expect(approvals).toEqual(["", "", ""]);
		},
		TEST_TIMEOUT,
	);

	it(
		"fails closed when words that decide a git or gh action are computed or not plain",
		() => {
			expectAsks(
				[
					"git $SUB origin main",
					"git $(echo push)",
					"git ${X:-push}",
					'git "$@"',
					"git $OPT push",
					"git {push,} origin main",
					"git -c alias.p=$X p",
					"git checkout $BRANCH",
					"sudo $GIT push",
					"env $GIT push",
					"GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.p GIT_CONFIG_VALUE_0=push git p",
					"git --config-env=alias.p=V p",
					"alias g=git",
					"alias g='git push'",
					"gh $SUB create",
					"gh pr $ACTION 5",
					"gh api $ENDPOINT $ARGS",
					// round 2
					"git -c $KV p",
					"git switch $F x",
					"git branch $N",
					"git stash $S x",
					"git worktree $A ../wt",
					"git lfs $P origin main",
					"git subtree $P --prefix d origin main",
					"gh api repos/o/r/issues $ARGS",
					'gh api "$EP"',
					"alias p='sudo git push'",
					"alias g=/usr/bin/git",
					"alias g=gh",
					"export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.p GIT_CONFIG_VALUE_0=push; git p",
					"git -c include.path=x.cfg p",
					"{git,} push",
					"/usr/bin/gi? push",
					// round 3
					"git --frobnicate push",
					"echo push | xargs git",
					"echo create | xargs gh pr",
					"echo 'pr create -t t -b b' | xargs gh",
					"echo push | xargs -Ix git x",
					"echo 'git push' | xargs -I{} sh -c '{}'",
					"find . -exec git {} \\;",
					"parallel git ::: push",
					"GIT_CONFIG_GLOBAL=x.cfg git p",
					"GIT_CONFIG_SYSTEM=x.cfg git p",
					`GIT_CONFIG_PARAMETERS="'alias.p=push'" git p`,
					"git -c includeIf.onbranch:main.path=x.cfg p",
					"sudo $GH pr create -t t -b b",
					"env $GH api -X POST repos/o/r/labels",
					"echo 'git push' | xargs -I{} bash -c {}",
				],
				BROKEN,
			);
			expectAsks(
				[
					"git $sub",
					'Start-Process git -ArgumentList "push origin main"',
					"Start-Process git -ArgumentList push,origin",
					"Start-Process git -ArgumentList 'push','origin'",
					"Start-Process git -ArgumentList @('push')",
					'& ("git") push',
					"& (Get-Command git) push",
					"Set-Alias g git",
					// round 2
					"New-Alias g git",
					"sal g git",
					"nal g git",
					"Set-Alias -Name g -Value git",
					"$env:GIT_CONFIG_COUNT=1; $env:GIT_CONFIG_KEY_0='alias.p'; $env:GIT_CONFIG_VALUE_0='push'; git p",
					'& "`u{67}it" push',
				],
				BROKEN,
				psEvent,
			);
			expectAsks(
				[
					"git push origin $BRANCH",
					"find . -name x -exec git push \\;",
					"git -c alias.p='!git push' p",
				],
				`${OUTWARD}git push`,
			);
			expectSilent([
				'git commit -m "$MSG"',
				'git log --format="$FMT"',
				"git status $DIR",
				"git diff $BASE..HEAD",
				"gh pr view $N",
				"echo $HOME",
				"cd $DIR && git status",
				"alias ll='ls -l'",
				// round 2
				'git -C "$DIR" status',
				"GIT_CONFIG_NOSYSTEM=1 git status",
				'git stash push -m "$MSG"',
				'git worktree remove "$WT"',
				'git checkout -- "$FILE"',
				'gh api "repos/$O/$R/pulls"',
				"cp $SRC dest",
				'git log --format="$FMT" -n 5',
				"[[ -f x ]] && git status",
				// round 3
				"echo $X status",
				"GIT_DIR=$D git status",
				'GIT_SSH_COMMAND="$C" git fetch',
				"echo f | xargs rg x",
				"find . -name '*.js' -exec rg x {} \\;",
				"cp $SRC release",
			]);
			// Revision 2: unknown options before a deciding word, PowerShell
			// argument expressions, run-time config writes, runner command words,
			// alias cycles and depth.
			expectAsks(DECIDING_REV2.broken, BROKEN);
			expectAsks(DECIDING_REV2.aliasProblems, `${BROKEN} git alias`);
			expectAsks(DECIDING_REV2.brokenPs, BROKEN, psEvent);
			expectSilent(DECIDING_REV2.silent);
			// Revision 3: config across wrapper strings, computed aliases,
			// Start-Process placement, runner `git-<name>`, command-less parallel.
			expectAsks(DECIDING_REV3.broken, BROKEN);
			expectAsks(DECIDING_REV3.brokenPs, BROKEN, psEvent);
			expectAsks(DECIDING_REV3.outwardPs, `${OUTWARD}git push`, psEvent);
			// Revision 4: a computed word at the launcher-aware run position.
			expectAsks(REV4.computedRun, BROKEN);
			expectAsks(["Start-Process $GIT push"], BROKEN, psEvent);
		},
		TEST_TIMEOUT,
	);

	it(
		"runs a quoted script path with a fixed file name without asking",
		() => {
			expectSilent(SCRIPT_PATHS.silent);
			expectAsks(SCRIPT_PATHS.broken, BROKEN);
			expectAsks(SCRIPT_PATHS.outward, `${OUTWARD}git push`);
			expectSilent(SCRIPT_PATHS.silentPs, psEvent);
			expectAsks(SCRIPT_PATHS.brokenPs, BROKEN, psEvent);
		},
		TEST_TIMEOUT,
	);

	it(
		"reads a variable assigned once, literally and unconditionally in the same command, as its value",
		() => {
			expectSilent(LITERAL_VARIABLES.silent);
			expectAsks(LITERAL_VARIABLES.outward, `${OUTWARD}git push`);
			expectAsks(LITERAL_VARIABLES.broken, BROKEN);
		},
		TEST_TIMEOUT,
	);

	it(
		"decodes ANSI-C quoting, redirections and expanding bodies before matching",
		() => {
			expectAsks(
				[
					"git $'push'",
					"$'git' push",
					'$"git" push',
					"git push>/dev/null",
					"git push 2>&1",
					"git push</dev/null",
					"git>log push",
					"git push &>/dev/null",
					"echo ${X:-$(git push)}",
					'echo "${X:-$(git push)}"',
					"cat <<EOF\n$(git push)\nEOF",
					// round 2
					"$'\\x67it' push",
					"git $'\\160ush'",
					'echo $"$(git push)"',
					"git push > /dev/null",
					// round 3
					"$'\\u0067it' push",
					"$'\\U00000067it' push",
					"echo hi > $(git push)",
					"echo hi > >(git push)",
				],
				`${OUTWARD}git push`,
			);
			expectAsks(
				['Write-Output @"\n$(git push)\n"@'],
				`${OUTWARD}git push`,
				psEvent,
			);
			expectSilent([
				"git commit -m $'don\\'t push'",
				"git branch >out",
				"git status 2>&1",
				"cat <<'EOF'\n$(git push)\nEOF",
				"echo {a,b}",
				"git log --format='%(refname)'",
				// round 2
				"git branch > out",
				"git branch 2>/dev/null",
				"cat <<EOF\ndoesn't push\nEOF",
				"git checkout @{-1}",
				"gh api repos/{owner}/{repo}/pulls",
			]);
			expectSilent(
				[
					"Write-Output @'\n$(git push)\n'@",
					"git branch 2>$null",
					'Write-Output @"\ndon\'t push\n"@',
				],
				psEvent,
			);
			// Revision 2: arithmetic expansion is a computed word whose inner
			// substitutions are still inspected; an unclosed `$((` is a substitution.
			expectSilent(["echo $(( $(date +%s) - start ))", "echo $(( 1 + 2 ))"]);
			expectAsks(
				[
					"echo $(( $(git push) ))",
					"echo $((git push) )",
					"echo $(( `git push` ))",
				],
				`${OUTWARD}git push`,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"asks for stdin-fed shells only and lets shell reads through",
		() => {
			expectAsks(
				[
					'bash <<< "git push"',
					"sudo bash <<EOF\ngit push\nEOF",
					"bash < script.sh",
					"echo 'git push' | sudo bash",
					'timeout 60 bash <<< "git push"',
					"echo 'git push' | (bash)",
					"echo 'git push' | { bash; }",
					"echo 'git push' | sudo -u root bash",
					"echo 'git push' | env bash",
					"bash <(echo 'git push')",
					"echo 'git push' | bash -",
					"echo 'git push' | sh -s",
					// round 3
					"echo 'git push' | bash /dev/stdin",
					"echo 'git push' | bash /dev/fd/0",
					"echo 'git push' | doas bash",
					"echo 'git push' | command bash",
					"echo 'git push' | exec bash",
					"echo 'git push' | nohup bash",
					"echo 'git push' | time bash",
					"echo 'git push' | nice -n 5 bash",
					"echo 'git push' | stdbuf -o L bash",
					"echo 'git push' | setsid bash",
					"echo 'git push' | bash -help",
					"echo f | xargs bash",
				],
				BROKEN,
			);
			expectAsks(['bash -help -c "git push"'], `${OUTWARD}git push`);
			expectSilent([
				"bash --version",
				"sh --help",
				"pwsh --version",
				"pwsh -version",
				"pwsh -help",
				"pwsh -?",
				"cmd",
				"bash",
				"ls | grep bash",
				"ps aux | grep sh",
				"which bash",
				"bash script.sh",
			]);
			// Revision 2: more stdin feeds, precise launchers, stdin into wrapper
			// strings, and a computed positional powershell only when it is run.
			const piped = (cmd) => `echo 'git push' | ${cmd}`;
			expectAsks(
				[
					"echo 'git push' |& bash",
					piped("sudo --user root bash"),
					piped("sudo -Hu root bash"),
					"echo 'git push' > >(bash)",
					"echo x | tee >(bash)",
					"source <(echo 'git push')",
					". <(echo 'git push')",
					piped("source /dev/stdin"),
					piped("sudo --frobnicate bash"),
					piped("doas -u root bash"),
					piped("exec -a x bash"),
					piped("env -u X bash"),
					piped("env A=1 bash"),
					piped("time -o f bash"),
					piped("timeout -s KILL 60 bash"),
					"{ bash; } < script.sh",
					"( bash ) < script.sh",
					...["zsh", "dash", "ksh", "cmd", "powershell", "pwsh"].map(piped),
					piped("sudo --frobnicate x bash"),
					piped("bash -c bash"),
					piped("su -c bash"),
					piped("env -S bash"),
				],
				BROKEN,
			);
			expectAsks(
				[
					"Start-Process powershell $cmd",
					"Start-Process -FilePath powershell -ArgumentList $cmd",
					"saps powershell $cmd",
					"start powershell $cmd",
				],
				BROKEN,
				psEvent,
			);
			expectAsks(
				['start powershell "git push"', 'cmd /c start powershell "git push"'],
				`${OUTWARD}git push`,
			);
			expectSilent([
				"powershell -help",
				"powershell -?",
				"pwsh --help",
				"t PowerShell $x",
				"source ~/.bashrc",
			]);
			// Revision 3: wrappers that start a shell reading stdin.
			expectAsks(
				[
					"su",
					"su root",
					"runuser -l root",
					"sg grp",
					"script -q /dev/null",
					"sudo -s",
					"sudo -i",
					"doas -s",
					"flock /tmp/l bash",
				].map(piped),
				BROKEN,
			);
			expectSilent(["su root", "sudo -i"]);
			// Revision 4: flock / runuser -- run their command words.
			expectSilent(REV4.fedCommandsSilent);
			expectAsks(REV4.fedShells.map(piped), BROKEN);
		},
		TEST_TIMEOUT,
	);

	it(
		"asks when a git or gh word sits where the hook cannot classify it",
		() => {
			expectAsks(
				[
					"echo push | xargs sudo git",
					"echo push | xargs env git",
					"echo push | xargs timeout 60 git",
					"echo push | parallel sudo git",
					"echo create | xargs sudo gh pr",
					"mytool git",
					"npm exec gh",
				],
				BROKEN,
			);
			expectAsks(["Invoke-Thing git"], BROKEN, psEvent);
			expectSilent([
				"which git",
				"type git",
				"command -v git",
				"rg git src",
				"echo git",
				"man git",
				"git help git",
				"ls git",
				"cd git",
				"sudo git",
			]);
			expectSilent(["Get-Command git", "Write-Host gh"], psEvent);
			// Revision 4: exact run position, wrapper-analysed words, PowerShell
			// assignments, `git-<name>` as a plain program name.
			expectSilent(REV4.placedSilent);
			expectSilent(REV4.placedSilentPs, psEvent);
			expectAsks(REV4.unplaced, BROKEN);
			expectAsks(["iex 'Invoke-Thing git'"], BROKEN, psEvent);
			expectAsks(
				["rg git push", "flock /tmp/l git push"],
				`${OUTWARD}git push`,
			);
			expectAsks(["$b = git push"], `${OUTWARD}git push`, psEvent);
		},
		TEST_TIMEOUT,
	);

	it(
		"gives no opinion on a git or gh word passed to an interpreter's script file (odin#26)",
		() => {
			const helper = join(ROOT, "skills", "_shared", "skill-context.mjs");
			const call = `node ${quoted(helper)} now git`;
			expectSilent([...INTERPRETER_SCRIPTS.silent, call, `${call}; cat x.md`]);
			expectSilent([call, `${call}; cat x.md`], psEvent);
			expectAsks(INTERPRETER_SCRIPTS.outward, `${OUTWARD}git push`);
			expectAsks(INTERPRETER_SCRIPTS.broken, BROKEN);
		},
		TEST_TIMEOUT,
	);

	it(
		"gives no opinion on any skill's own helper call unless it goes outward (odin#26)",
		() => {
			const calls = skillHelperCalls();
			expect(calls.length).toBeGreaterThan(20);
			expect(calls.some((c) => c.endsWith('skill-context.mjs" now git'))).toBe(
				true,
			);
			// W4-T1 T6: calls that live only in a references/ file are collected too.
			for (const onlyInReferences of [
				"/_shared/jscpd-merge.mjs",
				"/_helpers/boundary-pairs.mjs",
			])
				expect(calls.some((c) => c.includes(onlyInReferences))).toBe(true);
			// Round 2 CV7: a skill's own `_helpers/` call writing to the scratchpad.
			expect(
				calls.some(
					(c) =>
						c.includes("/_helpers/layer-rules.mjs") &&
						c.includes(`> ${SCRATCHPAD}/`),
				),
			).toBe(true);
			expectSilent(calls.filter((c) => !OUTWARD_CALL.test(c)));
			expectAsks(
				calls.filter((c) => OUTWARD_CALL.test(c)),
				OUTWARD,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"asks for git commit off an approved branch",
		() => {
			expectAsksInEach(
				[FX.main, FX.x, FX.y, FX.det, FX.unborn],
				"git commit -m x",
				COMMIT_GATE,
			);
			expectAsks(
				[
					"git commit --amend --no-edit",
					"git -c user.name=x commit -m x",
					"git -c alias.ci=commit ci -m x",
				],
				COMMIT_GATE,
				in_(FX.main),
			);
			expectAsks(["git commit -m x"], COMMIT_GATE, psIn(FX.main));
			expectSilent(
				["git commit -m x", 'git commit -m "do not git push"'],
				in_(FX.ok),
			);
			expectSilent(["git status"], in_(FX.main));
			expectAsksInEach(
				[FX.ok, FX.main],
				"git commit -m x && git push",
				`${OUTWARD}git push`,
			);
			// S2 revision 1: HEAD movers, git-commit, same-named tag, git booleans,
			// only `git commit` gated.
			expectAsks(S2_REV1.gateAtOk, COMMIT_GATE, in_(FX.ok));
			expectAsks(S2_REV1.gateAtMain, COMMIT_GATE, in_(FX.main));
			expectSilent(["git-commit -m x"], in_(FX.ok));
			expectSilent(["git commit -m x"], in_(FX.tagged));
			expectSilent(["git commit -m x"], in_(FX.yes));
			expectSilent(S2_REV1.silentAtMain, in_(FX.main));
			// S2 revision 2 pin: bisect moves HEAD.
			expectAsks(
				["git bisect reset && git commit -m x"],
				COMMIT_GATE,
				in_(FX.ok),
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"reads the branch where the commit runs",
		() => {
			const ok = quoted(FX.ok);
			const main = quoted(FX.main);
			expectSilent(
				[
					`cd ${ok} && git commit -m x`,
					`git -C ${ok} commit -m x`,
					`pushd ${ok} && git commit -m x`,
				],
				in_(FX.plain),
			);
			expectSilent([`Set-Location ${ok}; git commit -m x`], psIn(FX.plain));
			expectSilent(["cd sub && git commit -m x"], in_(FX.ok));
			expectAsks(
				[
					`git -C ${main} commit -m x`,
					`cd ${main} && git commit -m x`,
					"git switch main && git commit -m x",
					"git checkout feat/ok && git commit -m x",
				],
				COMMIT_GATE,
				in_(FX.ok),
			);
			expectAsks(
				[
					"cd $D && git commit -m x",
					'git -C "$D" commit -m x',
					"GIT_DIR=x git commit -m x",
					"git --git-dir=x commit -m x",
				],
				BROKEN,
				in_(FX.ok),
			);
			// S2 revision 1: only a plain top-level directory change is followed.
			expectAsks(S2_REV1.brokenAtMain, BROKEN, in_(FX.main));
			expectAsks(S2_REV1.brokenAtOk, BROKEN, in_(FX.ok));
			expectAsks(S2_REV1.brokenPsAtOk, BROKEN, psIn(FX.ok));
			expectAsks(S2_REV1.gateFollowed, COMMIT_GATE, in_(FX.ok));
			expectAsks([`sl ${main}; git commit -m x`], COMMIT_GATE, psIn(FX.ok));
			expectSilent(S2_REV1.silentFollowed, in_(FX.main));
			expectSilent(S2_REV1.silentPsAtPlain, psIn(FX.plain));
			// S2 revision 2: refused cd, whole-word directory names, pins.
			expectAsks(S2_REV2.refusedCd, BROKEN, in_(FX.main));
			expectAsks(S2_REV2.refusedCd, BROKEN, psIn(FX.main));
			expectSilent(S2_REV2.wholeWordSilent, in_(FX.ok));
			expectAsks(S2_REV2.brokenAtMain, BROKEN, in_(FX.main));
			expectAsks(S2_REV2.brokenPsAtMain, BROKEN, psIn(FX.main));
			expectAsks(S2_REV2.brokenAtOk, BROKEN, in_(FX.ok));
			expectAsks(S2_REV2.brokenPsAtOk, BROKEN, psIn(FX.ok));
			expectSilent(S2_REV2.silentAtOk, in_(FX.ok));
			expectSilent(S2_REV2.silentAtMain, in_(FX.main));
		},
		TEST_TIMEOUT,
	);

	it(
		"asks before any command touches the approval marker",
		() => {
			expectAsks(
				[
					"git config branch.feat/x.odinApproved true",
					"git config --unset branch.main.odinApproved",
					"git config --bool branch.main.ODINAPPROVED yes",
					`echo '[branch "main"] odinApproved = true' >> .git/config`,
					"git -c branch.main.odinApproved=true commit -m x",
				],
				MARKER,
				in_(FX.ok),
			);
			expectAsks(
				["git config branch.main.odinApproved true"],
				MARKER,
				psIn(FX.ok),
			);
			expectSilent(["git config --get user.name"], in_(FX.ok));
			// S2 revision 1: decoded spellings, computed `git config` arguments,
			// precedence (marker before gate, outward before marker).
			expectAsks(S2_REV1.markerSpellings, MARKER, in_(FX.ok));
			expectAsks(S2_REV1.markerComputed, BROKEN, in_(FX.ok));
			expectAsks(
				["git -c branch.main.odinApproved=true commit -m x"],
				MARKER,
				in_(FX.main),
			);
			expectAsks(
				["git push; git config branch.x.odinApproved true"],
				`${OUTWARD}git push`,
				in_(FX.ok),
			);
			// S2 revision 2: git config through an inline alias or git-config.
			expectAsks(S2_REV2.markerThroughAlias, BROKEN, in_(FX.ok));
		},
		TEST_TIMEOUT,
	);

	it(
		"W4 fix 1 B: asks before any git config call that can write; reads stay unasked",
		() => {
			expectAsks(CONFIG_CALLS.writes, CONFIG_WRITE, in_(FX.ok));
			expectSilent(CONFIG_CALLS.reads, in_(FX.ok));
			expectAsks(CONFIG_CALLS.psWrites, CONFIG_WRITE, psIn(FX.ok));
			expectSilent(CONFIG_CALLS.psReads, psIn(FX.ok));
			expectAsks(
				[...CONFIG_CALLS.computed, ...CONFIG_CALLS.runtime],
				BROKEN,
				in_(FX.ok),
			);
			// The marker keeps its own reason; an outward action outranks both.
			expectAsks(
				[
					"git config branch.main.odinApproved true",
					"git config -- branch.x.odinApproved true --get",
					"git config --get branch.x.odinApproved",
				],
				MARKER,
				in_(FX.ok),
			);
			expectAsks(
				["git push; git config --rename-section scratch odin"],
				`${OUTWARD}git push`,
				in_(FX.ok),
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"W4 fix 1 D: asks before an Edit or Write tool writes into a git folder",
		() => {
			for (const tool of FILE_TOOLS) {
				expectAsks(FILE_WRITES.inside, GIT_WRITE, fileEvent(tool));
				expectSilent(FILE_WRITES.outside, fileEvent(tool));
			}
			// A worktree's gitdir, and a separate git dir only git can name.
			expectAsks(
				[`${GIT_FOLDERS.wtGit}/HEAD`],
				GIT_WRITE,
				fileEvent("Edit", GIT_FOLDERS.wt),
			);
			expectSilent(
				[`${GIT_FOLDERS.wt}/f.txt`],
				fileEvent("Edit", GIT_FOLDERS.wt),
			);
			expectAsks(
				[
					`${GIT_FOLDERS.sepGit}/config`,
					`${GIT_FOLDERS.sepGit}/hooks/pre-commit`,
				],
				GIT_WRITE,
				fileEvent("Write", GIT_FOLDERS.sep),
			);
			expectSilent(
				[`${GIT_FOLDERS.sep}/f.txt`],
				fileEvent("Write", GIT_FOLDERS.sep),
			);
			// A broken event asks broken.
			expectAsks(
				[
					JSON.stringify({ tool_name: "Edit", tool_input: {}, cwd: FX.ok }),
					JSON.stringify({ tool_name: "Write", tool_input: { file_path: 3 } }),
					JSON.stringify({ tool_name: "NotebookEdit", cwd: FX.ok }),
				],
				BROKEN,
				rawEvent,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"W4 fix 1 C: asks before a shell command writes into a git folder",
		() => {
			expectAsks(SHELL_WRITES.writes, GIT_WRITE, in_(FX.ok));
			expectSilent(SHELL_WRITES.silent, in_(FX.ok));
			expectAsks(SHELL_WRITES.psWrites, GIT_WRITE, psIn(FX.ok));
			expectSilent(SHELL_WRITES.psSilent, psIn(FX.ok));
			expectAsks(SHELL_WRITES.broken, BROKEN, in_(FX.ok));
			// The real git folders: a separate git dir, and a worktree's gitdir.
			expectAsks(
				[
					"echo x >> ../sep-gitdir/config",
					`echo x >> ${GIT_FOLDERS.sepGit}/hooks/x`,
				],
				GIT_WRITE,
				in_(GIT_FOLDERS.sep),
			);
			expectAsks(["echo x >> HEAD"], GIT_WRITE, in_(GIT_FOLDERS.sepGit));
			expectSilent(["echo x > out.txt"], in_(GIT_FOLDERS.sep));
			expectSilent(["echo x > out.txt"], in_(GIT_FOLDERS.wt));
			// The marker keeps its own reason.
			expectAsks(
				[`echo '[branch "main"] odinApproved = true' >> .git/config`],
				MARKER,
				in_(FX.ok),
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"fails closed when the commit branch cannot be read",
		() => {
			// A folder in no repository uses no odin: a commit there runs unasked.
			expectSilent(["git commit -m x"], in_(FX.plain));
			const repos = [FX.missing];
			expectAsksInEach(repos, "git commit -m x", BROKEN);
			const slow = repos.filter((cwd) => {
				const started = Date.now();
				runHook(bashEvent("git commit -m x", { cwd }));
				return Date.now() - started >= scaled(2_000);
			});
			expect.soft(slow).toEqual([]);
			// S2 revision 1: distinct diagnostics; bounded git work (D13).
			const emptyPath = { env: { ...process.env, PATH: "", Path: "" } };
			const failures = [
				brokenWithFailure(
					"no cwd",
					JSON.stringify({
						tool_name: "Bash",
						tool_input: { command: "git commit -m x" },
					}),
					"no cwd",
					{ cwd: FX.ok },
				),
				brokenWithFailure(
					"PATH empty",
					bashEvent("git commit -m x"),
					"git could not run",
					emptyPath,
				),
			].filter(Boolean);
			expect.soft(failures).toEqual([]);
			expectAsks([S2_REV1.manyCommits], COMMIT_GATE, in_(FX.main));
			expectSilent([S2_REV1.manyCommits], in_(FX.ok));
			const timings = [FX.main, FX.ok].map((cwd) =>
				decisionMs(bashEvent(S2_REV1.manyCommits, { cwd })),
			);
			expect.soft(timings.filter((ms) => ms >= scaled(2_000))).toEqual([]);
			expectAsks([S2_REV1.nineDirs], BROKEN, in_(FX.ok));
			// S2 revision 2: entry point without a script path; pins for the
			// 64-git-word bound and the spent git budget.
			const imported = importedHookAsk(bashEvent("git push"));
			expect.soft(imported).toContain(`${OUTWARD}git push`);
			expect
				.soft(
					brokenWithFailure(
						"65 git words",
						bashEvent(S2_REV2.crowded),
						"more than 64 git invocations",
					),
				)
				.toBeNull();
			// `headState` after the git time budget is spent (a child process).
			expect
				.soft(gitBranchCall("headState", FX.ok, 0))
				.toContain("git could not run");
		},
		TEST_TIMEOUT,
	);

	it(
		"W4 fix 1 A: a clone with git config odin.maturity=prototype still asks on a commit off an unapproved branch",
		() => {
			expectAsks(
				["git commit -m x", "git commit --amend --no-edit"],
				COMMIT_GATE,
				in_(SOLO.main),
			);
			expectAsks(["git commit -m x"], COMMIT_GATE, psIn(SOLO.main));
			expectAsksInEach(
				[SOLO.det, SOLO.unborn, SOLO.standard],
				"git commit -m x",
				COMMIT_GATE,
			);
			// Nor does a global git config.
			const global = `${FX.root}/solo-global.gitconfig`;
			writeFileSync(global, "[odin]\n\tmaturity = prototype\n");
			const env = { ...process.env, GIT_CONFIG_GLOBAL: global };
			const { stdout } = runHook(
				bashEvent("git commit -m x", { cwd: FX.main }),
				[],
				{ env },
			);
			expect.soft(stdout).toContain(COMMIT_GATE);
			// A config git cannot parse still asks broken.
			expectAsks(["git commit -m x"], BROKEN, in_(SOLO.unreadable));
			// odin.maturity is an ordinary key: reading it is no ask, and setting
			// it at run time relaxes nothing.
			expectSilent(
				["git config --get odin.maturity", "git config odin.maturity"],
				in_(FX.ok),
			);
			expectAsks(
				["git -c odin.maturity=prototype commit -m x"],
				COMMIT_GATE,
				in_(FX.main),
			);
			// Approving main once lets a commit on main through, as for any branch.
			expectSilent(
				["git commit -m x", "git commit --amend --no-edit"],
				in_(SOLO.approvedMain),
			);
			expectSilent(["git commit -m x"], psIn(SOLO.approvedMain));
			// Everything else still asks.
			expectAsks(["git push"], `${OUTWARD}git push`, in_(SOLO.approvedMain));
			expectAsks(["gh pr create"], OUTWARD, in_(SOLO.approvedMain));
			// The approval is read where each commit runs.
			expectAsks(
				[`git -C ${quoted(FX.main)} commit -m x`],
				COMMIT_GATE,
				in_(SOLO.approvedMain),
			);
			// Round 2 R1: only the repository's own config approves a branch. A
			// global config approving main approves nothing.
			const approving = `${FX.root}/r1-global.gitconfig`;
			writeFileSync(approving, '[branch "main"]\n\todinApproved = true\n');
			const r1 = runHook(bashEvent("git commit -m x", { cwd: FX.main }), [], {
				env: { ...process.env, GIT_CONFIG_GLOBAL: approving },
			});
			expect.soft(r1.stdout).toContain(COMMIT_GATE);
			// Nor does a file the repository config includes (seam 1).
			expectAsks(["git commit -m x"], COMMIT_GATE, in_(SOLO.included));
		},
		TEST_TIMEOUT,
	);

	it(
		"W4 fix 1 round 2 R3 and R5: only exact device names are exempt; Windows names and a linked .git name the git folder",
		() => {
			const sep = FX.ok.startsWith("/") ? "" : "/";
			const viaDev = `/dev/..${sep}${FX.ok}/.git/config`;
			expectAsks([`echo x >> ${viaDev}`], GIT_WRITE, in_(FX.ok));
			expectAsks([viaDev], GIT_WRITE, fileEvent("Edit"));
			expectSilent([
				"echo x > /dev/null",
				"echo x > /dev/stdout",
				"echo x > /dev/stderr",
				"echo x > /dev/tty",
				"echo x > /dev/fd/3",
				"echo x > NUL",
				"echo x > con",
			]);
			// R5: Windows names and a linked .git still name the git folder.
			expectAsks(
				[
					"echo x >> 'GIT~1/config'",
					"echo x >> 'git~2/hooks/x'",
					"echo x >> '.git::$INDEX_ALLOCATION/config'",
					"echo x >> '.git:stream/config'",
					"echo x >> 'GIT~1:stream/config'",
				],
				GIT_WRITE,
				in_(FX.ok),
			);
			expectAsks(
				[
					`${FX.ok}/GIT~1/config`,
					`${FX.ok}/git~2/hooks/x`,
					`${FX.ok}/.git::$INDEX_ALLOCATION/config`,
					`${FX.ok}/.git:stream/config`,
					`${FX.ok}/GIT~1:stream/config`,
				],
				GIT_WRITE,
				fileEvent("Write"),
			);
			// A drive prefix is no ADS suffix, and look-alikes stay plain names.
			expectSilent(
				[`${FX.ok}/src/a.ts`, `${FX.ok}/git~x/a`, `${FX.ok}/.gitx:y/a`],
				fileEvent("Write"),
			);
			// The junction, and the folder it points to.
			expectAsks(
				["echo x >> .git/config", "echo x >> ../jx-store/config"],
				GIT_WRITE,
				in_(JUNCTION.repo),
			);
			expectAsks(
				[`${JUNCTION.store}/config`, `${JUNCTION.store}/hooks/pre-commit`],
				GIT_WRITE,
				fileEvent("Edit", JUNCTION.repo),
			);
			expectSilent(["echo x > out.txt"], in_(JUNCTION.repo));
			expectSilent(
				[`${JUNCTION.repo}/f.txt`],
				fileEvent("Edit", JUNCTION.repo),
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"W4 fix 1 round 2 R2 and R4: any command but a known reader writes the arguments that point into a git folder, where the hook can follow it",
		() => {
			expectAsks(ARGUMENT_WRITES.asks, GIT_WRITE, in_(FX.ok));
			expectAsks(ARGUMENT_WRITES.broken, BROKEN, in_(FX.ok));
			expectAsks(ARGUMENT_WRITES.psAsks, GIT_WRITE, psIn(FX.ok));
			expectAsks(ARGUMENT_WRITES.psBroken, BROKEN, psIn(FX.ok));
			expectSilent(ARGUMENT_WRITES.silent, in_(FX.ok));
			expectSilent(ARGUMENT_WRITES.psSilent, psIn(FX.ok));
			// Reading the marker still asks for the marker, never as a write.
			expectAsks(["rg odinApproved .git/config"], MARKER, in_(FX.ok));
			// A separate git dir is found by its resolved path too.
			expectAsks(
				["rm ../sep-gitdir/config", `node x.mjs ${GIT_FOLDERS.sepGit}/HEAD`],
				GIT_WRITE,
				in_(GIT_FOLDERS.sep),
			);
			// No fenced shell snippet in skills/** reads as a write into .git.
			const snippets = skillShellSnippets();
			expect(snippets.length).toBeGreaterThan(20);
			const writes = snippets.filter(({ mode, command }) =>
				runHook(
					JSON.stringify({
						tool_name: mode,
						tool_input: { command },
						cwd: FX.ok,
					}),
				).stdout.includes(GIT_WRITE),
			);
			expect.soft(writes).toEqual([]);
			// R4: a write whose directory the hook cannot follow asks broken.
			expectAsks(
				[
					"env -C .git tee -a config < x",
					"env -C.git tee -a config < x",
					"env --chdir=.git tee -a config < x",
					"env --chdir .git sed -i 1d config",
					"sudo -D .git tee -a config < x",
					"sudo --chdir=.git tee -a config < x",
					"parallel --workdir sub tee config ::: a",
					"cd .git && cd .. && cd - && tee -a config < x",
					"cd .git && cd .. && cd ~- && tee -a config < x",
					"pushd .git && pushd /tmp && pushd +1 && tee -a config < x",
					"pushd .git && pushd /tmp && pushd -1 && tee -a config < x",
					"pushd .git && popd && tee -a config < x",
					'cd "$X" && sed -i 1d config',
					'cd "$X$(git rev-parse --show-toplevel)" && pnpm test > out.log',
					'cd "$(git rev-parse --show-toplevel)/sub" && pnpm test > out.log',
					'cd "$(git rev-parse --git-dir)" && pnpm test > out.log',
				],
				BROKEN,
				in_(FX.ok),
			);
			expectAsks(
				[
					"Start-Process -WorkingDirectory .git -FilePath tee -ArgumentList config",
					"Start-Process -Wo .git -FilePath tee -ArgumentList config",
					"Set-Location .git && Set-Location .. && Set-Location - && Set-Content config x",
					"Set-Location .git && sl .. && sl - && Set-Content config x",
					"Push-Location .git && Pop-Location && Set-Content config x",
				],
				BROKEN,
				psIn(FX.ok),
			);
			// A redirection is opened by the shell, where the shell is.
			expectSilent(["env -C .git true > out.txt"], in_(FX.ok));
			// The repository top is followed.
			expectSilent(
				[
					'cd "$(git rev-parse --show-toplevel)" && pnpm test > out.log',
					"cd $(git rev-parse --show-toplevel) && pnpm test > out.log",
				],
				in_(`${FX.ok}/sub`),
			);
			expectAsks(
				['cd "$(git rev-parse --show-toplevel)" && echo x >> .git/config'],
				GIT_WRITE,
				in_(`${FX.ok}/sub`),
			);
			expectSilent(
				["Set-Location (git rev-parse --show-toplevel); pnpm test > out.log"],
				psIn(`${FX.ok}/sub`),
			);
			// Outside any repository there is no top to follow.
			expectAsks(
				['cd "$(git rev-parse --show-toplevel)" && pnpm test > out.log'],
				BROKEN,
				in_(FX.plain),
			);
			// Push-Location to a literal folder is followed.
			expectAsks(
				["Push-Location .git; Set-Content config x"],
				GIT_WRITE,
				psIn(FX.ok),
			);
			// W4 CR2 G2: a `cd` that may have failed leaves both places open.
			for (const { cases, prefix, event } of FAILED_CD) {
				if (prefix === null) expectSilent(cases, event);
				else expectAsks(cases, prefix, event);
			}
		},
		TEST_TIMEOUT,
	);

	it(
		"W4 fix 1 round 2 CV1-CV5: git config option tables, redirection forms, the .git pointer file, a common dir, and silent odin state",
		() => {
			expectAsks(
				FLAGS.map((f) => `git config ${f} a.b c`),
				CONFIG_WRITE,
				in_(FX.ok),
			);
			expectSilent(
				[
					...VALUE_OPTIONS.map((v) => `git config ${v} X a.b`),
					"git config --type bool core.bare",
					"git config --file .gitmodules submodule.x.path",
					"git config --default x a.b",
				],
				in_(FX.ok),
			);
			// CV2: every redirection form.
			expectAsks(
				[
					"echo x >& .git/config",
					"echo x >&.git/config",
					"cat <> .git/config",
					"echo x &>> .git/config",
					"cd .git && echo x > f",
				],
				GIT_WRITE,
				in_(FX.ok),
			);
			// An fd is not a file.
			expectSilent(["cd .git && echo x >&2"], in_(FX.ok));
			// CV3: a linked worktree's `.git` file.
			for (const tool of ["Edit", "Write"])
				expectAsks(
					[`${GIT_FOLDERS.wt}/.git`],
					GIT_WRITE,
					fileEvent(tool, GIT_FOLDERS.wt),
				);
			expectAsks(["echo 'gitdir: /x' > .git"], GIT_WRITE, in_(GIT_FOLDERS.wt));
			// CV4: the common dir of a separate-git-dir clone's worktree.
			const { sepGit, sepWt, sep, wt } = GIT_FOLDERS;
			const commonDir = [`${sepGit}/config`, `${sepGit}/worktrees/sep-wt/HEAD`];
			expectAsks(
				[`echo x >> ${commonDir[0]}`, `echo x >> ${commonDir[1]}`],
				GIT_WRITE,
				in_(sepWt),
			);
			expectAsks(commonDir, GIT_WRITE, fileEvent("Edit", sepWt));
			// CV5: odin's own state, and a path outside any git folder.
			const outside = `${tmpdir().replaceAll("\\", "/")}/odin-cv5-out.txt`;
			const silentFrom = [
				[wt, `${FX.main}/.git/worktrees/wt/odin/pr-body.md`],
				[sep, `${sepGit}/odin/x`],
				[FX.ok, outside],
				[sep, outside],
			];
			for (const [cwd, path] of silentFrom) {
				expectSilent([path], fileEvent("Write", cwd));
				expectSilent([`echo x > ${path}`], in_(cwd));
			}
			// odin#33: the helper calls a deep review makes (SKILL.md Steps 1.4 and 1.7,
			// and the Step 3 boundary-pairs call in references/high-signal-mode.md),
			// at the manifest review-range really writes, are silent in a main
			// checkout and a linked worktree; the same calls at a bare
			// .git/code-review-files.json still ask.
			const helper = `node "${ROOT}/skills/deep-review/_helpers/`;
			const reviewCalls = (m) => [
				`${helper}assemble-review-patches.mjs" "${m}"`,
				`${helper}review-signal.mjs" --manifest "${m}" --depth full`,
				`${helper}boundary-pairs.mjs" --manifest "${m}"`,
			];
			for (const cwd of [FX.main, wt]) {
				const manifest = spawnSync(
					"node",
					[`${ROOT}/skills/deep-review/_helpers/review-range.mjs`, "working"],
					{ cwd, encoding: "utf8" },
				).stdout.match(/^changed_files_manifest:\s+(.+)$/m)?.[1];
				expect(manifest).toMatch(/\/odin\/code-review-files\.json$/);
				expectSilent(reviewCalls(manifest), in_(cwd));
			}
			expectAsks(
				[
					...reviewCalls(".git/code-review-files.json"),
					"echo {} > .git/code-review-files.json",
				],
				GIT_WRITE,
				in_(FX.ok),
			);
		},
		TEST_TIMEOUT,
	);

	it.each(ROUND3)("W4 fix 1 round 3 $name", runCheckItem, TEST_TIMEOUT);

	it.each(METHOD_CALLS)(
		"W4 fix 1 PS method-call blocker $name",
		runCheckItem,
		TEST_TIMEOUT,
	);
});

describe("odin clean --apply (Q6 C)", () => {
	it(
		"pin: odin clean is local, never an outward action: no opinion in any spelling",
		() => {
			expectSilent([
				"odin clean",
				"odin clean --apply",
				"odin clean --apply --older-than 48",
				"odin clean --older-than 1 --apply",
				"./bin/odin clean --apply",
				"node ./bin/odin clean --apply",
				'node "C:\\tools\\odin\\bin\\odin" clean --apply',
				"bin/odin.cmd clean --apply",
				"cd x && odin clean --apply",
				'bash -c "odin clean --apply"',
			]);
			expectSilent(["node bin/odin clean --apply"], psEvent);
		},
		TEST_TIMEOUT,
	);
});

describe("odin map publish --apply (W3c S4c)", () => {
	it(
		"pin: odin map publish --apply asks, in every spelling the tokenizer recognises",
		() => {
			expectAsks(
				[
					"odin map publish roadmap --apply",
					"odin map publish --apply roadmap --repo acme/app",
					"./bin/odin map publish roadmap --apply",
					"node ./bin/odin map publish roadmap --apply",
					"node C:/tools/odin/bin/odin map publish roadmap --repo a/b --apply",
					'node "C:\\tools\\odin\\bin\\odin" map publish roadmap --apply',
					"bin/odin.cmd map publish roadmap --apply",
					"cd x && odin map publish roadmap --apply",
					'bash -c "odin map publish roadmap --apply"',
				],
				`${OUTWARD}odin map publish --apply`,
			);
			expectAsks(
				["node bin/odin map publish roadmap --apply"],
				`${OUTWARD}odin map publish --apply`,
				psEvent,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"pin: map check, map sync, import-map and a dry-run map publish are not asked about",
		() => {
			expectSilent([
				"odin map check roadmap",
				"odin map sync roadmap --repo acme/app",
				"node bin/odin map sync roadmap",
				"odin import-map --effort roadmap --milestone v1",
				"odin map publish roadmap",
				"node ./bin/odin map publish roadmap --repo acme/app",
				"odin board --map roadmap --text",
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"fail closed (W3 F1 Q27, Q29): computed subcommand words are broken, with or without a visible --apply",
		() => {
			expectAsks(
				[
					"odin $CMD",
					"odin $CMD --apply",
					"odin map $S $F",
					"odin map $S roadmap",
					"odin $(echo map) publish roadmap",
					"node bin/odin $SUB roadmap",
				],
				`${BROKEN} odin runs a computed subcommand`,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"fail closed (W3 F1 Q29): a computed argument and a joined --apply= on map publish",
		() => {
			expectAsks(
				["odin map publish roadmap $FLAGS", "odin map publish $(cat f)"],
				`${BROKEN} odin map publish has a computed argument`,
			);
			expectAsks(
				["odin map publish roadmap --apply=true"],
				`${OUTWARD}odin map publish --apply`,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"fail closed (W3 F1 Q27, Q29): xargs and parallel supply odin's arguments at run time",
		() => {
			expectAsks(
				[
					"echo roadmap | xargs odin map publish",
					"echo x | xargs -n1 odin.cmd evidence",
					"echo x | xargs odin board",
					"parallel odin map publish {} ::: a b",
				],
				BROKEN,
			);
			// A visible write flag still asks; the outward reason outranks the broken one.
			expectAsks(
				[
					"echo roadmap | xargs odin map publish --apply",
					"parallel odin map publish {} --apply ::: a b",
				],
				`${OUTWARD}odin map publish --apply`,
			);
		},
		TEST_TIMEOUT,
	);
});

describe("odin evidence --post (W3 F1 Q28)", () => {
	it(
		"pin: odin evidence --post asks as outward; it upserts a PR comment",
		() => {
			expectAsks(
				[
					"odin evidence --base main --head HEAD --post",
					"node ./bin/odin evidence --post --base main --head HEAD --pr 4",
					'bash -c "odin evidence --base main --head HEAD --post"',
				],
				`${OUTWARD}odin evidence --post`,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"pin: odin evidence without --post is not asked about",
		() => {
			expectSilent([
				"odin evidence --base main --head HEAD",
				"odin evidence --base main --head HEAD --out card.md",
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"fail closed (W3 F1 Q29): a computed argument on odin evidence may hide --post",
		() => {
			expectAsks(
				[
					"odin evidence --base main --head HEAD $EXTRA",
					"odin evidence --base main $(cat args)",
				],
				`${BROKEN} odin evidence has a computed argument`,
			);
		},
		TEST_TIMEOUT,
	);
});

describe("a computed word followed by an odin write (W3 F6 B1)", () => {
	const FOLLOWED = `${BROKEN} a computed word is followed by an outward git, gh or odin action`;

	it(
		"fail closed: a computed word followed by an outward odin call asks",
		() => {
			expectAsks(
				[
					'node "$ODIN_BIN" map publish --apply',
					'node "${CLAUDE_PLUGIN_ROOT}/bin/odin" evidence --post --pr 3',
				],
				FOLLOWED,
			);
			expectAsks(["node $env:ODIN_BIN map publish --apply"], FOLLOWED, psEvent);
		},
		TEST_TIMEOUT,
	);

	it(
		"pin: a computed word followed by an odin read, a dry run or other words is not asked about",
		() => {
			expectSilent([
				'node "$ODIN_BIN" map publish',
				'node "$ODIN_BIN" status',
				// W4 fix 1 C: `cp "$A" "$B"` now asks (a computed write target).
				'diff "$A" "$B"',
				'echo "$X" evidence',
			]);
		},
		TEST_TIMEOUT,
	);
});

describe("odin cross run (W3 F6 B3)", () => {
	it(
		"pin: odin cross run asks as outward, whatever its arguments, computed ones included",
		() => {
			expectAsks(
				[
					"odin cross run",
					"odin cross run --packet p.md",
					"node ./bin/odin cross run --packet p.md --worktree wt",
					"odin cross run $ARGS",
					"odin cross run --packet $(cat f)",
				],
				`${OUTWARD}odin cross run`,
			);
			expectAsks(
				["odin.cmd cross run --packet p.md"],
				`${OUTWARD}odin cross run`,
				psEvent,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"pin: cross packet, ingest, schema and a bare cross are not asked about",
		() => {
			expectSilent([
				"odin cross packet --out p.md",
				"odin cross ingest reply.json",
				"odin cross schema",
				"odin cross",
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"fail closed: xargs odin cross run still asks; a computed word before it asks",
		() => {
			// The runner's broken reason (RUN_TARGETS) is outranked by the outward
			// one, as for `xargs odin map publish --apply`.
			expectAsks(["xargs odin cross run"], `${OUTWARD}odin cross run`);
			expectAsks(
				["echo x | xargs odin cross"],
				`${BROKEN} xargs supplies the arguments of odin at run time`,
			);
			expectAsks(
				['node "$ODIN_BIN" cross run --packet p.md'],
				`${BROKEN} a computed word is followed by an outward git, gh or odin action`,
			);
		},
		TEST_TIMEOUT,
	);
});

describe("Start-Process running odin (W3 F6 B2)", () => {
	it(
		"pin: -ArgumentList straight after odin is read as odin's words, like git's",
		() => {
			expectAsks(
				[
					"Start-Process odin.cmd -ArgumentList 'map publish x --apply'",
					"Start-Process -FilePath odin.cmd -ArgumentList 'map','publish','--apply'",
				],
				`${OUTWARD}odin map publish --apply`,
				psEvent,
			);
			expectAsks(
				["Start-Process odin -ArgumentList 'evidence','--post'"],
				`${OUTWARD}odin evidence --post`,
				psEvent,
			);
			expectSilent(
				["Start-Process odin.cmd -ArgumentList 'status --all'"],
				psEvent,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"fail closed: -ArgumentList placed apart from the odin word is broken",
		() => {
			expectAsks(
				[
					"Start-Process -ArgumentList 'map publish --apply' -FilePath odin",
					"start -ArgumentList status odin.cmd",
				],
				`${BROKEN} Start-Process passes -ArgumentList apart from odin`,
				psEvent,
			);
		},
		TEST_TIMEOUT,
	);
});
