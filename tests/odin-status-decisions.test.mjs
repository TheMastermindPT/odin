// tests/odin-status-decisions.test.mjs: the developer's recorded decisions about the
// current feature on the card of plain `odin status`: what `odin decide`, an approval and
// an acceptance already keep, newest first, at most five, with a count of all. The
// records are made by the commands themselves from a human answer as the cycle hook keeps
// it, and only what no command writes is edited in. With nothing recorded the output is as
// it was; a record that cannot be read, or names no human answer where it must, is told.

import {
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { recordAcceptance } from "../skills/_shared/acceptance.mjs";
import { recordApproval } from "../skills/_shared/approval.mjs";
import { runCli } from "../src/cli.ts";
import { envelopeSchema } from "../src/contract.ts";
import { statusCommand } from "../src/status.ts";
import { answer } from "./helpers/accept-fixtures.mjs";
import { danglingLink } from "./helpers/dangling-link.mjs";
import { validate } from "./helpers/json-schema.ts";
import {
	FEATURES,
	featureFile,
	git,
	gitDirOf,
	ignoredOdinRepo,
	initRepo,
	put,
	status,
	temps,
} from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);
const MINUTE = 60_000;
const LOG = ".odin/decisions/log";
const EVIDENCE = ".odin/evidence/features/alpha";
const INTENT = `${FEATURES}/alpha/intent.md`;
const SLICE = `${FEATURES}/alpha/slices/01-s1.md`;
const MAX_LINE = 120;

const { temp, clean } = temps("odin-status-decisions-");
afterEach(() => {
	vi.unstubAllEnvs();
	clean();
});

/** Feature `alpha` on `main` with an intent and one slice. */
const feature = (dir = initRepo(`${temp()}/repo`)) => {
	const intent = featureFile(dir, "alpha", "intent.md", { id: "intent" });
	const s1 = featureFile(dir, "alpha", "slices/01-s1.md", {
		id: "s1",
		buildBranch: "main",
	});
	return { dir, intent, s1 };
};

/** `odin decide` in `dir`; returns the file it wrote. */
const decide = (dir, choice, { target = INTENT, owner = "human" } = {}) => {
	const { text, exitCode } = runCli(
		[
			"decide",
			...["--target", target],
			...["--choice", choice],
			...["--owner", owner],
			...["--source", "test"],
		],
		{ cwd: dir },
	);
	expect(exitCode, text).toBe(0);
	return JSON.parse(text).data.file;
};

const approve = (dir, path) => {
	const result = recordApproval(path, [], dir);
	expect(result.decision).toBe("recorded");
	return result.copy;
};

const accept = (dir, path, options) => {
	const result = recordAcceptance(path, "HEAD", dir, options);
	expect(result.decision).toBe("recorded");
	return result.path;
};

/** A behavior edit: beyond the append-only rule, so it reopens approval. */
const reopen = (path) =>
	writeFileSync(path, readFileSync(path, "utf8").replace("failure", "refused"));

/** The JSON file at `path` with `change` over its fields. */
const editJson = (path, change) => {
	const record = JSON.parse(readFileSync(path, "utf8"));
	writeFileSync(path, JSON.stringify({ ...record, ...change(record) }));
};

/** The fields of a logged decision, edited in its JSON block. */
const editLog = (dir, file, change) => {
	const path = join(dir, file);
	const text = readFileSync(path, "utf8");
	const [block] = /\{[\s\S]*\}/.exec(text);
	const record = JSON.parse(block);
	const edited = JSON.stringify({ ...record, ...change(record) }, null, 2);
	writeFileSync(
		path,
		text.replace(block, () => edited),
	);
};

/** Plain status in `dir`, its envelope checked against the published schema. */
const card = (dir) => {
	const { exitCode, envelope } = status(dir);
	expect(exitCode).toBe(0);
	expect(validate(envelope, envelopeSchema(statusCommand))).toEqual([]);
	const { data, diagnostics } = envelope;
	const head = data.lines.find((l) => l.startsWith("developer decisions:"));
	const rows = data.lines.filter((l) => l.startsWith("  - "));
	return { data, diagnostics, head, rows };
};

