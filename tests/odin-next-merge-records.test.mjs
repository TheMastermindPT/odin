// tests/odin-next-merge-records.test.mjs: merges of the target and commits of Odin's own
// records (src/record-commits.ts) on one branch, in any order. The rule that walks past
// both is src/target-merge.ts's; a merge with a conflict solved by hand is work nobody
// judged, whatever sits on top of it (src/slice-gate.ts standing).

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recordAcceptance } from "../skills/_shared/acceptance.mjs";
import { sliceWork, startAfter } from "../src/slice-start.ts";
import { targetMerges } from "../src/target-merge.ts";
import {
	approved,
	commit,
	next,
	odin,
	passedAt,
	S1,
	S2,
	sliceText,
	world,
} from "./helpers/next-fixtures.mjs";
import { git, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-merge-records-");
afterEach(clean);

const headOf = (dir) => git(dir, "rev-parse", "HEAD");

/** Commits one of Odin's own records, `.odin/` being ignored or not. */
const record = (dir, name) => {
	git(dir, "add", "-f", put(dir, `.odin/evidence/${name}.md`, `${name}\n`));
	git(dir, "commit", "-q", "-m", `record ${name}`);
	return headOf(dir);
};

/** Another feature lands on main as `file`, and main is merged into the checked-out
    branch; a conflict in it is solved by hand. */
const mergeMain = (dir, file) => {
	const back = git(dir, "symbolic-ref", "--short", "HEAD");
	git(dir, "switch", "-q", "main");
	commit(dir, file, "theirs\n", `other ${file}`);
	git(dir, "switch", "-q", back);
	try {
		git(dir, "merge", "-q", "--no-ff", "--no-edit", "main");
	} catch {
		writeFileSync(join(dir, file), "both, by hand\n");
		git(dir, "add", file);
		git(dir, "commit", "-q", "--no-edit");
	}
	return headOf(dir);
};

/** s1 with its source file src/a.mjs, built at W. */
const builtWorld = (lane = "normal") => {
	const w = world(temp(), { intent: { lane }, slice: { lane } });
	const W = commit(w.dir, "src/a.mjs", "ours\n", "s1 source");
	passedAt(w.dir, W, { base: w.X });
	return { ...w, W };
};

/** s2 approved and built on the same branch. */
const buildSecond = (w, lane = "normal") => {
	approved(
		w.dir,
		S2,
		sliceText({ contracts: ["s2-v1"], lane }).replace("src/a.mjs", "src/b.mjs"),
		["s2-v1"],
	);
	return commit(w.dir, "src/b.mjs", "b\n", "s2");
};

const MERGES = [
	["clean", "src/other.mjs"],
	["with a conflict solved by hand", "src/a.mjs"],
];

describe("the work under merges of the target and records", () => {
	it(
		"is found through any order of the two",
		() => {
			const { dir, W } = builtWorld();
			const workOf = (tip) => targetMerges(dir, tip)?.work;
			const R = record(dir, "alone");
			expect(targetMerges(dir, R)).toBeNull();
			git(dir, "reset", "-q", "--hard", W);
			const M1 = mergeMain(dir, "src/one.mjs");
			expect(workOf(M1)).toBe(W);
			const R1 = record(dir, "one");
			expect(workOf(R1)).toBe(W);
			expect(workOf(mergeMain(dir, "src/two.mjs"))).toBe(W);
		},
		TIMEOUT,
	);

	it.each(MERGES)(
		"a merge %s with a record on top is no part of the slice before it",
		(_, file) => {
			const w = builtWorld();
			mergeMain(w.dir, file);
			record(w.dir, "one");
			const { envelope } = next(w.dir);
			expect(envelope.data.state).toBe("review-or-accept");
			expect(odin(w.dir, ["accept", "--check"]).envelope.data).toMatchObject({
				decision: "ready",
				commit: w.W,
			});
		},
		TIMEOUT,
	);
});

describe("the target merged between two slices", () => {
	it.each(MERGES)(
		"%s, after the record of the acceptance: the second slice starts at the merge",
		(_, file) => {
			const w = builtWorld();
			recordAcceptance(join(w.dir, S1), w.W, w.dir);
			record(w.dir, "accepted");
			const M = mergeMain(w.dir, file);
			record(w.dir, "after");
			const S = buildSecond(w);
			const { envelope } = next(w.dir);
			expect(envelope.data.state).toBe("preflight-owed");
			expect(envelope.next).toContain(`--base ${M} --candidate ${S}`);
			expect(odin(w.dir, ["preflight"]).envelope.data.base).toBe(M);
			passedAt(w.dir, S, { slice: "s2-v1", base: M });
			expect(next(w.dir).envelope.data).toMatchObject({
				state: "review-or-accept",
				slice: "s2",
			});
		},
		TIMEOUT,
	);

	it(
		"nothing but records and merges is passed: the slice's own commit stops it",
		() => {
			const w = builtWorld();
			const S = commit(w.dir, "src/b.mjs", "b\n", "s2");
			const M = mergeMain(w.dir, "src/other.mjs");
			// Its contracts name no test file and no commit has a trailer, so nothing tells a
			// loose commit from its own.
			const text = sliceText({ contracts: ["s2-v1"] });
			const work = sliceWork({ slug: "alpha", file: S2, text });
			const startOf = (base) =>
				startAfter(w.dir, { base, candidate: M, accepted: [] }, work);
			expect(startOf(w.W)).toBe(w.W);
			expect(startOf(S)).toBe(M);
		},
		TIMEOUT,
	);
});

describe("a slice accepted at a commit above a merge", () => {
	const check = (w, sha) =>
		odin(w.dir, ["accept", "--check", S1, "--commit", sha]).envelope;

	/** A record commit, or the second slice proven on the merge M, on top of it. */
	const above = {
		"a record": (w) => record(w.dir, "above"),
		"the next slice": (w, M) => {
			const S = buildSecond(w, "fast");
			passedAt(w.dir, S, { slice: "s2-v1", base: M });
			return S;
		},
	};

	it.each(Object.keys(above))(
		"with %s on a clean merge its proofs stand",
		(name) => {
			const w = builtWorld("fast");
			const M = mergeMain(w.dir, "src/other.mjs");
			expect(check(w, above[name](w, M)).data.decision).toBe("ready");
		},
		TIMEOUT,
	);

	it.each(Object.keys(above))(
		"with %s on a merge solved by hand it owes the full suite alone",
		(name) => {
			const w = builtWorld("fast");
			const M = mergeMain(w.dir, "src/a.mjs");
			const tip = above[name](w, M);
			const suite = { command: ["node", "suite.mjs"] };
			// With no suite to run the merge is only named.
			const { data, diagnostics } = check(w, tip);
			expect(data.decision).toBe("ready");
			expect(diagnostics.join()).toContain(M.slice(0, 7));
			put(w.dir, ".odin/config.json", JSON.stringify({ version: 1, suite }));
			const refused = check(w, tip);
			expect(refused.data.owed).toHaveLength(1);
			expect(refused.next).toBe("odin queue -- node suite.mjs");
		},
		TIMEOUT,
	);
});
