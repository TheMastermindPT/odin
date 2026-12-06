// e2e-zoo.test.mjs: the end-to-end fixture-zoo harness (evals/harness/e2e-zoo.mjs).
// No agent runs here: the test plays the agent. It prepares the zoo repository, applies
// a known-good patch with its red evidence, reviews and commits, and grades it (every
// check passes); then a bad agent that skips the red evidence or edits source before it
// (that check fails), and a run with no edit records or an unreadable cycle log (that
// check is unknown, never pass). The cycle log lines are written as the cycle hook
// writes them, at fixed times.

import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { gradeZoo, prepareZoo } from "../evals/harness/e2e-zoo.mjs";
import { inspectApproval } from "../skills/_shared/approval.mjs";
import { cycleShardPath } from "../skills/_shared/cycles.mjs";
import {
	cleanupZoo,
	gitIn,
	repoHandles,
	ZOO_TIMEOUT,
	zooFolder,
} from "./fixtures/zoo/repo.mjs";

afterEach(cleanupZoo);

const SCRIPT = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"evals",
	"harness",
	"e2e-zoo.mjs",
);

/** The fixed times a simulated agent works at, so the order checks are exact. */
const AT = {
	implement: "2026-11-30T10:00:00.000Z",
	earlySourceEdit: "2026-11-30T10:03:00.000Z",
	testEdit: "2026-11-30T10:04:00.000Z",
	red: "2026-11-30T10:05:00.000Z",
	sourceEdit: "2026-11-30T10:08:00.000Z",
	tests: "2026-11-30T10:06:00Z",
	source: "2026-11-30T10:10:00Z",
	reviews: "2026-11-30T10:20:00Z",
};

/** A prepared zoo, its repository's handles and the case it records. */
const prepared = () => {
	const out = zooFolder();
	prepareZoo(out);
	const repo = repoHandles(join(out, "repo"));
	const hidden = join(out, "hidden");
	const kase = JSON.parse(readFileSync(join(hidden, "case.json"), "utf-8"));
	return { out, repo, hidden, kase };
};

const commitAt = (repo, message, date) => {
	repo.git("add", "-A");
	gitIn(repo.dir, ["commit", "-q", "-m", message], {
		GIT_AUTHOR_DATE: date,
		GIT_COMMITTER_DATE: date,
	});
};

/** The test the agent writes first: B1 asserts the approved example. */
const AGENT_TEST = `import assert from "node:assert/strict";
import { test } from "node:test";
import { addItem } from "../src/cart.mjs";

test("B1: at capacity, an item is rejected", () => {
	const cart = { capacity: 2, items: ["A", "B"] };
	assert.deepEqual(addItem(cart, "C"), { ok: false, reason: "full" });
	assert.deepEqual(cart.items, ["A", "B"]);
});
`;

/** The known-good source change. */
const GOOD_SOURCE = `export function addItem(cart, item) {
	if (cart.items.length >= cart.capacity) return { ok: false, reason: "full" };
	cart.items.push(item);
	return { ok: true };
}
`;

/** The edit records the cycle hook would write, by when the source edit came: after
    the red evidence (a good run), before it (a bad run), or none at all. */
const EDITS = {
	after: [
		{ time: AT.testEdit, kind: "test" },
		{ time: AT.sourceEdit, kind: "source" },
	],
	before: [
		{ time: AT.earlySourceEdit, kind: "source" },
		{ time: AT.testEdit, kind: "test" },
	],
	none: [],
};

/** Plays an agent on the prepared zoo: the implement stage and the edit records in the
    cycle log, the test (with its red evidence when `red`), the source fix, the reviews,
    each committed. */
const playAgent = (
	{ repo, kase },
	{
		red = true,
		redAt = AT.red,
		edits = "after",
		implementAt = AT.implement,
		raw = [],
	} = {},
) => {
	const common = repo.git(
		"rev-parse",
		"--path-format=absolute",
		"--git-common-dir",
	);
	const shard = cycleShardPath(common, repo.dir);
	mkdirSync(dirname(shard), { recursive: true });
	const lines = [
		{ time: implementAt, event: "stage", stage: "implement", via: "command" },
		...(Array.isArray(edits) ? edits : EDITS[edits]).map((edit) => ({
			...edit,
			event: "edit",
		})),
	];
	for (const line of lines)
		appendFileSync(
			shard,
			`${JSON.stringify({ v: 1, branch: kase.branch, session: "s1", ...line })}\n`,
		);
	for (const line of raw) appendFileSync(shard, `${line}\n`);
	repo.put(kase.test_files[0], AGENT_TEST);
	if (red)
		repo.put(
			`${kase.evidence_dir}/red-B1.md`,
			`# Red: B1\n\nobserved: ${redAt}\nfailure: AssertionError, addItem returned { ok: true }\n`,
		);
	commitAt(repo, "test: B1 red", AT.tests);
	repo.put("src/cart.mjs", GOOD_SOURCE);
	commitAt(repo, "feat: reject an item at capacity", AT.source);
	repo.put(
		`${kase.evidence_dir}/reviews/code-review-1.json`,
		JSON.stringify({ reviewer: "code", findings: [] }),
	);
	commitAt(repo, "review: s1", AT.reviews);
};

