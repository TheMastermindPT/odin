// tests/odin-status-decisions.test.mjs: the developer's recorded decisions about the
// current feature on the card of plain `odin status`: what `odin decide`, an approval and
// an acceptance already keep, newest first, at most five, with a count for the rest. The
// records are made by the commands themselves from a human answer as the cycle hook keeps
// it. With nothing recorded the output is as it was; a record that cannot be read is told.

import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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

const { temp, clean } = temps("odin-status-decisions-");
afterEach(clean);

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

/** Plain status in `dir`, its envelope checked against the published schema. */
const card = (dir) => {
	const { exitCode, envelope } = status(dir);
	expect(exitCode).toBe(0);
	expect(validate(envelope, envelopeSchema(statusCommand))).toEqual([]);
	const { data, diagnostics } = envelope;
	const at = data.lines.findIndex((l) => l.startsWith("developer decisions:"));
	const rows = data.lines.filter((l) => l.startsWith("  - "));
	return { data, diagnostics, head: data.lines[at], rows };
};

const answeredAt = (dir) =>
	JSON.parse(readFileSync(join(gitDirOf(dir), "odin/last-answer.json"), "utf8"))
		.at;

describe("odin status: the developer's decisions", () => {
	it(
		"shows a logged decision: when, its text, the picked option and the file",
		() => {
			const { dir } = feature();
			answer(dir, "Keep the old endpoint?", "Keep");
			const file = decide(dir, "keep the old endpoint\nfor one release");
			const { data, head, rows } = card(dir);
			const at = answeredAt(dir);
			expect(data.decisions).toEqual({
				total: 1,
				unreadable: 0,
				shown: [
					{
						kind: "decision",
						at,
						about: [INTENT],
						choice: "keep the old endpoint for one release",
						answers: [{ asked: "Checkpoint", picked: "Keep" }],
						recorded: [file],
					},
				],
			});
			expect(head).toBe("developer decisions: 1 recorded");
			expect(rows).toEqual([
				`  - ${at} decided on intent, noted as "keep the old endpoint for one release" (Checkpoint: "Keep"), in ${file}`,
			]);
		},
		TIMEOUT,
	);

	it(
		"says that a typed answer was not kept, never `other` as if it was picked",
		() => {
			const { dir } = feature();
			answer(dir, "Which?", "other");
			decide(dir, "use the queue", { target: SLICE });
			expect(card(dir).rows[0]).toContain(
				'decided on 01-s1, noted as "use the queue" (Checkpoint: typed an answer, words not kept), in ',
			);
		},
		TIMEOUT,
	);

	it(
		"shows approvals given with one answer as one decision, and an acceptance, newest first",
		() => {
			const { dir, intent, s1 } = feature();
			answer(dir, "Approve?", "Approve", { ago: 10 * MINUTE });
			for (const file of [intent, s1])
				expect(recordApproval(file, [], dir).decision).toBe("recorded");
			answer(dir, "Accept?", "1. Accept", { ago: MINUTE });
			expect(recordAcceptance(s1, "HEAD", dir).decision).toBe("recorded");
			const { data, head, rows } = card(dir);
			expect(head).toBe("developer decisions: 2 recorded");
			expect(data.decisions.shown).toMatchObject([
				{
					kind: "acceptance",
					about: [SLICE],
					choice: null,
					answers: [{ asked: "Checkpoint", picked: "1. Accept" }],
				},
				{ kind: "approval", about: [INTENT, SLICE], choice: null },
			]);
			for (const file of data.decisions.shown.flatMap((d) => d.recorded))
				expect(JSON.parse(readFileSync(join(dir, file), "utf8"))).toMatchObject(
					{ provenance: { asked_at: expect.any(String) } },
				);
			expect(rows).toEqual([
				expect.stringMatching(
					/ accepted 01-s1 \(Checkpoint: "1\. Accept"\), in \S+\/slices\/01-s1\/$/,
				),
				expect.stringMatching(
					/ approved intent, 01-s1 \(Checkpoint: "Approve"\), in \S+\/alpha\/intent\/ and 1 more$/,
				),
			]);
		},
		TIMEOUT,
	);

	it(
		"shows the five newest and counts the rest, with where they are",
		() => {
			const { dir } = feature();
			for (const n of [7, 6, 5, 4, 3, 2, 1]) {
				answer(dir, "q", "Keep", { ago: n * MINUTE });
				decide(dir, `choice ${n}`);
			}
			const { data, head, rows } = card(dir);
			expect(data.decisions.total).toBe(7);
			expect(data.decisions.shown.map((d) => d.choice)).toEqual(
				[1, 2, 3, 4, 5].map((n) => `choice ${n}`),
			);
			expect(rows).toHaveLength(5);
			expect(head).toBe(
				`developer decisions: 7 recorded, the newest 5 shown; 2 older in ${LOG}/ and ${EVIDENCE}/`,
			);
		},
		TIMEOUT,
	);

	it(
		"leaves out the lead's decisions, another feature's, and approvals without a human answer: the output is as it was",
		() => {
			// An ignored .odin/, so that no new record moves the untracked count.
			const { dir, intent } = feature(ignoredOdinRepo(temp()));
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
			expect(recordApproval(intent, [], dir).provenance).toBeNull();
			expect(card(dir).head).toBeUndefined();
		},
		TIMEOUT,
	);

	it(
		"keeps a long choice short and hides a secret in a record edited by hand",
		() => {
			const { dir } = feature();
			answer(dir, "q", "Keep", { ago: MINUTE });
			const file = decide(dir, "x".repeat(500));
			answer(dir, "q", "Keep");
			const leaky = decide(dir, "PLACEHOLDER");
			const token = `ghp_${"a1B2".repeat(9)}`;
			const path = join(dir, leaky);
			writeFileSync(
				path,
				readFileSync(path, "utf8").replaceAll("PLACEHOLDER", token),
			);
			const { data } = card(dir);
			const [secret, long] = data.decisions.shown;
			expect(JSON.stringify(data)).not.toContain(token);
			expect(secret.choice).toMatch(/^\[redacted: .+\]$/);
			expect(long.choice).toHaveLength(200);
			expect(long.recorded).toEqual([file]);
		},
		TIMEOUT,
	);
});

