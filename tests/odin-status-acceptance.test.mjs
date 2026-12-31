// tests/odin-status-acceptance.test.mjs: what `odin status` says about the human
// acceptance of each slice: `accepted`, `awaiting`, `void` or `broken`, or nothing. Real
// repositories, with the history a feature goes through: a second slice, an amend, a
// rebase, a squash merge with the branch deleted, deep-review fix commits, a reopened
// contract, linked worktrees, the fast lane's combined acceptance.

import {
	appendFileSync,
	cpSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkApproval } from "../skills/_shared/approval.mjs";
import { envelopeSchema } from "../src/contract.ts";
import { statusCommand } from "../src/status.ts";
import { validate } from "./helpers/json-schema.ts";
import { odin } from "./helpers/next-fixtures.mjs";
import { recordAcceptance, recordApproval } from "./helpers/said-yes.mjs";
import {
	docText,
	FEATURES,
	git,
	ignoredOdinRepo,
	put,
	status,
	temps,
} from "./helpers/status.mjs";
import { gitState, tree } from "./helpers/status-trace.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-acceptance-");
afterEach(clean);

const BUILD = "feat/x";
const reviewPath = (name) => `.odin/artifacts/reviews/${name}.md`;
const reviewLine = (name) => `Review: ${reviewPath(name)}`;
const REVIEW = reviewLine("r");
const evidence = (slice) => `.odin/evidence/features/alpha/slices/${slice}`;

/** A feature `alpha` with approved slices s1 (writes src/a.ts) and s2 (src/b.ts), in a
    main checkout whose `.odin/` is gitignored, on the branch feat/x. */
const feature = ({ buildBranch = BUILD } = {}) => {
	const root = temp();
	const dir = ignoredOdinRepo(root);
	git(dir, "switch", "-q", "-c", BUILD);
	const file = (rel, doc) => {
		const path = put(dir, `${FEATURES}/alpha/${rel}`, docText(doc));
		expect(recordApproval(path, [doc.id], dir).decision).toBe("recorded");
		return path;
	};
	const commit = (path, text, ...message) => {
		put(dir, path, text);
		git(dir, "add", "-A");
		const words = message.flatMap((m) => ["-m", m]);
		git(dir, "commit", "-q", ...words);
		return git(dir, "rev-parse", "HEAD");
	};
	file("intent.md", { id: "alpha", branch: BUILD });
	const slice = (n, writes) =>
		file(`slices/0${n}-s${n}.md`, { id: `s${n}`, buildBranch, writes });
	return {
		root,
		dir,
		commit,
		s1: slice(1, ["src/a.ts"]),
		s2: slice(2, ["src/b.ts"]),
		fix: (path, text, review = "r") =>
			commit(path, text, "fix round", reviewLine(review)),
	};
};

/** A feature whose two slices are built and accepted one after the other. */
const accepted = (options) => {
	const f = feature(options);
	const c1 = f.commit("src/a.ts", "1\n", "s1");
	recordAcceptance(f.s1, c1, f.dir);
	const c2 = f.commit("src/b.ts", "1\n", "s2");
	recordAcceptance(f.s2, c2, f.dir);
	return { ...f, c1, c2 };
};

/** `odin status` in `dir`: the acceptance of each alpha slice, the card and next. */
const read = (dir) => {
	const { exitCode, envelope } = status(dir);
	expect(exitCode).toBe(0);
	expect(validate(envelope, envelopeSchema(statusCommand))).toEqual([]);
	const { data, diagnostics } = envelope;
	const alpha = data.features.find((f) => f.slug === "alpha");
	const [s1, s2] = alpha.slices.map((s) => s.acceptance);
	const card = data.lines.find((l) => l.startsWith("slices:"));
	return { s1, s2, card, next: data.next, diagnostics };
};

const states = (dir) => {
	const { s1, s2 } = read(dir);
	return [s1?.state, s2?.state];
};