const answeredAt = (dir) =>
	JSON.parse(readFileSync(join(gitDirOf(dir), "odin/last-answer.json"), "utf8"))
		.at;

/** `2026-01-02 03:04` for an ISO time. */
const minute = (iso) => iso.slice(0, 16).replace("T", " ");

const aboutOf = (file, state = null, more = {}) => ({
	file,
	state,
	why: null,
	unproven: [],
	...more,
});

const unreadable = (n) => `${n} unreadable (see diagnostics)`;

describe("odin status: the developer's decisions", () => {
	it(
		"shows a logged decision: when, its note and the last answer; the file is in data and its folder in the head line",
		() => {
			const { dir } = feature();
			answer(dir, "Keep the old endpoint?", "Keep");
			const file = decide(dir, "keep the old endpoint\nfor one release");
			const { data, head, rows } = card(dir);
			const at = answeredAt(dir);
			expect(data.decisions).toEqual({
				total: 1,
				unreadable: 0,
				folders: [`${LOG}/`],
				shown: [
					{
						kind: "decision",
						at,
						about: [aboutOf(INTENT)],
						notes: ["keep the old endpoint for one release"],
						answers: [{ asked: "Checkpoint", picked: "Keep", typed: false }],
						recorded: [file],
					},
				],
			});
			expect(head).toBe(
				`developer decisions: 1 (times in UTC), kept in ${LOG}/`,
			);
			expect(rows).toEqual([
				`  - ${minute(at)} decided on intent, noted "keep the old endpoint for one release"; last answer: Checkpoint: "Keep"`,
			]);
		},
		TIMEOUT,
	);

	it(
		"calls a typed answer that, never `other` as if it was picked",
		() => {
			const { dir } = feature();
			answer(dir, "Which?", "other");
			decide(dir, "use the queue", { target: SLICE });
			expect(card(dir).rows[0]).toMatch(
				/ decided on 01-s1, noted "use the queue"; last answer: Checkpoint: typed answer$/,
			);
		},
		TIMEOUT,
	);

	it(
		"shows the options picked beside typed words, and that words were typed",
		() => {
			const { dir } = feature();
			answer(dir, "Which?", "Keep, other, Log it");
			decide(dir, "both");
			const { data, rows } = card(dir);
			expect(data.decisions.shown[0].answers).toEqual([
				{ asked: "Checkpoint", picked: "Keep, Log it", typed: true },
			]);
			// The words "typed answer" come first: a cut never drops them.
			expect(rows[0]).toMatch(/; last answer: Checkpoint: typed answer, "Kee/);
		},
		TIMEOUT,
	);

	it(
		"names the evidence folder once, as it is reached, when it is a link",
		() => {
			const { dir, intent, s1 } = feature();
			symlinkSync(temp(), join(dir, ".odin", "evidence"), "junction");
			answer(dir, "Approve?", "Approve");
			for (const file of [intent, s1]) approve(dir, file);
			const { data, head } = card(dir);
			expect(data.decisions.folders).toEqual([`${EVIDENCE}/`]);
			expect(head).toBe(
				`developer decisions: 1 (times in UTC), kept in ${EVIDENCE}/`,
			);
			for (const file of data.decisions.shown[0].recorded)
				expect(file.startsWith(`${EVIDENCE}/`)).toBe(true);
		},
		TIMEOUT,
	);

	it(
		"shows what one answer gave as one decision: approvals, and decisions logged after it",
		() => {
			const { dir, intent, s1 } = feature();
			answer(dir, "Approve?", "Approve", { ago: 10 * MINUTE });
			for (const file of [intent, s1]) approve(dir, file);
			answer(dir, "Which?", "Keep", { ago: 5 * MINUTE });
			const files = [
				decide(dir, "one"),
				decide(dir, "two"),
				decide(dir, "three", { target: SLICE }),
			];
			answer(dir, "Accept?", "1. Accept", { ago: MINUTE });
			accept(dir, s1);
			const { data, head, rows } = card(dir);
			expect(head).toBe(
				`developer decisions: 3 (times in UTC), kept in ${LOG}/, ${EVIDENCE}/`,
			);
			const [accepted, logged, approved] = data.decisions.shown;
			expect(accepted).toMatchObject({
				kind: "acceptance",
				about: [aboutOf(SLICE, "holds")],
				notes: [],
				answers: [{ asked: "Checkpoint", picked: "1. Accept" }],
			});
			expect(logged).toMatchObject({
				about: [aboutOf(INTENT), aboutOf(SLICE)],
				notes: ["one", "two", "three"],
				recorded: files,
			});
			expect(approved.about).toEqual([
				aboutOf(INTENT, "holds"),
				aboutOf(SLICE, "holds"),
			]);
			for (const file of [...accepted.recorded, ...approved.recorded])
				expect(JSON.parse(readFileSync(join(dir, file), "utf8"))).toMatchObject(
					{ provenance: { asked_at: expect.any(String) } },
				);
			expect(rows).toEqual([
				expect.stringMatching(
					/ accepted 01-s1; last answer: Checkpoint: "1\. Accept"$/,
				),
				expect.stringMatching(
					/ decided on intent, 01-s1, noted "one" and 2 more; last answer: Checkpoint: "Keep"$/,
				),
				expect.stringMatching(
					/ approved intent, 01-s1; last answer: Checkpoint: "Approve"$/,
				),
			]);
		},
		TIMEOUT,
	);

	it(
		"shows the five newest and counts them all",
		() => {
			const { dir } = feature();
			for (const n of [7, 6, 5, 4, 3, 2, 1]) {
				answer(dir, "q", "Keep", { ago: n * MINUTE });
				decide(dir, `choice ${n}`);
			}
			const { data, head, rows } = card(dir);
			expect(data.decisions.total).toBe(7);
			expect(data.decisions.shown.flatMap((d) => d.notes)).toEqual(
				[1, 2, 3, 4, 5].map((n) => `choice ${n}`),
			);
			expect(rows).toHaveLength(5);
			expect(head).toBe(
				`developer decisions: 7, the newest 5 here (times in UTC), kept in ${LOG}/`,
			);
		},
		TIMEOUT,
	);

	it(
		"leaves out the lead's decisions, another feature's, and approvals no question was answered for: the output is as it was",
		() => {
			// An ignored .odin/, so that no new record moves the untracked count.
			const { dir, intent, s1 } = feature(ignoredOdinRepo(temp()));
			featureFile(dir, "alpha-two", "intent.md", {
				id: "intent",
				branch: "feat/other",
			});
			const before = status(dir).envelope;
			answer(dir, "q", "Keep");
			decide(dir, "theirs", { target: `${FEATURES}/alpha-two/intent.md` });
			decide(dir, "the lead's", { owner: "lead" });
			expect(status(dir).envelope).toEqual(before);
			expect(before.data).not.toHaveProperty("decisions");
			rmSync(join(gitDirOf(dir), "odin/last-answer.json"));
			approve(dir, intent);
			expect(card(dir).head).toBeUndefined();
			// Closed without an answer, then a panel with no question at all.
			answer(dir, "q", null);
			const copy = approve(dir, s1);
			expect(card(dir).head).toBeUndefined();
			editJson(copy.replace(/\.md$/, ".json"), ({ provenance }) => ({
				provenance: { ...provenance, questions: [] },
			}));
			const { data, diagnostics } = card(dir);
			expect(data).not.toHaveProperty("decisions");
			expect(diagnostics.join("\n")).not.toContain("decisions:");
		},
		TIMEOUT,
	);

	it(
		"keeps a row short whatever the note and the label say",
		() => {
			const { dir } = feature();
			answer(dir, "q", "Keep ".repeat(60).trim());
			decide(dir, "x".repeat(500));
			const { data, rows } = card(dir);
			expect(data.decisions.shown[0].notes[0]).toHaveLength(200);
			expect(rows[0]).toMatch(/ noted "x+…"; last answer: Checkpoint: "Keep /);
			expect(rows[0].length).toBeLessThanOrEqual(MAX_LINE);
		},
		TIMEOUT,
	);
});

describe("odin status: a decision that no longer holds", () => {
	it(
		"says that an approved file changed since, beside one that did not",
		() => {
			const { dir, intent, s1 } = feature();
			answer(dir, "Approve?", "Approve");
			for (const file of [intent, s1]) approve(dir, file);
			reopen(s1);
			const { data, rows } = card(dir);
			expect(data.decisions.shown[0].about).toEqual([
				aboutOf(INTENT, "holds"),
				aboutOf(SLICE, "changed"),
			]);
			expect(rows[0]).toContain(
				" approved intent, 01-s1 (changed since); last answer: ",
			);
			reopen(intent);
			expect(card(dir).rows[0]).toContain(
				" approved intent, 01-s1 (all changed since); last answer: ",
			);
		},
		TIMEOUT,
	);

	it(
		"says that a newer approval replaced an older one, and that a copy is gone",
		() => {
			const { dir, intent } = feature();
			answer(dir, "Approve?", "Approve", { ago: 5 * MINUTE });
			approve(dir, intent);
			reopen(intent);
			answer(dir, "Approve?", "Approve", { ago: MINUTE });
			const copy = approve(dir, intent);
			const statesOf = () =>
				card(dir).data.decisions.shown.map((d) => d.about[0].state);
			expect(statesOf()).toEqual(["holds", "replaced"]);
			expect(card(dir).rows[1]).toContain(
				" approved intent (replaced later); last answer: ",
			);
			rmSync(copy);
			// The older copy governs again, and the file is not what it says.
			expect(statesOf()).toEqual(["gone", "changed"]);
			expect(card(dir).rows[0]).toContain(
				" approved intent (approved copy gone); last answer: ",
			);
		},
		TIMEOUT,
	);

	it(
		"says that an acceptance is void with the reason status gives, or was replaced",
		() => {
			const { dir, s1 } = feature();
			answer(dir, "Approve?", "Approve", { ago: 9 * MINUTE });
			approve(dir, s1);
			answer(dir, "Accept?", "Accept", { ago: 5 * MINUTE });
			accept(dir, s1);
			answer(dir, "Accept?", "Accept", { ago: MINUTE });
			accept(dir, s1);
			const accepted = card(dir).data.decisions.shown.slice(0, 2);
			expect(accepted.map((d) => [d.kind, d.about[0].state])).toEqual([
				["acceptance", "holds"],
				["acceptance", "replaced"],
			]);
			reopen(s1);
			const { data, rows } = card(dir);
			const { acceptance } = data.features[0].slices[0];
			expect(acceptance.state).toBe("void");
			expect(data.decisions.shown[0].about).toEqual([
				aboutOf(SLICE, "void", { why: acceptance.reason }),
			]);
			expect(rows[0]).toContain(" accepted 01-s1 (void); last answer: ");
			expect(rows[1]).toContain(" accepted 01-s1 (replaced later); ");
		},
		TIMEOUT,
	);

	it(
		"says what an acceptance was given without proof of",
		() => {
			const { dir, s1 } = feature();
			answer(dir, "Approve?", "Approve", { ago: 5 * MINUTE });
			approve(dir, s1);
			answer(dir, "Accept?", "Accept without it");
			accept(dir, s1, {
				unproven: { proofs: ["s1: red B1"], reason: "no runner" },
			});
			const { data, rows } = card(dir);
			expect(data.decisions.shown[0].about[0].unproven).toEqual(["s1: red B1"]);
			expect(rows[0]).toContain(
				" accepted 01-s1 without proof of s1: red B1; last answer: ",
			);
		},
		TIMEOUT,
	);
});

describe("odin status: decisions that cannot be read", () => {
	it(
		"tells an unreadable log file and record, beside what can be read, and never quotes them",
		() => {
			const { dir, s1 } = feature();
			answer(dir, "Approve?", "Approve");
			approve(dir, s1);
			decide(dir, "keep it");
			put(dir, `${LOG}/20260101T000000Z-bad-0000.md`, "no block");
			const leak = `${LOG}/20260101T000001Z-bad-0000.md`;
			put(dir, leak, "```odin-decision\nprivate words\n```\n");
			const bad = `${EVIDENCE}/slices/01-s1/accepted-000000000000-x.json`;
			put(dir, bad, "{nope");
			const { data, diagnostics, head, rows } = card(dir);
			expect(data.decisions).toMatchObject({ total: 2, unreadable: 3 });
			expect(head).toBe(
				`developer decisions: 2 (times in UTC), kept in ${LOG}/, ${EVIDENCE}/; ${unreadable(3)}`,
			);
			expect(rows).toHaveLength(2);
			expect(diagnostics).toEqual(
				expect.arrayContaining([
					`decisions: ${LOG}/20260101T000000Z-bad-0000.md skipped: no odin-decision block`,
					`decisions: ${leak} skipped: not JSON`,
					`decisions: ${bad} skipped: not JSON`,
				]),
			);
			expect(JSON.stringify(diagnostics)).not.toContain("private words");
		},
		TIMEOUT,
	);

	it(
		"tells an approval whose human answer or time is malformed, never shows it",
		() => {
			const { dir, intent, s1 } = feature();
			answer(dir, "q", "Keep");
			const sidecars = [intent, s1].map((file) =>
				approve(dir, file).replace(/\.md$/, ".json"),
			);
			editJson(sidecars[0], () => ({ provenance: { asked_at: "soon" } }));
			editJson(sidecars[1], () => ({ recorded_at: "soon" }));
			const { data, diagnostics, head } = card(dir);
			expect(data.decisions).toEqual({
				total: 0,
				unreadable: 2,
				folders: [],
				shown: [],
			});
			expect(head).toBe(`developer decisions: none readable; ${unreadable(2)}`);
			expect(diagnostics.join("\n")).toMatch(
				/decisions: \S+\/intent\/approved-\w+\.json skipped: its human answer is malformed/,
			);
			expect(diagnostics.join("\n")).toMatch(
				/decisions: \S+\/01-s1\/approved-\w+\.json skipped: no recorded_at/,
			);
		},
		TIMEOUT,
	);

	it(
		"counts a malformed acceptance as unreadable, one with no human answer too",
		() => {
			const { dir, s1 } = feature();
			answer(dir, "q", "Approve", { ago: MINUTE });
			approve(dir, s1);
			answer(dir, "q", "Accept");
			const path = accept(dir, s1);
			editJson(path, () => ({ commit: "abc" }));
			expect(card(dir).data.decisions).toMatchObject({
				total: 1,
				unreadable: 1,
				shown: [{ kind: "approval" }],
			});
			editJson(path, () => ({ provenance: null }));
			const { data, diagnostics } = card(dir);
			expect(data.decisions).toMatchObject({ total: 1, unreadable: 1 });
			expect(diagnostics.join("\n")).toMatch(
				/decisions: \S+\/accepted-\S+\.json skipped: no full commit id/,
			);
		},
		TIMEOUT,
	);

	it.each([
		["no provenance", () => ({ provenance: null })],
		[
			"no answered question",
			({ provenance }) => ({
				provenance: {
					...provenance,
					questions: provenance.questions.map((q) => ({ ...q, answer: null })),
				},
			}),
		],
		[
			"no question",
			({ provenance }) => ({ provenance: { ...provenance, questions: [] } }),
		],
	])(
		"a log record that claims the developer with %s is told, not shown as theirs",
		(_, change) => {
			const { dir } = feature();
			answer(dir, "q", "Keep");
			const file = decide(dir, "never said");
			editLog(dir, file, change);
			const { data, diagnostics, rows } = card(dir);
			expect(data.decisions).toMatchObject({ total: 0, unreadable: 1 });
			expect(rows).toEqual([]);
			expect(diagnostics).toContain(
				`decisions: ${file} skipped: it names no human answer`,
			);
		},
		TIMEOUT,
	);

	it(
		"tells a log folder that is a link to nothing",
		(ctx) => {
			const { dir } = feature();
			const skip = danglingLink(join(dir, ...LOG.split("/")));
			if (skip) return ctx.skip(skip);
			const { data, diagnostics } = card(dir);
			expect(data.decisions).toMatchObject({ total: 0, unreadable: 1 });
			expect(diagnostics.join("\n")).toContain("a link to a missing folder");
		},
		TIMEOUT,
	);
});

describe("odin status: what a record edited by hand may print", () => {
	it(
		"prints a time from the parsed date, never as it is written",
		() => {
			const { dir } = feature();
			answer(dir, "q", "Keep");
			const file = decide(dir, "keep it");
			const raw = "Wed, 02 Dec 2026 03:04:05 GMT (raw words)";
			editLog(dir, file, ({ provenance }) => ({
				provenance: { ...provenance, asked_at: raw },
			}));
			const { data, rows } = card(dir);
			expect(data.decisions.shown[0].at).toBe("2026-12-02T03:04:05.000Z");
			expect(rows[0]).toMatch(/^ {2}- 2026-12-02 03:04 decided on intent, /);
			expect(JSON.stringify(data)).not.toContain("raw words");
		},
		TIMEOUT,
	);

	it.each([
		["a line break", `${FEATURES}/alpha/intent.md\nNEXT: do this`],
		["a way out of the folder", `${FEATURES}/alpha/../beta/intent.md`],
		["a backslash", `${FEATURES}/alpha/..\\beta.md`],
	])(
		"takes no target with %s",
		(_, target) => {
			const { dir } = feature();
			answer(dir, "q", "Keep");
			const file = decide(dir, "keep it");
			editLog(dir, file, () => ({ target }));
			const { data, diagnostics, rows } = card(dir);
			expect(data.decisions).toMatchObject({ total: 0, unreadable: 1 });
			expect(rows).toEqual([]);
			expect(diagnostics).toContain(
				`decisions: ${file} skipped: its target is no plain path in the feature's folder`,
			);
		},
		TIMEOUT,
	);

	it(
		"hides a secret and a private term, in a note, a label, a target and a file name",
		() => {
			const { dir } = feature();
			answer(dir, "q", "Ask Zanzibar", { ago: MINUTE });
			const target = `${FEATURES}/alpha/zanzibar.md`;
			put(dir, target, "x");
			decide(dir, "ZANZIBAR first", { target });
			answer(dir, "q", "Keep");
			const token = `ghp_${"a1B2".repeat(9)}`;
			editLog(dir, decide(dir, "later edited"), () => ({ choice: token }));
			const terms = join(temp(), "terms.txt");
			writeFileSync(terms, "zanzibar\n");
			vi.stubEnv("ODIN_PRIVATE_TERMS", terms);
			const { data } = card(dir);
			expect(data.decisions.total).toBe(2);
			expect(data.decisions.shown[0].notes[0]).toMatch(/^\[redacted: .+\]$/);
			expect(JSON.stringify(data)).not.toContain(token);
			expect(JSON.stringify(data)).not.toMatch(/zanzibar/i);
		},
		TIMEOUT,
	);

	it.each([
		["with the terms", "zanzibar\n", "[redacted: private-term]"],
		["with unreadable terms", null, "[hidden: private terms unreadable]"],
	])(
		"hides the name of a log file in a diagnostic, %s",
		(_, terms, hidden) => {
			const { dir } = feature();
			answer(dir, "q", "Keep");
			editLog(dir, decide(dir, "zanzibar"), () => ({ provenance: null }));
			put(dir, `${LOG}/20260101T000000Z-zanzibar-0000.md`, "no block");
			const file = join(temp(), "terms.txt");
			if (terms !== null) writeFileSync(file, terms);
			vi.stubEnv("ODIN_PRIVATE_TERMS", file);
			const { data, diagnostics } = card(dir);
			expect(data.decisions).toMatchObject({ total: 0, unreadable: 2 });
			expect(diagnostics).toEqual(
				expect.arrayContaining([
					`decisions: ${LOG}/${hidden} skipped: no odin-decision block`,
					`decisions: ${LOG}/${hidden} skipped: it names no human answer`,
				]),
			);
			expect(diagnostics.join("\n")).not.toContain("zanzibar");
		},
		TIMEOUT,
	);

	it(
		"finds a private term that a control character splits",
		() => {
			const { dir } = feature();
			answer(dir, "q", "Keep");
			const notes = ["zan\u0007zibar first", "blue\u0001whale first"];
			for (const choice of notes)
				editLog(dir, decide(dir, "later edited"), () => ({ choice }));
			const terms = join(temp(), "terms.txt");
			writeFileSync(terms, "zanzibar\nblue whale\n");
			vi.stubEnv("ODIN_PRIVATE_TERMS", terms);
			expect(card(dir).data.decisions.shown[0].notes).toEqual([
				"[redacted: private-term]",
				"[redacted: private-term]",
			]);
		},
		TIMEOUT,
	);

	it(
		"prints no text of a record when the private terms cannot be read, and says so",
		() => {
			const { dir } = feature();
			answer(dir, "q", "Keep");
			decide(dir, "keep it");
			vi.stubEnv("ODIN_PRIVATE_TERMS", join(temp(), "missing.txt"));
			const { data, diagnostics } = card(dir);
			expect(data.decisions.shown[0].notes).toEqual([
				"[hidden: private terms unreadable]",
			]);
			expect(JSON.stringify(data.decisions)).not.toMatch(/keep/i);
			expect(diagnostics).toContain(
				"decisions: their texts are hidden: the ODIN_PRIVATE_TERMS file cannot be read",
			);
		},
		TIMEOUT,
	);
});

describe("odin status: decisions in a linked worktree", () => {
	it(
		"reads the main checkout's records and names the folders that hold them, with more than five",
		() => {
			const root = temp();
			const main = ignoredOdinRepo(root);
			const intent = featureFile(main, "alpha", "intent.md", {
				id: "intent",
				branch: "feat/b",
			});
			const linked = `${root}/b`;
			git(main, "worktree", "add", "-q", "-b", "feat/b", linked);
			for (const n of [7, 6, 5, 4, 3, 2]) {
				answer(linked, "q", "Keep", { ago: n * MINUTE });
				decide(linked, `choice ${n}`);
			}
			answer(linked, "q", "Approve", { ago: MINUTE });
			approve(linked, intent);
			const { data, head } = card(linked);
			expect(data.decisions.folders).toEqual([
				`${main}/${LOG}/`,
				`${main}/${EVIDENCE}/`,
			]);
			expect(head).toBe(
				`developer decisions: 7, the newest 5 here (times in UTC), kept in ${main}: ${LOG}/, ${EVIDENCE}/`,
			);
			for (const file of data.decisions.shown.flatMap((d) => d.recorded))
				expect(readFileSync(file, "utf8")).toContain("asked_at");
		},
		TIMEOUT,
	);

	it(
		"tells an evidence folder that cannot be listed by its code and short name",
		() => {
			const root = temp();
			const main = ignoredOdinRepo(root);
			featureFile(main, "alpha", "intent.md", {
				id: "intent",
				branch: "feat/b",
			});
			const linked = `${root}/b`;
			git(main, "worktree", "add", "-q", "-b", "feat/b", linked);
			put(main, `${EVIDENCE}/intent`, "a file, not a folder");
			const told = card(linked).diagnostics.filter((d) =>
				d.startsWith("decisions: "),
			);
			expect(told).toEqual([
				expect.stringMatching(
					/^decisions: \.odin\/evidence\/features\/alpha\/intent skipped: E[A-Z]+$/,
				),
			]);
		},
		TIMEOUT,
	);

	it(
		"takes a record kept in both checkouts as one decision",
		() => {
			const root = temp();
			const { dir: main, intent } = feature(initRepo(`${root}/main`));
			answer(main, "q", "Approve");
			approve(main, intent);
			git(main, "add", "-A");
			git(main, "commit", "-q", "-m", "work");
			const linked = `${root}/b`;
			git(main, "worktree", "add", "-q", "-b", "feat/b", linked);
			expect(readdirSync(join(linked, EVIDENCE, "intent"))).toHaveLength(2);
			const { data, rows } = card(linked);
			expect(data.decisions.total).toBe(1);
			expect(data.decisions.shown[0].about).toEqual([aboutOf(INTENT, "holds")]);
			expect(rows).toHaveLength(1);
		},
		TIMEOUT,
	);
});
