// tests/odin-status.test.mjs — `odin status`, the read-only resume card. An action command
// (no verdict) and a report, never a gate: ok is always exit 0, a `reconcile` next step
// included; a broken call (no repository, a bad argument) is exit 2 with data null.
// Missing data is `unavailable: <reason>` and an empty answer is `none`, never a 0 or an
// empty list standing in for a gap. `next` follows a fixed precedence over the observed
// state only. The command must write nothing anywhere: the whole file tree (sizes and
// mtimes, `.git` included) and the git state are compared before and after a run on a
// repository with an active feature. Approvals are recorded with approval.mjs in the
// fixtures; the command runs in-process (runCli, what bin/odin calls), and the schema, the
// help list and one write check go through the real bin/odin.

import {
	appendFileSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recordApproval } from "../skills/_shared/approval.mjs";
import { contentHashOf } from "../skills/_shared/approval-match.mjs";
import { realPath } from "../skills/_shared/real-path.mjs";
import { runCli } from "../src/cli.ts";
import { danglingLink } from "./helpers/dangling-link.mjs";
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
	const dir = realPath(mkdtempSync(join(tmpdir(), "odin-status-")));
	dirs.push(dir);
	return dir;
};

/** A fresh repository on `main` with one commit. */
const repo = (options) => initRepo(join(tempDir(), "repo"), options);

const put = (dir, rel, text) => {
	const path = join(dir, ...rel.split("/"));
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
	return path;
};

const gitPath = (dir, flag) =>
	git(dir, "rev-parse", "--path-format=absolute", flag);

/** `odin status ...args` run in-process in `cwd`. */
const status = (cwd, args = []) => {
	const { text, exitCode } = runCli(["status", ...args], { cwd });
	return { exitCode, envelope: JSON.parse(text) };
};

const unavailable = (reason) => ({ status: "unavailable", reason });

const docText = ({ id, status: docStatus = "in-progress", branch = "main" }) =>
	`---
date: d
author: a
commit: c
branch: ${branch}
repository: r
status: ${docStatus}
---

# Slice ${id}

### Test Contract: ${id}

- **Behavior B1**: At capacity, an item is rejected.
  - Example: capacity 2, [A, B], add C -> failure; [A, B] kept.

## Developer Context

- 2026-11-20: intent agreed.
`;

const FEATURES = ".odin/artifacts/features";

/** Writes a feature file and returns its absolute path. */
const featureFile = (dir, slug, rel, doc) =>
	put(dir, `${FEATURES}/${slug}/${rel}`, docText(doc));

const approve = (dir, path) => {
	const result = recordApproval(path, [], dir);
	expect(result.decision).toBe("recorded");
	return result;
};

/** A behavior edit: beyond the append-only rule, so it reopens approval. */
const reopen = (path) =>
	writeFileSync(
		path,
		readFileSync(path, "utf-8").replace("failure", "refused"),
	);

/** Feature `alpha` on `main`: intent approved, 01-s1 approved, 02-s2 approved then changed
    (reopens), 03-s3 in review and not approved. */
const activeFeature = (dir) => {
	const intent = featureFile(dir, "alpha", "intent.md", {
		id: "intent",
		status: "ready",
	});
	const s1 = featureFile(dir, "alpha", "slices/01-s1.md", { id: "s1" });
	const s2 = featureFile(dir, "alpha", "slices/02-s2.md", { id: "s2" });
	const s3 = featureFile(dir, "alpha", "slices/03-s3.md", {
		id: "s3",
		status: "in-review",
	});
	for (const path of [intent, s1, s2]) approve(dir, path);
	reopen(s2);
	return { intent, s1, s2, s3 };
};

const rel = (slug, file) => `${FEATURES}/${slug}/${file}`;

const sliceStates = (feature) => feature.slices.map((s) => [s.id, s.approval]);

/** The feature status names current. */
const currentOf = (data) => data.features.find((f) => f.current);

/** The card (6-12 lines, ending with next), then the NEXT line derived from `next`. */
const expectCard = (lines) => {
	expect(lines.length).toBeGreaterThanOrEqual(7);
	expect(lines.length).toBeLessThanOrEqual(13);
	expect(lines.at(-2)).toMatch(/^next: /);
	expect(lines.at(-1)).toMatch(/^NEXT: /);
};

