// shell-artifact-writes.test.mjs: the note Claude gets when a shell command wrote an
// artifact under `.odin/artifacts/`, which skips the validation Write and Edit run
// (hooks/_artifact-writes.mjs, carried by hooks/record-approved-branch.mjs, the hook
// that already runs after every Bash and PowerShell command). A note, never a block;
// a write the hook is not sure of gives no note.
//
//   npx vitest run tests/shell-artifact-writes.test.mjs

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { artifactWriteNote } from "../hooks/_artifact-writes.mjs";
import { realPath } from "../skills/_shared/real-path.mjs";
import { scaled } from "./helpers/timeout.mjs";
import { toldClaude } from "./helpers/told-claude.mjs";

const TEST_TIMEOUT = scaled(120_000);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HOOK = join(ROOT, "hooks", "record-approved-branch.mjs");
const VALIDATOR = join(ROOT, "skills", "_shared", "validate-artifact.mjs");

const ART = ".odin/artifacts/reviews";
const FILE = `${ART}/t.md`;

let repo;
let outside;
beforeAll(() => {
	const top = realPath(mkdtempSync(join(tmpdir(), "shell-artifacts-")));
	repo = join(top, "repo");
	outside = join(top, "outside");
	const files = [
		[repo, FILE],
		[repo, `${ART}/u.md`],
		[repo, `${ART}/data.json`],
		[repo, "notes.md"],
		[repo, "src/t.md"],
		[outside, FILE],
	];
	for (const [dir, rel] of files) {
		const path = join(dir, ...rel.split("/"));
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, "x\n");
	}
	vi.stubEnv("CLAUDE_PROJECT_DIR", repo);
});
afterAll(() => {
	vi.unstubAllEnvs();
	rmSync(dirname(repo), { recursive: true, force: true });
});

/** The note for `command`, as if it had just run in the repository: the files it
    names are there already. */
const noteFor = (command, mode = "bash", cwd = repo) =>
	artifactWriteNote({ command, mode, cwd });

const artifact = (name) => join(repo, ...ART.split("/"), name);

// A `\\` separates folders on Windows only; elsewhere it is part of a file's name.
const NATIVE_FILE =
	process.platform === "win32" ? FILE.replaceAll("/", "\\") : FILE;

describe("a shell write of an artifact", () => {
	it.each([
		["a heredoc", `cat > ${FILE} <<'EOF'\nstatus: ready\nEOF`],
		["an append", `echo done >> ${FILE}`],
		["tee", `echo x | tee ${FILE}`],
		["sed -i", `sed -i 's/a/b/' ${FILE}`],
		["perl -i", `perl -pi -e 's/a/b/' ${FILE}`],
		["cp onto it", `cp notes.md ${FILE}`],
		["cp into its folder", `cp /elsewhere/t.md ${ART}/`],
		["mv onto it", `mv draft.md ${FILE}`],
		["after a cd", `cd ${ART}; sed -i 's/a/b/' t.md`],
		["before &&", `echo x > ${FILE} && echo done`],
		// The command ended with exit 0, so every part of its last `&&` chain ran.
		["last in an && chain", `cd ${ART} && cat > t.md <<'EOF'\nx\nEOF`],
		["inside an && chain", `cd . && echo x | tee ${FILE} && ls | head`],
		["in the last chain", `false; cd . && echo x > ${FILE}`],
		["after a whole if", `if true; then echo a; fi; echo x > ${FILE}`],
		["a group's output", `{ echo a; echo b; } > ${FILE}`],
		["a literal variable", `F=${FILE}; echo x > "$F"`],
		["a quoted path", `printf x > "./${FILE}"`],
	])("bash, %s: noted", (_, command) => {
		const note = noteFor(command);
		expect(note).toContain("skip");
		expect(note).toContain(`node "${VALIDATOR}" "${artifact("t.md")}"`);
		expect(note).toMatch(/Edit or Write/);
	});

	it.each([
		["Set-Content", `Set-Content -Path ${FILE} -Value x`],
		["Out-File", `'x' | Out-File ${FILE}`],
		["a redirection", `'x' > ${FILE}`],
		["Copy-Item", `Copy-Item notes.md ${FILE}`],
		["WriteAllText", `[IO.File]::WriteAllText('${NATIVE_FILE}', 'x')`],
		[
			"[IO.File]::Copy onto it",
			`[IO.File]::Copy('notes.md', '${FILE}', $true)`,
		],
	])("PowerShell, %s: noted", (_, command) => {
		expect(noteFor(command, "ps")).toContain(artifact("t.md"));
	});

	it("each file is named once, and the plain folder of the shell counts", () => {
		const note = noteFor(
			"echo a > t.md; echo b >> t.md; echo c > u.md",
			"bash",
			join(repo, ...ART.split("/")),
		);
		expect(note.split(artifact("t.md"))).toHaveLength(2);
		expect(note).toContain(artifact("u.md"));
	});

	it("many files: five are named and the rest counted", () => {
		const names = Array.from({ length: 8 }, (_, k) => `many-${k}.md`);
		for (const name of names) writeFileSync(artifact(name), "x\n");
		const note = noteFor(names.map((n) => `echo x > ${ART}/${n}`).join("; "));
		expect(note.match(/many-\d\.md/g)).toHaveLength(5);
		expect(note).toContain("3 more");
	});
});

