// accepted-tests.test.mjs: a test found only by its behavior's ID is not asked of a slice
// when another slice was accepted with it as it is now (skills/_shared/accepted-tests.mjs).
// Behavior IDs start again in each feature, so both slices here have a B1. Beta's slice is
// the one under preflight; alpha's is merged into its branch. Real temp repositories.
//
//   npx vitest run tests/accepted-tests.test.mjs

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runPreflight } from "../skills/_shared/slice-preflight.mjs";
import { envelopeSchema } from "../src/contract.ts";
import { preflightCommand } from "../src/preflight.ts";
import { validate } from "./helpers/json-schema.ts";
import {
	approved,
	commit,
	odin,
	S1,
	S2,
	short,
	sliceText,
} from "./helpers/next-fixtures.mjs";
import { recordAcceptance } from "./helpers/said-yes.mjs";
import { git, ignoredOdinRepo, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-accepted-tests-");
afterEach(() => {
	vi.unstubAllEnvs();
	clean();
});

const BETA = ".odin/artifacts/features/beta/slices/01-b1.md";
const OF_ALPHA = "Odin-Slice: alpha/s1";
const OF_BETA = "Odin-Slice: beta/b1";
const THEIRS = "tests/theirs.test.mjs";
const MINE = "tests/mine.test.mjs";
const WHO = "alpha/01-s1";

const js = (...titles) =>
	titles.map((title) => `it("${title}", () => {});\n`).join("");
const THEIR_TESTS = js("B1: reads", "B2: writes");

/** A slice of no branch of its own, so it can be accepted on any. */
const sliceOf = (id, ids = ["B1", "B2"]) =>
	sliceText({ contracts: [id], ids, buildBranch: "" });

/** The developer accepts `slice` at `at`; throws when nothing was recorded. */
const accept = (w, slice, at) => {
	const { decision, reason, path } = recordAcceptance(slice, at, w.dir);
	if (decision !== "recorded") throw new Error(`acceptance: ${reason}`);
	return path;
};

/** A repository at the base `X` with both slices approved; beta's has `lines` under its
    one behavior. */
const world = ({ lines = "" } = {}) => {
	const dir = ignoredOdinRepo(temp());
	const X = git(dir, "rev-parse", "HEAD");
	const s1 = approved(dir, S1, sliceOf("s1"), ["s1"]);
	const withLines = sliceOf("b1", ["B1"]).replace(
		"  - Example: 1 -> 1.\n",
		`$&${lines}`,
	);
	const b1 = approved(dir, BETA, withLines, ["b1"]);
	git(dir, "switch", "-q", "-c", "feat/beta");
	return { dir, X, s1, b1 };
};

/** Alpha built on its own branch from the base, by `build` or one commit, accepted there
    unless told otherwise, and merged into beta's branch. */
const withAlpha = (w, { build, isAccepted = true } = {}) => {
	git(w.dir, "switch", "-q", "-c", "feat/s1", w.X);
	if (build === undefined)
		commit(w.dir, THEIRS, THEIR_TESTS, "alpha", OF_ALPHA);
	else build(w.dir);
	const A = git(w.dir, "rev-parse", "HEAD");
	if (isAccepted) accept(w, w.s1, A);
	git(w.dir, "switch", "-q", "feat/beta");
	git(w.dir, "merge", "-q", "--no-ff", "--no-edit", "feat/s1");
	return { ...w, A };
};

const betaWork = (w, path = MINE, text = js("B1: mine"), ...message) =>
	commit(w.dir, path, text, "beta", ...(message.length ? message : [OF_BETA]));

const preflight = (w, { artifact = w.b1, slice = "b1", base = w.X } = {}) =>
	runPreflight({ artifact, slice, base, candidate: "HEAD", cwd: w.dir });

/** The tests a preflight asks red proofs of. */
const owed = (result) =>
	result.calls.map(({ line }) => /--test '([^']*)'/.exec(line)?.[1]).sort();

const MY_TEST = `${MINE}::B1: mine`;
const THEIR_TEST = `${THEIRS}::B1: reads`;
const told = (result) =>
	result.diagnostics.filter((d) => d.includes("asked for"));