describe("accepted", () => {
	it(
		"a slice stays accepted when the next one is committed on top of it",
		() => {
			const f = feature();
			const c1 = f.commit("src/a.ts", "1\n", "s1");
			recordAcceptance(f.s1, c1, f.dir);
			f.commit("src/b.ts", "1\n", "s2");
			const { s1, s2, card } = read(f.dir);
			expect(s1).toEqual({ state: "accepted", commit: c1, reason: null });
			expect(s2).toBeUndefined();
			expect(card).toBe(
				`slices: 01-s1 approved (in-progress), accepted @ ${c1.slice(0, 7)} · 02-s2 approved (in-progress)`,
			);
		},
		TIMEOUT,
	);

	it(
		"reading it writes nothing",
		() => {
			const { dir } = accepted();
			const before = [tree(dir), gitState(dir)];
			expect(states(dir)).toEqual(["accepted", "accepted"]);
			expect([tree(dir), gitState(dir)]).toEqual(before);
		},
		TIMEOUT,
	);

	it(
		"the main checkout on another branch sees a slice built in a linked worktree",
		() => {
			const { root, dir, c1 } = accepted();
			git(dir, "switch", "-q", "main");
			git(dir, "worktree", "add", "-q", `${root}/wt`, BUILD);
			expect(read(dir).s1).toEqual({
				state: "accepted",
				commit: c1,
				reason: null,
			});
			expect(states(`${root}/wt`)).toEqual(["accepted", "accepted"]);
		},
		TIMEOUT,
	);

	it(
		"a squash merge with the branch deleted settles both slices, never voids them",
		() => {
			const { dir, c1 } = accepted();
			git(dir, "switch", "-q", "main");
			git(dir, "merge", "-q", "--squash", BUILD);
			git(dir, "commit", "-q", "-m", "alpha (squashed)", "-m", REVIEW);
			// The branch still there: its history still holds the commits.
			expect(states(dir)).toEqual(["accepted", "accepted"]);
			git(dir, "branch", "-q", "-D", BUILD);
			expect(read(dir).s1).toEqual({
				state: "accepted",
				commit: c1,
				reason: "settled: its build branch feat/x no longer exists",
			});
			expect(states(dir)).toEqual(["accepted", "accepted"]);
		},
		TIMEOUT,
	);

	it(
		"another feature's fix commit merged in later voids nothing",
		() => {
			const { dir, commit } = accepted();
			git(dir, "switch", "-q", "main");
			git(dir, "merge", "-q", "--no-ff", "-m", "merge alpha", BUILD);
			git(dir, "switch", "-q", "-c", "feat/other");
			commit("src/a.ts", "other\n", "fix of another feature", REVIEW);
			git(dir, "switch", "-q", "main");
			git(dir, "merge", "-q", "--no-ff", "-m", "merge other", "feat/other");
			expect(states(dir)).toEqual(["accepted", "accepted"]);
		},
		TIMEOUT,
	);

	it(
		"data.next skips accepted slices, names an earlier unbuilt slice, and moves past implement when every slice is accepted",
		() => {
			const f = feature();
			const c2 = f.commit("src/b.ts", "1\n", "s2");
			recordAcceptance(f.s2, c2, f.dir);
			const first = read(f.dir);
			expect([first.s1, first.s2?.state]).toEqual([undefined, "accepted"]);
			expect(first.next).toEqual({
				action: "implement",
				reason: `/odin:implement ${FEATURES}/alpha/slices/01-s1.md`,
				target: `${FEATURES}/alpha/slices/01-s1.md`,
			});

			// Once every slice is accepted, odin next says what comes.
			const c1 = f.commit("src/a.ts", "1\n", "s1");
			recordAcceptance(f.s1, c1, f.dir);
			const done = read(f.dir);
			expect([done.s1?.state, done.s2?.state]).toEqual([
				"accepted",
				"accepted",
			]);
			expect(done.next).toEqual({
				action: "next",
				reason:
					"odin next (every slice of alpha is finished: it says what comes after them)",
				target: `${FEATURES}/alpha`,
			});

			// A voided slice comes back as the next slice to implement.
			f.fix("src/a.ts", "2\n");
			const voided = read(f.dir);
			expect([voided.s1?.state, voided.s2?.state]).toEqual([
				"void",
				"accepted",
			]);
			expect(voided.next).toEqual({
				action: "implement",
				reason: `/odin:implement ${FEATURES}/alpha/slices/01-s1.md`,
				target: `${FEATURES}/alpha/slices/01-s1.md`,
			});
		},
		TIMEOUT,
	);
});

