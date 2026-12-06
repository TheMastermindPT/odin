// tests/odin-status-brief.test.mjs — `odin status --brief` (W3c S3 T4): exactly four
// lines for a lead or worker handoff:
//   1  `<branch> @ <short sha>` and the dirty counts;
//   2  the newest preflight and reprove-red verdicts (`<git-dir>/odin/verdicts.jsonl`):
//      `stale (...)` when the judged commit is not HEAD, `(pin)` for `--expect green`,
//      `unavailable: no verdict recorded` without one, `broken: <why>` for a bad file;
//   3  the files HEAD touched since the merge-base with its base, or `unavailable (why)`;
//   4  the next action, the decisions logged since the brief last changed (`broken`
//      for a log folder that cannot be read), and a flag when an approved file has no
//      human provenance (never for a legacy approval).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recordApproval } from "../skills/_shared/approval.mjs";
import { danglingLink } from "./helpers/dangling-link.mjs";
import {
	featureFile,
	git,
	gitDirOf,
	initRepo,
	put,
	status,
	temps,
} from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);
const { temp, clean } = temps("odin-status-brief-");
afterEach(clean);

const brief = (cwd) => {
	const run = status(cwd, ["--brief"]);
	expect(run.exitCode).toBe(0);
	expect(run.envelope.data.lines).toHaveLength(4);
	return run.envelope;
};

const short = (dir, rev = "HEAD") => git(dir, "rev-parse", "--short", rev);

/** A verdict line as the recorder writes it. */
const verdictLine = (fields) =>
	JSON.stringify({
		at: new Date(Date.now() - 180_000).toISOString(),
		command: "preflight",
		verdict: "acceptable",
		slice: "s1",
		base: "a".repeat(40),
		candidate: "b".repeat(40),
		expect: null,
		...fields,
	});

const verdicts = (dir, lines) =>
	put(gitDirOf(dir), "odin/verdicts.jsonl", `${lines.join("\n")}\n`);

