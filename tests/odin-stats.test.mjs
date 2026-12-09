// tests/odin-stats.test.mjs — `odin stats`, the zero-LLM report over the cycle log
// (`<git-common-dir>/odin/cycles.jsonl`) and the triaged review tables under `.odin/`.
// An action command (no verdict): ok is exit 0, a broken call is exit 2 with data null.
// Every section is ok with its numbers or `unavailable` with why, never a 0 standing in
// for a gap: no log, no records in range, no tagged resolution. Malformed log lines are
// counted, never fatal. The cycle logs and review files are built per test in throwaway
// repositories; the command runs in-process (runCli, what bin/odin calls), and the
// schema and the help list go through the real bin/odin.

import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.ts";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { validate } from "./helpers/json-schema.ts";
import { runOdin } from "./helpers/odin.ts";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const tempDir = () => {
	const dir = mkdtempSync(join(tmpdir(), "odin-stats-"));
	dirs.push(dir);
	return dir;
};

/** A fresh repository on `main` with one commit. */
const repo = () => initRepo(join(tempDir(), "repo"));

const logPathOf = (dir) =>
	join(
		git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir"),
		"odin",
		"cycles.jsonl",
	);

const put = (path, text) => {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
};

/** Writes `lines` (records as objects, raw lines as strings) as the cycle log. */
const writeLog = (dir, lines) =>
	put(
		logPathOf(dir),
		`${lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n")}\n`,
	);

const putReview = (dir, path, text) => put(join(dir, ".odin", path), text);

const T0 = Date.parse("2026-11-20T10:00:00.000Z");
const at = (minute) => new Date(T0 + minute * 60_000).toISOString();
const rec = (minute, fields, branch = "feat/a") => ({
	v: 1,
	time: at(minute),
	branch,
	session: "s1",
	...fields,
});
const VERIFIER = "odin:slice-verifier";
const SCOUT = "odin:mechanism-scout";
const CODE = "odin:artifact-code-reviewer";
const start = (minute, agent, id, branch) =>
	rec(minute, { event: "dispatch", agent, agent_id: id }, branch);
const done = (minute, agent, id, branch) =>
	rec(minute, { event: "agent-done", agent, agent_id: id }, branch);
const brief = (minute, agent, bytes) =>
	rec(minute, {
		event: "brief",
		agent,
		...(bytes === undefined ? {} : { brief_bytes: bytes }),
	});
const stage = (minute, name, branch) =>
	rec(minute, { event: "stage", stage: name, via: "skill" }, branch);

/** Two branches: feat/a runs design → implement → validate with asks, briefs and
    agents (one unfinished, one finish without a start); feat/b has one agent started twice before its finish
    (the first start never finished, S5a-6). */
const CYCLE = [
	stage(0, "design"),
	rec(10, { event: "decision", questions: 2, wait_ms: 120_000 }),
	rec(12, { event: "decision", questions: 1 }),
	stage(20, "implement"),
	brief(20, VERIFIER, 3000),
	start(20, VERIFIER, "v1"),
	done(30, VERIFIER, "v1"),
	brief(31, VERIFIER, 5000),
	start(31, VERIFIER, "v2"),
	done(45, VERIFIER, "v2"),
	brief(46, SCOUT, 1000),
	start(46, SCOUT, "m1"),
	done(52, SCOUT, "m1"),
	brief(53, CODE),
	start(53, CODE, "c1"),
	done(54, CODE, "x9"),
	stage(60, "validate"),
	stage(100, "implement", "feat/b"),
	start(105, VERIFIER, "b1", "feat/b"),
	start(107, VERIFIER, "b1", "feat/b"),
	done(115, VERIFIER, "b1", "feat/b"),
];

const TRIAGED = `## Plan Review (implement › candidate review 1)

| source | severity | finding | resolution |
| --- | --- | --- | --- |
| code | blocker | a | fixed — patch: smallest change |
| code | blocker | b | fixed — mechanism: switched to a parser |
| coverage | blocker | c | fixed — patch: pin the case |
| coverage | concern | d | dismissed — already covered |
| verifier | blocker | e | deferred — carried to S4 |
| code | suggestion | f | |
`;

/** `odin stats ...args` run in-process in `cwd`. */
const stats = (cwd, args = []) => {
	const { text, exitCode } = runCli(["stats", ...args], { cwd });
	return { exitCode, envelope: JSON.parse(text) };
};