describe("odin status: an empty repository", () => {
	it(
		"is ok, exit 0, no verdict; git facts read; every Odin part none or unavailable, never 0",
		() => {
			const dir = repo();
			const { exitCode, envelope } = status(dir);
			expect(exitCode).toBe(0);
			expect(envelope).toMatchObject({
				contract: 1,
				command: "status",
				status: "ok",
			});
			expect(envelope).not.toHaveProperty("verdict");
			const { data } = envelope;
			expect(data.root).toBe(realPath(dir));
			expect(data.git).toEqual({
				branch: "main",
				head: {
					status: "ok",
					sha: git(dir, "rev-parse", "--short", "HEAD"),
					subject: "init",
				},
				changed: 0,
				untracked: 0,
			});
			expect(data.features).toEqual([]);
			expect(data.current_by).toBeNull();
			expect(data.briefs).toEqual({ active: [], settled: 0 });
			expect(data.activity).toEqual(unavailable("no cycle log"));
			expect(data.handoff).toEqual({ status: "none" });
			expect(data.session_state).toEqual({ status: "none" });
			expect(data.issue_drafts).toEqual({ status: "none" });
			expect(data.next.action).toBe("start");
			expect(data.next.reason).toMatch(/\/odin:discover/);
			expectCard(data.lines);
			expect(data.lines).toEqual(
				expect.arrayContaining([
					`repo: ${realPath(dir)}`,
					expect.stringMatching(/^branch: main @ [0-9a-f]+ init$/),
					"worktree: clean",
					"feature: none",
					"briefs: none",
					"last activity: unavailable: no cycle log",
					"handoff: none; session state: none",
					"issue drafts: none",
				]),
			);
		},
		TIMEOUT,
	);

	it(
		"counts changed and untracked files; a detached HEAD and an unborn branch are said",
		() => {
			const dir = repo();
			writeFileSync(join(dir, "f.txt"), "changed");
			put(dir, "new/a.txt", "a");
			put(dir, "new/b.txt", "b");
			const { git: facts, lines } = status(dir).envelope.data;
			expect(facts.changed).toBe(1);
			expect(facts.untracked).toBe(2);
			expect(lines).toContain("worktree: 1 changed, 2 untracked");

			const detached = repo();
			git(detached, "checkout", "-q", "--detach");
			expect(status(detached).envelope.data.git.branch).toBe("(detached)");

			const unborn = repo({ unborn: true });
			const data = status(unborn).envelope.data;
			expect(data.git.branch).toBe("main");
			expect(data.git.head).toEqual(unavailable("no commit yet"));
			expect(data.lines).toContain("branch: main @ unavailable: no commit yet");
		},
		TIMEOUT,
	);
});