describe("no note", () => {
	it.each([
		["a read", `cat ${FILE}`],
		["a search", `rg -n status ${ART}`],
		["sed without -i", `sed -n 1,5p ${FILE}`],
		["a copy out", `cp ${FILE} notes.md`],
		["a move out", `mv ${ART}/gone.md notes.md`],
		["a move out, the old file made again", `mv ${FILE} notes.md`],
		["a redirection of a read to another file", `cat ${FILE} > notes.md`],
		["a removal", `rm -f ${FILE}`],
		["a link to it", `ln -s ${FILE} link.md`],
		["discarded output", `cat ${FILE} > /dev/null`],
		["a file that is not there after the command", `echo x > ${ART}/no.md`],
		["a file the validator does not check", `echo '{}' > ${ART}/data.json`],
		["the same name outside the artifacts", "echo x > src/t.md"],
		["git restoring it", `git checkout -- ${FILE}`],
		[
			"a heredoc that only mentions it",
			`cat > notes.md <<'EOF'\n> ${FILE}\nEOF`,
		],
		["a quoted mention", `echo "write > ${FILE}"`],
		["a computed path", `echo x > "$DIR/${FILE}"`],
		["an unknown program given the path", `sometool ${FILE}`],
		["odin approve", `odin approve ${FILE} --slice s1`],
		["odin writing with --out", `odin packet --mode build --out ${FILE}`],
		["odin's output redirected", `odin packet --mode build > ${FILE}`],
		["odin's output through tee", `odin packet --mode build | tee ${FILE}`],
		[
			"the validator",
			`node "/plugin/skills/_shared/validate-artifact.mjs" ${FILE} --stamp`,
		],
		[
			"a skill helper's output redirected",
			`node "\${CLAUDE_PLUGIN_ROOT}/skills/_shared/now.mjs" > ${FILE}`,
		],
		[
			"a write validated by the same command",
			`echo x > ${FILE} && node /plugin/skills/_shared/validate-artifact.mjs ${FILE}`,
		],
		["a group of odin's output", `{ odin packet; } > ${FILE}`],
		["a subshell of odin's output", `(odin packet) > ${FILE}`],
		["a group of odin's output, piped", `{ odin packet; } | tee ${FILE}`],
		["odin from its source", `node /plugin/src/cli.ts packet > ${FILE}`],
		// Writes that may not have run.
		["behind ||", `[ -f ${FILE} ] || cat > ${FILE}`],
		["behind &&", `false && echo x > ${FILE}; true`],
		["behind && and a pipe", `false && echo x | tee ${FILE}; true`],
		["behind && in the background", `false && echo x > ${FILE} &`],
		["behind && with a later ||", `false && echo x > ${FILE} || true`],
		["behind && with an earlier ||", `a || b; cd . && echo x > ${FILE}`],
		["in an if", `if [ -f x ]; then echo x > ${FILE}; fi`],
		["in a loop", `for f in $L; do echo x > ${FILE}; done`],
		["in a function", `f() { echo x > ${FILE}; }`],
		["in a function, by keyword", `function f { echo x > ${FILE}; }`],
		["in a substitution", `echo "$(echo x > ${FILE})"`],
		["cp -n", `cp -n notes.md ${FILE}`],
		["cp -rn", `cp -rn notes.md ${FILE}`],
		["mv --no-clobber", `mv --no-clobber notes.md ${FILE}`],
		["a comparison in [[ ]]", `[[ 3 > ${FILE} ]]`],
	])("bash, %s", (_, command) => {
		expect(noteFor(command)).toBe("");
	});

	it.each([
		["Get-Content", `Get-Content ${FILE}`],
		["Copy-Item out", `Copy-Item ${FILE} notes.md`],
		["Move-Item out", `Move-Item ${ART}/gone.md notes.md`],
		["Remove-Item", `Remove-Item ${FILE}`],
		["New-Item of a folder", `New-Item -ItemType Directory -Force ${ART}`],
		["in an if", `if (-not (Test-Path ${FILE})) { 'x' > ${FILE} }`],
		["in a function", `function f { 'x' | Out-File ${FILE} }`],
		["Out-File -NoClobber", `'x' | Out-File ${FILE} -NoClobber`],
		["[IO.File]::Copy out", `[IO.File]::Copy('${FILE}', 'out.md')`],
	])("PowerShell, %s", (_, command) => {
		expect(noteFor(command, "ps")).toBe("");
	});

	it("an artifact of another project: Write would not validate it either", () => {
		const path = join(outside, ...FILE.split("/")).replaceAll("\\", "/");
		expect(noteFor(`echo x > "${path}"`)).toBe("");
	});
});

