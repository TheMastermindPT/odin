// tests/fixture-zoo-long-path.test.mjs — fixture zoo: Windows' 260-character path limit.
// A developer's repository sits deep (nested project folders, a long user name), so
// its files already pass 260 characters and core.longpaths is on. Windows cannot start a
// process whose folder passes about 258 characters, so a scratch copy built inside the
// repository (under its git dir) cannot run its runner at all. Run the way the developer
// runs it (`odin preflight`, then `odin reprove-red`), the re-proof must still run,
// because the scratch copy is a short folder in the system's temporary folder, and its
// own git repository allows long paths: it reads the borrowed objects at the deep
// repository's path (`<repo>/.git/objects/..`), past 260 characters. Windows only:
// elsewhere the limit does not exist and the case is skipped, naming why. Vitest is the
// real one, linked in.

import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { linkVitest } from "./fixtures/zoo/node-runners.mjs";
import {
	cleanupZoo,
	preflightThenReprove,
	ZOO_TIMEOUT,
	zooFolder,
	zooRepo,
} from "./fixtures/zoo/repo.mjs";

afterEach(cleanupZoo);

// The repository's own folder: short enough for git to start in it (a process folder
// must stay under about 258 characters), long enough that its git dir plus a scratch
// folder name would not be.
const REPO_LENGTH = 220;

/** A folder path of exactly `length` characters below `root`, in segments of at most
    40 characters. */
const deepFolder = (root, length) => {
	const parts = [];
	let size = root.length;
	for (; length - size > 42; size += 41) parts.push("d".repeat(40));
	if (length - size < 2) throw new Error(`${root} is too long for ${length}`);
	return join(root, ...parts, "d".repeat(length - size - 1));
};

const TEST = `tests/${"reports".padEnd(50, "r")}/${"monthly-totals".padEnd(40, "t")}.test.mjs`;
const TITLE = "B1: the monthly total adds every entry";

describe("fixture zoo: a repository deep enough to pass Windows' 260-character limit", () => {
	it(
		"odin reprove-red re-proves the slice red, the scratch copy in a short folder",
		(ctx) => {
			if (process.platform !== "win32")
				ctx.skip(
					"unavailable: Windows only (the 260-character limit is Windows')",
				);
			const repo = zooRepo(deepFolder(zooFolder(), REPO_LENGTH), {
				longpaths: true,
			});
			expect(repo.dir.length).toBe(REPO_LENGTH);
			linkVitest(repo);
			repo.put("package.json", '{ "name": "reports", "type": "module" }\n');
			repo.put("src/total.mjs", "export const total = () => 0;\n");
			const base = repo.commit("base");
			repo.put(
				"src/total.mjs",
				"export const total = (xs) => xs.reduce((a, b) => a + b, 0);\n",
			);
			repo.put(
				TEST,
				[
					'import { expect, it } from "vitest";',
					'import { total } from "../../src/total.mjs";',
					`it(${JSON.stringify(TITLE)}, () => expect(total([1, 2])).toBe(3));`,
					"",
				].join("\n"),
			);
			const candidate = repo.commit("slice");
			expect(join(repo.dir, TEST).length).toBeGreaterThan(260);

			const { status, preflight, runs } = preflightThenReprove(repo, {
				base,
				candidate,
				behaviors: [{ id: "B1", does: "totals", test: TITLE, file: TEST }],
			});

			expect(status, JSON.stringify(preflight)).toBe(0);
			expect(runs).toHaveLength(1);
			const [run] = runs;
			expect
				.soft(run?.envelope.verdict, JSON.stringify(run?.envelope))
				.toBe("acceptable");
			expect.soft(run?.envelope.data?.tests).toEqual([
				expect.objectContaining({
					id: `${TEST}::${TITLE}`,
					bucket: "failed",
				}),
			]);
		},
		ZOO_TIMEOUT,
	);
});
