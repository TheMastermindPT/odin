// odin-packet-decisions.test.ts — W3c Slice 2: the decisions `odin decide` logged under
// `.odin/decisions/log/` reach the review packet. Section 6 "Already rejected" gains kind
// `decision`: each rejected option is an entry, matched by the decision's target (the
// slice file or the feature's intent.md, `[current]`, no line) or by its cites against
// the touched files (no quote: possibly stale). Section 4 lists the decisions touching the
// slice under the standing decisions. The scout packet never reads the log.

import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { validate } from "./helpers/json-schema.ts";
import { runOdin } from "./helpers/odin.ts";
import { scaled } from "./helpers/timeout.mjs";

const TEST_TIMEOUT = scaled(120_000);
const FEATURE = ".odin/artifacts/features/alpha";
const SLICE = `${FEATURE}/slices/01-s1.md`;
const INTENT = `${FEATURE}/intent.md`;
const LOG = ".odin/decisions/log";
const BLOCK_HEAD = "Decisions touching this slice (from .odin/decisions/log/):";
const TOKEN = ["gh", "p_", "b".repeat(36)].join("");

const LINES = Array.from(
	{ length: 20 },
	(_, i) => `export const l${i + 1} = ${i + 1};`,
);

const sliceText = (writeSet: readonly string[]) => `# Slice s1

${writeSet.length ? `## Write set\n\n${writeSet.map((p) => `- \`${p}\``).join("\n")}\n` : ""}
### Test Contract: s1

