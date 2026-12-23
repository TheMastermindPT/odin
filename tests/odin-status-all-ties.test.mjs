// tests/odin-status-all-ties.test.mjs: which feature an `odin status --all` row shows and
// who it says moves next. A row shows a feature only when its branch is named, by
// `intent.md`, a slice's `build_branch` or a slice's acceptance record; a feature no row
// shows is named once in the fleet part. Real repositories whose linked worktrees share
// the main checkout's gitignored `.odin/`.

import { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { recordAcceptance } from "../skills/_shared/acceptance.mjs";
import { recordApproval } from "../skills/_shared/approval.mjs";
import { cycleShardPath } from "../skills/_shared/cycles.mjs";
import { envelopeSchema } from "../src/contract.ts";
import { statusCommand } from "../src/status.ts";
import { relative } from "../src/status-read.ts";
import { validate } from "./helpers/json-schema.ts";
import { board } from "./helpers/maps.mjs";
import {
	commonDirOf,
	docText,
	FEATURES,
	featureFile,
	git,
	gitDirOf,
	ignoredOdinRepo,
	put,
	status,
	temps,
} from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-ties-");
afterEach(clean);

const HINT = "record `build_branch` in its slice";
const S1 = `${FEATURES}/alpha/slices/01-s1.md`;
const NONE = { who: "none", reason: "nothing in progress in this worktree" };
const ELSEWHERE = "feat/elsewhere";

/** A main checkout and linked worktrees a, b and c, on feat/a, feat/b and feat/c. */
const repo = () => {
	const dir = temp();
	const main = ignoredOdinRepo(dir);
	const [a, b, c] = ["a", "b", "c"].map((name) => {
		git(main, "worktree", "add", "-q", "-b", `feat/${name}`, `${dir}/${name}`);
		return `${dir}/${name}`;
	});
	return { dir, main, a, b, c };
};

/** A feature with an approved intent and one approved slice; returns the slice file. */
const approved = (main, slug, { buildBranch = "" } = {}) => {
	const write = (rel, doc) => {
		const path = put(main, `${FEATURES}/${slug}/${rel}`, docText(doc));
		expect(recordApproval(path, [doc.id], main).decision).toBe("recorded");
		return path;
	};
	write("intent.md", { id: slug, branch: ELSEWHERE });
	return write("slices/01-s1.md", { id: "s1", branch: ELSEWHERE, buildBranch });
};

/** `odin status --all` in `cwd`: its data, its diagnostics and a row by path. */
const all = (cwd) => {
	const { exitCode, envelope } = status(cwd, ["--all"]);
	expect(exitCode).toBe(0);
	expect(validate(envelope, envelopeSchema(statusCommand))).toEqual([]);
	const { data, diagnostics } = envelope;
	const row = (path) => data.worktrees.find((w) => w.path === path);
	return { data, diagnostics, row, fleetLine: data.lines.at(-1) };
};

const features = ({ data }) => data.worktrees.map((w) => w.feature);

describe("odin status --all: a row's feature", () => {
	it(
		"four worktrees share one feature: only the one that builds it shows it and its step",
		() => {
			const { main, a, b, c } = repo();
			approved(main, "alpha", { buildBranch: "feat/b" });
			const read = all(main);
			expect(features(read)).toEqual([null, null, "alpha", null]);
			expect(read.row(b).next).toMatchObject({ action: "implement" });
			expect(read.row(b).waiting_on).toEqual({
				who: "agent",
				reason: `implement ${S1}`,
			});
			for (const idle of [main, a, c]) {
				expect(read.row(idle).next).toMatchObject({
					action: "start",
					target: null,
				});
				expect(read.row(idle).waiting_on).toEqual(NONE);
			}
			expect(read.data.fleet.untied).toEqual([]);
			expect(read.fleetLine).not.toContain("features on no row");
			expect(read.data.lines[2]).toContain(
				`waiting on agent (implement ${S1})`,
			);
			expect(read.data.lines[0]).toContain("feature none · next start");
		},
		TIMEOUT,
	);

	it(
		"a feature no worktree is tied to is named once in the fleet part, at most five on the card",
		() => {
			const { main } = repo();
			const slugs = ["f1", "f2", "f3", "f4", "f5", "f6"];
			for (const slug of slugs)
				featureFile(main, slug, "intent.md", { id: slug, branch: ELSEWHERE });
			const read = all(main);
			expect(features(read)).toEqual([null, null, null, null]);
			expect(read.data.fleet.untied).toEqual(
				slugs.map((feature) => ({ feature, hint: HINT })),
			);
			expect(read.fleetLine).toContain(
				` · features on no row: f1, f2, f3, f4, f5 and 1 more (${HINT})`,
			);
			expect(read.data.lines.filter((l) => /\bf1\b/.test(l))).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"two worktrees each show their own feature",
		() => {
			const { main, a, b } = repo();
			approved(main, "alpha", { buildBranch: "feat/a" });
			featureFile(main, "beta", "intent.md", { id: "beta", branch: "feat/b" });
			const read = all(main);
			expect(features(read)).toEqual([null, "alpha", "beta", null]);
			expect(read.row(a).next.target).toContain("/alpha/");
			expect(read.row(b).next.target).toContain("/beta/");
			expect(read.data.fleet.untied).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"the branch an acceptance record kept ties a slice that records none, and an accepted feature is never untied",
		() => {
			const { main, c } = repo();
			const slice = approved(main, "alpha");
			put(c, "src/c.ts", "1\n");
			git(c, "add", "-A");
			git(c, "commit", "-q", "-m", "s1");
			const sha = git(c, "rev-parse", "HEAD");
			const { decision, record } = recordAcceptance(slice, sha, c);
			expect([decision, record.build_branch]).toEqual(["recorded", "feat/c"]);
			const finished = all(main);
			expect(features(finished)).toEqual([null, null, null, "alpha"]);
			const { next, waiting_on } = finished.row(c);
			expect(next).toMatchObject({ action: "next" });
			expect(waiting_on).not.toEqual(NONE);
			expect(finished.row(main).next).toMatchObject({ action: "start" });
			git(c, "switch", "-q", "--detach");
			const detached = all(main);
			expect(features(detached)).toEqual([null, null, null, null]);
			expect(detached.data.fleet.untied).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a detached worktree shows no feature, and a bare or prunable one stays unknown",
		() => {
			const { dir, main, b } = repo();
			approved(main, "alpha", { buildBranch: "feat/b" });
			git(b, "switch", "-q", "--detach");
			git(main, "worktree", "add", "-q", "-b", "feat/gone", `${dir}/gone`);
			git(main, "worktree", "lock", `${dir}/gone`);
			git(main, "worktree", "unlock", `${dir}/gone`);
			writeFileSync(
				`${gitDirOf(`${dir}/gone`)}/gitdir`,
				`${dir}/nowhere/.git\n`,
			);
			const read = all(main);
			expect(read.row(b)).toMatchObject({
				branch: "(detached)",
				feature: null,
				waiting_on: NONE,
			});
			const gone = read.data.worktrees.find((w) => w.branch === "feat/gone");
			expect(gone).toMatchObject({
				state: "unknown (prunable)",
				feature: null,
				next: null,
				waiting_on: null,
			});
			expect(read.data.fleet.untied).toEqual([
				{ feature: "alpha", hint: HINT },
			]);

			const bareDir = temp();
			git(bareDir, "clone", "-q", "--bare", main, `${bareDir}/bare.git`);
			git(`${bareDir}/bare.git`, "worktree", "add", "-q", `${bareDir}/wt1`);
			const bare = all(`${bareDir}/wt1`);
			expect(bare.data.worktrees.map((w) => w.state)).toEqual([
				"unknown (bare)",
				"ok",
			]);
			expect(bare.data.worktrees[1].waiting_on).toEqual(NONE);
		},
		TIMEOUT,
	);

	it(
		"plain status and the board show the latest-changed feature as a fallback, never its next step",
		() => {
			const { main, a } = repo();
			approved(main, "alpha", { buildBranch: "feat/b" });
			expect(features(all(main))[1]).toBeNull();
			expect(status(a).envelope.data).toMatchObject({
				current_by: "latest-change",
				next: { action: "start" },
			});
			const { exitCode, envelope } = board(main, ["--stdout"]);
			expect(exitCode).toBe(0);
			expect(envelope.data.board.fleet).not.toHaveProperty("untied");
			const row = envelope.data.board.worktrees.find((w) => w.path === a);
			expect(row).toMatchObject({
				feature: "alpha",
				current_by: "latest-change",
				waiting_on: { who: "unknown" },
			});
		},
		TIMEOUT,
	);

	it(
		"a row with no feature names its own handoff, never another worktree's brief or drafts",
		() => {
			const { main, a, b } = repo();
			put(
				main,
				".odin/artifacts/research/notes.md",
				"---\nstatus: in-progress\n---\n\n# Notes\n",
			);
			put(
				gitDirOf(a),
				"odin/handoff.json",
				JSON.stringify({
					v: 1,
					next: "/odin:validate",
					time: "2026-11-20T10:00:00Z",
					branch: "feat/a",
					artifact: null,
				}),
			);
			const read = all(main);
			expect(read.row(a).next.action).toBe("handoff");
			expect(read.row(a).waiting_on.who).toBe("lead");
			expect(read.row(b).next.action).toBe("start");
			expect(read.row(main).next.target).toBe(
				".odin/artifacts/research/notes.md",
			);
			expect(read.row(main).waiting_on.who).toBe("agent");
		},
		TIMEOUT,
	);
});

describe("odin status --all: who moves next", () => {
	it(
		"a built slice awaiting acceptance waits on the human, and so does a void one",
		() => {
			const { main, b } = repo();
			const slice = approved(main, "alpha", { buildBranch: "feat/b" });
			const commit = (text) => {
				put(b, "src/b.ts", text);
				git(b, "add", "-A");
				git(b, "commit", "-q", "-m", text);
				return git(b, "rev-parse", "HEAD");
			};
			const sha = commit("one");
			put(main, ".odin/evidence/features/alpha/s1-preflight.log", "{}");
			const awaiting = all(main);
			expect(awaiting.row(b).waiting_on).toEqual({
				who: "human",
				reason: `accept ${S1}`,
			});
			expect(awaiting.data.lines[2]).toContain(
				`waiting on human (accept ${S1})`,
			);
			recordAcceptance(slice, sha, b);
			git(b, "commit", "-q", "--amend", "-m", "amended");
			const { who, reason } = all(main).row(b).waiting_on;
			expect(who).toBe("human");
			expect(reason).toMatch(/^accept \S+01-s1\.md again: .*amended/);
		},
		TIMEOUT,
	);

	it(
		"an ask marker that cannot be read makes agent and none rows unknown",
		() => {
			const { main, a, b } = repo();
			approved(main, "alpha", { buildBranch: "feat/b" });
			put(commonDirOf(main), "odin/asks/toolu_bad.json", "{not json");
			const read = all(main);
			for (const path of [a, b])
				expect(read.row(path).waiting_on).toMatchObject({
					who: "unknown",
					reason: expect.stringMatching(
						/^ask marker toolu_bad\.json unreadable/,
					),
				});
		},
		TIMEOUT,
	);
});

/** Approves the slice `s<n>` of `slug` built on `buildBranch`; returns its file. */
const addSlice = (main, slug, n, buildBranch) => {
	const path = put(
		main,
		`${FEATURES}/${slug}/slices/0${n}-s${n}.md`,
		docText({ id: `s${n}`, branch: ELSEWHERE, buildBranch }),
	);
	expect(recordApproval(path, [`s${n}`], main).decision).toBe("recorded");
	return path;
};

describe("odin status --all: a tied row's steps are its own", () => {
	it(
		"two slices built in two worktrees: each row names the step of its own slice",
		() => {
			const { main, a, b } = repo();
			const s1 = approved(main, "alpha", { buildBranch: "feat/a" });
			addSlice(main, "alpha", 2, "feat/b");
			const log = ".odin/evidence/features/alpha/s1-preflight.log";
			put(main, log, "{}");
			const S2 = S1.replace("01-s1", "02-s2");
			const awaiting = all(main);
			expect(features(awaiting)).toEqual([null, "alpha", "alpha", null]);
			expect(awaiting.row(a).next.target).toBe(S1);
			expect(awaiting.row(a).waiting_on).toEqual({
				who: "human",
				reason: `accept ${S1}`,
			});
			expect(awaiting.row(b).next.target).toBe(S2);
			expect(awaiting.row(b).waiting_on).toEqual({
				who: "agent",
				reason: `implement ${S2}`,
			});
			// s1 accepted: nothing is left on a, whatever b still builds.
			const sha = git(a, "rev-parse", "HEAD");
			expect(recordAcceptance(s1, sha, a).decision).toBe("recorded");
			const accepted = all(main);
			expect(accepted.row(a).next.action).toBe("start");
			expect(accepted.row(a).waiting_on).toEqual(NONE);
			expect(accepted.row(b).next.target).toBe(S2);
		},
		TIMEOUT,
	);

	it(
		"the branch intent.md names, with every slice built elsewhere, has no step",
		() => {
			const { main, a, b } = repo();
			const intent = put(
				main,
				`${FEATURES}/alpha/intent.md`,
				docText({ id: "alpha", branch: "feat/a" }),
			);
			recordApproval(intent, ["alpha"], main);
			addSlice(main, "alpha", 1, "feat/b");
			const read = all(main);
			expect(features(read)).toEqual([null, "alpha", "alpha", null]);
			expect(read.row(a).next.action).toBe("start");
			expect(read.row(a).waiting_on).toEqual(NONE);
			expect(read.row(b).next.action).toBe("implement");
		},
		TIMEOUT,
	);

	it(
		"a shared flat brief in review is the main checkout's step, not a tied row's",
		() => {
			const { main, b } = repo();
			approved(main, "alpha", { buildBranch: "feat/b" });
			const brief = ".odin/artifacts/designs/flat.md";
			put(main, brief, docText({ id: "flat", status: "in-review" }));
			const read = all(main);
			expect(read.row(b).next).toMatchObject({
				action: "implement",
				target: S1,
			});
			expect(read.row(main).next).toMatchObject({
				action: "approve",
				target: brief,
			});
		},
		TIMEOUT,
	);

	it(
		"a corrupt file of another feature is not a tied row's step, its own is",
		() => {
			const { main, a, b } = repo();
			approved(main, "alpha", { buildBranch: "feat/a" });
			approved(main, "beta", { buildBranch: "feat/b" });
			const record = "01-s1/accepted-000000000000-x.json";
			put(main, `.odin/evidence/features/beta/slices/${record}`, "{");
			const read = all(main);
			expect(read.row(a).next).toMatchObject({
				action: "implement",
				target: S1,
			});
			expect(read.row(b).next).toMatchObject({
				action: "reconcile",
				target: S1.replace("alpha", "beta"),
			});
			expect(read.diagnostics.join("\n")).toContain(record.slice(6));
		},
		TIMEOUT,
	);
});

describe("odin status --all: finished features", () => {
	/** Marks the slice file `path` done. */
	const done = (path) =>
		writeFileSync(
			path,
			readFileSync(path, "utf-8").replace("in-progress", "done"),
		);

	it(
		"an unfinished feature on the branch wins over a finished one changed later",
		() => {
			const { main, b } = repo();
			approved(main, "alpha", { buildBranch: "feat/b" });
			const old = approved(main, "beta", { buildBranch: "feat/b" });
			done(old);
			const later = new Date(Date.now() + 60_000);
			utimesSync(old, later, later);
			const read = all(main);
			expect(read.row(b).feature).toBe("alpha");
			expect(read.diagnostics).toContain(
				`${b}: 2 features name branch feat/b (alpha, beta): showing alpha, the most recently changed one in progress`,
			);
		},
		TIMEOUT,
	);

	it(
		"done does not finish a slice that still awaits acceptance",
		() => {
			const { main } = repo();
			git(main, "branch", "-q", ELSEWHERE);
			done(approved(main, "alpha", { buildBranch: ELSEWHERE }));
			expect(all(main).data.fleet.untied).toEqual([]);
			const log = ".odin/evidence/features/alpha/s1-preflight.log";
			put(main, log, "{}");
			expect(all(main).data.fleet.untied).toEqual([
				{ feature: "alpha", hint: HINT },
			]);
		},
		TIMEOUT,
	);
});

describe("relative", () => {
	it.each([
		[
			"tied: /x y/r/.odin/e/a.json, /x y/r/.odin/e/b.json",
			"tied: .odin/e/a.json, .odin/e/b.json",
		],
		[
			String.raw`tied: C:\x\.odin\a.json, C:\x\.odin\b.json`,
			String.raw`tied: .odin\a.json, .odin\b.json`,
		],
		[
			"cannot read /tmp/a.txt, /r/.git/odin/b.json",
			"cannot read /tmp/a.txt, .git/odin/b.json",
		],
		["reconcile .odin/a/b.md: why", "reconcile .odin/a/b.md: why"],
	])("%s", (text, shown) => {
		expect(relative(text)).toBe(shown);
	});
});

describe("odin status --all: a broken handoff", () => {
	it(
		"is unknown for its own row, told from the git folder, and none elsewhere",
		() => {
			const { dir, main, a, b } = repo();
			put(gitDirOf(a), "odin/handoff.json", "{");
			const read = all(main);
			const { who, reason } = read.row(a).waiting_on;
			expect(who).toBe("unknown");
			expect(reason).toMatch(/^reconcile \.git\S*handoff\.json: handoff /);
			expect(reason).not.toContain(dir);
			expect(read.row(b).waiting_on).toEqual(NONE);
		},
		TIMEOUT,
	);
});

describe("odin status --all: what may name a branch cannot be read", () => {
	const unknownRow = (read, path, why) => {
		const row = read.row(path);
		expect(row).toMatchObject({ feature: null, next: null });
		expect(row.waiting_on.who).toBe("unknown");
		expect(row.waiting_on.reason).toMatch(why);
		const said = read.diagnostics.filter((d) =>
			d.startsWith(`${path}: cannot tell its feature: `),
		);
		expect(said).toHaveLength(1);
		expect(said[0].slice(path.length)).toMatch(why);
		// Paths are told from the repository, never in full.
		for (const text of [row.waiting_on.reason, said[0].slice(path.length)])
			expect(text.replaceAll("\\", "/")).not.toContain(
				path.slice(0, path.lastIndexOf("/")),
			);
	};

	it(
		"a broken acceptance record",
		() => {
			const { main, a, b } = repo();
			approved(main, "alpha", { buildBranch: "feat/b" });
			const record = "accepted-000000000000-x.json";
			put(main, `.odin/evidence/features/alpha/slices/01-s1/${record}`, "{");
			const read = all(main);
			unknownRow(read, a, /acceptance of \S+01-s1\.md: .*accepted-0+-x\.json/);
			// Named by its slice, b needs no record to be tied.
			expect(read.row(b).feature).toBe("alpha");
		},
		TIMEOUT,
	);

	it(
		"an intent.md that is a folder",
		() => {
			const { main, a } = repo();
			put(main, `${FEATURES}/alpha/intent.md/x.txt`, "x");
			const read = all(main);
			unknownRow(read, a, /features\/alpha\/intent\.md: .*cannot read/);
			expect(read.data.fleet.untied).toEqual([
				{ feature: "alpha", hint: HINT },
			]);
		},
		TIMEOUT,
	);

	it.each([
		["a missing closing line", (text) => text.replace("\n---\n\n#", "\n\n#")],
		["a blank first line", (text) => `\n${text}`],
	])(
		"a frontmatter with %s, in an intent.md or a slice file",
		(_, spoil) => {
			const { main, a } = repo();
			const intent = featureFile(main, "alpha", "intent.md", {
				id: "alpha",
				branch: "feat/a",
			});
			const text = readFileSync(intent, "utf-8");
			writeFileSync(intent, spoil(text));
			unknownRow(all(main), a, /alpha\/intent\.md: .*frontmatter/);
			writeFileSync(intent, text.replace("feat/a", ELSEWHERE));
			const slice = featureFile(main, "alpha", "slices/01-s1.md", {
				id: "s1",
				buildBranch: "feat/a",
			});
			writeFileSync(slice, spoil(readFileSync(slice, "utf-8")));
			unknownRow(all(main), a, /slices\/01-s1\.md: .*frontmatter/);
		},
		TIMEOUT,
	);

	it(
		"a byte order mark is read past: the branch still names the row's feature",
		() => {
			const { main, a } = repo();
			const intent = featureFile(main, "alpha", "intent.md", {
				id: "alpha",
				branch: "feat/a",
			});
			writeFileSync(intent, `\uFEFF${readFileSync(intent, "utf-8")}`);
			expect(all(main).row(a).feature).toBe("alpha");
		},
		TIMEOUT,
	);

	it(
		"the cycle log an open question needs is told from the git folder",
		() => {
			const { dir, main, b } = repo();
			const common = commonDirOf(main);
			const marker = { at: Date.now() - 60_000, worktree: b };
			put(common, "odin/asks/toolu_1.json", JSON.stringify(marker));
			mkdirSync(cycleShardPath(common, b), { recursive: true });
			const { who, reason } = all(main).row(b).waiting_on;
			expect(who).toBe("unknown");
			expect(reason).toMatch(/^open ask: cycle log unreadable/);
			expect(reason.replaceAll("\\", "/")).not.toContain(dir);
		},
		TIMEOUT,
	);

	it(
		"a features folder that cannot be listed",
		() => {
			const { main, a } = repo();
			put(main, FEATURES, "a file");
			unknownRow(all(main), a, /cannot list \.odin\/artifacts\/features/);
		},
		TIMEOUT,
	);
});