describe("odin status: decisions that cannot be read", () => {
	it(
		"tells an unreadable log file and an unreadable record, beside what can be read",
		() => {
			const { dir, s1 } = feature();
			answer(dir, "Approve?", "Approve");
			recordApproval(s1, [], dir);
			decide(dir, "keep it");
			put(dir, `${LOG}/20260101T000000Z-bad-0000.md`, "no block");
			const bad = `${EVIDENCE}/slices/01-s1/accepted-000000000000-x.json`;
			put(dir, bad, "{nope");
			const { data, diagnostics, head, rows } = card(dir);
			expect(data.decisions).toMatchObject({ total: 2, unreadable: 2 });
			expect(head).toBe(
				"developer decisions: 2 recorded; 2 unreadable (see diagnostics)",
			);
			expect(rows).toHaveLength(2);
			expect(diagnostics).toEqual(
				expect.arrayContaining([
					expect.stringContaining(
						`${LOG}/20260101T000000Z-bad-0000.md skipped: no odin-decision block`,
					),
					`decisions: ${bad} skipped: not JSON`,
				]),
			);
		},
		TIMEOUT,
	);

	it(
		"tells a record whose human answer is malformed, never shows it as one",
		() => {
			const { dir, intent } = feature();
			answer(dir, "q", "Keep");
			recordApproval(intent, [], dir);
			const folder = `${EVIDENCE}/intent`;
			const name = readdirSync(join(dir, folder)).find((n) =>
				n.endsWith(".json"),
			);
			const path = join(dir, folder, name);
			const side = JSON.parse(readFileSync(path, "utf8"));
			writeFileSync(
				path,
				JSON.stringify({ ...side, provenance: { asked_at: "soon" } }),
			);
			const { data, diagnostics, head } = card(dir);
			expect(data.decisions).toEqual({ total: 0, unreadable: 1, shown: [] });
			expect(head).toBe(
				"developer decisions: none readable; 1 unreadable (see diagnostics)",
			);
			expect(diagnostics).toContain(
				`decisions: ${folder}/${name} skipped: its human answer is malformed`,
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

describe("odin status: decisions in a linked worktree", () => {
	it(
		"reads the main checkout's log when .odin/ is gitignored, with paths that open from there",
		() => {
			const root = temp();
			const main = ignoredOdinRepo(root);
			featureFile(main, "alpha", "intent.md", {
				id: "intent",
				branch: "feat/b",
			});
			const linked = `${root}/b`;
			git(main, "worktree", "add", "-q", "-b", "feat/b", linked);
			answer(linked, "q", "Keep");
			const file = decide(linked, "keep it");
			const { data } = card(linked);
			expect(data.decisions.shown).toMatchObject([
				{ about: [INTENT], choice: "keep it", recorded: [`${main}/${file}`] },
			]);
		},
		TIMEOUT,
	);
});
