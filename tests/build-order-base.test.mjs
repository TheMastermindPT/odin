// tests/build-order-base.test.mjs: the base `odin accept` and `odin next` judge a slice on when
// it was built before the slice with the lower number (src/slice-gate.ts before): never a
// commit that holds its own work, also when no preflight of it is on record.

import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	approved,
	commit,
	FEATURE,
	INTENT,
	intentText,
	next,
	odin,
	preflightAt,
	S1,
	S2,
	sliceText,
} from "./helpers/next-fixtures.mjs";
import { recordAcceptance } from "./helpers/said-yes.mjs";
import { git, ignoredOdinRepo, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-build-order-");
afterEach(clean);

const S3 = `${FEATURE}/slices/03-s3.md`;
const BRANCH = "feat/alpha";
const FILES = { s1: S1, s2: S2, s3: S3 };

const document = (id) =>
	sliceText({ contracts: [`${id}-v1`], ids: ["B1"], buildBranch: BRANCH })
		.replace("- `src/a.mjs`", `- \`src/${id}.mjs\``)
		.replace(
			"Example: 1 -> 1.\n",
			`Example: 1 -> 1.\n  - Test: \`B1: ${id}\` in \`tests/${id}.test.mjs\`\n`,
		);

/** s1, s3 and s2 built in that order; `acceptAt` tells where s3 is accepted: "own" commit or
    the "last" one, after s2, or "never". With `isMarked` each commit has its slice's trailer, with
    `isJudged` each slice a preflight on record. Then a commit that brings the proofs of s3
    back: `asked()` is the base of the preflight that accepting it again asks for. */
const world = ({
	acceptAt,
	isMarked = false,
	isJudged = false,
	order = ["s1", "s3", "s2"],
}) => {
	const dir = ignoredOdinRepo(temp());
	const main = git(dir, "rev-parse", "HEAD");
	approved(dir, INTENT, intentText(), ["alpha"]);
	for (const id of order) approved(dir, FILES[id], document(id), [`${id}-v1`]);
	git(dir, "switch", "-q", "-c", BRANCH);
	const at = { main };
	for (const id of order) {
		const base = git(dir, "rev-parse", "HEAD");
		put(dir, `tests/${id}.test.mjs`, `it("B1: ${id}", () => {});\n`);
		const trailer = isMarked ? [`Odin-Slice: alpha/${id}`] : [];
		at[id] = commit(dir, `src/${id}.mjs`, `${id}\n`, id, ...trailer);
		if (isJudged)
			preflightAt(dir, at[id], "acceptable", { base, slice: `${id}-v1` });
		if (id !== "s3" || acceptAt === "own")
			recordAcceptance(join(dir, FILES[id]), at[id], dir);
	}
	if (acceptAt === "last") {
		at.last = commit(dir, "src/more.mjs", "more\n", "more");
		recordAcceptance(join(dir, S3), at.last, dir);
	}
	const again = commit(dir, "src/s3.mjs", "again\n", "again");
	return { dir, at, again, asked: () => baseAsked(dir, again) };
};

/** The base in what accepting s3 at `commit` asks for. */
const baseAsked = (dir, commit) => {
	const args = ["accept", S3, "--check", "--commit", commit];
	const { data, summary } = odin(dir, args).envelope;
	const run = data.owed?.map((o) => o.run ?? "").join("\n") ?? summary;
	return /--base (\S+|<[^>]*>)/.exec(run)?.[1] ?? run;
};

describe("the base of a slice built before the one with the lower number", () => {
	it.each([
		["a preflight on record", { acceptAt: "own", isJudged: true }],
		["its acceptance alone", { acceptAt: "own" }],
		[
			"its trailer, accepted with a later commit",
			{ acceptAt: "last", isMarked: true },
		],
	])(
		"is the commit it was built on, told by %s",
		(_name, given) => {
			const { at, asked } = world(given);
			expect(asked()).toBe(at.s1);
		},
		TIMEOUT,
	);

	it(
		"is not told when nothing says where its work is",
		() => {
			const { at, asked } = world({ acceptAt: "last" });
			expect(asked()).toBe(at.s2);
		},
		TIMEOUT,
	);

	it(
		"stays the slice before it, when that one was built first",
		() => {
			const order = ["s1", "s2", "s3"];
			const { at, asked } = world({ acceptAt: "own", isMarked: true, order });
			expect(asked()).toBe(at.s2);
		},
		TIMEOUT,
	);

	it(
		"is where the branch left the target, when it was built before every other",
		() => {
			const order = ["s3", "s1", "s2"];
			const { at, asked } = world({ acceptAt: "own", order });
			expect(asked()).toBe(at.main);
		},
		TIMEOUT,
	);

	it(
		"is not a commit that holds it in `odin next` either",
		() => {
			const w = world({ acceptAt: "never", isMarked: true });
			expect(next(w.dir).envelope.next).toBe(
				`odin preflight --slice-file ${S3} --slice s3-v1 --base ${w.at.s1} --candidate ${w.again}`,
			);
		},
		TIMEOUT,
	);
});