describe("a slice of another feature, accepted and merged after the base", () => {
	it(
		"its tests are not owed here, and one line and the data say so",
		() => {
			const w = withAlpha(world());
			betaWork(w);
			const result = preflight(w);
			expect(owed(result)).toEqual([MY_TEST]);
			expect(result.outcome).toBe("clean");
			expect(told(result)).toEqual([
				`1 test of ${WHO}, unchanged since it was accepted at ${short(w.A)}, is not asked for here`,
			]);
			expect(result.otherSlices).toEqual([
				{ slice: WHO, commit: w.A, tests: [THEIR_TEST], unsure: [] },
			]);
		},
		TIMEOUT,
	);

	it(
		"the same where the slice began before the merge",
		() => {
			const w = world();
			betaWork(w);
			withAlpha(w);
			expect(owed(preflight(w))).toEqual([MY_TEST]);
		},
		TIMEOUT,
	);

	it(
		"a test that the slice changed since stays owed, whatever else its file holds",
		() => {
			const w = withAlpha(world());
			const more = js("B1: reads too");
			betaWork(w, THEIRS, THEIR_TESTS.replace("{}", "{ go(); }") + more);
			const result = preflight(w);
			expect(owed(result)).toEqual([THEIR_TEST, `${THEIRS}::B1: reads too`]);
			expect(result.otherSlices).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a test that a Test line names stays owed",
		() => {
			const lines = `  - Test: \`B1: reads\` in \`${THEIRS}\`\n`;
			const w = withAlpha(world({ lines }));
			betaWork(w);
			expect(owed(preflight(w))).toEqual([THEIR_TEST]);
		},
		TIMEOUT,
	);

	it(
		"a behavior with only tests of the other slice has no test",
		() => {
			const w = withAlpha(world());
			betaWork(w, "src/b.mjs", "b\n");
			const result = preflight(w);
			expect(result.findings).toEqual(["no-test-line: B1"]);
		},
		TIMEOUT,
	);

	it(
		"a test whose table cannot be told is owed, and a line says why",
		() => {
			const table = 'import { ROWS } from "./rows.mjs";\n';
			const text = `${table}it.each(ROWS)("B1: row $n", () => {});\n`;
			const w = withAlpha(world(), {
				build: (dir) => commit(dir, THEIRS, text, "alpha", OF_ALPHA),
			});
			betaWork(w);
			const result = preflight(w);
			expect(owed(result)).toEqual([MY_TEST, `${THEIRS}::B1: row $n`]);
			expect(result.otherSlices[0]).toMatchObject({
				tests: [],
				unsure: [{ test: `${THEIRS}::B1: row $n` }],
			});
			expect(told(result)).toEqual([
				expect.stringMatching(
					/^1 test may be of alpha\/01-s1 and stay asked for, .*its table/,
				),
			]);
		},
		TIMEOUT,
	);

	it(
		"odin preflight and odin accept --check ask for the same tests",
		() => {
			const w = withAlpha(world());
			const B = betaWork(w);
			const call = ["--slice-file", BETA, "--base", w.X, "--candidate", B];
			const { envelope } = odin(w.dir, ["preflight", ...call]);
			expect(validate(envelope, envelopeSchema(preflightCommand))).toEqual([]);
			expect(envelope.data.other_slices[0].tests).toEqual([THEIR_TEST]);
			expect(envelope.data.reprove.join("\n")).not.toContain(THEIRS);
			const check = ["accept", BETA, "--commit", B, "--check"];
			const asked = JSON.stringify(odin(w.dir, check).envelope);
			expect(asked).toContain(MINE);
			expect(asked).not.toContain(THEIRS);
		},
		TIMEOUT,
	);
});

describe("an acceptance that does not count", () => {
	const both = [MY_TEST, THEIR_TEST];

	it(
		"none was given",
		() => {
			const w = withAlpha(world(), { isAccepted: false });
			betaWork(w);
			expect(owed(preflight(w))).toEqual(both);
		},
		TIMEOUT,
	);

	it(
		"its contract was approved again since",
		() => {
			const w = withAlpha(world());
			const text = sliceOf("s1", ["B1", "B2", "B3"]);
			approved(w.dir, S1, text, ["s1"]);
			betaWork(w);
			expect(owed(preflight(w))).toEqual(both);
		},
		TIMEOUT,
	);

	it(
		"an earlier slice of its feature has none",
		() => {
			const w = withAlpha(world(), { isAccepted: false });
			accept(w, approved(w.dir, S2, sliceOf("s2"), ["s2"]), w.A);
			betaWork(w);
			expect(owed(preflight(w))).toEqual(both);
		},
		TIMEOUT,
	);

	it(
		"its record cannot be read, which a line says",
		() => {
			const w = withAlpha(world(), { isAccepted: false });
			writeFileSync(accept(w, w.s1, w.A), "{");
			betaWork(w);
			const result = preflight(w);
			expect(owed(result)).toEqual(both);
			expect(told(result)).toEqual([
				expect.stringMatching(
					/^the acceptances of feature alpha cannot be told, so its tests are asked for here: .*unreadable acceptance record/,
				),
			]);
		},
		TIMEOUT,
	);
});

describe("a slice built on top of this one and accepted first excuses none of its tests", () => {
	/** Alpha on top of beta's own work, in one line of commits, accepted; then more of
	    beta. */
	const stacked = (w, ...message) => {
		const B = betaWork(w, MINE, js("B1: mine"), ...message);
		const A = commit(w.dir, THEIRS, THEIR_TESTS, "alpha", OF_ALPHA);
		return { B, A };
	};
	const more = (w) => betaWork(w, "src/b.mjs", "b\n");

	it(
		"told by the trailer of this slice",
		() => {
			const w = world();
			accept(w, w.s1, stacked(w).A);
			more(w);
			const result = preflight(w);
			expect(owed(result)).toContain(MY_TEST);
			expect(result.otherSlices).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"told by this slice's own acceptance, where its commit has no trailer",
		() => {
			const w = world();
			const { A, B } = stacked(w, "no trailer");
			accept(w, w.b1, B);
			accept(w, w.s1, A);
			more(w);
			expect(owed(preflight(w))).toContain(MY_TEST);
		},
		TIMEOUT,
	);

	it(
		"a commit without a trailer may be this slice's: its tests stay owed, which a line says",
		() => {
			const w = world();
			const { A, B } = stacked(w, "no trailer");
			accept(w, w.s1, A);
			more(w);
			const result = preflight(w);
			expect(owed(result)).toEqual([MY_TEST]);
			expect(result.otherSlices).toMatchObject([
				{ slice: WHO, tests: [THEIR_TEST], unsure: [{ test: MY_TEST }] },
			]);
			expect(told(result)[1]).toContain(
				`commit ${short(B)} changed its file and is of no slice accepted by then`,
			);
		},
		TIMEOUT,
	);

	it(
		"the same where the other slice then renamed the file",
		() => {
			const w = world();
			betaWork(w, MINE, js("B1: mine"), "no trailer");
			git(w.dir, "mv", MINE, "tests/moved.test.mjs");
			const A = commit(w.dir, "src/a.mjs", "a\n", "alpha", OF_ALPHA);
			accept(w, w.s1, A);
			more(w);
			expect(owed(preflight(w))).toEqual(["tests/moved.test.mjs::B1: mine"]);
		},
		TIMEOUT,
	);

	it(
		"a later slice of the same feature",
		() => {
			const w = world();
			const later = BETA.replace("01-b1", "02-b2");
			const b2 = approved(w.dir, later, sliceOf("b2"), ["b2"]);
			betaWork(w);
			const path = "tests/later.test.mjs";
			const B2 = betaWork(w, path, js("B2: later"), "Odin-Slice: beta/b2");
			accept(w, b2, B2);
			more(w);
			expect(owed(preflight(w))).toEqual([MY_TEST]);
		},
		TIMEOUT,
	);

	it(
		"two slices accepted at one commit that holds both",
		() => {
			const w = world();
			const { A } = stacked(w);
			accept(w, w.s1, A);
			accept(w, w.b1, A);
			expect(owed(preflight(w))).toContain(MY_TEST);
		},
		TIMEOUT,
	);
});

describe("git calls", () => {
	/** What git ran for one preflight of `w`. */
	const ran = (w) => {
		const trace = join(w.dir, "..", "trace.txt");
		writeFileSync(trace, "");
		vi.stubEnv("GIT_TRACE", trace);
		preflight(w);
		vi.stubEnv("GIT_TRACE", "0");
		return [
			...readFileSync(trace, "utf-8").matchAll(/built-in: git (\S+)/g),
		].map(([, name]) => name);
	};

	it(
		"one log, and one diff and one read for the accepted commit; none without one",
		() => {
			const w = withAlpha(world(), { isAccepted: false });
			betaWork(w);
			for (const n of [1, 2, 3])
				betaWork(w, `tests/more${n}.test.mjs`, js(`B1: more ${n}`));
			const before = ran(w);
			accept(w, w.s1, w.A);
			const after = ran(w);
			for (const name of before) {
				const at = after.indexOf(name);
				if (at !== -1) after.splice(at, 1);
			}
			expect(after.sort()).toEqual(["cat-file", "diff", "log"]);
			expect(before).not.toContain("log");
		},
		TIMEOUT,
	);
});