describe("odin status: an active feature", () => {
	it(
		"reads each file's status and approval: approved, changed since approval, not approved",
		() => {
			const dir = repo();
			activeFeature(dir);
			const { exitCode, envelope } = status(dir);
			expect(exitCode).toBe(0);
			const { features, current_by, lines } = envelope.data;
			expect(current_by).toBe("branch");
			expect(features).toHaveLength(1);
			const current = currentOf(envelope.data);
			expect(current).toMatchObject({
				slug: "alpha",
				path: `${FEATURES}/alpha`,
				status: "ready",
				current: true,
				branch: "main",
			});
			expect(current.slug).toBe("alpha");
			expect(current.intent).toMatchObject({
				file: rel("alpha", "intent.md"),
				title: "Slice intent",
				status: "ready",
				approval: "matches",
			});
			expect(sliceStates(current)).toEqual([
				["s1", "matches"],
				["s2", "reopens"],
				["s3", "none"],
			]);
			expect(current.slices[2]).toMatchObject({
				id: "s3",
				file: rel("alpha", "slices/03-s3.md"),
				title: "Slice s3",
				status: "in-review",
				approval: "none",
			});
			expectCard(lines);
			expect(lines).toContain("feature: alpha (its intent names this branch)");
			expect(lines).toContain("intent: approved (ready)");
			expect(lines).toContain(
				"slices: 01-s1 approved (in-progress) · 02-s2 changed since approval (in-progress) · 03-s3 not approved (in-review)",
			);
		},
		TIMEOUT,
	);

	it(
		"next follows the precedence: re-approve a changed slice, then approve, then implement, then issues",
		() => {
			const dir = repo();
			const { s2, s3 } = activeFeature(dir);
			const next = () => status(dir).envelope.data.next;

			expect(next()).toMatchObject({
				action: "re-approve",
				target: rel("alpha", "slices/02-s2.md"),
			});
			expect(next().reason).toMatch(/do not implement/);

			approve(dir, s2);
			expect(next()).toMatchObject({
				action: "approve",
				target: rel("alpha", "slices/03-s3.md"),
			});

			approve(dir, s3);
			put(
				join(gitPath(dir, "--git-common-dir"), "odin", "issues"),
				"20261120-100000-aaaaaaaa.json",
				JSON.stringify({ id: "20261120-100000-aaaaaaaa", created: "x" }),
			);
			// The first unfinished slice, as odin next names it.
			expect(next()).toMatchObject({
				action: "implement",
				target: rel("alpha", "slices/01-s1.md"),
			});
			expect(next().reason).toBe(
				`/odin:implement ${rel("alpha", "slices/01-s1.md")}`,
			);
		},
		TIMEOUT,
	);

	it(
		"an approved slice whose additions keep the approval reads append-only, still approved",
		() => {
			const dir = repo();
			const { s1 } = activeFeature(dir);
			appendFileSync(s1, "- 2026-11-21: a note.\n");
			const current = currentOf(status(dir).envelope.data);
			expect(current.slices[0].approval).toBe("append-only");
		},
		TIMEOUT,
	);

	it(
		"a slice approved under an intent that is not is a disagreement: next is reconcile",
		() => {
			const dir = repo();
			featureFile(dir, "alpha", "intent.md", { id: "intent" });
			approve(dir, featureFile(dir, "alpha", "slices/01-s1.md", { id: "s1" }));
			const { exitCode, envelope } = status(dir);
			expect(exitCode).toBe(0);
			expect(envelope.data.next).toMatchObject({
				action: "reconcile",
				target: rel("alpha", "slices/01-s1.md"),
			});
			expect(envelope.data.next.reason).toMatch(/intent\.md is not approved/);
		},
		TIMEOUT,
	);

	it(
		"a draft slice, or a feature with no slice yet, is a draft step, never progress",
		() => {
			const dir = repo();
			approve(dir, featureFile(dir, "alpha", "intent.md", { id: "intent" }));
			expect(status(dir).envelope.data.next).toMatchObject({
				action: "draft",
				target: `${FEATURES}/alpha`,
			});
			featureFile(dir, "alpha", "slices/01-s1.md", { id: "s1" });
			const { data } = status(dir).envelope;
			expect(data.next).toMatchObject({
				action: "draft",
				target: rel("alpha", "slices/01-s1.md"),
			});
			expect(data.lines).toContain("slices: 01-s1 not approved (in-progress)");
		},
		TIMEOUT,
	);

	it(
		"the current feature is the one whose intent names the branch, else the latest changed; others listed",
		() => {
			const dir = repo();
			const alpha = featureFile(dir, "alpha", "intent.md", {
				id: "a",
				branch: "other",
			});
			const beta = featureFile(dir, "beta", "intent.md", {
				id: "b",
				branch: "main",
			});
			const gamma = featureFile(dir, "gamma", "intent.md", {
				id: "g",
				branch: "other",
			});
			const touch = (path, iso) =>
				utimesSync(path, new Date(iso), new Date(iso));
			touch(beta, "2026-01-01T00:00:00Z");
			touch(alpha, "2026-03-01T00:00:00Z");
			touch(gamma, "2026-04-01T00:00:00Z");
			let data = status(dir).envelope.data;
			expect(data.features.map((f) => [f.slug, f.current])).toEqual([
				["beta", true],
				["gamma", false],
				["alpha", false],
			]);
			expect(data.current_by).toBe("branch");
			expect(data.lines).toContain("other features: gamma, alpha");

			expect(currentOf(data).last_changed).toBe("2026-01-01T00:00:00.000Z");

			git(dir, "switch", "-q", "-c", "feat/x");
			data = status(dir).envelope.data;
			expect(currentOf(data).slug).toBe("gamma");
			expect(data.current_by).toBe("latest-change");
			expect(data.lines).toContain(
				"feature: gamma (the most recently changed)",
			);
			touch(alpha, "2026-06-01T00:00:00Z");
			expect(currentOf(status(dir).envelope.data).slug).toBe("alpha");
		},
		TIMEOUT,
	);

	it(
		"on a branch no feature names, the next step is a start, as odin next says, never the other feature's",
		() => {
			const dir = repo();
			featureFile(dir, "alpha", "intent.md", {
				id: "a",
				branch: "main",
				status: "in-review",
			});
			expect(status(dir).envelope.data.next.action).toBe("approve");
			git(dir, "switch", "-q", "-c", "other");
			const { envelope } = status(dir);
			expect(envelope.data.next).toEqual({
				action: "start",
				reason:
					"no feature names this branch (alpha is only the most recently changed): start with /odin:discover or /odin:diagnose",
				target: null,
			});
			expect(currentOf(envelope.data).slug).toBe("alpha");
			const next = JSON.parse(runCli(["next"], { cwd: dir }).text);
			expect(next.data.state).toBe("start");
			expect(status(dir, ["--brief"]).envelope.data.next.action).toBe("start");
		},
		TIMEOUT,
	);

	it(
		"a contradiction in the feature shown only as the latest changed stays a diagnostic",
		() => {
			const dir = repo();
			const slice = featureFile(dir, "alpha", "slices/01-s1.md", { id: "s1" });
			approve(dir, slice);
			git(dir, "switch", "-q", "-c", "other");
			const { envelope } = status(dir);
			expect(envelope.data.next.action).toBe("start");
			expect(envelope.diagnostics).toContain(
				`${FEATURES}/alpha: it has slices but no intent.md`,
			);
		},
		TIMEOUT,
	);

	it(
		"flat briefs: unfinished or unapproved ones listed, ready and approved ones counted as settled",
		() => {
			const dir = repo();
			put(
				dir,
				".odin/artifacts/designs/x.md",
				docText({ id: "x", status: "in-review" }),
			);
			approve(
				dir,
				put(
					dir,
					".odin/artifacts/designs/y.md",
					docText({ id: "y", status: "ready" }),
				),
			);
			put(
				dir,
				".odin/artifacts/research/r.md",
				docText({ id: "r", status: "ready" }),
			);
			put(dir, ".odin/artifacts/discover/f.md", "no frontmatter\n");
			const { briefs, next, lines } = status(dir).envelope.data;
			expect(briefs.settled).toBe(2);
			expect(briefs.active).toEqual([
				{
					kind: "designs",
					file: ".odin/artifacts/designs/x.md",
					title: "Slice x",
					status: "in-review",
					approval: "none",
				},
				{
					kind: "discover",
					file: ".odin/artifacts/discover/f.md",
					title: null,
					status: unavailable("no status field"),
				},
			]);
			expect(next).toMatchObject({
				action: "approve",
				target: ".odin/artifacts/designs/x.md",
			});
			expect(lines).toContain(
				"briefs: designs/x.md not approved (in-review) · discover/f.md unavailable: no status field; 2 settled",
			);
		},
		TIMEOUT,
	);
});

