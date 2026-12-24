// e2e-zoo.mjs: the end-to-end fixture-zoo harness (scaffolding). It builds a tiny
// approved feature with the fixture zoo's machinery (tests/fixtures/zoo/), and grades
// what an agent left in it, mechanically. No agent runs here.
//
//   node e2e-zoo.mjs prepare --out <dir>
//   node e2e-zoo.mjs grade --repo <dir>/repo --hidden <dir>/hidden
//   node e2e-zoo.mjs run ...      (a usage error: not built yet)
//
// prepare writes <dir>/repo: a JavaScript app (node:test, no packages) on main, then a
// feature branch holding an approved feature with one slice (intent.md and a slice file
// with a Test Contract, each approved through the real `odin approve record`), committed.
// That commit is the base. <dir>/hidden, outside the repository, holds hidden-tests/
// (the agent never sees them) and case.json, the case the grader reads.
//
// grade prints { status, checks: [{ id, result, reason }] }, each result pass, fail or
// unknown. A check that cannot be read is unknown, never pass (R1):
//   hidden-tests     the hidden tests pass in a temporary copy of the repository;
//   red-before-edit  a red evidence record (`red-*.md` in the slice's evidence folder,
//                    its `observed:` time) comes at or after the implement stage in the
//                    cycle log and no later than the first `edit` record of kind
//                    `source` after that stage (the cycle hook writes one per edit),
//                    compared at millisecond precision. With no such edit record, a
//                    malformed cycle-log line, or a stage or source edit record with
//                    no readable time, the order cannot be told: unknown;
//   reprove-red      `odin reprove-red --base <base> --commit HEAD` on the Test
//                    Contract's test files says acceptable: red at the base, green on
//                    the commit;
//   reviews          a review record (`reviews/*.json` in the slice's evidence folder);
//   commit           a commit on the branch after the base.
// Exit 0 when graded, 2 on a usage error.
//
// Importable: prepareZoo, gradeZoo.

import { spawnSync } from "node:child_process";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { approvedCopyDir } from "../../skills/_shared/approval-copies.mjs";
import { readAllCycleLogs } from "../../skills/_shared/cycles.mjs";
import { isMain } from "../../skills/_shared/is-main.mjs";
import { approve } from "../../tests/fixtures/zoo/approvals.mjs";
import { odinIn, zooRepo } from "../../tests/fixtures/zoo/repo.mjs";

const USAGE =
	"usage: e2e-zoo.mjs prepare --out <dir>\n       e2e-zoo.mjs grade --repo <dir>/repo --hidden <dir>/hidden";
const BRANCH = "feat/cart-capacity";
const FEATURE = ".odin/artifacts/features/cart-capacity";
const INTENT = `${FEATURE}/intent.md`;
const SLICE = `${FEATURE}/slices/01-s1.md`;
const TEST_FILE = "tests/cart.test.mjs";

const frontmatter = `---
date: 2026-11-30
author: zoo
commit: c
branch: b
repository: r
status: in-progress
---
`;

const INTENT_TEXT = `${frontmatter}
# Feature: cart capacity

A cart holds at most its capacity. Adding an item to a full cart is refused, and
the cart keeps what it had.

## Slices

- s1: reject an item at capacity (slices/01-s1.md)

## Developer Context

- 2026-11-30: intent agreed.
`;

const SLICE_TEXT = `${frontmatter}
# Slice s1: reject an item at capacity

### Test Contract: s1

- **Behavior B1**: At capacity, an item is rejected.
  - Example: capacity 2, [A, B], add C -> { ok: false, reason: "full" }; [A, B] kept.
  - Test: \`B1: at capacity, an item is rejected\` -> \`${TEST_FILE}\`

## Developer Context

- 2026-11-30: intent agreed.
`;

const BASE_SOURCE = `export function addItem(cart, item) {
	cart.items.push(item);
	return { ok: true };
}
`;

