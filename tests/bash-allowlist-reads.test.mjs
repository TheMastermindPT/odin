// bash-allowlist-reads.test.mjs: the harmless reads a subagent's Bash allowlist
// (hooks/_shared.mjs) used to refuse: a variable set in the middle of a command, `find`
// and `awk` that only read, and the listing forms of `git branch` and `git worktree`.
// Each allowed form has its dangerous neighbour below it, which is still refused.
//
//   npx vitest run tests/bash-allowlist-reads.test.mjs

import { describe, expect, it } from "vitest";
import {
	bashAllowlistViolation,
	keepsBashAllowlist,
} from "../hooks/_shared.mjs";

const REVIEWER = "odin:slice-verifier";

const allowed = (command) => {
	expect(bashAllowlistViolation(REVIEWER, command)).toBeNull();
	expect(keepsBashAllowlist(REVIEWER, command)).toBe(true);
};
const refused = (command) => {
	expect(bashAllowlistViolation(REVIEWER, command)).toMatch(/read-only git/);
	expect(keepsBashAllowlist(REVIEWER, command)).toBe(false);
};

describe("a variable set in the middle of a command", () => {
	it.each([
		"cat a.md; D=docs/x; ls $D; cat ${D}/b.md",
		'cd C:/repo; git status --short\nP="docs/a b.md"\nwc -l "$P"',
		"cat a.md; D=docs; F=$D/b.md; tail -n 5 $F",
		"git rev-parse HEAD; C=2d6da5f; git show $C:src/a.ts",
		"cd web && D=src && ls $D",
		"D=a; cat $D; D=b; cat $D",
		"cat a.md; D=docs/x",
	])("is allowed: %s", allowed);

	it.each([
		["a value from a command", "cat a.md; H=$(id); cat $H"],
		["a value from a backtick", "cat a.md; H=`id`; cat $H"],
		["a name a program reads", "cat a.md; PATH=./evil; git status"],
		["an option hidden in a value", 'cat a.md; P="x --pre=sh"; rg $P .'],
		["the last value counts", "P=x; P=--output=o; git diff $P"],
		["a value built from another", "A=--out; B=${A}put=o; git diff $B"],
		["a prefix of a command", "cat a.md; P=a rm b"],
		["a variable never set", "cat a.md; cat $Q"],
		["set only after its use", "git $P push; P=show"],
		["set only when a command succeeds", "cat a && P=show; git $P push"],
		["set only in a comment", "echo a # ; P=show\ngit $P push"],
		["a pipe runs it elsewhere", "echo a | P=show; git $P push"],
		["it feeds a pipe", "P=show | cat; git $P push"],
		["it feeds a pipe, after a cd", "cd a && P=show | cat; git $P push"],
		["it runs in the background", "P=show & git $P push"],
		["it runs in the background, quoted", 'P="show" & git $P push'],
		["a continued line before it", "cat a.md \\\nP=show; git $P push"],
		["a continued CRLF line", "cat a.md \\\r\nP=show\ngit $P push"],
		["an operator on the line before", "cat a.md ||\nP=show\ngit $P push"],
		["a semicolon after a backslash", "cat a.md \\; P=show; git $P push"],
	])("is refused: %s", (_name, command) => refused(command));
});

describe("find", () => {
	it.each([
		"find . -name '*.ts' -not -path './node_modules/*' | head -20",
		"find src tests -type f -newer a.txt -maxdepth 2",
		"find . -size +10k -printf '%s %p\\n' | sort -rn",
		"find . \\( -name a -o -name b \\) -print",
		"find . -name delete -o -name 'x-exec'",
	])("that only reads is allowed: %s", allowed);

	it.each([
		"find . -name '*.tmp' -delete",
		"find . -exec rm {} \\;",
		"find . -exec rm {} +",
		"find . -execdir sh {} +",
		"find . -ok rm {} \\;",
		"find . -okdir rm {} \\;",
		"find . -fprint out.txt",
		"find . -fprint0 out.txt",
		"find . -fprintf out.txt '%p'",
		"find . -fls out.txt",
		"find . -'del'ete",
		"find . -del\\ete",
		"A=-delete; find . $A",
		"find . -name a | xargs rm",
		"finder .",
	])("that writes or runs a program is refused: %s", refused);
});

describe("awk", () => {
	it.each([
		"awk '{print $1}' a.txt",
		"awk -F: 'NR>=10 && NR<=20 || /x/ {print $1, $NF}' a.txt",
		"awk -F ',' -v n=3 '$1 == n' a.csv | head",
		"git log --format='%h %s' | awk '{print $1}'",
		"awk 'NR==FNR{a[$1]; next} $1 in a' a.txt b.txt",
	])("that only reads is allowed: %s", allowed);

	it.each([
		["system", "awk '{system(\"rm \" $1)}' a.txt"],
		["system with a space", "awk 'BEGIN{system (\"id\")}'"],
		["a pipe to a program", "awk '{print $1 | \"sh\"}' a.txt"],
		["a pipe from a program", "awk 'BEGIN{\"id\" | getline x; print x}'"],
		["a two-way pipe", 'awk \'BEGIN{print "x" |& "sh"}\''],
		["a write", "awk '{print > \"out.txt\"}' a.txt"],
		["an append", "awk '{print >> \"out.txt\"}' a.txt"],
		["-i inplace", "awk -i inplace '{print}' a.txt"],
		["-iinplace", "awk -iinplace '{print}' a.txt"],
		["--include", "awk --include=inplace '{print}' a.txt"],
		["-i after the program", "awk '{print}' -i inplace a.txt"],
		["a program file", "awk -f prog.awk a.txt"],
		["a quoted option", "awk '-i' inplace '{print}' a.txt"],
		["-o writes the program", "awk -oout.awk '{print}' a.txt"],
		["an indirect call", 'awk \'BEGIN{f="sys" "tem"; @f("id")}\''],
		["a shell redirection", "awk '{print}' a.txt > b.txt"],
		["no program", "awk"],
	])("that writes or runs a program is refused: %s", (_name, command) =>
		refused(command),
	);
});

describe("git branch and git worktree", () => {
	it.each([
		"git branch",
		"git branch --list",
		"git branch --list 'feat/*'",
		"git branch -a -vv | cut -c1-140",
		"git branch -avv",
		"git -C ../other branch --list -r",
		"git branch -a --contains 3ecea00",
		"git branch --merged main",
		"git branch --show-current",
		"git branch --sort=-committerdate --format='%(refname:short)'",
		"git worktree list",
		"git worktree list --porcelain",
	])("listing is allowed: %s", allowed);

	it.each([
		"git branch new-name",
		"git branch -v new-name",
		"git branch new-name main",
		"git branch -D old",
		"git branch -d --list old",
		"git branch -m a b",
		"git branch -f main HEAD~1",
		"git branch --list -D old",
		"git branch -u origin/main",
		"git branch --unset-upstream",
		"git branch --edit-description",
		"git worktree add ../x",
		"git worktree remove ../x",
		"git worktree prune",
		"git worktree list; git worktree remove ../x",
		"git worktree listing",
	])("a change is refused: %s", refused);

	it("precedent-locator may list branches too, and claim-verifier keeps git show only", () => {
		const listing = "git branch --list";
		expect(bashAllowlistViolation("precedent-locator", listing)).toBeNull();
		expect(bashAllowlistViolation("claim-verifier", listing)).not.toBeNull();
	});
});