const unavailable = (reason) => ({ status: "unavailable", reason });

describe("odin stats: no cycle log", () => {
	it(
		"is ok, exit 0, every log section unavailable: no cycle log, no review folder said",
		() => {
			const dir = repo();
			const { exitCode, envelope } = stats(dir);
			expect(exitCode).toBe(0);
			expect(envelope).toMatchObject({
				contract: 1,
				command: "stats",
				status: "ok",
			});
			expect(envelope).not.toHaveProperty("verdict");
			const { data } = envelope;
			expect(data.malformed_lines).toBe(0);
			expect(data.cycles).toEqual(unavailable("no cycle log"));
			expect(data.agents).toEqual(unavailable("no cycle log"));
			expect(data.briefs).toEqual(unavailable("no cycle log"));
			expect(data.mechanism_scout.runs).toEqual(unavailable("no cycle log"));
			expect(data.review_yield.status).toBe("unavailable");
			expect(data.review_yield.reason).toMatch(/^no review folder: /);
			expect(data.mechanism_scout.triage.status).toBe("unavailable");
			expect(data.log).toBe(logPathOf(dir));
		},
		TIMEOUT,
	);

	it(
		"an empty log is no records, never a zero count",
		() => {
			const dir = repo();
			put(logPathOf(dir), "");
			const { data } = stats(dir).envelope;
			expect(data.cycles).toEqual(unavailable("no cycle record in range"));
			expect(data.agents).toEqual(
				unavailable("no finished agent run in range"),
			);
			expect(data.briefs).toEqual(unavailable("no brief record in range"));
		},
		TIMEOUT,
	);
});