describe("odin status --brief", () => {
	it(
		"pin 8: four lines; no verdict recorded is unavailable, and an empty repository says none",
		() => {
			const dir = initRepo(`${temp()}/repo`);
			put(dir, "new.txt", "x");
			const { data } = brief(dir);
			expect(data.lines).toEqual([
				`main @ ${short(dir)} · 0 changed, 1 untracked`,
				"preflight: unavailable: no verdict recorded · reprove-red: unavailable: no verdict recorded",
				"touched: 0 files",
				"next: start · decisions: none",
			]);
		},
		TIMEOUT,
	);

	it(
		"pin 10: a verdict on another commit is stale; one on HEAD is current; a pin is tagged",
		() => {
			const dir = initRepo(`${temp()}/repo`);
			const old = git(dir, "rev-parse", "HEAD");
			put(dir, "g.txt", "g");
			git(dir, "add", "-A");
			git(dir, "commit", "-q", "-m", "next");
			verdicts(dir, [
				verdictLine({ candidate: old }),
				verdictLine({
					command: "reprove-red",
					slice: null,
					candidate: git(dir, "rev-parse", "HEAD"),
					expect: "green",
				}),
			]);
			expect(brief(dir).data.lines[1]).toBe(
				`preflight: stale (acceptable on ${old.slice(0, 7)}, 3m ago) · reprove-red: acceptable (3m ago) (pin)`,
			);
		},
		TIMEOUT,
	);

	it(
		"a corrupt verdict file is broken on both",
		() => {
			const dir = initRepo(`${temp()}/repo`);
			verdicts(dir, ["{nope"]);
			const why =
				"line 1 of <git-dir>/odin/verdicts.jsonl is not a verdict record";
			expect(brief(dir).data.lines[1]).toBe(
				`preflight: broken: ${why} · reprove-red: broken: ${why}`,
			);
		},
		TIMEOUT,
	);

	it(
		"touched counts HEAD's files since the merge-base with main, the first three named; unborn is unavailable",
		() => {
			const dir = initRepo(`${temp()}/repo`);
			git(dir, "switch", "-q", "-c", "feat/x");
			for (const name of ["d.txt", "a.txt", "c.txt", "b.txt"])
				put(dir, name, name);
			git(dir, "add", "-A");
			git(dir, "commit", "-q", "-m", "four");
			expect(brief(dir).data.lines[2]).toBe(
				"touched: 4 files (a.txt, b.txt, c.txt)",
			);
			const unborn = initRepo(`${temp()}/u`, { unborn: true });
			expect(brief(unborn).data.lines).toEqual([
				"main @ no commit yet · clean",
				expect.any(String),
				"touched: unavailable (no commit yet)",
				expect.any(String),
			]);
		},
		TIMEOUT,
	);

	it(
		"pin 9: an approval without human provenance is flagged; decisions since the brief changed are counted",
		() => {
			const dir = initRepo(`${temp()}/repo`);
			const intent = featureFile(dir, "alpha", "intent.md", {
				id: "intent",
				status: "ready",
			});
			git(dir, "add", "-A");
			git(dir, "commit", "-q", "-m", "brief");
			expect(recordApproval(intent, [], dir).decision).toBe("recorded");
			const decided = new Date(Date.now() + 60_000).toISOString();
			put(
				dir,
				".odin/decisions/log/20991127T100000Z-keep-it-aaaaaaaa.md",
				decisionText(decided),
			);
			const { data } = brief(dir);
			const brief4 = ".odin/artifacts/features/alpha/intent.md";
			expect(data.lines[3]).toBe(
				`next: draft · decisions: 1 since ${brief4} changed · approval without human provenance`,
			);
		},
		TIMEOUT,
	);

	it(
		"an uncommitted brief anchors on its file time, labelled modified; a legacy approval is never flagged",
		() => {
			const dir = initRepo(`${temp()}/repo`);
			const intent = featureFile(dir, "alpha", "intent.md", {
				id: "intent",
				status: "ready",
			});
			const { copy } = recordApproval(intent, [], dir);
			const sidecar = copy.replace(/\.md$/, ".json");
			const side = JSON.parse(readFileSync(sidecar, "utf-8"));
			delete side.provenance;
			delete side.provenance_note;
			writeFileSync(sidecar, JSON.stringify(side));
			const { data } = brief(dir);
			expect(data.next.action).toBe("draft");
			expect(data.lines[3]).toMatch(
				/^next: draft · decisions: 0 since \S+ modified$/,
			);
		},
		TIMEOUT,
	);

	it(
		"Q83: skipped corrupt decision files show as N unreadable beside the count, never a clean count",
		() => {
			const dir = initRepo(`${temp()}/repo`);
			featureFile(dir, "alpha", "intent.md", { id: "intent" });
			git(dir, "add", "-A");
			git(dir, "commit", "-q", "-m", "brief");
			const decided = new Date(Date.now() + 60_000).toISOString();
			put(
				dir,
				".odin/decisions/log/20991127T100000Z-keep-it-aaaaaaaa.md",
				decisionText(decided),
			);
			put(dir, ".odin/decisions/log/20991127T100001Z-bad-bbbbbbbb.md", "x");
			const { data } = brief(dir);
			expect(data.decisions).toMatchObject({
				status: "ok",
				count: 1,
				unreadable: 1,
			});
			expect(data.lines[3]).toMatch(
				/^next: \S+ · decisions: 1 since \S+ changed \(1 unreadable\)$/,
			);
		},
		TIMEOUT,
	);

	it(
		"pin 14: a dangling .odin/decisions/log is broken, never none",
		(ctx) => {
			const dir = initRepo(`${temp()}/repo`);
			featureFile(dir, "alpha", "intent.md", { id: "intent" });
			const skip = danglingLink(join(dir, ".odin", "decisions", "log"));
			if (skip) return ctx.skip(skip);
			expect(brief(dir).data.lines[3]).toMatch(
				/^next: \S+ · decisions: broken \(.*link to a missing folder.*\)$/,
			);
		},
		TIMEOUT,
	);
});

/** A decision file as `odin decide` writes it, decided at `decided`. */
const decisionText = (decided) => {
	const record = {
		schema_version: 1,
		target: ".odin/artifacts/features/alpha/intent.md",
		choice: "keep it",
		rejected: [],
		owner: "lead",
		source: "test",
		decided,
		session_id: null,
		cites: [],
		provenance: null,
	};
	return `# keep it\n\n\`\`\`odin-decision\n${JSON.stringify(record, null, 2)}\n\`\`\`\n`;
};