describe("awaiting", () => {
	const log = (dir, rel) =>
		put(dir, `.odin/evidence/features/alpha/${rel}`, "{}");

	it(
		"shows only with a build branch that exists and a preflight log of the slice",
		() => {
			const f = feature();
			f.commit("src/a.ts", "1\n", "s1");
			expect(states(f.dir)).toEqual([undefined, undefined]);
			log(f.dir, "s1-preflight.log");
			const { s1, s2, card } = read(f.dir);
			expect(s1).toEqual({ state: "awaiting", commit: null, reason: null });
			expect(s2).toBeUndefined();
			expect(card).toContain(
				"01-s1 approved (in-progress), awaiting acceptance",
			);
			log(f.dir, "slices/02-s2/preflight-2.log");
			expect(states(f.dir)).toEqual(["awaiting", "awaiting"]);
			git(f.dir, "switch", "-q", "main");
			git(f.dir, "branch", "-q", "-D", BUILD);
			expect(states(f.dir)).toEqual([undefined, undefined]);
		},
		TIMEOUT,
	);

	it(
		"an old finished slice that records no build branch shows no acceptance state",
		() => {
			const f = feature({ buildBranch: "" });
			f.commit("src/a.ts", "1\n", "s1");
			log(f.dir, "s1-preflight.log");
			const { s1, card } = read(f.dir);
			expect(s1).toBeUndefined();
			expect(card).not.toContain("accept");
		},
		TIMEOUT,
	);

	it(
		"fast lane: both slices await, then one combined commit accepts them",
		() => {
			const f = feature();
			f.commit("src/a.ts", "1\n", "s1");
			const combined = f.commit("src/b.ts", "1\n", "s2");
			log(f.dir, "s1-preflight.log");
			log(f.dir, "s2-preflight.log");
			expect(states(f.dir)).toEqual(["awaiting", "awaiting"]);
			for (const slice of [f.s1, f.s2])
				recordAcceptance(slice, combined, f.dir);
			const { s1, s2 } = read(f.dir);
			expect([s1.commit, s2.commit]).toEqual([combined, combined]);
			expect([s1.state, s2.state]).toEqual(["accepted", "accepted"]);
			f.fix("src/b.ts", "2\n");
			expect(states(f.dir)).toEqual(["accepted", "void"]);
		},
		TIMEOUT,
	);
});

describe("void: the history no longer holds the commit", () => {
	it.each([
		["recorded in the slice", BUILD],
		["kept by the acceptance record only", ""],
	])(
		"an amended commit, the build branch %s",
		(_name, buildBranch) => {
			const { dir, c2 } = accepted({ buildBranch });
			put(dir, "src/b.ts", "amended\n");
			git(dir, "commit", "-q", "-a", "--amend", "-m", "s2 again");
			const { s1, s2, card } = read(dir);
			expect(s1.state).toBe("accepted");
			expect(s2).toEqual({
				state: "void",
				commit: c2,
				reason:
					"its commit is no longer in the history of feat/x (amended, rebased or reset)",
			});
			expect(card).toContain(
				"acceptance void: its commit is no longer in the history of feat/x",
			);
		},
		TIMEOUT,
	);

	it(
		"a rebase voids both, seen from the main checkout too; accepting again holds",
		() => {
			const { dir, s1, commit } = accepted();
			git(dir, "switch", "-q", "main");
			commit("README.md", "main moved\n", "main");
			git(dir, "switch", "-q", BUILD);
			git(dir, "rebase", "-q", "main");
			expect(states(dir)).toEqual(["void", "void"]);
			recordAcceptance(s1, "HEAD~1", dir);
			git(dir, "switch", "-q", "main");
			expect(states(dir)).toEqual(["accepted", "void"]);
		},
		TIMEOUT,
	);

	it(
		"a slice built on no branch is void while HEAD is detached, settled elsewhere",
		() => {
			const f = feature({ buildBranch: "" });
			git(f.dir, "checkout", "-q", "--detach");
			const c1 = f.commit("src/a.ts", "1\n", "s1");
			recordAcceptance(f.s1, c1, f.dir);
			expect(states(f.dir)[0]).toBe("accepted");
			git(f.dir, "commit", "-q", "--amend", "-m", "s1 again");
			expect(read(f.dir).s1.reason).toBe(
				"its commit is not in the history of HEAD",
			);
			git(f.dir, "switch", "-q", "main");
			expect(read(f.dir).s1).toMatchObject({
				state: "accepted",
				reason: "settled: built on no branch, and HEAD is elsewhere",
			});
		},
		TIMEOUT,
	);
});