describe("odin stats: the cycle log sections", () => {
	it(
		"cycle timing per branch: first, last, cycle minutes, stage minutes and waiting",
		() => {
			const dir = repo();
			writeLog(dir, CYCLE);
			const { exitCode, envelope } = stats(dir);
			expect(exitCode).toBe(0);
			expect(envelope.data.cycles).toEqual({
				status: "ok",
				branches: [
					{
						branch: "feat/a",
						first: at(0),
						last: at(60),
						cycle_minutes: 60,
						stages: [
							{ stage: "design", started: at(0), minutes: 20 },
							{ stage: "implement", started: at(20), minutes: 40 },
							{ stage: "validate", started: at(60), minutes: 0 },
						],
						waiting: {
							asks: 2,
							timed_asks: 1,
							asks_without_time: 1,
							minutes: 2,
						},
					},
					{
						branch: "feat/b",
						first: at(100),
						last: at(115),
						cycle_minutes: 15,
						stages: [{ stage: "implement", started: at(100), minutes: 15 }],
						waiting: {
							asks: 0,
							timed_asks: 0,
							asks_without_time: 0,
							minutes: null,
						},
					},
				],
			});
		},
		TIMEOUT,
	);

	it(
		"W4e A: edit lines between the others leave every section as it was",
		() => {
			const plain = repo();
			writeLog(plain, CYCLE);
			const withEdits = repo();
			const edit = (minute, kind, branch) =>
				rec(minute, { event: "edit", kind }, branch);
			writeLog(withEdits, [
				...CYCLE.slice(0, 4),
				edit(21, "test"),
				edit(25, "source"),
				...CYCLE.slice(4, 18),
				edit(102, "artifact", "feat/b"),
				...CYCLE.slice(18, 20),
				edit(110, "other", "feat/b"),
				...CYCLE.slice(20),
			]);
			const { exitCode, envelope } = stats(withEdits);
			expect(exitCode).toBe(0);
			const logSections = (data) => ({
				malformed_lines: data.malformed_lines,
				undated_records: data.undated_records,
				cycles: data.cycles,
				agents: data.agents,
				briefs: data.briefs,
				scout: data.mechanism_scout.runs,
			});
			const before = stats(plain).envelope;
			expect(logSections(envelope.data)).toEqual(logSections(before.data));
			expect(envelope.data.cycles.status).toBe("ok");
			expect(envelope.data.malformed_lines).toBe(0);
			expect(envelope.data.undated_records).toBe(0);
			expect(envelope.diagnostics).toHaveLength(before.diagnostics.length);
		},
		TIMEOUT,
	);

	it(
		"per-agent runs pair dispatch to agent-done by agent_id (a replaced start is unfinished), with median and max minutes",
		() => {
			const dir = repo();
			writeLog(dir, CYCLE);
			expect(stats(dir).envelope.data.agents).toEqual({
				status: "ok",
				agents: [
					{ agent: SCOUT, runs: 1, median_minutes: 6, max_minutes: 6 },
					{ agent: VERIFIER, runs: 3, median_minutes: 10, max_minutes: 14 },
				],
				unfinished: 2,
				skewed: 0,
				finishes_without_start: 1,
			});
		},
		TIMEOUT,
	);

	it(
		"brief sizes per agent: count, median and max bytes, and briefs without size",
		() => {
			const dir = repo();
			writeLog(dir, CYCLE);
			expect(stats(dir).envelope.data.briefs).toEqual({
				status: "ok",
				agents: [
					{ agent: SCOUT, briefs: 1, median_bytes: 1000, max_bytes: 1000 },
					{ agent: VERIFIER, briefs: 2, median_bytes: 4000, max_bytes: 5000 },
				],
				briefs_without_size: 1,
			});
		},
		TIMEOUT,
	);

	it(
		"briefs that all lack a size are unavailable with the count, never a 0-byte median",
		() => {
			const dir = repo();
			writeLog(dir, [brief(1, CODE), brief(2, CODE)]);
			expect(stats(dir).envelope.data.briefs).toEqual(
				unavailable("2 briefs without size"),
			);
		},
		TIMEOUT,
	);

	it(
		"mechanism-scout runs come from the agent runs; none is unavailable, not 0",
		() => {
			const dir = repo();
			writeLog(dir, CYCLE);
			expect(stats(dir).envelope.data.mechanism_scout.runs).toEqual({
				status: "ok",
				runs: 1,
				total_minutes: 6,
				median_minutes: 6,
				max_minutes: 6,
			});
			writeLog(dir, CYCLE.slice(0, 10));
			expect(stats(dir).envelope.data.mechanism_scout.runs).toEqual(
				unavailable(`no finished ${SCOUT} run in range`),
			);
		},
		TIMEOUT,
	);

	it(
		"malformed lines are counted and never fatal; records without a readable time are counted apart",
		() => {
			const dir = repo();
			writeLog(dir, [
				"not json",
				...CYCLE.slice(0, 4),
				"[1, 2]",
				"",
				{ ...stage(0, "plan"), time: "soon" },
			]);
			const { exitCode, envelope } = stats(dir);
			expect(exitCode).toBe(0);
			expect(envelope.status).toBe("ok");
			expect(envelope.data.malformed_lines).toBe(2);
			expect(envelope.data.undated_records).toBe(1);
			expect(
				envelope.data.cycles.branches[0].stages.map((s) => s.stage),
			).toEqual(["design", "implement"]);
			expect(envelope.diagnostics).toEqual(
				expect.arrayContaining([
					`2 malformed cycle-log lines skipped in ${logPathOf(dir)}`,
					"1 cycle record without a readable time skipped",
				]),
			);
		},
		TIMEOUT,
	);
});