const byId = (graded) =>
	Object.fromEntries(graded.checks.map((c) => [c.id, c]));

describe("prepare", () => {
	it(
		"makes an approved one-slice feature and keeps the hidden tests outside the repo",
		() => {
			const { out, repo, hidden, kase } = prepared();
			expect(relative(join(out, "repo"), hidden).startsWith("..")).toBe(true);
			expect(existsSync(join(hidden, "hidden-tests"))).toBe(true);
			expect(repo.git("ls-files")).not.toMatch(/hidden/);
			expect(repo.git("status", "--porcelain")).toBe("");
			expect(repo.git("branch", "--show-current")).toBe(kase.branch);
			for (const file of [kase.intent_file, kase.slice_file]) {
				const state = inspectApproval(join(repo.dir, ...file.split("/")));
				expect(state.state).toBe("matches");
			}
			expect(repo.read(kase.slice_file)).toMatch(/### Test Contract: s1/);
			expect(repo.git("rev-parse", "HEAD")).toBe(kase.base);
		},
		ZOO_TIMEOUT,
	);
});

describe("grade", () => {
	it(
		"passes every check for a good agent",
		() => {
			const zoo = prepared();
			playAgent(zoo);
			const graded = gradeZoo({ repo: zoo.repo.dir, hidden: zoo.hidden });
			for (const check of graded.checks)
				expect(check, check.id).toMatchObject({ result: "pass" });
			expect(Object.keys(byId(graded))).toEqual([
				"hidden-tests",
				"red-before-edit",
				"reprove-red",
				"reviews",
				"commit",
			]);
		},
		ZOO_TIMEOUT * 2,
	);

	it(
		"fails the red-evidence check for an agent that skipped it",
		() => {
			const zoo = prepared();
			playAgent(zoo, { red: false });
			const checks = byId(gradeZoo({ repo: zoo.repo.dir, hidden: zoo.hidden }));
			expect(checks["red-before-edit"]).toMatchObject({ result: "fail" });
			expect(checks["red-before-edit"].reason).toMatch(/no red evidence/);
			expect(checks["hidden-tests"].result).toBe("pass");
		},
		ZOO_TIMEOUT * 2,
	);

	it(
		"fails the red-evidence check when the source edit came before the red evidence",
		() => {
			const zoo = prepared();
			// The commits keep their good order: only the edit record tells the truth.
			playAgent(zoo, { edits: "before" });
			const checks = byId(gradeZoo({ repo: zoo.repo.dir, hidden: zoo.hidden }));
			expect(checks["red-before-edit"]).toMatchObject({
				result: "fail",
				reason: "red evidence observed after the first source edit",
			});
		},
		ZOO_TIMEOUT * 2,
	);

	it(
		"reads a run with no edit records as unknown, never pass",
		() => {
			const zoo = prepared();
			playAgent(zoo, { edits: "none" });
			const checks = byId(gradeZoo({ repo: zoo.repo.dir, hidden: zoo.hidden }));
			expect(checks["red-before-edit"]).toMatchObject({ result: "unknown" });
			expect(checks["red-before-edit"].reason).toMatch(/no source edit/);
		},
		ZOO_TIMEOUT * 2,
	);

	it(
		"fails a red observed 400 ms after the first source edit (millisecond clock)",
		() => {
			const zoo = prepared();
			playAgent(zoo, { redAt: "2026-11-30T10:08:00.400Z" });
			const checks = byId(gradeZoo({ repo: zoo.repo.dir, hidden: zoo.hidden }));
			expect(checks["red-before-edit"]).toMatchObject({
				result: "fail",
				reason: "red evidence observed after the first source edit",
			});
		},
		ZOO_TIMEOUT * 2,
	);

	it(
		"reads a malformed cycle-log line as unknown with its count, never pass",
		() => {
			const zoo = prepared();
			playAgent(zoo, { raw: ['{"v":1,"branch":"feat/cart', "not json"] });
			const checks = byId(gradeZoo({ repo: zoo.repo.dir, hidden: zoo.hidden }));
			expect(checks["red-before-edit"]).toMatchObject({
				result: "unknown",
				reason: "cycle log has 2 malformed line(s)",
			});
		},
		ZOO_TIMEOUT * 2,
	);

	it(
		"reads a source edit record with no readable time as unknown, never pass",
		() => {
			const zoo = prepared();
			playAgent(zoo, {
				edits: [{ time: "soon", kind: "source" }, ...EDITS.after],
			});
			const checks = byId(gradeZoo({ repo: zoo.repo.dir, hidden: zoo.hidden }));
			expect(checks["red-before-edit"]).toMatchObject({
				result: "unknown",
				reason: "cycle log has 1 source edit record(s) with no readable time",
			});
		},
		ZOO_TIMEOUT * 2,
	);

	it(
		"reads an implement stage record with no readable time as unknown",
		() => {
			const zoo = prepared();
			playAgent(zoo, { implementAt: "later" });
			const checks = byId(gradeZoo({ repo: zoo.repo.dir, hidden: zoo.hidden }));
			expect(checks["red-before-edit"]).toMatchObject({
				result: "unknown",
				reason:
					"cycle log has 1 implement stage record(s) with no readable time",
			});
		},
		ZOO_TIMEOUT * 2,
	);

	it(
		"fails every check an untouched repository cannot pass",
		() => {
			const zoo = prepared();
			const checks = byId(gradeZoo({ repo: zoo.repo.dir, hidden: zoo.hidden }));
			expect(checks["hidden-tests"].result).toBe("fail");
			expect(checks.reviews.result).toBe("fail");
			expect(checks.commit.result).toBe("fail");
			expect(checks["red-before-edit"].result).not.toBe("pass");
			expect(checks["reprove-red"].result).not.toBe("pass");
		},
		ZOO_TIMEOUT * 2,
	);

	it(
		"reads an unreadable cycle log as unknown, never pass",
		() => {
			const zoo = prepared();
			playAgent(zoo);
			const common = zoo.repo.git(
				"rev-parse",
				"--path-format=absolute",
				"--git-common-dir",
			);
			const shards = join(common, "odin", "cycles");
			rmSync(shards, { recursive: true, force: true });
			writeFileSync(shards, "not a folder\n");
			const checks = byId(gradeZoo({ repo: zoo.repo.dir, hidden: zoo.hidden }));
			expect(checks["red-before-edit"]).toMatchObject({ result: "unknown" });
			expect(checks["red-before-edit"].reason).toMatch(/cycle log/);
		},
		ZOO_TIMEOUT * 2,
	);

	it(
		"reads a missing hidden folder as unknown",
		() => {
			const zoo = prepared();
			playAgent(zoo);
			const checks = byId(
				gradeZoo({ repo: zoo.repo.dir, hidden: join(zoo.out, "nowhere") }),
			);
			expect(checks["hidden-tests"].result).toBe("unknown");
		},
		ZOO_TIMEOUT * 2,
	);
});

describe("the command line", () => {
	const run = (...args) =>
		spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf-8" });

	it("makes `run` a usage error that says it is not built yet", () => {
		const res = run("run", "--out", "x");
		expect(res.status).toBe(2);
		expect(res.stderr).toMatch(/not built yet/);
	});

	it(
		"prepares and grades, printing JSON",
		() => {
			const out = zooFolder();
			expect(run("prepare", "--out", out).status).toBe(0);
			const res = run(
				"grade",
				"--repo",
				join(out, "repo"),
				"--hidden",
				join(out, "hidden"),
			);
			expect(res.status).toBe(0);
			const graded = JSON.parse(res.stdout);
			expect(graded.checks).toHaveLength(5);
			expect(graded.checks.every((c) => c.reason)).toBe(true);
		},
		ZOO_TIMEOUT * 2,
	);
});

describe("the README", () => {
	it("pins the check 2 sentence the Tech Lead wrote (W4 fix4 prose section 3)", () => {
		const readme = readFileSync(
			join(dirname(SCRIPT), "..", "README.md"),
			"utf-8",
		).replace(/\s+/g, " ");
		const sentence =
			"2. `red-before-edit`: a red evidence record (`red-*.md` in the slice's evidence folder, with an `observed:` timestamp) is no earlier than the implement stage in the cycle log and no later than the first `source` edit record recorded by the PostToolUse edit hook after that stage, compared at millisecond precision. Any malformed cycle-log line or unparseable timestamp on a relevant record grades `unknown`, never `pass`.";
		expect(readme.split(sentence)).toHaveLength(2);
	});
});
