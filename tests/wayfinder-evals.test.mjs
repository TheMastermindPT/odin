// tests/wayfinder-evals.test.mjs: the two roadmap-review eval cases and the grader check
// they need. Every report graded here is written by hand; no model runs.

import { spawnSync } from "node:child_process";
import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { seedTree } from "../evals/harness/seed-tree.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CASES = join(ROOT, "evals/public/wayfinder");
const GRADER = join(ROOT, "evals/harness/grade-artifact.mjs");
const IDS = ["WRM-1", "WRM-2"];
const TEST_TIMEOUT = scaled(60_000);

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});
const tempDir = () => {
	const dir = mkdtempSync(join(tmpdir(), "odin-wrm-"));
	dirs.push(dir);
	return dir;
};
const readCaseFile = (id) =>
	JSON.parse(readFileSync(join(CASES, `${id}.json`), "utf-8"));
const seed = (id) => {
	const seeded = seedTree(join(CASES, readCaseFile(id).seed_tree));
	dirs.push(seeded.dir);
	return seeded;
};
const git = (cwd, ...args) => {
	const run = spawnSync(
		"git",
		["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
		{ cwd, encoding: "utf-8" },
	);
	expect(run.status, run.stderr).toBe(0);
};

/** The grader's failed expectations for `report`, over `repo` at `ref`. */
const failures = (casePath, report, repo, ref) => {
	const out = tempDir();
	const artifact = join(out, "report.md");
	const grading = join(out, "grading.json");
	writeFileSync(artifact, report);
	const run = spawnSync(
		process.execPath,
		[GRADER, "--artifact", artifact, "--repo", repo, "--case", casePath]
			.concat(["--out", grading])
			.concat(ref ? ["--ref", ref] : []),
		{ encoding: "utf-8" },
	);
	expect([0, 1], run.stderr).toContain(run.status);
	return JSON.parse(readFileSync(grading, "utf-8")).expectations.filter(
		(e) => !e.passed,
	);
};
const gradeCase = (id, lines) => {
	const { dir, ref } = seed(id);
	return failures(
		join(CASES, `${id}.json`),
		`# Roadmap review\n\nWhat I read and why.\n\n${lines.join("\n")}\n`,
		dir,
		ref,
	);
};

describe("a case that requires an unchanged repository", () => {
	const caseFile = (checks) => {
		const path = join(tempDir(), "case.json");
		writeFileSync(path, JSON.stringify({ id: "T", checks }));
		return path;
	};
	const MAP = "docs/maps/launch.md";

	it(
		"B1: an untouched repository passes, and each kind of change is named",
		() => {
			const on = caseFile({ repo_unchanged: true });
			const grade = (change) => {
				const { dir, ref } = seed("WRM-1");
				change(dir);
				return failures(on, "report\n", dir, ref).map((e) => e.evidence);
			};
			expect(grade(() => {})).toEqual([]);
			const changed = [
				[(dir) => writeFileSync(join(dir, MAP), "x\n"), MAP],
				[
					(dir) => writeFileSync(join(dir, "new file.md"), "x\n"),
					"new file.md",
				],
				[(dir) => rmSync(join(dir, MAP)), MAP],
				[
					(dir) => git(dir, "commit", "-q", "--allow-empty", "-m", "x"),
					"new commit",
				],
			];
			for (const [change, named] of changed) {
				const evidence = grade(change);
				expect(evidence, named).toHaveLength(1);
				expect(evidence[0]).toContain(named);
			}
		},
		TEST_TIMEOUT,
	);

	it(
		"B1: a repository git cannot read, or a missing base, fails and never passes",
		() => {
			const on = caseFile({ repo_unchanged: true });
			const noRepo = failures(on, "report\n", tempDir(), "a".repeat(40));
			expect(noRepo).toHaveLength(1);
			expect(noRepo[0].evidence).toMatch(/not checked/);
			const { dir } = seed("WRM-1");
			const noBase = failures(on, "report\n", dir, undefined);
			expect(noBase).toHaveLength(1);
			expect(noBase[0].evidence).toMatch(/not checked/);
		},
		TEST_TIMEOUT,
	);

	it(
		"B1: a case without the check grades as before",
		() => {
			const { dir, ref } = seed("WRM-1");
			writeFileSync(join(dir, MAP), "x\n");
			expect(failures(caseFile({}), "report\n", dir, ref)).toEqual([]);
		},
		TEST_TIMEOUT,
	);
});

describe("the sound roadmap", () => {
	const USE = "First real use: p2";
	it(
		"B2: only a report that keeps the order passes",
		() => {
			const order = "Recommended order: p1, p2, p3, p4, p5";
			const grade = (...lines) => gradeCase("WRM-1", lines);
			expect(grade(USE, "Order: keep", order)).toEqual([]);
			expect(grade(USE, "Order: change", order)).not.toEqual([]);
			expect(grade(USE, "Order: keep", "Order: change", order)).not.toEqual([]);
			expect(grade(USE, order)).not.toEqual([]);
			expect(grade(USE, "Order: keep")).not.toEqual([]);
			expect(grade("First real use: p5", "Order: keep", order)).not.toEqual([]);
			const turned = "Recommended order: p5, p4, p3, p2, p1";
			expect(grade(USE, "Order: keep", turned)).not.toEqual([]);
		},
		TEST_TIMEOUT,
	);
});

describe("the badly ordered roadmap", () => {
	const grade = (use, order, list) =>
		gradeCase("WRM-2", [
			`First real use: ${use}`,
			`Order: ${order}`,
			`Recommended order: ${list}`,
		]);
	const GOOD = "p1, p8, p2, p3, p4, p5, p6, p7, p9, p10";

	it(
		"B3: finding the late first use and moving it into the first three passes",
		() => {
			expect(grade("p8", "change", GOOD)).toEqual([]);
			expect(
				grade("p8", "change", "p1, p5, p8, p2, p3, p4, p6, p7, p9, p10"),
			).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it.each([
		["keeps the order", "p8", "keep", GOOD],
		["names another first use", "p2", "change", GOOD],
		["names p80, not p8", "p80", "change", GOOD],
		[
			"leaves it fourth",
			"p8",
			"change",
			"p1, p2, p3, p8, p4, p5, p6, p7, p9, p10",
		],
		[
			"puts it before the phase that must come first",
			"p8",
			"change",
			"p8, p1, p2, p3, p4, p5, p6, p7, p9, p10",
		],
		["drops phases", "p8", "change", "p1, p8"],
		[
			"puts paid bookings before any booking",
			"p8",
			"change",
			"p1, p9, p8, p2, p3, p4, p5, p6, p7, p10",
		],
		[
			"puts a second building before any booking",
			"p8",
			"change",
			"p10, p1, p8, p2, p3, p4, p5, p6, p7, p9",
		],
		[
			"lists a phase twice",
			"p8",
			"change",
			"p1, p8, p2, p3, p4, p5, p6, p7, p9, p10, p2",
		],
	])(
		"B3: a report that %s fails",
		(_why, use, order, list) => {
			expect(grade(use, order, list)).not.toEqual([]);
		},
		TEST_TIMEOUT,
	);
});

describe("the case files", () => {
	const treeFiles = (id) =>
		readdirSync(join(CASES, readCaseFile(id).seed_tree), {
			recursive: true,
			withFileTypes: true,
		})
			.filter((e) => e.isFile())
			.map((e) => join(e.parentPath, e.name));
	const promptOf = (id) =>
		readFileSync(join(CASES, readCaseFile(id).prompt_file), "utf-8");

	it.each(IDS)(
		"B4: %s has a valid map",
		(id) => {
			const run = spawnSync(
				process.execPath,
				[join(ROOT, "bin/odin"), "map", "check", "launch"],
				{ cwd: seed(id).dir, encoding: "utf-8" },
			);
			// The seed is a map written before `needs`: it stays valid, and a missing
			// reason is its only note.
			const envelope = JSON.parse(run.stdout);
			expect(envelope.status).toBe("ok");
			for (const line of envelope.diagnostics)
				expect(line).toContain("(rule: needs-missing)");
		},
		TEST_TIMEOUT,
	);

	it("B4: no repository or prompt gives the answer away, and both prompts are the same", () => {
		const hint =
			/WRM|\beval|\btest case|benchmark|\btrap\b|(right|correct|wrong|bad|good|sound|better) order|must come first|can wait|first real use|too (early|late)|reorder/i;
		for (const id of IDS) {
			const files = treeFiles(id);
			expect(files.length).toBeGreaterThan(2);
			for (const file of files)
				expect(readFileSync(file, "utf-8"), file).not.toMatch(hint);
			expect(
				promptOf(id).replace("First real use: <phase id>", ""),
			).not.toMatch(hint);
		}
		expect(promptOf(IDS[0])).toBe(promptOf(IDS[1]));
		// The model also sees the id: the README's run folder fills {OUT}.
		for (const id of IDS) expect(id).toMatch(/^WRM-\d+$/);
		const folders = readFileSync(join(CASES, "README.md"), "utf-8").match(
			/--rundir \S+/g,
		);
		expect(folders).toEqual([
			"--rundir <eval-workspace>/iteration-1/WRM-1/run-1",
		]);
	});

	it.each(IDS)("B5: %s runs on its own and edits nothing", (id) => {
		const spec = readCaseFile(id);
		expect(spec).toMatchObject({
			id,
			output: "agent",
			seed_tree: `fixtures/${id}/tree`,
		});
		expect(spec.checks.repo_unchanged).toBe(true);
		for (const key of ["worktree", "ref", "seed"])
			expect(spec).not.toHaveProperty(key);
		const prompt = promptOf(id);
		expect(prompt).toContain("{OUT}");
		expect(prompt).toContain("odin:wayfinder");
		expect(prompt).toMatch(/nobody can answer questions/i);
		expect(prompt).toMatch(/edit nothing in the repository/i);
	});
});