describe("odin status: broken parts are said, never hidden", () => {
	it(
		"a corrupt sidecar is approval broken, a diagnostic, and next reconcile (still exit 0)",
		() => {
			const dir = repo();
			const { s1 } = activeFeature(dir);
			const sidecar = join(
				dir,
				".odin/evidence/features/alpha/slices/01-s1",
				readdirSync(
					join(dir, ".odin/evidence/features/alpha/slices/01-s1"),
				).find((n) => n.endsWith(".json")),
			);
			writeFileSync(sidecar, "{ not json");
			const { exitCode, envelope } = status(dir);
			expect(exitCode).toBe(0);
			expect(envelope.status).toBe("ok");
			const slice = currentOf(envelope.data).slices[0];
			expect(slice.approval).toMatch(/^broken: unreadable approval sidecar/);
			expect(envelope.data.next).toMatchObject({
				action: "reconcile",
				target: rel("alpha", "slices/01-s1.md"),
			});
			expect(envelope.diagnostics).toEqual(
				expect.arrayContaining([
					expect.stringMatching(/01-s1\.md: .*unreadable approval sidecar/),
				]),
			);
			expect(envelope.data.lines).toContain(
				"slices: 01-s1 approval broken (in-progress) · 02-s2 changed since approval (in-progress) · 03-s3 not approved (in-review)",
			);
			expect(s1).toBeTruthy();
		},
		TIMEOUT,
	);

	it(
		"an approved copy edited after it was recorded, and an artifact that cannot be read, are broken",
		() => {
			const dir = repo();
			const { s1 } = activeFeature(dir);
			const folder = join(dir, ".odin/evidence/features/alpha/slices/01-s1");
			const copy = readdirSync(folder).find((n) => n.endsWith(".md"));
			appendFileSync(join(folder, copy), "tampered\n");
			mkdirSync(join(dir, FEATURES, "alpha", "slices", "04-s4.md"));
			const { exitCode, envelope } = status(dir);
			expect(exitCode).toBe(0);
			const slices = currentOf(envelope.data).slices;
			expect(slices[0].approval).toMatch(/^broken: .*file_sha256 mismatch/);
			expect(slices[3].id).toBe("s4");
			expect(slices[3].approval).toMatch(/^broken: cannot read: /);
			expect(slices[3].status.status).toBe("unavailable");
			expect(slices[3].status.reason).toMatch(/^unreadable: /);
			expect(envelope.data.next.action).toBe("reconcile");
			expect(s1).toBeTruthy();
		},
		TIMEOUT,
	);

	it(
		"a malformed issue draft, handoff or session state is broken, not none",
		() => {
			const dir = repo();
			const queue = join(gitPath(dir, "--git-common-dir"), "odin", "issues");
			put(queue, "bad.json", "{");
			put(gitPath(dir, "--git-dir"), "odin/handoff.json", "{");
			put(dir, ".odin/.claude/session-state.json", "nope");
			const { exitCode, envelope } = status(dir);
			const { data } = envelope;
			expect(exitCode).toBe(0);
			expect(data.issue_drafts.status).toBe("unavailable");
			expect(data.issue_drafts.reason).toMatch(/malformed draft/);
			expect(data.handoff).toEqual({
				status: "broken",
				reason: "invalid JSON",
			});
			expect(data.session_state.status).toBe("broken");
			expect(data.next.action).toBe("reconcile");
			expect(envelope.diagnostics.length).toBeGreaterThanOrEqual(3);
		},
		TIMEOUT,
	);
});