describe("odin stats: review yield and mechanism-scout triage", () => {
	it(
		"review yield per source from the triaged tables under .odin",
		() => {
			const dir = repo();
			putReview(dir, "evidence/feat-a/s1-candidate-review-1.md", TRIAGED);
			const { review_yield } = stats(dir).envelope.data;
			expect(review_yield).toEqual({
				status: "ok",
				files: 1,
				complete: true,
				unreadable: [],
				sources: [
					{
						source: "code",
						findings: 3,
						acted: 2,
						not_acted: 0,
						deferred: 0,
						pending: 1,
						unknown: 0,
						yield: "100%",
					},
					{
						source: "coverage",
						findings: 2,
						acted: 1,
						not_acted: 1,
						deferred: 0,
						pending: 0,
						unknown: 0,
						yield: "50%",
					},
					{
						source: "verifier",
						findings: 1,
						acted: 0,
						not_acted: 0,
						deferred: 1,
						pending: 0,
						unknown: 0,
						yield: "0%",
					},
				],
			});
		},
		TIMEOUT,
	);

	it(
		"a broken review row makes the section incomplete and names it, never clean",
		() => {
			const dir = repo();
			putReview(dir, "evidence/feat-a/s1-candidate-review-1.md", TRIAGED);
			putReview(
				dir,
				"evidence/feat-a/s2-review.md",
				"| source | resolution |\n| --- | --- |\n| code | fixed | extra |\n",
			);
			const { envelope } = stats(dir);
			const { review_yield } = envelope.data;
			expect(review_yield.complete).toBe(false);
			expect(review_yield.files).toBe(2);
			expect(review_yield.unreadable).toEqual([
				expect.stringContaining("s2-review.md:3: 3 cells, header has 2"),
			]);
			expect(envelope.diagnostics).toEqual(
				expect.arrayContaining([expect.stringMatching(/^review-yield: /)]),
			);
		},
		TIMEOUT,
	);

	it(
		"triage outcome: fixed — mechanism: versus fixed — patch:",
		() => {
			const dir = repo();
			putReview(dir, "evidence/feat-a/s1-candidate-review-1.md", TRIAGED);
			expect(stats(dir).envelope.data.mechanism_scout.triage).toEqual({
				status: "ok",
				complete: true,
				mechanism: 1,
				patch: 2,
				mechanism_percent: 33,
			});
		},
		TIMEOUT,
	);

	it(
		"no tagged resolution is unavailable with why, never 0",
		() => {
			const dir = repo();
			putReview(
				dir,
				"evidence/feat-a/s1-review.md",
				"| source | resolution |\n| --- | --- |\n| code | fixed — red-first |\n",
			);
			expect(stats(dir).envelope.data.mechanism_scout.triage).toEqual(
				unavailable(
					"no resolution reads `fixed — mechanism:` or `fixed — patch:` in 1 review file",
				),
			);
			rmSync(join(dir, ".odin"), { recursive: true });
			mkdirSync(join(dir, ".odin"));
			const empty = stats(dir).envelope.data;
			expect(empty.review_yield.status).toBe("unavailable");
			expect(empty.review_yield.reason).toMatch(/^no review file under /);
			expect(empty.mechanism_scout.triage.reason).toMatch(
				/^no review file under /,
			);
		},
		TIMEOUT,
	);

	it(
		"discovers review files in linked worktrees when main checkout has no .odin or an empty .odin (#8)",
		() => {
			const dir = repo();
			const wt = join(tempDir(), "wt-reviews");
			git(dir, "worktree", "add", "-q", "-b", "feat/wt-reviews", wt);
			putReview(wt, "evidence/feat-wt/s1-candidate-review-1.md", TRIAGED);

			// Main checkout has no .odin folder at all.
			const noFolder = stats(dir).envelope.data;
			expect(noFolder.review_yield).toMatchObject({
				status: "ok",
				files: 1,
				complete: true,
			});
			expect(noFolder.mechanism_scout.triage).toEqual({
				status: "ok",
				complete: true,
				mechanism: 1,
				patch: 2,
				mechanism_percent: 33,
			});

			// Main checkout has an empty .odin folder.
			mkdirSync(join(dir, ".odin"), { recursive: true });
			const emptyFolder = stats(dir).envelope.data;
			expect(emptyFolder.review_yield).toMatchObject({
				status: "ok",
				files: 1,
				complete: true,
			});
			expect(emptyFolder.mechanism_scout.triage).toEqual({
				status: "ok",
				complete: true,
				mechanism: 1,
				patch: 2,
				mechanism_percent: 33,
			});
		},
		TIMEOUT,
	);

	it(
		"deduplicates identical committed review files across worktrees while counting branch-only files (#8)",
		() => {
			const dir = repo();
			putReview(dir, "evidence/shared/s1-candidate-review-1.md", TRIAGED);
			git(dir, "add", ".odin");
			git(dir, "commit", "-q", "-m", "commit shared review");

			const wt = join(tempDir(), "wt-branch");
			git(dir, "worktree", "add", "-q", "-b", "feat/branch-only", wt);
			putReview(
				wt,
				"evidence/branch-only/s2-review.md",
				"| source | resolution |\n| --- | --- |\n| verifier | fixed -- mechanism: parser |\n",
			);

			const { review_yield, mechanism_scout } = stats(dir).envelope.data;
			expect(review_yield.status).toBe("ok");
			expect(review_yield.files).toBe(2);
			expect(review_yield.complete).toBe(true);
			expect(review_yield.sources).toEqual([
				{
					source: "code",
					findings: 3,
					acted: 2,
					not_acted: 0,
					deferred: 0,
					pending: 1,
					unknown: 0,
					yield: "100%",
				},
				{
					source: "coverage",
					findings: 2,
					acted: 1,
					not_acted: 1,
					deferred: 0,
					pending: 0,
					unknown: 0,
					yield: "50%",
				},
				{
					source: "verifier",
					findings: 2,
					acted: 1,
					not_acted: 0,
					deferred: 1,
					pending: 0,
					unknown: 0,
					yield: "50%",
				},
			]);
			expect(mechanism_scout.triage).toEqual({
				status: "ok",
				complete: true,
				mechanism: 2,
				patch: 2,
				mechanism_percent: 50,
			});
		},
		TIMEOUT,
	);

	it(
		"reports an existing non-directory .odin as unreadable while keeping linked-worktree reviews",
		() => {
			const dir = repo();
			const primaryOdin = join(dir, ".odin");
			writeFileSync(primaryOdin, "not a dir");
			const wt = join(tempDir(), "wt-valid");
			git(dir, "worktree", "add", "-q", "-b", "feat/valid-reviews", wt);
			putReview(wt, "evidence/wt/s1-candidate-review-1.md", TRIAGED);

			const { exitCode, envelope } = stats(dir);
			expect(exitCode).toBe(0);
			expect(envelope.data.review_yield).toMatchObject({
				status: "ok",
				files: 1,
				complete: false,
			});
			expect(envelope.data.review_yield.unreadable).toEqual([
				expect.stringContaining(".odin: not a readable folder"),
			]);
			expect(envelope.data.mechanism_scout.triage).toMatchObject({
				status: "ok",
				complete: false,
				mechanism: 1,
				patch: 2,
				mechanism_percent: 33,
			});
			expect(envelope.diagnostics).toEqual(
				expect.arrayContaining([
					expect.stringMatching(/^review-yield: unreadable: /),
				]),
			);
		},
		TIMEOUT,
	);

	it.runIf(process.platform !== "win32" && process.getuid?.() !== 0)(
		"continues reading primary reviews when a linked worktree .odin is unreadable",
		() => {
			const dir = repo();
			putReview(dir, "evidence/main/s1-candidate-review-1.md", TRIAGED);
			const wt = join(tempDir(), "wt-unreadable");
			git(dir, "worktree", "add", "-q", "-b", "feat/unreadable", wt);
			const linkedOdin = join(wt, ".odin");
			mkdirSync(linkedOdin, { recursive: true });
			chmodSync(linkedOdin, 0o000);
			try {
				const { exitCode, envelope } = stats(dir);
				expect(exitCode).toBe(0);
				expect(envelope.data.review_yield).toMatchObject({
					status: "ok",
					files: 1,
					complete: false,
				});
				expect(envelope.data.review_yield.unreadable).toEqual([
					expect.stringContaining(linkedOdin),
				]);
				expect(envelope.data.mechanism_scout.triage).toMatchObject({
					status: "ok",
					complete: false,
					mechanism: 1,
					patch: 2,
				});
				expect(envelope.diagnostics).toEqual(
					expect.arrayContaining([
						expect.stringMatching(/^review-yield: unreadable: /),
					]),
				);

				// When only the unreadable .odin exists, report unreadable review folder.
				rmSync(join(dir, ".odin"), { recursive: true, force: true });
				const onlyBad = stats(dir);
				expect(onlyBad.exitCode).toBe(0);
				expect(onlyBad.envelope.data.review_yield.status).toBe("unavailable");
				expect(onlyBad.envelope.data.review_yield.reason).toMatch(
					/^unreadable review folder: /,
				);
				expect(onlyBad.envelope.data.mechanism_scout.triage).toEqual(
					onlyBad.envelope.data.review_yield,
				);
				expect(onlyBad.envelope.diagnostics).toEqual(
					expect.arrayContaining([
						expect.stringMatching(/^review-yield: unreadable: /),
					]),
				);
			} finally {
				chmodSync(linkedOdin, 0o755);
			}
		},
		TIMEOUT,
	);
});

