// tests/approve-outward-unknown-parts.test.mjs: the outward-action hook
// (hooks/approve-outward-actions.mjs) on a command it cannot read in full. An unknown
// part alone is no reason to ask: it asks when the readable text names a protected place
// (a git folder, Claude Code configuration, a hooks folder) or an outward action. Each
// group comes with the asks next to it that must stay.
// Seam: the hook's decision function; one case goes through the hook process.
//
//   node node_modules/vitest/vitest.mjs run tests/approve-outward-unknown-parts.test.mjs

import { mkdirSync } from "node:fs";
import { afterAll, describe, expect, it, vi } from "vitest";
import { git, initRepo, makeFixtures } from "./helpers/git-fixtures.mjs";
import { decideHere, runHook } from "./helpers/outward-hook.mjs";

const FX = makeFixtures();
afterAll(() => FX.cleanup());
// A repository that does not use odin.
const bare = initRepo(`${FX.root}/no-odin`);

const event = (command, cwd, tool_name) =>
	JSON.stringify({ tool_name, tool_input: { command }, cwd });
const reasonIn = (stdout) =>
	stdout === ""
		? null
		: JSON.parse(stdout).hookSpecificOutput.permissionDecisionReason;
const ask = (command, cwd = FX.ok, tool = "Bash") =>
	reasonIn(decideHere(event(command, cwd, tool)).stdout);

/** `command: reason` for every case that asks. */
const asking = (cases, cwd, tool) =>
	cases
		.map((command) => [command, ask(command, cwd, tool)])
		.filter(([, reason]) => reason !== null)
		.map(([command, reason]) => `${command}: ${reason}`);
/** Every case that stays silent. */
const silent = (cases, cwd, tool) =>
	cases.filter((command) => ask(command, cwd, tool) === null);

describe("a write to a path the hook cannot read", () => {
	it("is silent when nothing readable names a protected place", () => {
		expect(
			asking([
				"OUT=$(mktemp -d); pnpm build > $OUT/build.log",
				"for f in $(rg -l foo src); do sed -i 's/foo/bar/' \"$f\"; done",
				'ls > "$PWD/list.txt"',
				'npm test > "logs/run-$(date +%F).log"',
				"export S=/tmp/x; echo hi > $S/a.txt",
				'cd "$X" && sed -i 1d config',
				"env --frobnicate tee -a config < x",
				"git diff HEAD~1 > $OUT/change.patch",
				"S=$(git rev-parse --git-common-dir)/odin/run; echo hi > $S/a.md",
				"git diff --name-only | xargs npx eslint",
				"find . -name '*.ts' | xargs prettier --write",
				"find . -name '*.pyc' -exec rm -f {} \\;",
				"echo x > $DIR/.github/workflows/ci.yml",
				"echo x > $DIR/src/hooks/useThing.ts",
			]),
		).toEqual([]);
		const { status, stdout } = runHook(
			event('ls > "$PWD/list.txt"', FX.ok, "Bash"),
		);
		expect({ status, stdout }).toEqual({ status: 0, stdout: "" });
	});

	it("is silent for PowerShell variables as for Bash ones", () => {
		expect(
			asking(
				[
					'$dir = "C:\\work\\out"; npm test *> "$dir\\test.log"',
					'Set-Content -Path "$env:TEMP\\x.txt" -Value "hi"',
					'$p = "src\\a.ts"; (Get-Content $p) -replace "foo","bar" | Set-Content $p',
					'[IO.File]::WriteAllText("$d\\out.txt", $c)',
				],
				FX.ok,
				"PowerShell",
			),
		).toEqual([]);
	});

	it("asks when the readable text names a protected place", () => {
		expect(
			silent([
				"echo x > $D/.git/config",
				"echo x > ${D}.git/hooks/pre-commit",
				"D=$(pwd)/.git; echo x > $D/config",
				"D=$(git rev-parse --git-dir); echo x > $D/config",
				"D=$(git rev-parse --git-common-dir)/odin/..; echo x > $D/config",
				"read D; echo x > $D/hooks/pre-commit",
				"D=$(pwd)/.claude; echo '{}' > $D/settings.json",
				"echo '{}' > $D/.mcp.json",
				'cd "$X/.husky" && echo x > pre-push',
				"find .git -name config -exec sed -i 1d {} +",
				"echo .git/config | xargs sed -i 1d",
				'D=$(printf "%s" ".g""it"); echo x > $D/config',
				"echo x >> $HOME/.gitconfig",
				"$X/a.sh; echo x > .git/config",
				"$X/a.sh; rm -rf .claude",
				// A name that is there to read, but that no folder explains yet.
				"cp x CLAUDE~1/settings.json",
			]),
		).toEqual([]);
		expect(
			silent(
				[
					"$p='.git\\config'; [IO.File]::WriteAllText($p,'x')",
					'Set-Content "$env:USERPROFILE\\.claude\\settings.json" x',
					'Set-Content "$d\\.git\\config" x',
				],
				FX.ok,
				"PowerShell",
			),
		).toEqual([]);
	});

	it("still sees a literal write next to an unreadable command", () => {
		const hooked = initRepo(`${FX.root}/hooked`);
		git(hooked, "config", "core.hooksPath", "tools/checks");
		mkdirSync(`${hooked}/tools/checks`, { recursive: true });
		expect(ask("$X/a.sh; echo x > tools/checks/run", hooked)).toMatch(
			/protected write: .* is in a git hooks folder$/,
		);
	});
});

