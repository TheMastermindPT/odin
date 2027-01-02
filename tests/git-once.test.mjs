// tests/git-once.test.mjs: inside one read-only command each question about the history is
// asked of git once (skills/_shared/git-once.mjs), and never answered from before: not in the
// next command, for another folder or repository, after a failure, or about a worktree.
// The commands that open it are counted too, on a feature with several accepted slices.

import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isAncestor } from "../skills/_shared/acceptance.mjs";
import { git as ask } from "../skills/_shared/commit-marks.mjs";
import { askingOnce } from "../skills/_shared/git-once.mjs";
import { runGit } from "../src/git.ts";
import {
	approved,
	commit,
	FEATURE,
	next,
	originAt,
	passedAt,
	S1,
	sliceText,
	world,
} from "./helpers/next-fixtures.mjs";
import { recordAcceptance } from "./helpers/said-yes.mjs";
import { git, ignoredOdinRepo, status, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const seen = vi.hoisted(() => ({ calls: [] }));

vi.mock("node:child_process", async (original) => {
	const real = await original();
	return {
		...real,
		spawnSync: (command, args, options) => {
			if (command === "git") seen.calls.push({ args, cwd: options?.cwd });
			return real.spawnSync(command, args, options);
		},
	};
});

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-git-once-");
afterEach(() => {
	vi.unstubAllEnvs();
	clean();
});

/** What `run()` returns and the git calls it made. */
const counted = (run) => {
	seen.calls = [];
	const value = run();
	return { value, calls: seen.calls };
};

/** A repository with two commits on `main`: its folder and both ids. */
const repo = () => {
	const dir = ignoredOdinRepo(temp());
	const first = git(dir, "rev-parse", "HEAD");
	return { dir, first, second: commit(dir, "a.txt", "a\n", "second") };
};

describe("askingOnce", () => {
	it("asks the same question once, through either caller of git", () => {
		const { dir, first, second } = repo();
		const twice = () => {
			const range = ["rev-list", `${first}..${second}`];
			return [
				isAncestor(dir, first, second),
				isAncestor(dir, first, second),
				isAncestor(dir, second, first),
				isAncestor(dir, second, first),
				runGit(dir, range).stdout,
				runGit(dir, range).stdout,
			];
		};
		const outside = counted(twice);
		const inside = counted(() => askingOnce(twice));
		expect(inside.value).toEqual(outside.value);
		expect(inside.value.slice(0, 4)).toEqual([true, true, false, false]);
		expect(outside.calls).toHaveLength(6);
		expect(inside.calls).toHaveLength(3);
	});

	it("asks about two names of one commit as about one", () => {
		const { dir, first } = repo();
		originAt(dir, git(dir, "rev-parse", "main"));
		const { calls } = counted(() =>
			askingOnce(() => {
				for (const tip of ["main", "origin/HEAD", "main", "origin/HEAD"])
					expect(isAncestor(dir, first, tip)).toBe(true);
			}),
		);
		const asked = calls.filter(({ args }) => args.includes("--is-ancestor"));
		expect(asked).toHaveLength(1);
	});

	it("sees a name that moved between two commands of one process", () => {
		const { dir, first, second } = repo();
		git(dir, "branch", "moving", first);
		const holds = () => askingOnce(() => isAncestor(dir, second, "moving"));
		expect(holds()).toBe(false);
		git(dir, "branch", "-f", "moving", second);
		expect(holds()).toBe(true);
		git(dir, "branch", "-f", "moving", first);
		expect(holds()).toBe(false);
	});

	it("keeps nothing after a command that threw", () => {
		const { dir, first, second } = repo();
		git(dir, "branch", "moving", first);
		expect(() =>
			askingOnce(() => {
				isAncestor(dir, second, "moving");
				throw new Error("stopped");
			}),
		).toThrow("stopped");
		git(dir, "branch", "-f", "moving", second);
		expect(isAncestor(dir, second, "moving")).toBe(true);
	});

	it("asks again what failed, and what reads the worktree", () => {
		const { dir } = repo();
		const named = ["rev-parse", "--verify", "--quiet", "later"];
		const dirty = ["status", "--porcelain"];
		askingOnce(() => {
			expect(ask(dir, named).status).toBe(1);
			expect(ask(dir, dirty).out).toBe("");
			git(dir, "branch", "later");
			git(dir, "rm", "-q", "--cached", "a.txt");
			expect(ask(dir, named).status).toBe(0);
			expect(ask(dir, dirty).out).not.toBe("");
		});
	});

	it("keeps two repositories apart, by folder and by GIT_DIR", () => {
		const one = repo();
		const two = repo();
		commit(two.dir, "b.txt", "b\n", "third");
		const head = (dir) => ask(dir, ["rev-parse", "HEAD"]).out.trim();
		askingOnce(() => {
			expect(head(one.dir)).toBe(one.second);
			expect(head(two.dir)).not.toBe(one.second);
			vi.stubEnv("GIT_DIR", join(two.dir, ".git"));
			expect(head(one.dir)).toBe(head(two.dir));
			vi.unstubAllEnvs();
			expect(head(one.dir)).toBe(one.second);
		});
	});
});

/** Feature alpha with s1 to s4 built one after the other on feat/s1, each proven and
    accepted, and main merged in before the last. */
const fourAccepted = () => {
	const w = world(temp());
	originAt(w.dir, w.X);
	passedAt(w.dir, w.Y);
	recordAcceptance(join(w.dir, S1), w.Y, w.dir);
	for (const n of [2, 3, 4]) {
		const rel = `${FEATURE}/slices/0${n}-s${n}.md`;
		const contract = `s${n}-v1`;
		approved(w.dir, rel, sliceText({ contracts: [contract] }), [contract]);
		if (n === 4) {
			git(w.dir, "switch", "-q", "main");
			commit(w.dir, "src/other.mjs", "other\n", "other");
			git(w.dir, "switch", "-q", "feat/s1");
			git(w.dir, "merge", "-q", "--no-ff", "--no-edit", "main");
		}
		const test = `tests/s${n}.test.mjs`;
		const titles = ["B1", "B2"].map((b) => `${b}: s${n}`);
		const text = titles.map((t) => `it("${t}", () => {});\n`).join("");
		const at = commit(w.dir, test, text, `s${n}`);
		passedAt(w.dir, at, { slice: contract });
		recordAcceptance(join(w.dir, rel), at, w.dir);
	}
	return w;
};

const HISTORY = ["merge-base", "rev-parse", "rev-list", "log"];

/** How many of the questions about the history in `calls` there are, and how many of them
    were asked before. */
const repeats = (calls) => {
	const asked = calls
		.filter(({ args }) => HISTORY.some((name) => args.includes(name)))
		.map((call) => JSON.stringify(call));
	return { all: asked.length, again: asked.length - new Set(asked).size };
};

describe("the commands that only read", () => {
	it(
		"do not ask git the same again and again for a feature of accepted slices",
		() => {
			const { dir } = fourAccepted();
			const after = counted(() => next(dir));
			expect(after.value.exitCode).not.toBe(2);
			const { all, again } = repeats(after.calls);
			// Enough questions for the share to say something; a few may come twice.
			expect(all).toBeGreaterThan(30);
			expect(again / all).toBeLessThan(0.1);
			const card = repeats(counted(() => status(dir)).calls);
			expect(card.again / card.all).toBeLessThan(0.1);
		},
		TIMEOUT,
	);

	it(
		"see a branch that moved between two calls in one process",
		() => {
			const w = world(temp());
			const step = () => next(w.dir).envelope;
			const head = () => status(w.dir).envelope.data.git.head.sha;
			const before = { step: step(), head: head() };
			git(w.dir, "switch", "-q", "main");
			git(w.dir, "merge", "-q", "--ff-only", "feat/s1");
			git(w.dir, "switch", "-q", "feat/s1");
			// The target holds the candidate now, so its base cannot be told any more.
			expect(step()).not.toEqual(before.step);
			git(w.dir, "branch", "-f", "main", w.X);
			expect(step()).toEqual(before.step);
			commit(w.dir, "src/a.mjs", "a\n", "more");
			expect(head()).not.toBe(before.head);
		},
		TIMEOUT,
	);
});