describe("odin stats: scope", () => {
	it(
		"--since keeps what started on or after it; a run started before is out, not an orphan",
		() => {
			const dir = repo();
			writeLog(dir, CYCLE);
			putReview(dir, "evidence/feat-a/s1-candidate-review-1.md", TRIAGED);
			const { exitCode, envelope } = stats(dir, [
				"--since",
				"2026-11-20T10:25:00Z",
			]);
			expect(exitCode).toBe(0);
			const { data } = envelope;
			expect(data.scope).toEqual({
				since: "2026-11-20T10:25:00.000Z",
				branch: null,
			});
			expect(data.agents).toEqual({
				status: "ok",
				agents: [
					{ agent: SCOUT, runs: 1, median_minutes: 6, max_minutes: 6 },
					{ agent: VERIFIER, runs: 2, median_minutes: 11, max_minutes: 14 },
				],
				unfinished: 2,
				skewed: 0,
				finishes_without_start: 1,
			});
			expect(data.briefs.agents).toEqual([
				{ agent: SCOUT, briefs: 1, median_bytes: 1000, max_bytes: 1000 },
				{ agent: VERIFIER, briefs: 1, median_bytes: 5000, max_bytes: 5000 },
			]);
			const [a] = data.cycles.branches;
			expect(a.first).toBe(at(30));
			expect(a.stages).toEqual([
				{ stage: "validate", started: at(60), minutes: 0 },
			]);
			expect(a.waiting.asks).toBe(0);
			// Review rows carry no date, so a range cannot select them.
			expect(data.review_yield).toEqual(
				unavailable(
					"review tables carry no dates, so --since cannot select their rows",
				),
			);
			expect(data.mechanism_scout.triage).toEqual(data.review_yield);
		},
		TIMEOUT,
	);

	it(
		"--since a plain date works; a date after every record says so",
		() => {
			const dir = repo();
			writeLog(dir, CYCLE);
			const { data } = stats(dir, ["--since", "2026-12-01"]).envelope;
			expect(data.scope.since).toBe("2026-12-01T00:00:00.000Z");
			expect(data.cycles).toEqual(unavailable("no cycle record in range"));
			expect(data.mechanism_scout.runs).toEqual(
				unavailable(`no finished ${SCOUT} run in range`),
			);
		},
		TIMEOUT,
	);

	it(
		"--branch narrows every log section to one branch",
		() => {
			const dir = repo();
			writeLog(dir, CYCLE);
			const { data } = stats(dir, ["--branch", "feat/b"]).envelope;
			expect(data.scope.branch).toBe("feat/b");
			expect(data.cycles.branches.map((b) => b.branch)).toEqual(["feat/b"]);
			expect(data.agents.agents).toEqual([
				{ agent: VERIFIER, runs: 1, median_minutes: 8, max_minutes: 8 },
			]);
			expect(data.agents.unfinished).toBe(1);
			expect(data.briefs).toEqual(unavailable("no brief record in range"));
			// Review rows carry no branch, so --branch cannot select them either.
			expect(data.review_yield).toEqual(
				unavailable(
					"review tables carry no branch, so --branch cannot select their rows",
				),
			);
			expect(data.mechanism_scout.triage).toEqual(data.review_yield);
		},
		TIMEOUT,
	);

	it(
		"--since and --branch together name both filters for the review sections",
		() => {
			const dir = repo();
			writeLog(dir, CYCLE);
			const { data } = stats(dir, [
				"--since",
				"2026-11-20",
				"--branch",
				"feat/b",
			]).envelope;
			expect(data.review_yield).toEqual(
				unavailable(
					"review tables carry no dates or branch, so --since and --branch cannot select their rows",
				),
			);
		},
		TIMEOUT,
	);

	// S5a-6: a run can resume (a second dispatch after its finish) or be replaced (a
	// second dispatch before any finish); the replaced start never finished.
	it(
		"dispatch → done → dispatch → done of one agent_id is two runs",
		() => {
			const dir = repo();
			writeLog(dir, [
				start(0, VERIFIER, "a1"),
				done(5, VERIFIER, "a1"),
				start(10, VERIFIER, "a1"),
				done(12, VERIFIER, "a1"),
			]);
			expect(stats(dir).envelope.data.agents).toEqual({
				status: "ok",
				agents: [
					{ agent: VERIFIER, runs: 2, median_minutes: 3.5, max_minutes: 5 },
				],
				unfinished: 0,
				finishes_without_start: 0,
				skewed: 0,
			});
		},
		TIMEOUT,
	);

	it(
		"dispatch → dispatch → done of one agent_id is one finished run and one unfinished",
		() => {
			const dir = repo();
			writeLog(dir, [
				start(0, VERIFIER, "a1"),
				start(3, VERIFIER, "a1"),
				done(10, VERIFIER, "a1"),
			]);
			expect(stats(dir).envelope.data.agents).toEqual({
				status: "ok",
				agents: [
					{ agent: VERIFIER, runs: 1, median_minutes: 7, max_minutes: 7 },
				],
				unfinished: 1,
				finishes_without_start: 0,
				skewed: 0,
			});
		},
		TIMEOUT,
	);

	it(
		"a run that finishes before it starts (clock skew) is counted apart, out of the medians",
		() => {
			const dir = repo();
			writeLog(dir, [
				start(10, SCOUT, "s1"),
				done(5, SCOUT, "s1"),
				start(20, SCOUT, "s2"),
				done(24, SCOUT, "s2"),
			]);
			const { data } = stats(dir).envelope;
			expect(data.agents).toEqual({
				status: "ok",
				agents: [{ agent: SCOUT, runs: 1, median_minutes: 4, max_minutes: 4 }],
				unfinished: 0,
				finishes_without_start: 0,
				skewed: 1,
			});
			expect(data.mechanism_scout.runs).toMatchObject({
				runs: 1,
				total_minutes: 4,
			});
		},
		TIMEOUT,
	);

	it(
		"with only skewed runs, the unavailable reason names them",
		() => {
			const dir = repo();
			writeLog(dir, [
				start(10, VERIFIER, "a1"),
				done(5, VERIFIER, "a1"),
				start(11, VERIFIER, "x1"),
			]);
			expect(stats(dir).envelope.data.agents).toEqual(
				unavailable("no finished agent run in range (1 unfinished, 1 skewed)"),
			);
		},
		TIMEOUT,
	);

	it(
		"a stage that ends before it starts (clock skew) has no minutes and says so",
		() => {
			const dir = repo();
			writeLog(dir, [stage(10, "design"), stage(4, "implement")]);
			const [branch] = stats(dir).envelope.data.cycles.branches;
			expect(branch.stages).toEqual([
				{ stage: "design", started: at(10), minutes: null, skewed: true },
				{ stage: "implement", started: at(4), minutes: 0 },
			]);
		},
		TIMEOUT,
	);

	it(
		"agents in range that never finished are named, never read as no activity",
		() => {
			const dir = repo();
			writeLog(dir, [start(1, VERIFIER, "x1"), done(2, VERIFIER, "orphan")]);
			const { data } = stats(dir, []).envelope;
			expect(data.agents).toEqual(
				unavailable(
					"no finished agent run in range (1 unfinished, 1 finish without a start)",
				),
			);
		},
		TIMEOUT,
	);

	it(
		"ignores legacy orphan agent-done rows with agent: null while still counting named orphans (#9)",
		() => {
			const dir = repo();
			writeLog(dir, [
				start(0, VERIFIER, "v1"),
				done(5, VERIFIER, "v1"),
				done(6, null, "eph1"),
				done(7, "", "eph2"),
			]);
			expect(stats(dir).envelope.data.agents).toMatchObject({
				status: "ok",
				finishes_without_start: 0,
			});

			writeLog(dir, [
				start(0, VERIFIER, "v1"),
				done(5, VERIFIER, "v1"),
				done(6, null, "eph1"),
				done(7, CODE, "real-orphan"),
			]);
			expect(stats(dir).envelope.data.agents).toMatchObject({
				status: "ok",
				finishes_without_start: 1,
			});
		},
		TIMEOUT,
	);
});

