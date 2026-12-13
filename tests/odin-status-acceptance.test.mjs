// tests/odin-status-acceptance.test.mjs: what `odin status` says about the human
// acceptance of each slice: `accepted`, `awaiting`, `void` or `broken`, or nothing. Real
// repositories, with the history a feature goes through: a second slice, an amend, a
// rebase, a squash merge with the branch deleted, deep-review fix commits, a reopened
// contract, linked worktrees, the fast lane's combined acceptance.

import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recordAcceptance } from "../skills/_shared/acceptance.mjs";
import { recordApproval } from "../skills/_shared/approval.mjs";
import { envelopeSchema } from "../src/contract.ts";
import { statusCommand } from "../src/status.ts";
import { validate } from "./helpers/json-schema.ts";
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
const REVIEW = "Review: .odin/artifacts/reviews/r.md";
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
		fix: (path, text) => commit(path, text, "fix round", REVIEW),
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
	const ownRound = (path, n) =>
		writeFileSync(
			path,
			`${readFileSync(path, "utf-8")}\n#### Test Contract: fix${n}\n\n- **Behavior F${n}**: fixed.\n  - Test: \`tests/fix${n}.test.ts\`\n`,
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
		"when it touches no write-set, the slice owning the round; with no owner, the last",
		() => {
			const f = accepted();
			f.fix("src/shared.ts", "1\n");
			expect(states(f.dir)).toEqual(["accepted", "void"]);
			ownRound(f.s1, 1);
			const { s1, s2 } = read(f.dir);
			expect(s1.reason).toMatch(
				/^fix commit [0-9a-f]+ came after it was accepted, and this slice owns that fix round$/,
			);
			expect(s2.state).toBe("accepted");
		},
		TIMEOUT,
	);

	it(
		"two rounds with two owners are told apart, even after the first is accepted again",
		() => {
			const f = accepted();
			ownRound(f.s1, 1);
			ownRound(f.s2, 2);
			const first = f.fix("src/shared.ts", "1\n");
			expect(states(f.dir)).toEqual(["void", "accepted"]);
			recordAcceptance(f.s1, first, f.dir);
			f.fix("src/shared.ts", "2\n");
			expect(states(f.dir)).toEqual(["accepted", "void"]);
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
