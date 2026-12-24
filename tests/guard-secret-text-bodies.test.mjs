// guard-secret-text-bodies.test.mjs: a heredoc that only writes or sends prose may name a
// secret file (hooks/guard-secret-reads.mjs): the words of a body written to a text
// document, printed, or given to `git commit -F -` or `gh ... --body-file -` as its
// message are never read as files, even when the file exists or a `cd` came first. Every
// shape that could open the file, or write it, is still denied.
//
//   npx vitest run tests/guard-secret-text-bodies.test.mjs

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decide } from "../hooks/guard-secret-reads.mjs";

let cwd;
beforeAll(() => {
	cwd = mkdtempSync(join(tmpdir(), "odin-guard-text-"));
	mkdirSync(join(cwd, "sub"));
	writeFileSync(join(cwd, ".env"), "A=1\n");
	writeFileSync(join(cwd, "sub", ".env"), "A=1\n");
});
afterAll(() => rmSync(cwd, { recursive: true, force: true }));

const deps = { repoRoot: () => null, isTracked: () => false };
const denies = (command) =>
	decide({ tool_name: "Bash", tool_input: { command }, cwd }, deps) !== null;

/** `head`, then a quoted heredoc body that names secret files in prose. */
const prose = (head) =>
	`${head} <<'EOF'\nThe hook blocks .env, \`.env\` and ~/.ssh/id_rsa; don't cat .env here.\nEOF`;

describe("a prose heredoc naming a secret file that exists", () => {
	it.each([
		["a new document", prose("cat > notes.md")],
		["an appended document", prose("cat >> docs/tdd.md")],
		["after a directory change", prose("cd sub && cat > notes.md")],
		["after a directory change on its own line", prose("cd sub\ncat > a.txt")],
		["a target under a variable", prose("E=x; cat >> $E/tdd.md")],
		["a quoted target", prose('cat > "my notes.md"')],
		["tee", prose("tee -a notes.md")],
		["printed", prose("cat")],
		["stderr thrown away", prose("cat 2>/dev/null > notes.md")],
		["a commit message", prose("git commit -F -")],
		["a commit message, long form", prose("git commit -q --file=-")],
		["a commit message in a folder", prose("git -C sub commit --file -")],
		["a tag message", prose("git tag -a v1 -F -")],
		["a pull request body", prose("gh pr create --title x --body-file -")],
		["an issue comment", prose("gh issue comment 3 -F -")],
		["an unquoted marker with no command in it", "cat > a.md <<EOF\n.env\nEOF"],
		["the document read again", `${prose("cat > a.md")}\nwc -l a.md; cat a.md`],
		[
			"the document is committed",
			`${prose("cat > docs/a.md")}\ngit add docs/a.md && git commit -qm x`,
		],
		["everything is added first", prose("git add . && git commit -F -")],
		[
			"two documents",
			"cd sub; cat > a.md <<'A'\n.env\nA\ncat >> a.md <<'B'\n.env\nB",
		],
	])("is no decision: %s", (_name, command) => {
		expect(denies(command)).toBe(false);
	});
});

// Until 0.3.0 these three were denied: writing a secret file puts nothing in context.
describe("a command that only writes the file", () => {
	it.each([
		["the file is the target", "cat > .env <<'E'\nA=1\nE"],
		["the file is appended to", "cat >> sub/.env <<'E'\nA=1\nE"],
		["tee writes the file", "tee notes.md .env <<'E'\nA=1\nE"],
	])("is no decision: %s", (_name, command) => {
		expect(denies(command)).toBe(false);
	});
});

describe("a command that could open the file", () => {
	it.each([
		["a read after the body", `${prose("cat > a.md")}\ncat .env`],
		["a read before the body", `cat .env; ${prose("cat > a.md")}`],
		["a read on the body's line", "cat > a.md <<'E'; cat .env\nhi\nE"],
		["the file is the sink's operand", prose("cat .env > a.md")],
		["the commit message is the file", "git commit -F .env"],
		["the body is the file", "gh pr create --body-file .env"],
		["a shell runs the body", "bash <<'E'\ncat .env\nE"],
		["the body is piped to a shell", "cat <<'E' | bash\ncat .env\nE"],
		["git reads a script", "git shell <<'E'\ncat .env\nE"],
		["the marker lets the shell expand", "cat > a.md <<E\n$(cat .env)\nE"],
		[
			"a commit message the shell expands",
			"git commit -F - <<E\n`cat .env`\nE",
		],
		["the document is run", "cat > a.md <<'E'\ncat .env\nE\nbash a.md"],
		["the document is sourced", "cat > a.md <<'E'\ncat .env\nE\n. ./a.md"],
		[
			"the document is fed to a shell",
			"cat > a.md <<'E'\ncat .env\nE\nsh <a.md",
		],
		...[
			"sh<a.md",
			"cat a.md | bash",
			'eval "$(cat a.md)"',
			"cat a.md | xargs cat",
			"timeout 5 bash a.md",
			"sudo bash a.md",
			"env bash a.md",
			"time bash a.md",
			"X=1 bash a.md",
			"if true; then bash a.md; fi",
			"{ bash a.md; }",
			"cp a.md run; bash run",
			"bash *.md",
			"source a.md",
			"X=1 . a.md",
			"S=bash; $S a.md",
			"cat `cat a.md`",
			"./a.md",
			"chmod +x a.md && ./a.md",
			"if true; then ./a.md; fi",
			"timeout 5 ./a.md",
			"cp a.md run; ./run",
		].map((rest) => [
			`the document may run later: ${rest}`,
			`cat > a.md <<'E'\ncat .env\nE\n${rest}`,
		]),
		[
			"an earlier function runs it",
			"f() { bash a.md; }; cat > a.md <<'E'\ncat .env\nE\nf",
		],
		["a script is written", "cat > a.sh <<'E'\ncat .env\nE"],
		["a target with no known ending", "cat > $F <<'E'\ncat .env\nE"],
		["a script beside a document", "tee a.md run <<'E'\ncat .env\nE"],
		["no end marker", "cat > a.md <<'E'\ncat .env"],
		["a program", "python - <<'E'\nopen('.env')\nE"],
	])("is denied: %s", (_name, command) => {
		expect(denies(command)).toBe(true);
	});
});