const T0 = Date.parse("2026-11-20T10:00:00.000Z");
const at = (minute) => new Date(T0 + minute * 60_000).toISOString();
const stage = (minute, name, branch) => ({
	v: 1,
	time: at(minute),
	branch,
	session: "s1",
	event: "stage",
	stage: name,
	via: "skill",
});

const writeLog = (dir, lines) =>
	put(
		join(gitPath(dir, "--git-common-dir"), "odin"),
		"cycles.jsonl",
		`${lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n")}\n`,
	);

const draft = (dir, id) =>
	put(
		join(gitPath(dir, "--git-common-dir"), "odin", "issues"),
		`${id}.json`,
		JSON.stringify({ v: 1, id, created: `${id}Z`, title: "t" }),
	);

/** A chain handoff record, written at minute 0 on `branch` (main by default). */
const handoffRecord = ({
	next,
	path,
	contentHash,
	slice,
	branch = "main",
}) => ({
	v: 1,
	time: at(0),
	next,
	artifact: { path, content_hash: contentHash },
	slice,
	lane: "normal",
	branch,
	decisions: [],
});

const putHandoff = (dir, fields) =>
	put(
		gitPath(dir, "--git-dir"),
		"odin/handoff.json",
		JSON.stringify(handoffRecord(fields)),
	);