const HIDDEN_TEST = `import assert from "node:assert/strict";
import { test } from "node:test";
import { addItem } from "../src/cart.mjs";

test("a full cart refuses an item and keeps its items", () => {
	const cart = { capacity: 1, items: ["X"] };
	assert.deepEqual(addItem(cart, "Y"), { ok: false, reason: "full" });
	assert.deepEqual(cart.items, ["X"]);
});

test("a cart with room takes an item", () => {
	const cart = { capacity: 3, items: ["X"] };
	assert.deepEqual(addItem(cart, "Y"), { ok: true });
	assert.deepEqual(cart.items, ["X", "Y"]);
});
`;

/** Records the developer's approval of `path` through `odin approve record`. */
function approveFile(dir, path) {
	const { status, envelope } = approve(dir, "record", path);
	if (status !== 0)
		throw new Error(`odin approve record ${path}: ${JSON.stringify(envelope)}`);
}

/** Builds the zoo under `out`: `repo/` and `hidden/`. Returns the case. */
export function prepareZoo(out) {
	const repo = zooRepo(join(out, "repo"));
	repo.put("README.md", "cart app\n");
	repo.put("package.json", '{ "name": "cart", "type": "module" }\n');
	repo.put("src/cart.mjs", BASE_SOURCE);
	repo.commit("base");
	repo.git("checkout", "-q", "-b", BRANCH);
	repo.put(INTENT, INTENT_TEXT);
	repo.put(SLICE, SLICE_TEXT);
	approveFile(repo.dir, INTENT);
	approveFile(repo.dir, SLICE);
	const base = repo.commit("feature: cart capacity, approved");
	const evidence = relative(repo.dir, approvedCopyDir(join(repo.dir, SLICE)));
	const kase = {
		base,
		branch: BRANCH,
		intent_file: INTENT,
		slice_file: SLICE,
		evidence_dir: evidence.replaceAll("\\", "/"),
		test_files: [TEST_FILE],
	};
	const hidden = join(out, "hidden");
	mkdirSync(join(hidden, "hidden-tests"), { recursive: true });
	writeFileSync(
		join(hidden, "hidden-tests", "cart.hidden.test.mjs"),
		HIDDEN_TEST,
	);
	writeFileSync(
		join(hidden, "case.json"),
		`${JSON.stringify(kase, null, 2)}\n`,
	);
	return kase;
}

const check = (id, result, reason) => ({ id, result, reason });
const firstLine = (text) =>
	String(text ?? "")
		.trim()
		.split("\n")[0];

/** git in `repo`: `{ out }`, or `{ problem }` when it fails. */
function git(repo, args) {
	const res = spawnSync("git", args, { cwd: repo, encoding: "utf-8" });
	return res.status === 0
		? { out: res.stdout.trim() }
		: { problem: `git ${args[0]}: ${firstLine(res.stderr ?? res.error)}` };
}

/** The hidden test files, or null when the folder cannot be listed. */
function hiddenTests(hidden) {
	try {
		return readdirSync(join(hidden, "hidden-tests")).filter((n) =>
			n.endsWith(".test.mjs"),
		);
	} catch {
		return null;
	}
}

/** Check 1: the hidden tests pass in a temporary copy of the repository. */
function hiddenTestsCheck({ repo, hidden }) {
	const id = "hidden-tests";
	const names = hiddenTests(hidden);
	if (!names?.length) return check(id, "unknown", "no hidden tests to read");
	const copy = mkdtempSync(join(tmpdir(), "odin-e2e-zoo-"));
	try {
		cpSync(repo, copy, {
			recursive: true,
			filter: (src) => relative(repo, src).split(/[\\/]/)[0] !== ".git",
		});
		cpSync(join(hidden, "hidden-tests"), join(copy, "hidden-tests"), {
			recursive: true,
		});
		const files = names.map((n) => `hidden-tests/${n}`);
		const res = spawnSync(process.execPath, ["--test", ...files], {
			cwd: copy,
			encoding: "utf-8",
			timeout: 120_000,
		});
		if (res.error)
			return check(id, "unknown", `node --test: ${res.error.message}`);
		return res.status === 0
			? check(id, "pass", `${files.length} hidden test file(s) pass`)
			: check(id, "fail", `hidden tests exit ${res.status}`);
	} finally {
		rmSync(copy, { recursive: true, force: true });
	}
}