describe("reading or running a file under a protected folder", () => {
	it("is no write", () => {
		expect(
			asking([
				"node ~/.claude/skills/pdf/scripts/check.mjs in.pdf",
				"sed -n 1,120p ~/.claude/skills/pdf/SKILL.md",
				"cd .claude && sed -n 1,120p settings.json",
				"jq . .mcp.json",
				"npx vitest run .claude/hooks/check.test.mjs",
				"bash .husky/pre-commit",
				"python3 $HOME/.claude/skills/x/run.py --in a.txt",
				"node -e \"const c=require('./.claude/settings.json'); console.log(c)\"",
				"tar czf backup.tgz .claude",
				"rsync -a .claude/skills/ backup/",
			]),
		).toEqual([]);
	});

	it("asks for a write there", () => {
		expect(
			silent([
				"node build.mjs > .claude/settings.json",
				"node build.mjs --out .claude/settings.json",
				"npx prettier --write .claude/settings.json",
				"npx biome check --fix .claude/hooks/x.mjs",
				"patch .claude/settings.json < d",
				"chmod -x .husky/pre-commit",
				"sort -o .claude/list.txt a",
				"sed -i 1d .claude/settings.json",
				"jq . a.json | tee .mcp.json",
				"cp a.json .claude/settings.json",
				"rm -rf .claude/hooks",
				"node -e \"require('fs').writeFileSync('./.claude/settings.json','{}')\"",
				"python -c \"open('./.claude/settings.json','w').write('{}')\"",
				"node helper.mjs .git/config",
				"npx prettier -w .claude/settings.json",
				"prettier -w ~/.claude/settings.json",
				"yq -i '.a=1' .mcp.json",
				"yq --inplace '.a=1' .mcp.json",
				"jq '.a=1' .claude/settings.json | sponge .claude/settings.json",
				"npx biome check --apply .claude/hooks/x.mjs",
				"npx tsc --outDir .claude/hooks",
				"npx tsc --outdir=.claude/hooks",
				"touch .husky/pre-commit",
				"npx husky add .husky/pre-commit 'npm test'",
				"node -e \"require('fs').cpSync('a','./.claude/settings.json')\"",
				"node -e \"require('fs').createWriteStream('./.claude/settings.json').end('{}')\"",
				"python -c \"import os; os.replace('t','./.claude/settings.json')\"",
				"python -c \"import shutil; shutil.move('t','./.claude/settings.json')\"",
			]),
		).toEqual([]);
		expect(
			silent(["npx prettier -w .claude\\settings.json"], FX.ok, "PowerShell"),
		).toEqual([]);
	});

	it("still reads or runs a file there with a look-alike option or call", () => {
		expect(
			asking([
				"npx vitest -w .claude/hooks/check.test.mjs",
				"npx prettier --check .claude/settings.json",
				"yq .a .mcp.json",
				"python -O .claude/hooks/x.py",
				"node -e \"console.log(require('./.claude/settings.json').a.replace('x','y'))\"",
			]),
		).toEqual([]);
	});
});

describe("a command the hook cannot read", () => {
	it("is silent when its text names no protected place and no outward action", () => {
		expect(
			asking([
				'L="node dist/cli.js"; $L status; $L list',
				'CMD="npm test"; $CMD',
				"BIN=$(npm bin); $BIN/eslint src",
				'eval "$(fnm env)" && node -v',
				'bash -c "$CMD"',
				"X=$(mktemp -d); $X/a.sh",
				'"$X/bash" run.sh',
				'rg -n "AGENTS\\.md`" src',
				"cat list.txt | bash",
				'trap "$CLEANUP" EXIT',
			]),
		).toEqual([]);
		expect(
			asking(
				['$exe = "C:\\tools\\app.exe"; & $exe --version', "iex $cmd"],
				FX.ok,
				"PowerShell",
			),
		).toEqual([]);
	});

	it("asks when its text names an outward action or a protected place", () => {
		expect(
			silent([
				'S="git push"; $S',
				"$GIT push",
				"git $SUB origin main",
				"gh pr $ACTION 5",
				"$GH_CLI pr merge 5 --squash",
				"$GHX release create v1",
				'bash -c "$CMD git push"',
				"echo 'git push' | bash",
				"echo push | xargs git",
				'git commit -m "unterminated && git push',
				"eval \"$(cat x)\"; echo 'x' | bash -s .git/config",
				'node "$ODIN_BIN" map publish --apply',
			]),
		).toEqual([]);
	});
});