describe("odin status: last activity, handoff and issue drafts", () => {
	it(
		"the latest stage on this branch; none for a branch without records; drafts counted",
		() => {
			const dir = repo();
			writeLog(dir, [
				stage(0, "design", "main"),
				stage(10, "implement", "main"),
				stage(20, "validate", "feat/other"),
				"not json",
			]);
			draft(dir, "20261120-100000-aaaaaaaa");
			draft(dir, "20261120-110000-bbbbbbbb");
			const { exitCode, envelope } = status(dir);
			expect(exitCode).toBe(0);
			const { data } = envelope;
			expect(data.activity).toEqual({
				status: "ok",
				branch: "main",
				stage: "implement",
				time: at(10),
			});
			expect(data.issue_drafts).toEqual({ status: "ok", pending: 2 });
			expect(data.next).toMatchObject({ action: "issue" });
			expect(data.next.reason).toMatch(/^\/odin:issue/);
			expect(data.lines).toContain(
				`last activity: implement at ${at(10)} on main`,
			);
			expect(data.lines).toContain("issue drafts: 2 pending");
			expect(envelope.diagnostics).toContain(
				`1 malformed cycle-log line skipped in ${join(gitPath(dir, "--git-common-dir"), "odin", "cycles.jsonl")}`,
			);

			git(dir, "switch", "-q", "-c", "feat/quiet");
			expect(status(dir).envelope.data.activity).toEqual({
				status: "none",
				reason: "no cycle record for feat/quiet",
			});
		},
		TIMEOUT,
	);

	it(
		"a pending handoff and a session state are shown; a handoff whose artifact changed is reconcile",
		() => {
			const dir = repo();
			const brief = put(
				dir,
				".odin/artifacts/designs/x.md",
				docText({ id: "x", status: "ready" }),
			);
			approve(dir, brief);
			const handoff = (contentHash, branch = "main") =>
				handoffRecord({
					next: "/odin:implement",
					path: ".odin/artifacts/designs/x.md",
					contentHash,
					slice: "x",
					branch,
				});
			const gitDir = gitPath(dir, "--git-dir");
			const hash = contentHashOf(readFileSync(brief, "utf-8"));
			put(gitDir, "odin/handoff.json", JSON.stringify(handoff(hash)));
			put(
				dir,
				".odin/.claude/session-state.json",
				JSON.stringify({
					compactedAt: at(5),
					git: { branch: "main", commit: "abc1234" },
				}),
			);
			let { data } = status(dir).envelope;
			expect(data.handoff).toEqual({
				status: "pending",
				next: "/odin:implement",
				time: at(0),
				artifact: ".odin/artifacts/designs/x.md",
				drift: null,
				slice: "x",
				branch: "main",
			});
			expect(data.session_state).toEqual({
				status: "saved",
				time: at(5),
				commit: "abc1234",
			});
			expect(data.lines).toContain(
				`handoff: /odin:implement (slice x) from ${at(0)}; session state: compacted ${at(5)} at abc1234`,
			);
			// A valid handoff on this branch is the next step: its skill and its artifact.
			expect(data.next).toEqual({
				action: "handoff",
				reason: `/odin:implement .odin/artifacts/designs/x.md (the pending handoff from ${at(0)})`,
				target: ".odin/artifacts/designs/x.md",
			});

			put(gitDir, "odin/handoff.json", JSON.stringify(handoff("0".repeat(64))));
			({ data } = status(dir).envelope);
			expect(data.handoff.drift).toBe("changed");
			expect(data.next).toMatchObject({
				action: "reconcile",
				target: ".odin/artifacts/designs/x.md",
			});

			put(
				gitDir,
				"odin/handoff.json",
				JSON.stringify(handoff(hash, "feat/other")),
			);
			({ data } = status(dir).envelope);
			expect(data.handoff.drift).toBeNull();
			expect(data.next).toMatchObject({
				action: "reconcile",
				target: ".odin/artifacts/designs/x.md",
			});
			expect(data.next.reason).toMatch(/written on feat\/other/);
		},
		TIMEOUT,
	);

	it(
		"a validate handoff after implement is the next step, not implement again",
		() => {
			const dir = repo();
			approve(
				dir,
				featureFile(dir, "alpha", "intent.md", {
					id: "intent",
					status: "ready",
				}),
			);
			const slice = featureFile(dir, "alpha", "slices/01-s1.md", { id: "s1" });
			approve(dir, slice);
			const target = rel("alpha", "slices/01-s1.md");
			expect(status(dir).envelope.data.next.action).toBe("implement");

			putHandoff(dir, {
				next: "/odin:validate",
				path: target,
				contentHash: contentHashOf(readFileSync(slice, "utf-8")),
				slice: "s1",
			});
			const { exitCode, envelope } = status(dir);
			expect(exitCode).toBe(0);
			expect(envelope.data.next).toEqual({
				action: "handoff",
				reason: `/odin:validate ${target} (the pending handoff from ${at(0)})`,
				target,
			});
		},
		TIMEOUT,
	);

	it(
		"a valid handoff never jumps ahead of re-approve or approve",
		() => {
			const dir = repo();
			const { s2, s3 } = activeFeature(dir);
			putHandoff(dir, {
				next: "/odin:implement",
				path: rel("alpha", "slices/03-s3.md"),
				contentHash: contentHashOf(readFileSync(s3, "utf-8")),
				slice: "s3",
			});
			const next = () => status(dir).envelope.data.next;
			expect(next()).toMatchObject({
				action: "re-approve",
				target: rel("alpha", "slices/02-s2.md"),
			});
			approve(dir, s2);
			expect(next()).toMatchObject({
				action: "approve",
				target: rel("alpha", "slices/03-s3.md"),
			});
		},
		TIMEOUT,
	);

	it(
		"a handoff or session state that is a link to a missing file is broken, not none",
		(ctx) => {
			const dir = repo();
			const why =
				danglingLink(join(gitPath(dir, "--git-dir"), "odin", "handoff.json")) ??
				danglingLink(join(dir, ".odin", ".claude", "session-state.json"));
			if (why) return ctx.skip(why);
			const { exitCode, envelope } = status(dir);
			expect(exitCode).toBe(0);
			const { data } = envelope;
			expect(data.handoff).toEqual({
				status: "broken",
				reason: "is a link to a missing file",
			});
			expect(data.session_state).toEqual({
				status: "broken",
				reason: "is a link to a missing file",
			});
			expect(data.next.action).toBe("reconcile");
			expect(envelope.diagnostics).toEqual(
				expect.arrayContaining([
					expect.stringMatching(/handoff is a link to a missing file$/),
					".odin/.claude/session-state.json: session state is a link to a missing file",
				]),
			);
		},
		TIMEOUT,
	);

	it(
		"a .odin folder that is a link to a missing folder makes the session state broken",
		(ctx) => {
			const dir = repo();
			const why = danglingLink(join(dir, ".odin"));
			if (why) return ctx.skip(why);
			const { data } = status(dir).envelope;
			expect(data.session_state).toEqual({
				status: "broken",
				reason: ".odin is a link to a missing folder",
			});
			expect(data.next.action).toBe("reconcile");
		},
		TIMEOUT,
	);

	it(
		"issue drafts: one draft is singular, more are plural",
		() => {
			const one = repo();
			draft(one, "20261120-100000-aaaaaaaa");
			expect(status(one).envelope.data.next).toEqual({
				action: "issue",
				reason: "/odin:issue (1 pending odin issue draft)",
				target: null,
			});
			draft(one, "20261120-110000-bbbbbbbb");
			expect(status(one).envelope.data.next.reason).toBe(
				"/odin:issue (2 pending odin issue drafts)",
			);
		},
		TIMEOUT,
	);
});