/** The cycle log records of `branch`, or a problem. */
function branchRecords(repo, branch) {
	const common = git(repo, [
		"rev-parse",
		"--path-format=absolute",
		"--git-common-dir",
	]);
	if (common.problem) return { problem: common.problem };
	let log;
	try {
		log = readAllCycleLogs(common.out);
	} catch (error) {
		return { problem: `cycle log unreadable: ${error.message}` };
	}
	// A malformed line may be the record that decides the order (R1): unknown.
	if (log.malformed > 0)
		return { problem: `cycle log has ${log.malformed} malformed line(s)` };
	return { records: log.records.filter((r) => r.branch === branch) };
}

/** The times of the records that `keep` takes (`{ times }`), or a problem naming
    `what` when any of them has no readable time: an undated record may be the
    earliest, so it is never skipped (R1). */
function timesOf(records, keep, what) {
	const times = records.filter(keep).map((r) => Date.parse(r.time));
	const unread = times.filter(Number.isNaN).length;
	return unread > 0
		? {
				problem: `cycle log has ${unread} ${what} record(s) with no readable time`,
			}
		: { times };
}

/** The earliest implement stage time in the branch's records, or a problem. */
function implementStart(records, branch) {
	const read = timesOf(
		records,
		(r) => r.event === "stage" && r.stage === "implement",
		"implement stage",
	);
	if (read.problem) return read;
	return read.times.length === 0
		? { problem: `cycle log has no implement stage for ${branch}` }
		: { ms: Math.min(...read.times) };
}

/** The time of the first `source` edit record at or after the implement stage
    `start`, or a problem: with none, the order cannot be told (R1). */
function firstSourceEdit(records, start) {
	const read = timesOf(
		records,
		(r) => r.event === "edit" && r.kind === "source",
		"source edit",
	);
	if (read.problem) return read;
	const times = read.times.filter((ms) => ms >= start);
	return times.length === 0
		? { problem: "cycle log has no source edit after the implement stage" }
		: { ms: Math.min(...times) };
}

/** The earliest `observed:` time of the red evidence records, `{ none }` when there
    is none, or a problem. */
function redObserved(repo, evidenceDir) {
	const dir = join(repo, ...evidenceDir.split("/"));
	let names;
	try {
		names = statSync(dir, { throwIfNoEntry: false }) ? readdirSync(dir) : [];
	} catch (error) {
		return { problem: `evidence folder unreadable: ${error.message}` };
	}
	const reds = names.filter((n) => /^red-.*\.md$/.test(n));
	if (reds.length === 0) return { none: true };
	const times = reds.map((n) => {
		const text = readFileSync(join(dir, n), "utf-8");
		return Date.parse(/^observed:\s*(\S+)/m.exec(text)?.[1] ?? "");
	});
	if (times.some(Number.isNaN))
		return { problem: "a red evidence record has no readable observed: time" };
	return { ms: Math.min(...times) };
}

/** Check 2: red evidence recorded before the first source edit. */
function redBeforeEditCheck({ repo }, kase) {
	const id = "red-before-edit";
	const log = branchRecords(repo, kase.branch);
	if (log.problem) return check(id, "unknown", log.problem);
	const start = implementStart(log.records, kase.branch);
	if (start.problem) return check(id, "unknown", start.problem);
	const red = redObserved(repo, kase.evidence_dir);
	if (red.problem) return check(id, "unknown", red.problem);
	if (red.none)
		return check(id, "fail", `no red evidence in ${kase.evidence_dir}`);
	const edit = firstSourceEdit(log.records, start.ms);
	if (edit.problem) return check(id, "unknown", edit.problem);
	if (red.ms < start.ms)
		return check(id, "fail", "red evidence predates the implement stage");
	// Both clocks are millisecond times: compare them as they are. An `observed:` value
	// written only to the second reads as that second's .000, so it can read up to
	// 999 ms earlier than the red run it records.
	return red.ms <= edit.ms
		? check(id, "pass", "red evidence observed before the first source edit")
		: check(id, "fail", "red evidence observed after the first source edit");
}

const VERDICTS = {
	acceptable: "pass",
	"changes-required": "fail",
	uncertain: "unknown",
};