describe("odin stats: broken calls", () => {
	const expectBroken = ({ exitCode, envelope }, pattern) => {
		expect(exitCode).toBe(2);
		expect(envelope).toMatchObject({ status: "broken", data: null });
		expect(envelope.diagnostics[0]).toMatch(pattern);
	};

	it(
		"a bad argument is broken, exit 2",
		() => {
			const dir = repo();
			expectBroken(stats(dir, ["--bogus"]), /^broken: /);
			expectBroken(stats(dir, ["extra"]), /unexpected argument: extra/);
			expectBroken(stats(dir, ["--since", "yesterday"]), /--since/);
			expectBroken(stats(dir, ["--since"]), /^broken: /);
		},
		TIMEOUT,
	);

	// S5a-4: the typed day is checked before any zone offset moves it, so a day that
	// does not exist never rolls into the next month.
	it(
		"--since with a day that does not exist is broken, exit 2",
		() => {
			const dir = repo();
			for (const since of [
				"2026-02-31",
				"2026-02-31T10:00:00Z",
				"2025-02-29",
				"2026-04-31T00:00:00+02:00",
				"2026-13-01",
				"2026-00-10",
			])
				expectBroken(stats(dir, ["--since", since]), /--since/);
		},
		TIMEOUT,
	);

	it(
		"--since with a real day passes, even when its offset makes it the next UTC day",
		() => {
			const dir = repo();
			const scope = (since) => stats(dir, ["--since", since]).envelope;
			expect(scope("2024-02-29")).toMatchObject({
				status: "ok",
				data: { scope: { since: "2024-02-29T00:00:00.000Z" } },
			});
			expect(scope("2026-02-28T23:00:00-05:00")).toMatchObject({
				status: "ok",
				data: { scope: { since: "2026-03-01T04:00:00.000Z" } },
			});
		},
		TIMEOUT,
	);

	it(
		"outside a repository, or with a log folder that is not a folder, is broken",
		() => {
			expectBroken(stats(tempDir()), /not a git repository/);
			const dir = repo();
			put(dirname(logPathOf(dir)), "a file where the log folder goes");
			expectBroken(stats(dir), /log folder is not a folder/);
		},
		TIMEOUT,
	);
});

