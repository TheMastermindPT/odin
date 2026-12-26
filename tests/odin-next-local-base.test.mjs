// tests/odin-next-local-base.test.mjs: `odin next` in a repository started locally. The
// base of a first slice is found when it is certain (`master` when it is the default
// branch, the one branch there is, the base its own preflight ran on); else one sentence
// names a command, which the tests run as printed (src/integration-refs.ts).

import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { shellWords } from "../skills/_shared/shell-word.mjs";
import { acceptYes } from "./helpers/accept-fixtures.mjs";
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

/** Runs each `git ...` command the step `next` names between backticks, in `dir`. */
const runGitOf = (dir, step) => {
	const lines = [...step.matchAll(/`(git [^`]+)`/g)].map(([, line]) => line);
	expect(lines.length, step).toBeGreaterThan(0);
	for (const line of lines) git(dir, ...shellWords(line).slice(1));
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
	/** A bare repository at `<root>/<name>.git` whose default branch is `head`, the remote
	    `name` of `dir`, which pushes `branches` to it. */
	const remote = (dir, root, { name = "origin", head, branches }) => {
		const url = `${root}/${name}.git`;
		git(dir, "init", "-q", "--bare", "-b", head, url);
		git(dir, "remote", "add", name, url);
		git(dir, "push", "-q", name, ...branches);
		return url;
	};

	/** What `odin next` says when it cannot tell the target; it never names a branch. */
	const asked = (dir) => {
		const { exitCode, envelope } = next(dir);
		expect(exitCode).toBe(2);
		expect(envelope.summary).toBe(
			"cannot work out the base: no origin/HEAD, main or master",
		);
		expect(envelope.next).not.toMatch(/trunk|develop|feat\/|branch -m/);
		return envelope.next;
	};

	const BASE_CALL = /`(odin preflight [^`]*--base <[^`]+)`/;

	it.each([
		["no remote", () => {}],
		[
			"a remote that is not called origin",
			(dir, root) =>
				remote(dir, root, {
					name: "upstream",
					head: "trunk",
					branches: ["trunk"],
				}),
		],
	])(
		"%s: the choice is the person's, and a base given once is taken",
		(_, prepare) => {
			const root = temp();
			const w = world(root);
			rename(w.dir, "trunk");
			prepare(w.dir, root);
			const said = asked(w.dir);
			expect(said).not.toContain("git ");
			const [, line] = BASE_CALL.exec(said) ?? [];
			expect(line, said).toBeDefined();
			perform(w.dir, line.replace(/<[^>]+>/, w.X));
			expect(next(w.dir).envelope.data.state).toBe("red-owed");
		},
		TIMEOUT,
	);

	it(
		"a master beside a remote whose default is another branch is not taken: origin/HEAD is asked for",
		() => {
			const root = temp();
			const w = world(root, { build: false });
			rename(w.dir, "develop");
			git(w.dir, "branch", "master", w.X);
			git(w.dir, "switch", "-q", "develop");
			const D = commit(w.dir, "src/dev.mjs", "d\n", "another feature");
			remote(w.dir, root, {
				head: "develop",
				branches: ["develop", "master"],
			});
			git(w.dir, "switch", "-q", "feat/s1");
			git(w.dir, "merge", "-q", "--ff-only", "develop");
			commit(w.dir, "tests/a.test.mjs", TESTS, "s1");
			runGitOf(w.dir, asked(w.dir));
			expect(next(w.dir).envelope.next).toContain(`--base ${D} `);
		},
		TIMEOUT,
	);

	it.each([
		["single-branch", ["--single-branch"]],
		["shallow", ["--depth", "1"]],
	])(
		"in a %s clone the commands named, fetch first, are enough",
		(_, how) => {
			const root = temp();
			const w = world(root);
			rename(w.dir, "trunk");
			const url = remote(w.dir, root, {
				head: "trunk",
				branches: ["trunk", "feat/s1"],
			});
			const clone = `${root}/clone`;
			git(
				w.dir,
				"clone",
				"-q",
				...how,
				"--branch",
				"feat/s1",
				`file://${url.startsWith("/") ? "" : "/"}${url}`,
				clone,
			);
			appendFileSync(join(clone, ".git", "info", "exclude"), ".odin/\n");
			approved(clone, INTENT, intentText(), ["alpha"]);
			approved(clone, S1, sliceText(), ["parse-v1"]);
			runGitOf(clone, asked(clone));
			expect(next(clone).envelope.next).toContain(`--base ${w.X} `);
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
			expect(acceptYes(w.dir, S1, "--commit", w.Y).envelope.data.decision).toBe(
				"recorded",
			);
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