- **TDD-exempt**: nothing to test - fixture only.
`;

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

type Section = {
	readonly status: string;
	readonly entries: readonly Record<string, unknown>[];
	readonly more: number;
};
type Env = {
	readonly status: string;
	readonly data: {
		readonly rendered: string;
		readonly sections: Record<string, Section>;
	};
	readonly diagnostics: readonly string[];
};

/** One `odin decide --owner lead` call's fields. */
type Decision = {
	readonly target: string;
	readonly choice: string;
	readonly rejected: readonly string[];
	readonly cites?: readonly string[];
};

const repo = (writeSet: readonly string[] = []) => {
	const dir = realPosix(mkdtempSync(join(tmpdir(), "odin-pkt-decide-")));
	dirs.push(dir);
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: dir, encoding: "utf-8" }).trim();
	const put = (rel: string, text: string) => {
		const path = join(dir, ...rel.split("/"));
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, text);
	};
	git("init", "-q", "-b", "main");
	git("config", "user.email", "p@example.invalid");
	git("config", "user.name", "p");
	git("config", "core.autocrlf", "false");
	put("src/a.ts", `${LINES.join("\n")}\n`);
	put(SLICE, sliceText(writeSet));
	put(INTENT, "# Alpha\n\n## Intent\n\nCarts reject an item at capacity.\n");
	put(".odin/artifacts/elsewhere.md", "# Elsewhere\n");
	git("add", "-A");
	git("commit", "-q", "-m", "first");
	const decide = ({ target, choice, rejected, cites = [] }: Decision) => {
		const res = runOdin(
			[
				"decide",
				"--target",
				target,
				"--choice",
				choice,
				...rejected.flatMap((r) => ["--rejected", r]),
				"--owner",
				"lead",
				"--source",
				"fixture",
				...cites.flatMap((c) => ["--cites", c]),
			],
			dir,
		);
		expect(res.status, res.stdout).toBe(0);
		return (res.json() as { data: { file: string } }).data.file;
	};
	const packet = (...args: string[]) => {
		const res = runOdin(
			[
				"packet",
				"--slice-file",
				SLICE,
				...(args.length ? args : ["--mode", "build"]),
			],
			dir,
		);
		expect(res.status, res.stdout + res.stderr).toBe(0);
		return res.json() as unknown as Env;
	};
	return { dir, put, decide, packet };
};

const sectionText = (env: Env, heading: string) => {
	const r = env.data.rendered;
	const start = r.indexOf(heading);
	return r.slice(start, r.indexOf("\n## ", start + 1));
};
const six = (env: Env) => sectionText(env, "## 6. Already rejected");
const four = (env: Env) => sectionText(env, "## 4. Guardrails");

describe("odin packet: decisions in Already rejected and Guardrails", () => {
	it(
		"7. a slice packet whose slice is the target: section 6 entries and the section 4 block, with no touched files",
		() => {
			const r = repo();
			const file = r.decide({
				target: SLICE,
				choice: "Keep the queue in memory",
				rejected: ["A database table", "A file per item"],
			});
			for (const mode of ["build", "intent"]) {
				const env = r.packet("--mode", mode);
				const rejected = env.data.sections.rejected as Section;
				expect(rejected.status).toBe("built");
				expect(rejected.entries).toEqual([
					{
						path: SLICE,
						line: null,
						kind: "decision",
						claim: "Keep the queue in memory",
						reason: "A database table",
						source: file,
						freshness: "current",
					},
					expect.objectContaining({ reason: "A file per item" }),
				]);
				expect(six(env)).toContain(
					`- ${SLICE} — rejected in decision (Keep the queue in memory): A database table (${file}) [current]`,
				);
				expect(six(env)).not.toMatch(/:null|:0 /);
				const guard = four(env);
				expect(guard.indexOf("Standing decisions:")).toBeLessThan(
					guard.indexOf(BLOCK_HEAD),
				);
				expect(guard).toContain(
					`- Keep the queue in memory; rejected: A database table; A file per item (${file})`,
				);
				const schema = runOdin(["packet", "--schema"]).json();
				expect(validate(env, schema)).toEqual([]);
			}
		},
		TEST_TIMEOUT,
	);

	it(
		"7b. the intent as target matches; a decision on another slice does not; none says none",
		() => {
			const r = repo();
			r.put(`${FEATURE}/slices/02-s2.md`, sliceText([]));
			expect(four(r.packet())).toContain(`${BLOCK_HEAD}\n\n- none`);
			r.decide({
				target: `${FEATURE}/slices/02-s2.md`,
				choice: "Other slice",
				rejected: ["Nope"],
			});
			const before = r.packet();
			expect(six(before)).toContain("no touched files");
			expect(four(before)).not.toContain("Other slice");
			r.decide({
				target: INTENT,
				choice: "Carts cap at two",
				rejected: ["Unbounded carts"],
			});
			const env = r.packet();
			expect(six(env)).toContain(
				`- ${INTENT} — rejected in decision (Carts cap at two): Unbounded carts (`,
			);
			expect(four(env)).toContain(
				"- Carts cap at two; rejected: Unbounded carts (",
			);
			expect(env.data.rendered).not.toContain("Other slice");
		},
		TEST_TIMEOUT,
	);

	it(
		"7d. a decision shown by its target is not counted again as one that could not be matched",
		() => {
			const r = repo();
			r.decide({
				target: SLICE,
				choice: "Keep the queue in memory",
				rejected: ["A database table"],
				cites: ["src/a.ts:3"],
			});
			expect(six(r.packet())).toContain("A database table");
			expect(six(r.packet())).not.toContain("could not be matched");
			r.decide({
				target: ".odin/artifacts/elsewhere.md",
				choice: "Elsewhere",
				rejected: ["One", "Two"],
				cites: ["src/a.ts:4"],
			});
			expect(six(r.packet())).toContain(
				"so 2 earlier rejection(s) could not be matched",
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"7c. a decision citing a touched file matches by its cite: no quote, so possibly stale",
		() => {
			const r = repo(["src/a.ts"]);
			const file = r.decide({
				target: INTENT,
				choice: "Cap stays",
				rejected: ["Raise it"],
				cites: ["src/a.ts:3"],
			});
			const env = r.packet();
			expect(six(env)).toContain(
				`- ${INTENT} — rejected in decision (Cap stays): Raise it (${file}) [current]`,
			);
			r.decide({
				target: ".odin/artifacts/elsewhere.md",
				choice: "Cited only",
				rejected: ["Other way"],
				cites: ["src/a.ts:3"],
			});
			expect(six(r.packet())).toContain(
				"- src/a.ts:3 — rejected in decision (Cited only): Other way (",
			);
			expect(six(r.packet())).toContain("[possibly stale (no quote to check)]");
			expect(four(r.packet())).toContain("- Cited only; rejected: Other way (");
		},
		TEST_TIMEOUT,
	);

	it(
		"7d. kind order is rejected, falsified, decision, option; the cap of 5 holds",
		() => {
			const r = repo(["src/a.ts"]);
			const ev = (line: number) => [
				{ path: "src/a.ts", startLine: line, endLine: line, quoted: ["nope"] },
			];
			r.put(
				".odin/artifacts/reviews/review-1.json",
				JSON.stringify({
					schema: 1,
					findings: [
						{
							id: "F1",
							title: "falsified one",
							status: "withdrawn",
							verify: "Falsified",
							verifyNote: "no",
							evidence: ev(8),
						},
						{
							id: "F2",
							title: "rejected one",
							status: "rejected",
							statusNote: "no",
							evidence: ev(9),
						},
					],
				}),
			);
			r.put(
				".odin/evidence/features/alpha/mechanism-options-1.md",
				[
					"OPTION 1 | an option | fails when: w | fails at: src/a.ts:5 | switch cost: low | grounding: g",
					"OPTION 2 | chosen one | fails when: w | fails at: src/a.ts:6 | switch cost: low | grounding: g",
					"chosen: OPTION 2",
					"",
				].join("\n"),
			);
			r.decide({
				target: ".odin/artifacts/elsewhere.md",
				choice: "A decision",
				rejected: ["Its rejected"],
				cites: ["src/a.ts:3"],
			});
			const kinds = () =>
				(r.packet().data.sections.rejected as Section).entries.map(
					(e) => e.kind,
				);
			expect(kinds()).toEqual(["rejected", "falsified", "decision", "option"]);
			r.decide({
				target: ".odin/artifacts/elsewhere.md",
				choice: "More",
				rejected: ["m1", "m2"],
				cites: ["src/a.ts:4"],
			});
			const env = r.packet();
			expect((env.data.sections.rejected as Section).entries).toHaveLength(5);
			expect((env.data.sections.rejected as Section).more).toBe(1);
		},
		TEST_TIMEOUT,
	);

	it(
		"7e. a planted decision holding a secret is redacted in both sections",
		() => {
			const r = repo();
			r.decide({ target: SLICE, choice: "Clean choice", rejected: ["clean"] });
			const [name = ""] = readdirSync(join(r.dir, ...LOG.split("/")));
			const json = {
				schema_version: 1,
				target: SLICE,
				choice: `use ${TOKEN}`,
				rejected: [`not ${TOKEN}`],
				owner: "lead",
				source: "planted",
				decided: "2026-01-01T00:00:00.000Z",
				session_id: null,
				cites: [],
				provenance: null,
			};
			r.put(
				`${LOG}/20260101T000000Z-planted-abcd.md`,
				`\`\`\`odin-decision\n${JSON.stringify(json)}\n\`\`\`\n`,
			);
			const env = r.packet();
			expect(env.data.rendered).not.toContain(TOKEN);
			expect(JSON.stringify(env)).not.toContain(TOKEN);
			expect(four(env)).toContain("- [redacted: github-token] (");
			expect(six(env)).toContain(
				"rejected in decision: [redacted: github-token]",
			);
			expect(name).toMatch(/\.md$/);
		},
		TEST_TIMEOUT,
	);

	it(
		"8b. a corrupt log file is a packet diagnostic naming it, and section 6 never reads as a clean none",
		() => {
			const r = repo();
			r.put(`${LOG}/20260101T000000Z-broken-abcd.md`, "no block here\n");
			const env = r.packet();
			expect(
				env.diagnostics.some((d) =>
					d.includes(`${LOG}/20260101T000000Z-broken-abcd.md`),
				),
			).toBe(true);
		},
		TEST_TIMEOUT,
	);

	it(
		"Q81. section 4 with a skipped unreadable log file says so and never prints - none",
		() => {
			const r = repo();
			const broken = `${LOG}/20260101T000000Z-broken-abcd.md`;
			r.put(broken, "no block here\n");
			const guard = four(r.packet());
			expect(guard).not.toContain(`${BLOCK_HEAD}\n\n- none`);
			expect(guard).toContain(
				`${BLOCK_HEAD}\n\n- not available: unreadable decision log file(s): ${broken}`,
			);
		},
		TEST_TIMEOUT,
	);
});

describe("odin packet --mode scout never reads the decision log", () => {
	it(
		"10. a planted decision that targets the slice, and a corrupt log file, leave no trace",
		() => {
			const r = repo(["src/a.ts"]);
			r.decide({
				target: SLICE,
				choice: "SCOUT-MUST-NOT-SEE",
				rejected: ["SCOUT-REJECTED"],
				cites: ["src/a.ts:2"],
			});
			r.put(`${LOG}/20260101T000000Z-broken-abcd.md`, "no block here\n");
			const env = r.packet("--mode", "scout");
			expect(env.data.rendered).not.toContain("SCOUT-MUST-NOT-SEE");
			expect(env.data.rendered).not.toContain("SCOUT-REJECTED");
			expect(env.data.rendered).not.toContain("decisions/log");
			expect(env.diagnostics.join("\n")).not.toContain("decisions/log");
		},
		TEST_TIMEOUT,
	);
});