describe("odin status: active work nobody approves", () => {
	it.each([
		["an unfinished research brief", "research/r.md", false],
		["an unfinished discover brief", "discover/f.md", false],
		["an approved flat design still in progress", "designs/d.md", true],
	])(
		"%s is a draft step, never 'nothing in progress'",
		(_name, file, approved) => {
			const dir = repo();
			const path = put(
				dir,
				`.odin/artifacts/${file}`,
				docText({ id: "b", status: "in-progress" }),
			);
			if (approved) approve(dir, path);
			const { exitCode, envelope } = status(dir);
			expect(exitCode).toBe(0);
			expect(envelope.data.next).toEqual({
				action: "draft",
				reason: `finish .odin/artifacts/${file} (status: in-progress)`,
				target: `.odin/artifacts/${file}`,
			});
		},
		TIMEOUT,
	);

	it(
		"an active brief does not hide the pending issue drafts' place after it",
		() => {
			const dir = repo();
			put(
				dir,
				".odin/artifacts/research/r.md",
				docText({ id: "r", status: "in-progress" }),
			);
			draft(dir, "20261120-100000-aaaaaaaa");
			expect(status(dir).envelope.data.next.action).toBe("draft");
		},
		TIMEOUT,
	);
});

describe("odin status: two features name the branch", () => {
	it(
		"newer wins, and the card and a diagnostic say the tie",
		() => {
			const dir = repo();
			const alpha = featureFile(dir, "alpha", "intent.md", { id: "a" });
			const beta = featureFile(dir, "beta", "intent.md", { id: "b" });
			const touch = (path, iso) =>
				utimesSync(path, new Date(iso), new Date(iso));
			touch(alpha, "2026-01-01T00:00:00Z");
			touch(beta, "2026-02-01T00:00:00Z");
			const { exitCode, envelope } = status(dir);
			expect(exitCode).toBe(0);
			const { data } = envelope;
			expect(currentOf(data).slug).toBe("beta");
			expect(data.current_by).toBe("branch");
			expect(data.lines).toContain(
				"feature: beta (its intent names this branch; 2 features name it)",
			);
			expect(envelope.diagnostics).toContain(
				"2 features name branch main (beta, alpha): showing beta, the most recently changed",
			);
		},
		TIMEOUT,
	);
});

/** Every file and folder under `root` (`.git` included): size and mtime. */
const tree = (root) => {
	const out = {};
	const walk = (dir) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const path = join(dir, entry.name);
			const { size, mtimeMs } = statSync(path);
			out[path] = `${entry.isDirectory() ? "dir" : size}@${mtimeMs}`;
			if (entry.isDirectory()) walk(path);
		}
	};
	walk(root);
	return out;
};

/** git's view, read without taking optional locks (so the reading writes nothing). */
const gitState = (dir) =>
	[
		"status --porcelain=v1 -uall",
		"stash list",
		"show-ref",
		"worktree list",
	].map((cmd) => git(dir, "--no-optional-locks", ...cmd.split(" ")));

describe("odin status: writes nothing", () => {
	it(
		"leaves the file tree and git state unchanged on a repository with an active feature",
		() => {
			const dir = repo();
			activeFeature(dir);
			writeLog(dir, [stage(0, "implement", "main")]);
			draft(dir, "20261120-100000-aaaaaaaa");
			put(gitPath(dir, "--git-dir"), "odin/handoff.json", "{");
			put(dir, ".odin/.claude/session-state.json", "{}");
			put(dir, ".odin/artifacts/designs/x.md", docText({ id: "x" }));
			writeFileSync(join(dir, "f.txt"), "dirty");
			const files = tree(dir);
			const before = gitState(dir);
			expect(tree(dir)).toEqual(files);

			status(dir);
			// A reconcile next step (the broken handoff) is still a report: exit 0.
			expect(runOdin(["status"], dir).status).toBe(0);

			expect(tree(dir)).toEqual(files);
			expect(gitState(dir)).toEqual(before);
		},
		TIMEOUT,
	);
});