describe("void: a deep-review fix commit came after it", () => {
	/** Adds the contract of round `n` to a slice file, naming its `review` if given. */
	const ownRound = (path, n, review) =>
		writeFileSync(
			path,
			`${readFileSync(path, "utf-8")}\n#### Test Contract: fix${n}\n\n${review ? `${reviewLine(review)}\n\n` : ""}- **Behavior F${n}**: fixed.\n  - Test: \`tests/fix${n}.test.ts\`\n`,
		);

	it(
		"only the slice whose write-set it touches",
		() => {
			const f = accepted();
			const sha = f.fix("src/a.ts", "2\n");
			const { s1, s2 } = read(f.dir);
			expect(s1).toEqual({
				state: "void",
				commit: f.c1,
				reason: `fix commit ${git(f.dir, "rev-parse", "--short", sha)} changed src/a.ts after it was accepted`,
				fix_commit: sha,
			});
			expect(s2.state).toBe("accepted");
			recordAcceptance(f.s1, sha, f.dir);
			expect(states(f.dir)).toEqual(["accepted", "accepted"]);
		},
		TIMEOUT,
	);

	it(
		"a later commit with no Review trailer voids nothing",
		() => {
			const f = accepted();
			f.commit("src/a.ts", "2\n", "not a fix round", "Mentions a review.");
			expect(states(f.dir)).toEqual(["accepted", "accepted"]);
		},
		TIMEOUT,
	);

	it(
		"when it touches no write-set, the slice whose fix contract names its review",
		() => {
			const f = accepted();
			ownRound(f.s1, 1, "one");
			ownRound(f.s2, 2, "two");
			f.fix("src/shared.ts", "1\n", "one");
			const { s1, s2 } = read(f.dir);
			expect(s1.reason).toMatch(
				/^fix commit [0-9a-f]+ came after it was accepted, and this slice owns that fix round \(fix1\)$/,
			);
			expect(s2.state).toBe("accepted");
		},
		TIMEOUT,
	);

	it(
		"after a rebase and a renewed acceptance, round 2 still voids its own owner",
		() => {
			const f = accepted();
			ownRound(f.s1, 1, "one");
			ownRound(f.s2, 2, "two");
			f.fix("src/shared.ts", "1\n", "one");
			git(f.dir, "switch", "-q", "main");
			f.commit("README.md", "main moved\n", "main");
			git(f.dir, "switch", "-q", BUILD);
			git(f.dir, "rebase", "-q", "main");
			for (const slice of [f.s1, f.s2]) recordAcceptance(slice, "HEAD", f.dir);
			f.fix("src/shared.ts", "2\n", "two");
			expect(states(f.dir)).toEqual(["accepted", "void"]);
		},
		TIMEOUT,
	);

	it(
		"a round that cannot be told goes to the last fix contract, else the last slice",
		() => {
			const f = accepted();
			f.fix("src/shared.ts", "1\n");
			const none = read(f.dir);
			expect(none.s1.state).toBe("accepted");
			expect(none.s2.reason).toMatch(
				/^fix commit [0-9a-f]+ came after it was accepted, in no slice's write-set; no slice has a fix contract, so the last slice counts as its owner$/,
			);
			ownRound(f.s2, 1);
			ownRound(f.s1, 2);
			const last = read(f.dir);
			expect(last.s1.reason).toMatch(
				/^fix commit [0-9a-f]+ came after it was accepted, in no slice's write-set; no fix contract names its review, so the last one \(fix2\) counts as its round$/,
			);
			expect(last.s2.state).toBe("accepted");
		},
		TIMEOUT,
	);

	it(
		"a fix on a later slice's branch reaches a predecessor whose branch is gone",
		() => {
			const f = feature();
			const c1 = f.commit("src/a.ts", "1\n", "s1");
			recordAcceptance(f.s1, c1, f.dir);
			git(f.dir, "switch", "-q", "-c", "feat/y");
			git(f.dir, "branch", "-q", "-D", BUILD);
			const text = readFileSync(f.s2, "utf-8");
			writeFileSync(f.s2, text.replace(BUILD, "feat/y"));
			const c2 = f.commit("src/b.ts", "1\n", "s2");
			recordAcceptance(f.s2, c2, f.dir);
			expect(states(f.dir)).toEqual(["accepted", "accepted"]);
			f.fix("src/a.ts", "2\n");
			expect(states(f.dir)).toEqual(["void", "accepted"]);
		},
		TIMEOUT,
	);

	it(
		"a Review trailer that names no review path is broken, never ignored",
		() => {
			const f = accepted();
			f.commit("src/a.ts", "2\n", "odd", "Review: later");
			const { s1, next } = read(f.dir);
			expect(s1.state).toBe("broken");
			expect(s1.reason).toContain("is not a review path (later)");
			expect(next.action).toBe("reconcile");
		},
		TIMEOUT,
	);

	it.each([".odn/artifacts/reviews/r.md", "artifacts/reviews/r.md"])(
		"a misspelt review path is broken too: %s",
		(path) => {
			const f = accepted();
			f.commit("src/a.ts", "2\n", "odd", `Review: ${path}`);
			expect(read(f.dir).s1.state).toBe("broken");
		},
		TIMEOUT,
	);
});