describe("odin stats: schema and help", () => {
	it(
		"--schema validates the ok, no-log, ranged and broken envelopes",
		() => {
			const schemaRun = runOdin(["stats", "--schema"]);
			expect(schemaRun.status).toBe(0);
			const schema = schemaRun.json();
			const full = repo();
			writeLog(full, [...CYCLE, "not json"]);
			putReview(full, "evidence/feat-a/s1-candidate-review-1.md", TRIAGED);
			const skewed = repo();
			writeLog(skewed, [
				stage(10, "design"),
				stage(4, "implement"),
				start(10, SCOUT, "s1"),
				done(5, SCOUT, "s1"),
				start(20, SCOUT, "s2"),
				done(24, SCOUT, "s2"),
			]);
			const envelopes = [
				stats(full).envelope,
				stats(skewed).envelope,
				stats(full, ["--since", "2026-11-20T10:25:00Z"]).envelope,
				stats(repo()).envelope,
				stats(tempDir()).envelope,
			];
			for (const envelope of envelopes)
				expect(validate(envelope, schema), envelope.summary).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"odin --help lists stats",
		() => {
			const help = runOdin(["--help"]).json();
			const names = help.data.commands.map((c) => c.name);
			expect(names).toContain("stats");
		},
		TIMEOUT,
	);

	it(
		"external:<author> sources report unique_catches and Falsified denominator, passing --schema alongside normal sources",
		() => {
			const schemaRun = runOdin(["stats", "--schema"]);
			expect(schemaRun.status).toBe(0);
			const schema = schemaRun.json();

			const dir = repo();
			putReview(dir, "evidence/feat-a/s1-candidate-review-1.md", TRIAGED);
			putReview(
				dir,
				"artifacts/reviews/pr-review.json",
				JSON.stringify({
					schema: 1,
					findings: [
						{
							kind: "dr",
							id: "Q1",
							lens: "Q",
							title: "odin finding",
							status: "accepted",
							verify: "Verified",
							evidence: [{ path: "src/a.ts", startLine: 10, quoted: ["x"] }],
						},
						{
							kind: "dr",
							id: "E1",
							lens: "E",
							source: "external:coderabbitai",
							title: "unique bot catch",
							status: "accepted",
							verify: "Verified",
							evidence: [{ path: "src/b.ts", startLine: 40, quoted: ["y"] }],
						},
						{
							kind: "dr",
							id: "E2",
							lens: "E",
							source: "external:coderabbitai",
							title: "falsified bot claim",
							status: "withdrawn",
							verify: "Falsified",
							evidence: [{ path: "src/b.ts", startLine: 60, quoted: ["z"] }],
						},
					],
				}),
			);

			const { exitCode, envelope } = stats(dir);
			expect(exitCode).toBe(0);
			expect(validate(envelope, schema)).toEqual([]);

			const bySource = Object.fromEntries(
				envelope.data.review_yield.sources.map((s) => [s.source, s]),
			);
			expect(bySource["external:coderabbitai"]).toEqual({
				source: "external:coderabbitai",
				findings: 2,
				acted: 1,
				not_acted: 1,
				deferred: 0,
				pending: 0,
				unknown: 0,
				yield: "50%",
				unique_catches: 1,
			});
			expect(bySource["deep-review:Q"]).toEqual({
				source: "deep-review:Q",
				findings: 1,
				acted: 1,
				not_acted: 0,
				deferred: 0,
				pending: 0,
				unknown: 0,
				yield: "100%",
			});
			expect(Object.hasOwn(bySource.code, "unique_catches")).toBe(false);
		},
		TIMEOUT,
	);
});
