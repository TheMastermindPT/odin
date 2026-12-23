// tests/odin-next-local-base.test.mjs: `odin next` in a repository started locally. The
// base of a first slice is found when it is certain (`master` when it is the default
// branch, the one branch there is, the base its own preflight ran on); else one sentence
// names a command, which the tests run as printed (src/integration-refs.ts).

import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { shellWords } from "../skills/_shared/shell-word.mjs";
import {
	approved,
	commit,
	INTENT,
	intentText,
	next,
	odin,
	passedAt,
	perform,
	review,
	S1,
	short,
	sliceText,
	world,
} from "./helpers/next-fixtures.mjs";
import { git, ignoredOdinRepo, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-local-base-");
afterEach(clean);

const rename = (dir, name) => git(dir, "branch", "-m", "main", name);

const TESTS = 'it("B1: adds", () => {});\nit("B2: subtracts", () => {});\n';

/** Runs the one `git ...` command the step `next` names between backticks, in `dir`. */
const runGitOf = (dir, step) => {
	const [, line] = /`(git [^`]+)`/.exec(step) ?? [];
	expect(line, step).toBeDefined();
	execFileSync("git", shellWords(line).slice(1), { cwd: dir, stdio: "ignore" });
	return line;
};

describe("a default branch called master, no remote", () => {
	it(
		"before the build the build is owed, after it the preflight, on the merge-base with master",
		() => {
			const w = world(temp(), { build: false });
			rename(w.dir, "master");
			expect(next(w.dir).envelope.data.state).toBe("build-owed");
			const Y = commit(w.dir, "tests/a.test.mjs", TESTS, "s1");
			const { exitCode, envelope } = next(w.dir);
			expect(exitCode).toBe(0);
			expect(envelope.data.state).toBe("preflight-owed");
			expect(envelope.next).toContain(`--base ${w.X} --candidate ${Y}`);
			// The bare call works the same base out.
			expect(odin(w.dir, ["preflight"]).envelope.data.base).toBe(w.X);
		},
		TIMEOUT,
	);

	it(
		"a merge of master is a merge of the target, not the slice's work",
		() => {
			const w = world(temp());
			rename(w.dir, "master");
			git(w.dir, "switch", "-q", "master");
			commit(w.dir, "src/other.mjs", "o\n", "other");
			git(w.dir, "switch", "-q", "feat/s1");
			git(w.dir, "merge", "-q", "--no-ff", "--no-edit", "master");
			expect(next(w.dir).envelope.next).toContain(`--candidate ${w.Y}`);
		},
		TIMEOUT,
	);

	it(
		"a master beside main is not read: main is the target",
		() => {
			const w = world(temp());
			git(w.dir, "branch", "master", w.Y);
			expect(next(w.dir).envelope.next).toContain(`--base ${w.X} `);
		},
		TIMEOUT,
	);
});

describe("no origin/HEAD, main or master", () => {
	it(
		"the one other branch is named in a command that settles it",
		() => {
			const w = world(temp());
			rename(w.dir, "trunk");
			const { exitCode, envelope } = next(w.dir);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toBe(
				"cannot work out the base: no origin/HEAD, main or master",
			);
			expect(runGitOf(w.dir, envelope.next)).toBe("git branch -m trunk main");
			expect(next(w.dir).envelope.next).toContain(`--base ${w.X} `);
		},
		TIMEOUT,
	);

	it(
		"with several branches none is guessed",
		() => {
			const w = world(temp());
			rename(w.dir, "trunk");
			git(w.dir, "branch", "side");
			const { envelope } = next(w.dir);
			expect(envelope.next).toContain(
				"`git branch -m <the default branch> main`",
			);
		},
		TIMEOUT,
	);

	it(
		"with a remote that was pushed to, origin/HEAD is what to set",
		() => {
			const root = temp();
			const w = world(root);
			rename(w.dir, "trunk");
			git(w.dir, "init", "-q", "--bare", "-b", "trunk", `${root}/origin.git`);
			git(w.dir, "remote", "add", "origin", `${root}/origin.git`);
			git(w.dir, "push", "-q", "origin", "trunk");
			const { envelope } = next(w.dir);
			expect(runGitOf(w.dir, envelope.next)).toBe(
				"git remote set-head origin -a",
			);
			expect(next(w.dir).envelope.next).toContain(`--base ${w.X} `);
		},
		TIMEOUT,
	);

	it(
		"the base a preflight of the slice ran on is taken",
		() => {
			const w = world(temp());
			rename(w.dir, "trunk");
			perform(
				w.dir,
				`odin preflight --slice-file ${S1} --base ${w.X} --candidate ${w.Y}`,
			);
			const { exitCode, envelope } = next(w.dir);
			expect(exitCode).toBe(0);
			expect(envelope.data.state).toBe("red-owed");
			expect(envelope.diagnostics).toContain(
				`base: ${short(w.X)}, the one the last preflight ran on`,
			);
		},
		TIMEOUT,
	);
});

describe("a slice built on the only branch, no remote", () => {
	/** s1 with `build_branch` main, built on main itself. */
	const onMain = (name = "main") => {
		const dir = ignoredOdinRepo(temp());
		const X = git(dir, "rev-parse", "HEAD");
		if (name !== "main") rename(dir, name);
		approved(dir, INTENT, intentText({ branch: name }), ["alpha"]);
		approved(dir, S1, sliceText({ branch: name, buildBranch: name }), [
			"parse-v1",
		]);
		const Y = commit(dir, "tests/a.test.mjs", TESTS, "s1");
		return { dir, X, Y };
	};

	it.each(["main", "trunk"])(
		"built on %s: the reason names the preflight, which gives the base from then on",
		(name) => {
			const w = onMain(name);
			const owed = next(w.dir).envelope.data;
			expect(owed.state).toBe("build-owed");
			const line = `odin preflight --slice-file ${S1} --slice parse-v1 --base <the commit before the work of parse-v1> --candidate ${w.Y}`;
			expect(owed.reason).toContain(line);
			perform(w.dir, line.replace(/<[^>]+>/, w.X));
			expect(next(w.dir).envelope.data.state).toBe("red-owed");

			passedAt(w.dir, w.Y, { base: w.X });
			expect(next(w.dir).envelope.data.state).toBe("review-or-accept");
			expect(
				odin(w.dir, ["accept", S1, "--commit", w.Y]).envelope.data.decision,
			).toBe("recorded");
			expect(next(w.dir).envelope.data.state).toBe("more-or-finish");
			review(w.dir, "r", { branch: name, commit: w.Y });
			expect(next(w.dir).envelope.data.state).toBe("validate-owed");
		},
		TIMEOUT,
	);

	it(
		"one more commit owes its preflight on the same base",
		() => {
			const w = onMain();
			passedAt(w.dir, w.Y, { base: w.X });
			const Z = commit(w.dir, "src/a.mjs", "a\n", "more");
			const { envelope } = next(w.dir);
			expect(envelope.data.state).toBe("preflight-owed");
			expect(envelope.next).toContain(`--base ${w.X} --candidate ${Z}`);
		},
		TIMEOUT,
	);

	it(
		"a preflight of a commit that was amended away gives no base",
		() => {
			const w = onMain();
			passedAt(w.dir, w.Y, { base: w.X });
			git(w.dir, "commit", "-q", "--amend", "--allow-empty", "-m", "amended");
			expect(next(w.dir).envelope.data.state).toBe("build-owed");
		},
		TIMEOUT,
	);
});