describe("a Review trailer of another tool, from before Odin (odin#123)", () => {
	const OLD = "Review: .old-flow/evidence/review-1.md";

	it(
		"breaks no slice, and a fix after it still voids what it changed",
		() => {
			const f = feature();
			f.commit("src/old.ts", "1\n", "old fix", OLD);
			const c1 = f.commit("src/a.ts", "1\n", "s1");
			recordAcceptance(f.s1, c1, f.dir);
			const c2 = f.commit("src/b.ts", "1\n", "s2");
			recordAcceptance(f.s2, c2, f.dir);
			expect(states(f.dir)).toEqual(["accepted", "accepted"]);
			f.fix("src/a.ts", "2\n");
			expect(states(f.dir)).toEqual(["void", "accepted"]);
			for (const args of [["next"], ["accept", f.s1, "--check"]]) {
				const { envelope } = odin(f.dir, args);
				expect(envelope.diagnostics.join("\n")).not.toContain(
					"not a review path",
				);
				expect(envelope.status).not.toBe("broken");
			}
		},
		TIMEOUT,
	);
});

describe("void: the contract is another one", () => {
	it(
		"reopening it voids it, and so does approving the new text",
		() => {
			const { dir, s1 } = accepted();
			const text = readFileSync(s1, "utf-8");
			writeFileSync(s1, text.replace("is rejected", "is dropped"));
			expect(read(dir).s1).toMatchObject({
				state: "void",
				reason: "its contract changed since it was approved",
			});
			recordApproval(s1, ["s1"], dir);
			expect(read(dir).s1).toMatchObject({
				state: "void",
				reason: "its contract was approved again after it was accepted",
			});
			expect(states(dir)[1]).toBe("accepted");
		},
		TIMEOUT,
	);
});