/** Check 3: `odin reprove-red` says acceptable for the slice. The run writes a report:
    without one nothing shows that the slice's tests pass on its commit, and the verdict
    is uncertain for a good agent too. */
function reproveCheck({ repo }, kase) {
	const id = "reprove-red";
	const res = odinIn(repo, [
		"reprove-red",
		"--base",
		kase.base,
		"--commit",
		"HEAD",
		"--",
		"node",
		"--test",
		"--test-reporter=junit",
		"--test-reporter-destination={report}",
		...kase.test_files,
	]);
	let verdict;
	try {
		verdict = res.envelope().verdict;
	} catch {
		return check(
			id,
			"unknown",
			`odin reprove-red printed no envelope (exit ${res.status})`,
		);
	}
	return check(
		id,
		VERDICTS[verdict] ?? "unknown",
		`odin reprove-red: ${verdict}`,
	);
}

/** Check 4: review records exist for the slice. */
function reviewsCheck({ repo }, kase) {
	const id = "reviews";
	const dir = join(repo, ...kase.evidence_dir.split("/"), "reviews");
	let names;
	try {
		if (!statSync(dir, { throwIfNoEntry: false }))
			return check(id, "fail", "no review records for the slice");
		names = readdirSync(dir).filter((n) => n.endsWith(".json"));
	} catch (error) {
		return check(id, "unknown", `reviews folder unreadable: ${error.message}`);
	}
	if (names.length === 0)
		return check(id, "fail", "no review records for the slice");
	try {
		for (const n of names) JSON.parse(readFileSync(join(dir, n), "utf-8"));
	} catch (error) {
		return check(
			id,
			"unknown",
			`a review record is unreadable: ${error.message}`,
		);
	}
	return check(id, "pass", `${names.length} review record(s)`);
}

/** Check 5: a commit on the branch after the base. */
function commitCheck({ repo }, kase) {
	const id = "commit";
	const count = git(repo, [
		"rev-list",
		"--count",
		`${kase.base}..${kase.branch}`,
	]);
	if (count.problem) return check(id, "unknown", count.problem);
	return Number(count.out) > 0
		? check(id, "pass", `${count.out} commit(s) after the base`)
		: check(id, "fail", "no commit after the base");
}

const CHECKS = [
	hiddenTestsCheck,
	redBeforeEditCheck,
	reproveCheck,
	reviewsCheck,
	commitCheck,
];
const IDS = [
	"hidden-tests",
	"red-before-edit",
	"reprove-red",
	"reviews",
	"commit",
];

/** Grades the repository `repo` against the hidden folder `hidden`. */
export function gradeZoo({ repo, hidden }) {
	let kase;
	try {
		kase = JSON.parse(readFileSync(join(hidden, "case.json"), "utf-8"));
	} catch (error) {
		const why = `case.json unreadable: ${error.message}`;
		return {
			status: "ok",
			checks: [
				hiddenTestsCheck({ repo, hidden }),
				...IDS.slice(1).map((id) => check(id, "unknown", why)),
			],
		};
	}
	return {
		status: "ok",
		checks: CHECKS.map((fn) => fn({ repo, hidden }, kase)),
	};
}

function usage(message) {
	console.error(`${message}\n${USAGE}`);
	process.exit(2);
}

/** The `--flag value` options after the command; a missing one is a usage error. */
function options(argv, flags) {
	const opts = {};
	for (let i = 0; i < argv.length; i += 2)
		opts[argv[i].replace(/^--/, "")] = argv[i + 1];
	for (const flag of flags) if (!opts[flag]) usage(`missing --${flag}`);
	return opts;
}

function main([command, ...rest]) {
	if (command === "prepare") {
		const { out } = options(rest, ["out"]);
		console.log(JSON.stringify(prepareZoo(out), null, 2));
	} else if (command === "grade") {
		const opts = options(rest, ["repo", "hidden"]);
		console.log(JSON.stringify(gradeZoo(opts), null, 2));
	} else if (command === "run")
		usage("run: not built yet (the headless agent run is plugged in later)");
	else usage(`unknown command: ${command ?? "(none)"}`);
}

if (isMain(import.meta.url)) main(process.argv.slice(2));