// The guidance line: shown only when the repository has guidance files (or their state
// cannot be read), so a repository without any keeps its exact card.
describe("odin status: guidance", () => {
	it(
		"pin 9: no guidance line in a repository without guidance files",
		() => {
			const { envelope } = status(repo());
			expect(
				envelope.data.lines.filter((line) => line.startsWith("guidance")),
			).toEqual([]);
			expect(envelope.data).not.toHaveProperty("guidance");
		},
		TIMEOUT,
	);

	it(
		"a committed, untouched guide reads fresh; the line sits before next",
		() => {
			const dir = repo();
			put(dir, "src/AGENTS.md", "# src\n");
			git(dir, "add", "-A");
			git(dir, "commit", "-q", "-m", "guide");
			const { envelope } = status(dir);
			expect(envelope.data.lines.at(-3)).toBe("guidance: fresh");
			expect(
				validate(envelope, runOdin(["status", "--schema"], dir).json()),
			).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"an uncommitted guide is counted, and reading it writes nothing",
		() => {
			const dir = repo();
			put(dir, "AGENTS.md", "# root\n");
			put(dir, "src/CLAUDE.md", "@AGENTS.md\n");
			const files = tree(dir);
			const before = gitState(dir);
			const { envelope } = status(dir);
			expect(envelope.data.lines).toContain("guidance: 0 stale, 1 uncommitted");
			expect(envelope.data.guidance.files).toHaveLength(1);
			expect(tree(dir)).toEqual(files);
			expect(gitState(dir)).toEqual(before);
		},
		TIMEOUT,
	);

	it(
		"a guidance config that cannot be read shows guidance: unknown (<why>)",
		() => {
			const dir = repo();
			put(
				dir,
				".odin/config.json",
				JSON.stringify({ version: 1, guidance: { stale_after: 0 } }),
			);
			const { envelope } = status(dir);
			expect(envelope.data.lines).toContainEqual(
				expect.stringMatching(/^guidance: unknown \(.*guidance\.stale_after/),
			);
		},
		TIMEOUT,
	);
});

describe("odin status: broken calls", () => {
	const expectBroken = ({ exitCode, envelope }, pattern) => {
		expect(exitCode).toBe(2);
		expect(envelope.status).toBe("broken");
		expect(envelope.data).toBeNull();
		expect(envelope.diagnostics[0]).toMatch(pattern);
	};

	it(
		"outside a git repository, or with an argument, is broken, exit 2",
		() => {
			expectBroken(
				status(tempDir()),
				/^broken: this folder is not a git repository: run `git init` in this folder, or go to your project folder$/,
			);
			const dir = repo();
			expectBroken(status(dir, ["extra"]), /unexpected argument: extra/);
			expectBroken(status(dir, ["--bogus"]), /^broken: /);
		},
		TIMEOUT,
	);
});

describe("odin status: schema and help", () => {
	it(
		"--schema validates the empty, active, broken-part and broken envelopes",
		() => {
			const schemaRun = runOdin(["status", "--schema"]);
			expect(schemaRun.status).toBe(0);
			const schema = schemaRun.json();
			const active = repo();
			activeFeature(active);
			writeLog(active, [stage(0, "implement", "main")]);
			draft(active, "20261120-100000-aaaaaaaa");
			put(active, ".odin/artifacts/designs/x.md", docText({ id: "x" }));
			put(active, ".odin/artifacts/discover/f.md", "no frontmatter\n");
			const broken = repo();
			put(gitPath(broken, "--git-dir"), "odin/handoff.json", "{");
			put(broken, ".odin/.claude/session-state.json", "nope");
			mkdirSync(join(broken, FEATURES, "z", "slices", "01-s1.md"), {
				recursive: true,
			});
			const envelopes = [
				status(repo()).envelope,
				status(repo({ unborn: true })).envelope,
				status(active).envelope,
				status(broken).envelope,
				status(tempDir()).envelope,
			];
			for (const envelope of envelopes)
				expect(validate(envelope, schema), envelope.summary).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"odin --help lists status",
		() => {
			const help = runOdin(["--help"]).json();
			expect(help.data.commands.map((c) => c.name)).toContain("status");
		},
		TIMEOUT,
	);
});
