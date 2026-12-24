// tests/target-base.test.mjs: skills/_shared/target-base.mjs, which `/odin:pr` runs before
// it offers a pull request: does the validated commit hold everything the target branch
// has now? Seams: the helper spawned in fixture repositories whose `origin` is a bare
// repository beside them, and the guides that name it, read as files.

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { gitStateAt, suiteRunsFile } from "../skills/_shared/suite-runs.mjs";
import { validatedCommit } from "../skills/_shared/target-base.mjs";
import { commit } from "./helpers/next-fixtures.mjs";
import { git, initRepo, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const HELPER = join(ROOT, "skills", "_shared", "target-base.mjs");
const TIMEOUT = scaled(60_000);
const SUITE = ["node", "suite.mjs"];
const { temp, clean } = temps("odin-target-base-");
afterEach(clean);

const check = (dir, ...args) => {
	const res = spawnSync(process.execPath, [HELPER, ...args], {
		cwd: dir,
		encoding: "utf-8",
		timeout: scaled(50_000),
	});
	return { code: res.status, out: res.stdout, err: res.stderr };
};

const line = ({ out }, name) =>
	out
		.split("\n")
		.find((l) => l.startsWith(`${name}: `))
		?.slice(name.length + 2);

/** A feature branch `feat/b` with commit F, its target pushed to a bare `origin`. */
const feature = ({ target = "main", remote = "origin" } = {}) => {
	const root = temp();
	const dir = initRepo(`${root}/work`);
	if (target !== "main") git(dir, "branch", "-m", "main", target);
	git(root, "init", "-q", "--bare", "-b", target, "hub.git");
	const hub = `${root}/hub.git`;
	git(dir, "remote", "add", remote, hub);
	git(dir, "push", "-q", remote, target);
	git(dir, "switch", "-q", "-c", "feat/b");
	const F = commit(dir, "b.txt", "b\n", "feature b");
	return { root, dir, hub, F, target };
};

let clones = 0;
/** Somebody else lands a commit on the target, at the hub only. */
const landAtHub = ({ root, hub, target }, text = "feature a") => {
	const other = `${root}/other${clones++}`;
	git(root, "clone", "-q", hub, other);
	git(other, "config", "user.email", "o@example.invalid");
	git(other, "config", "user.name", "o");
	const sha = commit(other, `${text}.txt`, text, text);
	git(other, "push", "-q", "origin", target);
	return sha;
};

const reportAt = (dir, sha, suite) =>
	put(
		dir,
		"v.md",
		`---\nverdict: pass\n---\n\n- Review input: \`candidate_revision\`: \`${sha}\`; x\n${suite === undefined ? "" : `- Full suite: ${suite}\n`}`,
	);

describe("a target with nothing new", () => {
	it(
		"is fresh, with no step to take, and names the base to pass on",
		() => {
			const f = feature();
			const res = check(f.dir, "--target", "main");
			expect(res.err).toBe("");
			expect(res.code).toBe(0);
			expect(line(res, "state")).toBe("fresh");
			expect(line(res, "base")).toBe("origin/main");
			expect(line(res, "validated")).toBe(f.F);
			expect(line(res, "next")).toBeUndefined();
		},
		TIMEOUT,
	);

	it(
		"works for a default branch that is not called main",
		() => {
			const f = feature({ target: "trunk" });
			expect(line(check(f.dir, "--target", "trunk"), "base")).toBe(
				"origin/trunk",
			);
			landAtHub(f);
			expect(check(f.dir, "--target", "trunk").code).toBe(1);
		},
		TIMEOUT,
	);
});

describe("a target that moved", () => {
	it(
		"is refused, with the missing commits and the merge as the one next step",
		() => {
			const f = feature();
			const A = landAtHub(f);
			const res = check(f.dir, "--target", "main");
			expect(res.code).toBe(1);
			expect(line(res, "state")).toBe("stale");
			expect(line(res, "missing")).toBe("1 commit");
			expect(res.out).toContain(`- ${A.slice(0, 7)} feature a`);
			expect(line(res, "next")).toBe("git merge --no-ff --no-edit origin/main");
			expect(res.out.match(/^next: /gm)).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"is fresh again after that merge, and a person's question after two rounds",
		() => {
			const f = feature();
			for (const name of ["a", "c"]) {
				landAtHub(f, name);
				const stale = check(f.dir, "--target", "main");
				expect(stale.code).toBe(1);
				git(f.dir, ...line(stale, "next").split(" ").slice(1));
				const combined = check(f.dir, "--target", "main");
				expect(combined.code).toBe(0);
				expect(line(combined, "note")).toContain("accepts the combined result");
			}
			landAtHub(f, "d");
			const third = check(f.dir, "--target", "main");
			expect(third.code).toBe(1);
			expect(line(third, "next")).toMatch(
				/^none \(the developer decides: .*2 merges/,
			);
		},
		TIMEOUT,
	);

	it(
		"counts a squash merge and a commit that only changes a document",
		() => {
			const f = feature();
			git(f.dir, "switch", "-q", "main");
			git(f.dir, "switch", "-q", "-c", "feat/a");
			commit(f.dir, "README.md", "doc\n", "a 1");
			git(f.dir, "switch", "-q", "main");
			git(f.dir, "merge", "-q", "--squash", "feat/a");
			git(f.dir, "commit", "-q", "-m", "squashed a");
			git(f.dir, "push", "-q", "origin", "main");
			git(f.dir, "switch", "-q", "feat/b");
			expect(check(f.dir, "--target", "main").code).toBe(1);
		},
		TIMEOUT,
	);

	it(
		"judges the commit the report validated, not a later merge",
		() => {
			const f = feature();
			reportAt(f.dir, f.F);
			landAtHub(f);
			git(f.dir, "fetch", "-q", "origin");
			git(f.dir, "merge", "-q", "--no-ff", "--no-edit", "origin/main");
			const res = check(f.dir, "--target", "main", "--validation", "v.md");
			expect(res.code).toBe(1);
			expect(line(res, "validated")).toBe(f.F);
		},
		TIMEOUT,
	);
});

describe("what cannot be checked is never fresh", () => {
	it(
		"an unreachable remote: the last copy is compared, and said to be that",
		() => {
			const f = feature();
			rmSync(f.hub, { recursive: true, force: true, maxRetries: 20 });
			const res = check(f.dir, "--target", "main");
			expect(res.code).toBe(0);
			expect(line(res, "state")).toBe("unchecked");
			expect(line(res, "unchecked")).toMatch(/origin .*last fetched/);
			expect(res.out).not.toContain("fresh");
		},
		TIMEOUT,
	);

	it(
		"an unreachable remote whose last copy already moved is stale",
		() => {
			const f = feature();
			landAtHub(f);
			git(f.dir, "fetch", "-q", "origin");
			rmSync(f.hub, { recursive: true, force: true, maxRetries: 20 });
			const res = check(f.dir, "--target", "main");
			expect(res.code).toBe(1);
			expect(line(res, "unchecked")).toMatch(/last fetched/);
		},
		TIMEOUT,
	);

	it(
		"a remote that answers but cannot be fetched from, and moved, is stale",
		() => {
			const f = feature();
			const A = landAtHub(f);
			const lock = join(
				f.dir,
				".git",
				"refs",
				"remotes",
				"origin",
				"main.lock",
			);
			put(f.dir, ".git/refs/remotes/origin/main.lock", "");
			const res = check(f.dir, "--target", "main");
			rmSync(lock);
			expect(res.code).toBe(1);
			expect(line(res, "state")).toBe("stale");
			expect(res.out).toContain(A.slice(0, 7));
			expect(line(res, "next")).toMatch(/^none \(fetch origin\/main/);
		},
		TIMEOUT,
	);

	it(
		"the same with no copy of the remote branch here is stale, never broken",
		() => {
			const f = feature();
			landAtHub(f);
			git(f.dir, "update-ref", "-d", "refs/remotes/origin/main");
			const lock = join(
				f.dir,
				".git",
				"refs",
				"remotes",
				"origin",
				"main.lock",
			);
			put(f.dir, ".git/refs/remotes/origin/main.lock", "");
			const res = check(f.dir, "--target", "main");
			rmSync(lock);
			expect(res.err).toBe("");
			expect(res.code).toBe(1);
			expect(line(res, "state")).toBe("stale");
			expect(line(res, "next")).toMatch(/^none \(fetch origin\/main again/);
		},
		TIMEOUT,
	);

	it(
		"no remote: the local branch is compared",
		() => {
			const f = feature();
			git(f.dir, "remote", "remove", "origin");
			const res = check(f.dir, "--target", "main");
			expect(res.code).toBe(0);
			expect(line(res, "state")).toBe("unchecked");
			expect(line(res, "unchecked")).toContain("no remote");
			expect(line(res, "base")).toBe("main");
		},
		TIMEOUT,
	);
});

describe("which target", () => {
	it(
		"an unpushed local main is not the target of a pull request, and is told",
		() => {
			const f = feature();
			git(f.dir, "switch", "-q", "main");
			commit(f.dir, "l.txt", "l\n", "local only");
			git(f.dir, "switch", "-q", "feat/b");
			const res = check(f.dir, "--target", "main");
			expect(res.code).toBe(0);
			expect(line(res, "state")).toBe("fresh");
			expect(line(res, "note")).toMatch(/^local main has 1 commit /);
		},
		TIMEOUT,
	);

	it(
		"--local judges the local branch only, for a merge made here",
		() => {
			const f = feature();
			expect(line(check(f.dir, "--target", "main", "--local"), "state")).toBe(
				"fresh",
			);
			git(f.dir, "switch", "-q", "main");
			commit(f.dir, "l.txt", "l\n", "local only");
			git(f.dir, "switch", "-q", "feat/b");
			const res = check(f.dir, "--target", "main", "--local");
			expect(res.code).toBe(1);
			expect(line(res, "next")).toBe("git merge --no-ff --no-edit main");
		},
		TIMEOUT,
	);

	it(
		"in a fork the upstream remote is the target, not the fork",
		() => {
			const f = feature({ remote: "upstream" });
			git(f.root, "clone", "-q", "--bare", f.hub, "fork.git");
			git(f.dir, "remote", "add", "origin", `${f.root}/fork.git`);
			expect(line(check(f.dir, "--target", "main"), "base")).toBe(
				"upstream/main",
			);
			landAtHub(f);
			expect(check(f.dir, "--target", "main").code).toBe(1);
			const named = check(f.dir, "--target", "main", "--remote", "origin");
			expect(line(named, "base")).toBe("origin/main");
			expect(named.code).toBe(0);
		},
		TIMEOUT,
	);

	it(
		"a stacked feature is compared with the branch it stands on; one the remote does not have is broken",
		() => {
			const f = feature();
			git(f.dir, "push", "-q", "origin", "feat/b");
			git(f.dir, "switch", "-q", "-c", "feat/c");
			commit(f.dir, "c.txt", "c\n", "feature c");
			expect(line(check(f.dir, "--target", "feat/b"), "base")).toBe(
				"origin/feat/b",
			);
			git(f.hub, "branch", "-D", "feat/b");
			const gone = check(f.dir, "--target", "feat/b");
			expect(gone.code).toBe(2);
			expect(gone.out).toBe("");
			expect(gone.err).toMatch(
				/^target-base: broken: origin has no branch feat\/b/,
			);
		},
		TIMEOUT,
	);
});

describe("the full suite counts for its own commit", () => {
	it(
		"a suite of another commit, or one that failed, is refused; one the report does not name is told",
		() => {
			const f = feature();
			const X = git(f.dir, "rev-parse", "HEAD^");
			const run = () =>
				check(f.dir, "--target", "main", "--validation", "v.md");
			reportAt(f.dir, f.F, `\`pnpm test\`, commit \`${f.F}\`, exit 0`);
			const same = run();
			expect(same.code).toBe(0);
			expect(line(same, "suite")).toBe(`passed at ${f.F.slice(0, 7)}`);

			reportAt(f.dir, f.F, `\`pnpm test\`, commit \`${X}\`, exit 0`);
			const other = run();
			expect(other.code).toBe(1);
			expect(line(other, "next")).toMatch(/^\/odin:validate/);

			reportAt(f.dir, f.F, `\`pnpm test\`, commit \`${f.F}\`, exit 1`);
			expect(run().code).toBe(1);

			reportAt(f.dir, f.F);
			const unnamed = run();
			expect(unnamed.code).toBe(0);
			expect(line(unnamed, "suite")).toMatch(/^not shown/);
		},
		TIMEOUT,
	);

	it(
		"after a merge of the target, a report that does not show the suite is owed",
		() => {
			const f = feature();
			landAtHub(f);
			git(f.dir, "fetch", "-q", "origin");
			git(f.dir, "merge", "-q", "--no-ff", "--no-edit", "origin/main");
			put(
				f.dir,
				".odin/config.json",
				JSON.stringify({ version: 1, suite: { command: SUITE } }),
			);
			reportAt(f.dir, git(f.dir, "rev-parse", "HEAD"));
			const res = check(f.dir, "--target", "main", "--validation", "v.md");
			expect(res.code).toBe(1);
			expect(line(res, "next")).toMatch(/^\/odin:validate/);
		},
		TIMEOUT,
	);
});

/** The feature merged the target (unless `merge` is false), and its report says the suite
    passed on its head. */
const mergedWithReport = (
	config = { version: 1, suite: { command: SUITE } },
	{ merge = true } = {},
) => {
	const f = feature();
	if (merge) {
		landAtHub(f);
		git(f.dir, "fetch", "-q", "origin");
		git(f.dir, "merge", "-q", "--no-ff", "--no-edit", "origin/main");
	}
	const M = git(f.dir, "rev-parse", "HEAD");
	put(f.dir, ".odin/config.json", JSON.stringify(config));
	reportAt(f.dir, M, `\`node suite.mjs\`, commit \`${M}\`, exit 0`);
	const state = gitStateAt(f.dir);
	const file = suiteRunsFile(state.commonDir);
	const record = (text) => {
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, text);
	};
	const passedOn = (sha) =>
		`${JSON.stringify({
			schema: 1,
			command: SUITE,
			cwd: state.worktree,
			worktree: state.worktree,
			commit: sha,
			commit_at_end: sha,
			dirty: false,
			suite: true,
			started: "2026-12-22T10:00:00.000Z",
			ended: "2026-12-22T10:05:00.000Z",
			exit: 0,
		})}\n`;
	const run = () => check(f.dir, "--target", "main", "--validation", "v.md");
	return { M, F: f.F, dir: f.dir, record, passedOn, run };
};

describe("with a suite configured, only the run record proves it", () => {
	it(
		"a report that says the suite passed on the merge, with no run recorded, is owed",
		() => {
			const m = mergedWithReport();
			const res = m.run();
			expect(res.code).toBe(1);
			expect(line(res, "suite")).toMatch(/^owed: no run of the full suite/);
			expect(res.out).toContain(
				`suite: the report says: passed at ${m.M.slice(0, 7)} (a citation, not proof)`,
			);
			expect(line(res, "next")).toBe(
				"/odin:validate (run `odin queue -- node suite.mjs` on this very commit and write a new report)",
			);
		},
		TIMEOUT,
	);

	it(
		"a passing run recorded on the merge proves it; one on the feature's own commit does not",
		() => {
			const m = mergedWithReport();
			m.record(m.passedOn(m.M));
			const res = m.run();
			expect(res.code).toBe(0);
			expect(line(res, "suite")).toMatch(/^proven: the full suite/);
			expect(line(res, "next")).toBeUndefined();

			m.record(m.passedOn(m.F));
			expect(m.run().code).toBe(1);
		},
		TIMEOUT,
	);

	it(
		"no suite configured keeps the report's line, and says no record proves it",
		() => {
			const m = mergedWithReport({ version: 1 });
			const res = m.run();
			expect(res.code).toBe(0);
			expect(line(res, "suite")).toBe(`passed at ${m.M.slice(0, 7)}`);
			expect(res.out).toContain(
				"suite: full suite not proven by a record: set suite.command (odin init --suite)",
			);
		},
		TIMEOUT,
	);

	it(
		"with a suite configured, the record is needed before any merge too",
		() => {
			const m = mergedWithReport(undefined, { merge: false });
			const owed = m.run();
			expect(owed.code).toBe(1);
			expect(line(owed, "suite")).toMatch(/^owed: no run of the full suite/);
			expect(line(owed, "next")).toBe(
				"/odin:validate (run `odin queue -- node suite.mjs` on this very commit and write a new report)",
			);
			m.record(m.passedOn(m.M));
			expect(m.run().code).toBe(0);
		},
		TIMEOUT,
	);

	it(
		"the record must be on the report's candidate_revision, not on HEAD",
		() => {
			const m = mergedWithReport(undefined, { merge: false });
			const parent = git(m.dir, "rev-parse", "HEAD~1");
			reportAt(
				m.dir,
				parent,
				`\`node suite.mjs\`, commit \`${parent}\`, exit 0`,
			);
			m.record(m.passedOn(m.M));
			expect(m.run().code).toBe(1);
			m.record(m.passedOn(parent));
			expect(m.run().code).toBe(0);
		},
		TIMEOUT,
	);

	it(
		"a config that cannot be read is broken",
		() => {
			const m = mergedWithReport(undefined, { merge: false });
			put(m.dir, ".odin/config.json", "{bad");
			const res = m.run();
			expect(res.code).toBe(2);
			expect(res.out).toBe("");
			expect(res.err).toMatch(/^target-base: broken: /);
		},
		TIMEOUT,
	);

	it(
		"with no report, a configured suite stops and names the missing report",
		() => {
			const m = mergedWithReport(undefined, { merge: false });
			m.record(m.passedOn(m.M));
			const res = check(m.dir, "--target", "main");
			expect(res.code).toBe(1);
			expect(line(res, "suite")).toMatch(/^not checked: no validation report/);
			expect(line(res, "next")).toMatch(/--validation <report>/);
		},
		TIMEOUT,
	);

	it(
		"a record line that cannot be read is broken, never owed or proven",
		() => {
			const m = mergedWithReport();
			m.record(`${m.passedOn(m.M)}{torn\n`);
			const res = m.run();
			expect(res.code).toBe(2);
			expect(res.out).toBe("");
			expect(res.err).toMatch(/^target-base: broken: the full-suite record/);
		},
		TIMEOUT,
	);
});

describe("merges of the target between slices", () => {
	const MERGE = "git merge --no-ff --no-edit origin/main";
	const marked = (dir, name, trailer) =>
		commit(dir, `${name}.txt`, name, `${name}\n\n${trailer}`);
	const slice = (dir, id, name = id) =>
		marked(dir, name, `Odin-Slice: b/${id}`);
	/** The target moves and is merged into the feature. */
	const mergeTarget = (f, name) => {
		landAtHub(f, name);
		git(f.dir, "fetch", "-q", "origin");
		git(f.dir, ...MERGE.split(" ").slice(1));
	};
	const nextOf = (f) => {
		landAtHub(f, `last${clones}`);
		return line(check(f.dir, "--target", "main"), "next");
	};
	const ASKS = /^none \(the developer decides: .*2 merges/;

	it(
		"do not count against the two at the end",
		() => {
			const f = feature();
			for (const id of ["s1", "s2", "s3"]) {
				slice(f.dir, id);
				if (id !== "s3") mergeTarget(f, `after ${id}`);
			}
			expect(nextOf(f)).toBe(MERGE);
			mergeTarget(f, "end 1");
			expect(nextOf(f)).toBe(MERGE);
			mergeTarget(f, "end 2");
			expect(nextOf(f)).toMatch(ASKS);
		},
		TIMEOUT,
	);

	it.each([
		[
			"a fix commit of a review",
			(dir, n) =>
				marked(dir, `fix${n}`, "Review: .odin/artifacts/reviews/r.md"),
		],
		[
			"a fix commit that carries both trailers",
			(dir, n) =>
				marked(
					dir,
					`fix${n}`,
					`Odin-Slice: b/fix${n}\nReview: .odin/artifacts/reviews/r.md`,
				),
		],
		[
			"a repair that names a slice again",
			(dir, n) => slice(dir, "s1", `repair${n}`),
		],
		["a commit without a trailer", (dir, n) => commit(dir, `x${n}`, "x", "x")],
	])(
		"%s on top of a merge at the end does not start the count again",
		(_name, onTop) => {
			const f = feature();
			slice(f.dir, "s1");
			for (const n of [1, 2]) {
				mergeTarget(f, `end ${n}`);
				onTop(f.dir, n);
			}
			expect(nextOf(f)).toMatch(ASKS);
		},
		TIMEOUT,
	);

	it(
		"are all counted on a feature without trailers",
		() => {
			const f = feature();
			for (const name of ["a", "c"]) {
				mergeTarget(f, name);
				commit(f.dir, `own ${name}.txt`, name, `slice ${name}`);
			}
			expect(nextOf(f)).toMatch(ASKS);
		},
		TIMEOUT,
	);

	it(
		"still tell the developer that a yes accepts the combined result, and still owe the suite",
		() => {
			const f = feature();
			slice(f.dir, "s1");
			mergeTarget(f, "a");
			const tip = slice(f.dir, "s2");
			reportAt(f.dir, tip);
			const res = check(f.dir, "--target", "main", "--validation", "v.md");
			expect(line(res, "note")).toContain("accepts the combined result");
			expect(line(res, "next")).toMatch(/^\/odin:validate/);
		},
		TIMEOUT,
	);
});

describe("merges of another branch", () => {
	it(
		"are not counted as rounds of merging the target",
		() => {
			const f = feature();
			for (const name of ["s1", "s2"]) {
				git(f.dir, "switch", "-q", "-c", name, "main");
				commit(f.dir, `${name}.txt`, name, name);
				git(f.dir, "switch", "-q", "feat/b");
				git(f.dir, "merge", "-q", "--no-ff", "--no-edit", name);
			}
			landAtHub(f);
			expect(line(check(f.dir, "--target", "main"), "next")).toBe(
				"git merge --no-ff --no-edit origin/main",
			);
		},
		TIMEOUT,
	);
});

describe("broken calls", () => {
	it.each([
		["no target", [], "--target is required"],
		["an unknown option", ["--base", "main"], "unknown option: --base"],
		["a name git refuses", ["--target", "a..b"], "no branch name: a..b"],
		[
			"a report that cannot be read",
			["--target", "main", "--validation", "gone.md"],
			"cannot read gone.md",
		],
		[
			"a remote that is not there",
			["--target", "main", "--remote", "nope"],
			"no remote nope",
		],
	])(
		"%s is exit 2 with nothing on stdout",
		(_name, args, detail) => {
			const f = feature();
			const res = check(f.dir, ...args);
			expect(res.code).toBe(2);
			expect(res.out).toBe("");
			expect(res.err).toContain(`target-base: broken: ${detail}`);
		},
		TIMEOUT,
	);

	it("a report that names no commit has none", () => {
		const sha = "a".repeat(40);
		expect(validatedCommit(`\`candidate_revision\`: commit ${sha};`)).toBe(sha);
		expect(validatedCommit("`candidate_revision`: {shared identity}")).toBe(
			null,
		);
	});
});

describe("the guides", () => {
	const read = (rel) =>
		readFileSync(join(ROOT, rel), "utf-8").replace(/\r\n/g, "\n");
	const flat = (rel) => read(rel).replace(/\s+/g, " ");
	const shared = "skills/_shared/review-and-integration.md";

	it("/odin:pr runs the check before the scan and again before it sends", () => {
		const text = read("skills/pr/SKILL.md");
		const call =
			'node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/target-base.mjs" --target <target> --validation <report-path>';
		expect(text.split(call)).toHaveLength(2);
		expect(text.indexOf(call)).toBeLessThan(text.indexOf("odin scan --range"));
		expect(text).toContain("On send, run the target check again");
		expect(text).toContain("**When The Target Moved**");
	});

	it("one guide owns the way out, and says how it ends", () => {
		const text = flat(shared);
		expect(text).toContain("## When The Target Moved");
		expect(text).toContain("Never rebase");
		expect(text).toContain("After two merges");
		expect(text).toContain('target-base.mjs" --target <target> --local');
	});

	it("validate and its template tie the full suite to one commit", () => {
		expect(flat("skills/validate/SKILL.md")).toContain(
			"A full suite counts only for the commit it ran on",
		);
		expect(read("skills/validate/templates/validation.md")).toContain(
			"- Full suite: ",
		);
	});
});