describe("the hook that runs after every shell command", () => {
	const run = (event, env = {}) =>
		spawnSync(process.execPath, [HOOK], {
			cwd: repo,
			input: JSON.stringify({
				hook_event_name: "PostToolUse",
				tool_name: "Bash",
				cwd: repo,
				...event,
			}),
			encoding: "utf-8",
			env: { ...process.env, CLAUDE_PROJECT_DIR: repo, ...env },
		});

	it(
		"tells Claude, exits 0 and does not decide anything",
		() => {
			const write = { command: `echo x > ${FILE}` };
			for (const tool_name of ["Bash", "PowerShell"]) {
				const { status, stdout } = run({ tool_name, tool_input: write });
				expect(status).toBe(0);
				expect(toldClaude("PostToolUse", stdout)).toContain(artifact("t.md"));
				// Its keys only: the folder in the note may have any name.
				expect(stdout).not.toMatch(/"(permissionD|d)ecision"/);
			}
		},
		TEST_TIMEOUT,
	);

	it(
		"keeps its branch report and adds the note to the same message",
		() => {
			const command = `echo x > ${FILE}; git switch -c $B`;
			const { stdout } = run({ tool_input: { command } });
			const said = toldClaude("PostToolUse", stdout);
			expect(said).toContain(
				"[odin-hook] approval not recorded: a branch name is computed",
			);
			expect(said).toContain(artifact("t.md"));
		},
		TEST_TIMEOUT,
	);

	it(
		"reads how the command ended: a non-zero exit that is no error proves no && chain, a background one nothing",
		() => {
			const said = (command, tool_response) =>
				toldClaude(
					"PostToolUse",
					run({ tool_input: { command }, tool_response }).stdout,
				);
			const noMatch = { returnCodeInterpretation: "No matches found" };
			const chain = `cd . && echo x > ${FILE}`;
			expect(said(chain, { stdout: "" })).toContain(artifact("t.md"));
			expect(said(chain, noMatch)).toBe("");
			expect(said(`echo x > ${FILE}; grep y f`, noMatch)).toContain("t.md");
			const background = { backgroundTaskId: "b1" };
			expect(said(`echo x > ${FILE}`, background)).toBe("");
		},
		TEST_TIMEOUT,
	);

	it(
		"stays silent for a read and for a command that failed",
		() => {
			const read = run({ tool_input: { command: `cat ${FILE}` } });
			expect([read.status, read.stdout]).toEqual([0, ""]);
			const failed = run({
				hook_event_name: "PostToolUseFailure",
				tool_input: { command: `echo x > ${FILE}` },
			});
			expect([failed.status, failed.stdout]).toEqual([0, ""]);
		},
		TEST_TIMEOUT,
	);
});
