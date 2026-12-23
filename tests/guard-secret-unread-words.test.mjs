// guard-secret-unread-words.test.mjs: the secret-read guard (hooks/guard-secret-reads.mjs)
// on shell words that name a secret file the command never reads: the target of a write,
// plain text (a message, a search pattern, a printed line), a command that only uses the
// file's name, and a word that is no file on the disk. Each comes with the reads next to
// it that must stay denied.
//
//   node node_modules/vitest/vitest.mjs run tests/guard-secret-unread-words.test.mjs

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decide } from "../hooks/guard-secret-reads.mjs";

const deps = { repoRoot: () => null, isTracked: () => false };
let base;
let empty;
let full;
beforeAll(() => {
	base = mkdtempSync(join(tmpdir(), "odin-unread-"));
	empty = join(base, "empty");
	full = join(base, "full");
	mkdirSync(join(empty, "docs"), { recursive: true });
	mkdirSync(join(full, "docs"), { recursive: true });
	mkdirSync(join(full, "sub"));
	for (const name of [".env", ".env.local", ".env.test", "server.key"])
		writeFileSync(join(full, name), "x");
	writeFileSync(join(full, "sub", ".env"), "x");
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

const denies = (command, cwd, tool_name = "Bash") =>
	decide({ tool_name, tool_input: { command }, cwd }, deps) !== null;

const deniedOf = (commands, cwd, tool) =>
	commands.filter((command) => denies(command, cwd, tool));

describe("no read, with the secret file there", () => {
	it("a target of a write", () => {
		expect(
			deniedOf(
				[
					"cp .env.example .env",
					"cd sub && cp .env.example .env",
					"install -m 600 .env.example .env",
					'echo "PORT=3000" >> .env.local',
					"echo > .env",
					"printf 'A=1\\n' > .env",
					"npm run -s env >| .env",
					"echo A=1 | tee -a .env",
					"cat > .env <<'EOF'\nA=1\nEOF",
				],
				full,
			),
		).toEqual([]);
		expect(
			deniedOf(
				[
					"Copy-Item .env.example .env",
					"Set-Content .env 'A=1'",
					"Add-Content -Path .env -Value 'A=1'",
					"'A=1' | Out-File .env",
					"'A=1' > .env",
				],
				full,
				"PowerShell",
			),
		).toEqual([]);
	});

	it("plain text: a printed line, a message, a search pattern, an exclusion", () => {
		expect(
			deniedOf(
				[
					'echo ".env" >> .gitignore',
					"printf '%s\\n' .env server.key >> .gitignore",
					"git commit -m .env",
					'git commit -m "docs: explain .env"',
					'git commit --message=".env"',
					"grep .env .gitignore",
					"grep -rn '.env' docs",
					"rg -n .env docs",
					"rg -e .env docs",
					"git status && grep -q '^.env$' .gitignore || echo .env >> .gitignore",
					"grep -rn TODO . --exclude=.env",
					"tar --exclude=.env -czf out.tgz docs",
					"T=$(mktemp -d); echo .env >> .gitignore",
				],
				full,
			),
		).toEqual([]);
		expect(
			deniedOf(
				[
					'Add-Content .gitignore ".env"',
					"Write-Host .env",
					"Select-String .env .gitignore",
				],
				full,
				"PowerShell",
			),
		).toEqual([]);
	});

	it("a command that only uses the file's name", () => {
		expect(
			deniedOf(
				[
					"git check-ignore .env",
					"git check-ignore -v .env",
					"git -C . rm --cached .env",
					"git ls-files .env",
					"ls -la .env",
					"rm -f .env.test",
					"touch .env",
					"test -f .env && echo yes",
					"[ -f .env ] || cp .env.example .env",
					"if [[ -f .env ]]; then echo yes; fi",
				],
				full,
			),
		).toEqual([]);
		expect(
			deniedOf(["Test-Path .env", "Remove-Item .env"], full, "PowerShell"),
		).toEqual([]);
	});
});

describe("no read, as no such file is there", () => {
	it("a word of a filter, of code or of a command line", () => {
		expect(
			deniedOf(
				[
					"jq .key file.json",
					"jq -r '.data.key' x.json",
					"jq -r '.items[].key' x.json",
					'rg "event.key" src',
					"gh pr view 1 --json title --jq .key",
					"node -e 'x=g.env'",
					"python -c x=g.env",
					"X=g.env",
					"npx dotenv -e .env -- npm test",
				],
				empty,
			),
		).toEqual([]);
		expect(
			deniedOf(
				[
					"$h.GetEnumerator() | ForEach-Object { $_.Key }",
					'Get-ChildItem Env: | Where-Object { $_.Key -like "NODE*" }',
				],
				full,
				"PowerShell",
			),
		).toEqual([]);
	});

	it("a commit message that starts with the name of a folder", () => {
		expect(
			deniedOf(
				[
					'git commit -m "docs: explain .env"',
					'gh pr create --title "docs: rotate server.key" --body x',
				],
				full,
			),
		).toEqual([]);
	});
});

describe("still denied", () => {
	it("a command that opens the file", () => {
		const reads = [
			"cat .env",
			"cat < .env",
			"echo < .env",
			"cat <> .env",
			"source .env",
			"grep KEY .env",
			"grep -e KEY .env",
			"rg KEY .env",
			"rg -g .env KEY",
			"rg --glob .env KEY",
			"grep -r KEY --include .env .",
			"grep -r KEY --include=.env .",
			"cp .env backup.txt",
			"cp -t docs .env",
			"base64 .env",
			"awk 1 .env",
			"node --env-file=.env x.js",
			"F=.env; cat $F",
			"export F=.env; cat $F",
			"git diff .env",
			"git add .env",
			"git commit -F .env",
			"docker run --env-file .env x",
			"cp .env.example .env && cat .env",
			"echo x > out.txt; cat .env",
			"tee copy.txt < .env",
			"jq -R . .env",
			"xxd *.key",
			"cat sub/.env > x.txt",
		];
		expect(reads.filter((command) => !denies(command, full))).toEqual([]);
		const psReads = [
			"Get-Content .env",
			"gc .env",
			"Select-String KEY .env",
			"Copy-Item .env backup.txt",
			"Set-Content x.txt (Get-Content .env)",
			"cat .env > x.txt",
		];
		expect(
			psReads.filter((command) => !denies(command, full, "PowerShell")),
		).toEqual([]);
	});

	it("a name handed to a command that opens it", () => {
		const reads = [
			"echo .env | xargs cat",
			"ls .env | xargs cat",
			"cat $(echo .env)",
			'cat "$(echo .env)"',
			"cat `ls .env`",
			"cat $(git ls-files .env)",
			"echo .env | while read f; do cat $f; done",
			'echo "$(cat .env)"',
			"echo `cat .env`",
			'git commit -m "$(cat .env)"',
			"echo 'cat .env' .env | bash",
			"cat <(echo x) .env",
			"echo hi > >(cat .env)",
		];
		expect(reads.filter((command) => !denies(command, full))).toEqual([]);
	});

	it("a file that is not on this disk yet, or that the disk cannot show", () => {
		const reads = [
			"cat .env",
			"vercel env pull .env.local && cat .env.local",
			"git show HEAD:.env",
			"git show HEAD:config/.env",
			"git log -p -- .env",
			"ssh host cat /app/.env",
			"docker exec app cat /app/.env",
			"tar xOf a.tar .env",
			"find . -name .env -exec cat {} +",
			"rg -g .env KEY",
			'base64 "$DIR/.env"',
			"cd $DIR && base64 .env",
		];
		expect(reads.filter((command) => !denies(command, empty))).toEqual([]);
	});

	it("a file in the folder a directory change names", () => {
		expect(denies("cd full/sub && base64 .env", base)).toBe(true);
		expect(denies("cd empty && base64 .env", base)).toBe(false);
	});
});