it("an unreadable part hides no command that prints a credential", () => {
	for (const command of [
		"$X/a.sh; gcloud auth print-access-token",
		"gcloud auth print-access-token | $X/a.sh",
	])
		expect(ask(command)).toMatch(/secret read: /);
});

describe("a repository that does not use odin", () => {
	it("has no commit gate, so a commit the hook cannot place is silent", () => {
		expect(
			asking(
				[
					'(cd web && npm ci) && git add -A && git commit -m "chore: deps"',
					'source .venv/bin/activate && pytest -q && git commit -am "fix: x"',
					'T=$(mktemp -d); cd "$T" && git init -q && git commit -q --allow-empty -m base',
					"mkdir -p new/repo && cd new/repo && git init -q && git commit -qm base",
					"cd $D && git commit -m x",
					"cd nowhere && git commit -m x",
					"source x.sh && git switch -c feat/x",
				],
				bare,
			),
		).toEqual([]);
	});

	it("asks as before when the command names a folder that uses odin", () => {
		expect(
			silent(
				[
					`(cd ${FX.main} && npm ci) && git -C ${FX.main} commit -m x`,
					`source x.sh && cd ${FX.main} && git commit -m x`,
					"source x.sh && cd ../main && git commit -m x",
					"source x.sh && cd .. && cd main && git commit -m x",
					`bash -c "cd ${FX.main} && git commit -m x"`,
					`source x.sh && cd ${FX.main} && git switch -c feat/z`,
					"git clone https://example.invalid/r.git r && cd r && git commit -m x",
				],
				bare,
			),
		).toEqual([]);
	});

	it("asks when the command reaches odin through the home folder or a loop over folders", () => {
		const home = `${FX.root}/home`;
		initRepo(`${home}/app`, { odin: true });
		vi.stubEnv("HOME", home);
		vi.stubEnv("USERPROFILE", home);
		try {
			expect(
				silent(
					[
						"cd $HOME/app && git commit -m x",
						'cd "$HOME/app" && git commit -m x',
						"cd ${HOME}/app && git commit -m x",
						'source x.sh && cd "$HOME/app" && git commit -m x',
						'R=$HOME/app; cd "$R" && git commit -m x',
						"cd && cd app && git commit -m x",
						"cd; cd app; git commit -m x",
						"cd $HOME/app && git switch -c z",
						"git -C $HOME/app commit -m x",
						// The folder's name is a variable whose plain value is in the text.
						"D=$HOME; cd $D/app && git commit -m x",
						"for r in app; do git -C $HOME/$r commit -am x; done",
						"for r in app; do (cd ~/$r && git commit -am x); done",
						"for r in main; do (cd ../$r && git commit -am x); done",
						"B=..; cd $B/main && git commit -m x",
					],
					bare,
				),
			).toEqual([]);
			expect(
				silent(
					[
						"Set-Location $HOME\\app; git commit -m x",
						'cd "$env:USERPROFILE\\app"; git commit -m x',
						'$r = "$HOME\\app"; cd $r; git commit -m x',
						"cd ${env:USERPROFILE}\\app; git switch -c z",
					],
					bare,
					"PowerShell",
				),
			).toEqual([]);
			// `home` is no repository itself; the folder in it uses odin.
			expect(
				silent(
					[
						"for d in */; do (cd $d && git commit -am x); done",
						"for d in *; do git -C $d commit -am x; done",
						"for d in ../home/*; do (cd $d && git switch -c z); done",
					],
					home,
				),
			).toEqual([]);
			expect(
				asking(
					[
						"cd $D && git commit -m x",
						"cd $D/main && git commit -m x",
						"for d in *; do (cd $d && git commit -am x); done",
						"source $HOME/x.sh && git commit -m x",
					],
					bare,
				),
			).toEqual([]);
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("changes nothing where odin is used", () => {
		expect(
			silent(
				[
					"(cd web && npm ci) && git commit -m x",
					"source x.sh && git commit -m x",
					"cd $D && git commit -m x",
				],
				FX.ok,
			),
		).toEqual([]);
	});
});