describe("void: the same contract approved again after it", () => {
	it(
		"a frontmatter change voids, even though the body hash is the same",
		() => {
			const { dir, s1, c1 } = accepted();
			const text = readFileSync(s1, "utf-8");
			writeFileSync(s1, text.replace("repository: r", "repository: other"));
			expect(read(dir).s1.state).toBe("void");
			recordApproval(s1, ["s1"], dir);
			expect(read(dir).s1).toMatchObject({
				state: "void",
				reason: "its contract was approved again after it was accepted",
			});
			recordAcceptance(s1, c1, dir);
			expect(states(dir)).toEqual(["accepted", "accepted"]);
		},
		TIMEOUT,
	);

	it(
		"an approval that check keeps, or one whose time only a later commit tells, does not",
		() => {
			const { dir, s1 } = accepted();
			appendFileSync(s1, "- 2026-11-22: a note.\n");
			expect(checkApproval(s1, dir).decision).toBe("keep");
			expect(states(dir)).toEqual(["accepted", "accepted"]);
			const folder = join(dir, evidence("01-s1"));
			const [side] = readdirSync(folder).filter((n) =>
				/^approved-.*\.json$/.test(n),
			);
			rmSync(join(folder, side));
			git(dir, "add", "-f", evidence("01-s1"));
			vi.stubEnv("GIT_COMMITTER_DATE", "2099-01-01T00:00:00Z");
			git(dir, "commit", "-q", "-m", "evidence");
			vi.unstubAllEnvs();
			expect(states(dir)).toEqual(["accepted", "accepted"]);
		},
		TIMEOUT,
	);
});

describe("broken: the record cannot be told", () => {
	it(
		"a malformed, unreadable or tied record is broken and the next step reconciles it",
		() => {
			const { dir } = accepted();
			const folder = join(dir, evidence("01-s1"));
			const [name] = readdirSync(folder).filter((n) => /^accepted-/.test(n));
			const good = readFileSync(join(folder, name), "utf-8");
			const tied = JSON.stringify({
				...JSON.parse(good),
				commit: "1".repeat(40),
			});
			for (const [text, why] of [
				["{", /^unreadable acceptance record/],
				["{}", /^malformed acceptance record/],
				[tied, /^cannot tell which acceptance record is the latest/],
			]) {
				writeFileSync(join(folder, "accepted-z.json"), text);
				const { s1, s2, card, next, diagnostics } = read(dir);
				expect(s1).toMatchObject({ state: "broken", commit: null });
				expect(s1.reason).toMatch(why);
				expect(s2.state).toBe("accepted");
				expect(card).toContain(
					"01-s1 approved (in-progress), acceptance broken",
				);
				expect(next).toMatchObject({
					action: "reconcile",
					target: `${FEATURES}/alpha/slices/01-s1.md`,
				});
				expect(next.reason).toContain("its acceptance: ");
				expect(diagnostics.join("\n")).toContain(s1.reason);
			}
			rmSync(join(folder, "accepted-z.json"));
			expect(states(dir)).toEqual(["accepted", "accepted"]);
		},
		TIMEOUT,
	);
});

describe("another feature's work on top", () => {
	/** alpha built and accepted on feat/x, then feature beta on feat/beta from it. */
	const stacked = () => {
		const f = accepted();
		git(f.dir, "switch", "-q", "-c", "feat/beta");
		return f;
	};
	const both = (dir) => expect(states(dir)).toEqual(["accepted", "accepted"]);

	it.each([
		["a file of a slice", "src/a.ts", REVIEW],
		["no file of a slice", "src/beta.ts", REVIEW],
		["a malformed Review trailer", "src/a.ts", "Review: later"],
	])(
		"its fix commit with %s changes nothing, before or after a fast-forward merge",
		(_name, path, trailer) => {
			const { dir, commit } = stacked();
			commit(path, "beta\n", "fix of beta", trailer);
			both(dir);
			git(dir, "switch", "-q", "main");
			git(dir, "merge", "-q", "--ff-only", "feat/beta");
			both(dir);
			git(dir, "branch", "-q", "-D", BUILD);
			both(dir);
			git(dir, "switch", "-q", "feat/beta");
			both(dir);
		},
		TIMEOUT,
	);

	it(
		"a slice with no known build branch is not judged by a branch of another feature",
		() => {
			const { dir, s2, commit } = accepted();
			const folder = join(dir, evidence("02-s2"));
			const [name] = readdirSync(folder).filter((n) => /^accepted-/.test(n));
			const record = JSON.parse(readFileSync(join(folder, name), "utf-8"));
			writeFileSync(
				join(folder, name),
				JSON.stringify({ ...record, build_branch: null }),
			);
			const text = readFileSync(s2, "utf-8");
			writeFileSync(s2, text.replace(`build_branch: ${BUILD}\n`, ""));
			git(dir, "switch", "-q", "-c", "feat/beta");
			commit("src/b.ts", "beta\n", "fix of beta", REVIEW);
			both(dir);
		},
		TIMEOUT,
	);
});

describe("the build branch deleted after a fast-forward merge", () => {
	/** Both slices accepted, merged into main, feat/x deleted, then a fix on main. */
	const merged = (review) => {
		const f = accepted();
		git(f.dir, "switch", "-q", "main");
		git(f.dir, "merge", "-q", "--ff-only", BUILD);
		git(f.dir, "branch", "-q", "-D", BUILD);
		expect(read(f.dir).s1).toMatchObject({ state: "accepted", reason: null });
		if (review)
			put(f.dir, reviewPath("r"), `---\nbranch: ${review}\n---\n\n# Review\n`);
		f.fix("src/a.ts", "2\n");
		return f;
	};

	it(
		"a fix whose review was of the feature's branch voids the slice it touches",
		() => {
			const { s1, s2 } = read(merged(BUILD).dir);
			expect(s1.reason).toMatch(/^fix commit [0-9a-f]+ changed src\/a\.ts/);
			expect(s2.state).toBe("accepted");
		},
		TIMEOUT,
	);

	it(
		"so does one that a fix contract of the feature names, with no review file",
		() => {
			const f = merged();
			writeFileSync(
				f.s2,
				`${readFileSync(f.s2, "utf-8")}\n#### Test Contract: fix1\n\n${REVIEW}\n\n- **Behavior F1**: fixed.\n  - Test: \`tests/fix1.test.ts\`\n`,
			);
			expect(states(f.dir)).toEqual(["void", "accepted"]);
		},
		TIMEOUT,
	);

	it(
		"a fix whose review was of another branch changes nothing",
		() => {
			expect(read(merged("feat/other").dir).s1).toMatchObject({
				state: "accepted",
				reason: null,
			});
		},
		TIMEOUT,
	);

	it(
		"a fix that names no readable review stays accepted and says it cannot be told",
		() => {
			expect(read(merged().dir).s1).toMatchObject({
				state: "accepted",
				reason: expect.stringMatching(
					/^fix commit [0-9a-f]+ came after it was accepted, and its review \.odin\/artifacts\/reviews\/r\.md does not tell which feature it fixed$/,
				),
			});
		},
		TIMEOUT,
	);
});

describe("a build branch that is no longer there by that name", () => {
	it(
		"a renamed branch is followed: an amend and a fix commit still void",
		() => {
			const f = accepted();
			git(f.dir, "branch", "-m", BUILD, "feat/renamed");
			expect(states(f.dir)).toEqual(["accepted", "accepted"]);
			f.fix("src/a.ts", "2\n");
			expect(states(f.dir)).toEqual(["void", "accepted"]);
			git(f.dir, "reset", "-q", "--hard", f.c1);
			const { s1, s2 } = read(f.dir);
			expect(s1.state).toBe("accepted");
			expect(s2.reason).toBe(
				"its commit is no longer in the history of feat/renamed (amended, rebased or reset)",
			);
			// The same from another worktree's branch.
			git(f.dir, "switch", "-q", "main");
			expect(states(f.dir)).toEqual(["accepted", "void"]);
		},
		TIMEOUT,
	);

	it(
		"a wrong name with no other trace is followed to the branch the commit was made on",
		() => {
			const f = accepted();
			const folder = join(f.dir, evidence("02-s2"));
			const [name] = readdirSync(folder).filter((n) => /^accepted-/.test(n));
			const record = JSON.parse(readFileSync(join(folder, name), "utf-8"));
			writeFileSync(
				join(folder, name),
				JSON.stringify({ ...record, build_branch: "feat/typo" }),
			);
			const text = readFileSync(f.s2, "utf-8");
			writeFileSync(f.s2, text.replace(BUILD, "feat/typo"));
			expect(states(f.dir)).toEqual(["accepted", "accepted"]);
			git(f.dir, "commit", "-q", "--amend", "-m", "s2 again");
			expect(states(f.dir)).toEqual(["accepted", "void"]);
		},
		TIMEOUT,
	);
});

describe("a slice's own branch decides first", () => {
	it(
		"slice 2 on its own worktree branch, then slice 1 amended on its branch: void",
		() => {
			const f = feature();
			const c1 = f.commit("src/a.ts", "1\n", "s1");
			recordAcceptance(f.s1, c1, f.dir);
			const worktree = `${f.root}/wt`;
			git(f.dir, "worktree", "add", "-q", "-b", "feat/y", worktree);
			const text = readFileSync(f.s2, "utf-8");
			writeFileSync(f.s2, text.replace(BUILD, "feat/y"));
			put(worktree, "src/b.ts", "1\n");
			git(worktree, "add", "-A");
			git(worktree, "commit", "-q", "-m", "s2");
			recordAcceptance(f.s2, "HEAD", worktree);
			for (const dir of [f.dir, worktree])
				expect(states(dir)).toEqual(["accepted", "accepted"]);
			git(f.dir, "commit", "-q", "--amend", "-m", "s1 again");
			for (const dir of [f.dir, worktree])
				expect(states(dir)).toEqual(["void", "accepted"]);
		},
		TIMEOUT,
	);
});

describe("a write-set that cannot be trusted", () => {
	/** s1's file rewritten by `change`, approved and accepted, then a fix commit. */
	const fixedAfter = (change) => {
		const f = feature();
		writeFileSync(f.s1, change(readFileSync(f.s1, "utf-8")));
		recordApproval(f.s1, ["s1"], f.dir);
		const c1 = f.commit("src/a.ts", "1\n", "s1");
		recordAcceptance(f.s1, c1, f.dir);
		expect(states(f.dir)[0]).toBe("accepted");
		const sha = f.fix("src/b.ts", "2\n");
		return {
			...read(f.dir),
			short: git(f.dir, "rev-parse", "--short", sha),
		};
	};

	it(
		"one that lists no file counts as reached, and says why",
		() => {
			const { s1, short } = fixedAfter((text) =>
				text.replace("- `src/a.ts`", "- the module A"),
			);
			expect(s1).toMatchObject({
				state: "void",
				reason: `fix commit ${short} came after it was accepted and may have changed it: its write-set lists no file`,
			});
		},
		TIMEOUT,
	);

	it(
		"one with a name not read as a file stays accepted, and says what was left out",
		() => {
			const { s1, short } = fixedAfter((text) =>
				text.replace("- `src/a.ts`", "- `src/a.ts`\n- `the parser`"),
			);
			expect(s1.state).toBe("accepted");
			expect(s1.reason).toBe(
				`fix commit ${short} touched no file of its write-set; not read as a file: \`the parser\` (put each file on its own list item)`,
			);
		},
		TIMEOUT,
	);
});

describe("a history cut short", () => {
	it(
		"a commit a shallow clone does not have is broken, never void",
		() => {
			const f = accepted();
			f.commit("src/c.ts", "1\n", "more");
			const clone = `${f.root}/clone`;
			git(
				f.root,
				"clone",
				"-q",
				"--depth",
				"1",
				"-b",
				BUILD,
				`file://${f.dir}`,
				clone,
			);
			cpSync(join(f.dir, ".odin"), join(clone, ".odin"), { recursive: true });
			const { s1 } = read(clone);
			expect(s1.state).toBe("broken");
			expect(s1.reason).toBe(
				`commit ${f.c1.slice(0, 7)} is not here and the history is shallow: run git fetch --unshallow`,
			);
		},
		TIMEOUT,
	);
});
