// odin-decide.test.ts — W3c Slice 2: `odin decide` records one feature or slice decision
// as an immutable dated file under `<home>/.odin/decisions/log/` (flat frontmatter, short
// summary lines, a versioned `odin-decision` JSON block). `--owner human` needs a fresh
// human answer of this worktree (approval.mjs's rule); `--owner lead` needs none. A
// secret in any field blocks the write without echoing it; bad input is broken. Seams:
// bin/odin (the real CLI), the command's run in-process with an injected clock, and
// decisionsFor (the S3 reader). That regen-decisions-index.mjs never reads the log, and
// the smoke list, are pinned in odin-decide-regen.test.mjs.

import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { makeDecideCommand } from "../src/decide.ts";
import { decisionsFor } from "../src/decision-log.ts";
import { danglingLink } from "./helpers/dangling-link.mjs";
import { validate } from "./helpers/json-schema.ts";
import { runOdin } from "./helpers/odin.ts";
import { scaled } from "./helpers/timeout.mjs";

const TEST_TIMEOUT = scaled(60_000);
const MINUTE = 60_000;
const TARGET = ".odin/artifacts/features/alpha/slices/01-s1.md";
const LOG = ".odin/decisions/log";
const NO_ANSWER =
	"odin: no human answer in the last 15 min in this worktree; ask the developer first, or record it as --owner lead";
const NAME = /^\d{8}T\d{6}Z-[a-z0-9-]{1,40}-[0-9a-f]{4}\.md$/;
/** A GitHub token shape, built from parts so this file never holds one. */
const TOKEN = ["gh", "p_", "a".repeat(36)].join("");

const TMP = realPosix(mkdtempSync(join(tmpdir(), "odin-decide-")));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

/** The fields of one call; `owner` may be anything, to test a bad one. */
type Fields = {
	readonly target: string;
	readonly choice: string;
	readonly rejected: readonly string[];
	readonly owner?: string;
	readonly source: string;
	readonly cites: readonly string[];
};

const FIELDS: Fields = {
	target: TARGET,
	choice: "Keep the queue in memory",
	rejected: ["A database table", "A file per item"],
	owner: "lead",
	source: "developer, intent review",
	cites: ["src/a.ts:3"],
};

/** The arguments of a call: FIELDS with `over` (no `--owner` when it is undefined). */
const argsOf = (over: Partial<Fields> = {}): string[] => {
	const f = { ...FIELDS, ...over };
	return [
		"--target",
		f.target,
		"--choice",
		f.choice,
		...f.rejected.flatMap((r) => ["--rejected", r]),
		"--source",
		f.source,
		...f.cites.flatMap((c) => ["--cites", c]),
		...(f.owner === undefined ? [] : ["--owner", f.owner]),
	];
};
const human = argsOf({ owner: "human" });
const lead = argsOf();

type Question = {
	readonly header: string | null;
	readonly question_sha256: string;
	readonly answer: string | null;
};
const QUESTIONS: readonly Question[] = [
	{ header: "Scope", question_sha256: "a".repeat(64), answer: "Keep" },
	{ header: null, question_sha256: "b".repeat(64), answer: null },
];

type Envelope = {
	readonly status: string;
	readonly verdict: string;
	readonly summary: string;
	readonly data: Record<string, unknown> | null;
	readonly diagnostics: readonly string[];
};

type AnswerOptions = {
	readonly worktree?: string;
	readonly questions?: readonly Question[];
};

/** A checkout at `dir`: its files, its answers, its decision log, `odin decide` in it. */
const checkout = (dir: string) => {
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: dir, encoding: "utf-8" }).trim();
	const put = (rel: string, text: string) => {
		const path = join(dir, ...rel.split("/"));
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, text);
		return path;
	};
	/** A last-answer file at `at` (ms) for `worktree` (default: this one). */
	const answer = (at: number, options: AnswerOptions = {}) => {
		const file = join(
			git("rev-parse", "--absolute-git-dir"),
			"odin",
			"last-answer.json",
		);
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(
			file,
			JSON.stringify({
				at: new Date(at).toISOString(),
				session_id: "s-answer",
				worktree: options.worktree ?? realPosix(dir),
				questions: options.questions ?? QUESTIONS,
			}),
		);
		return file;
	};
	const logDir = join(dir, ...LOG.split("/"));
	const logFiles = () => (existsSync(logDir) ? readdirSync(logDir).sort() : []);
	/** The text and parsed `odin-decision` JSON block of the log file `name`. */
	const blockOf = (name: string) => {
		const text = readFileSync(join(logDir, name), "utf-8");
		const m = /^(`{3,})odin-decision\n([\s\S]*?)\n\1$/m.exec(text);
		if (!m) throw new Error(`no odin-decision block in ${name}`);
		return { text, json: JSON.parse(m[2] ?? "") as Record<string, unknown> };
	};
	const decide = (args: readonly string[]) => {
		const res = runOdin(["decide", ...args], dir);
		return {
			status: res.status,
			stdout: res.stdout,
			env: res.json() as Envelope,
		};
	};
	/** The command run in-process at the fixed time `now` (ms). */
	const decideAt = (now: number, args: readonly string[]) =>
		makeDecideCommand(() => now).run(args, { cwd: dir });
	return { dir, git, put, answer, logFiles, blockOf, decide, decideAt };
};

let count = 0;
/** A repository on main with one commit and the slice file TARGET. */
const repo = (gitignore = "") => {
	const dir = `${TMP}/r${count++}`;
	mkdirSync(dir, { recursive: true });
	const r = checkout(dir);
	r.git("init", "-q", "-b", "main");
	r.git("config", "user.email", "p@example.invalid");
	r.git("config", "user.name", "p");
	r.put(".gitignore", gitignore);
	r.put("f.txt", "x\n");
	r.git("add", "-A");
	r.git("commit", "-q", "-m", "init");
	r.put(TARGET, "# Slice s1\n");
	return r;
};

describe("odin decide: --owner human needs a fresh answer of this worktree", () => {
	it(
		"1. three minutes after an answer: written, with provenance and session_id from the answer",
		() => {
			const r = repo();
			const at = Date.now() - 3 * MINUTE;
			r.answer(at);
			const { status, env } = r.decide(human);
			expect(status, env.summary).toBe(0);
			expect(env.verdict).toBe("acceptable");
			const files = r.logFiles();
			expect(files).toHaveLength(1);
			const name = files[0] ?? "";
			expect(name).toMatch(NAME);
			expect(name).toContain("-keep-the-queue-in-memory-");
			const { text, json } = r.blockOf(name);
			expect(json).toEqual({
				schema_version: 1,
				target: TARGET,
				choice: "Keep the queue in memory",
				rejected: ["A database table", "A file per item"],
				owner: "human",
				source: "developer, intent review",
				decided: expect.any(String),
				session_id: "s-answer",
				cites: [{ path: "src/a.ts", line: 3 }],
				provenance: {
					asked_at: new Date(at).toISOString(),
					session_id: "s-answer",
					questions: QUESTIONS,
				},
			});
			const fm = text.slice(0, text.indexOf("\n---", 3));
			expect(fm).toContain("kind: decision-log");
			expect(fm).toContain(`target: ${TARGET}`);
			expect(fm).toContain("owner: human");
			expect(fm).toContain(`decided: ${String(json.decided)}`);
			expect(fm).toContain("session_id: s-answer");
			expect(fm).not.toMatch(/^status:/m);
			for (const line of [
				"- Choice: Keep the queue in memory",
				"- Rejected: A database table; A file per item",
				"- Source: developer, intent review",
				"- Cites: src/a.ts:3",
			])
				expect(text).toContain(line);
			expect(env.data).toMatchObject({
				decision: "recorded",
				file: `${LOG}/${name}`,
				target: TARGET,
				owner: "human",
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"2. no answer, a stale one, one from another worktree or one with nothing answered: exit 1, nothing written",
		() => {
			const r = repo();
			const refused = () => {
				const { status, env } = r.decide(human);
				expect(status, env.summary).toBe(1);
				expect(env.verdict).toBe("changes-required");
				expect(env.summary).toBe(NO_ANSWER);
				expect(r.logFiles()).toEqual([]);
			};
			refused();
			r.answer(Date.now() - 16 * MINUTE);
			refused();
			r.answer(Date.now(), { worktree: `${TMP}/elsewhere` });
			refused();
			r.answer(Date.now(), {
				questions: QUESTIONS.map((q) => ({ ...q, answer: null })),
			});
			refused();
		},
		TEST_TIMEOUT,
	);

	it(
		"2b. a corrupt last-answer.json is changes-required naming the read problem",
		() => {
			const r = repo();
			writeFileSync(r.answer(Date.now()), "{not json");
			const { status, env } = r.decide(human);
			expect(status).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(env.summary).toContain("not JSON");
			expect(r.logFiles()).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it(
		"2c. the clock is injectable: 15 min old holds, 15 min 1 s does not; 5 s ahead holds, 6 s does not",
		() => {
			const r = repo();
			const at = Date.parse("2026-11-27T10:00:00.000Z");
			r.answer(at);
			expect(r.decideAt(at + 15 * MINUTE, human)).toMatchObject({
				verdict: "acceptable",
			});
			expect(r.decideAt(at + 15 * MINUTE + 1000, human)).toMatchObject({
				verdict: "changes-required",
				summary: NO_ANSWER,
			});
			expect(r.decideAt(at - 5000, human)).toMatchObject({
				verdict: "acceptable",
			});
			expect(r.decideAt(at - 6000, human)).toMatchObject({
				verdict: "changes-required",
			});
			expect(r.logFiles()).toHaveLength(2);
		},
		TEST_TIMEOUT,
	);

	it(
		"3. --owner lead needs no answer: provenance and session_id are null",
		() => {
			const r = repo();
			const { status, env } = r.decide(lead);
			expect(status, env.summary).toBe(0);
			const [name = ""] = r.logFiles();
			const { text, json } = r.blockOf(name);
			expect(json).toMatchObject({
				owner: "lead",
				provenance: null,
				session_id: null,
			});
			expect(text).toContain("owner: lead");
		},
		TEST_TIMEOUT,
	);

	it(
		"4. two decisions in the same second are two files",
		() => {
			const r = repo();
			const now = Date.parse("2026-11-27T10:00:00.000Z");
			for (let i = 0; i < 2; i++)
				expect(r.decideAt(now, lead)).toMatchObject({ verdict: "acceptable" });
			const files = r.logFiles();
			expect(files).toHaveLength(2);
			for (const name of files)
				expect(name.startsWith("20261127T100000Z-keep-the-queue")).toBe(true);
		},
		TEST_TIMEOUT,
	);

	it(
		"4b. the fence is longer than any backtick run in the JSON, and the slug stops at 40",
		() => {
			const r = repo();
			const choice = `Use \`\`\`\` fences and ${"a very long choice ".repeat(5)}`;
			expect(r.decide(argsOf({ choice })).status).toBe(0);
			const [name = ""] = r.logFiles();
			const slug = name
				.replace(/^\d{8}T\d{6}Z-/, "")
				.replace(/-[0-9a-f]{4}\.md$/, "");
			expect(slug.length).toBeLessThanOrEqual(40);
			expect(r.blockOf(name).json.choice).toBe(choice);
			expect(r.blockOf(name).text).toContain("`````odin-decision\n");
		},
		TEST_TIMEOUT,
	);
});

describe("odin decide: bad input is broken, nothing written", () => {
	it(
		"5. a target missing, outside the allowed folders, a folder or a dangling link is broken",
		() => {
			const r = repo();
			r.put("src/x.ts", "x\n");
			r.put(".odin/decisions/std.md", "x\n");
			const why = danglingLink(`${r.dir}/.odin/artifacts/link.md`);
			writeFileSync(join(TMP, "outside.md"), "x\n");
			const targets = [
				".odin/artifacts/features/alpha/missing.md",
				"src/x.ts",
				".odin/decisions/std.md",
				"docs/specs/x.md",
				`${TMP}/outside.md`,
				".odin/artifacts/features/alpha",
				...(why ? [] : [".odin/artifacts/link.md"]),
			];
			for (const target of targets) {
				const { status, env } = r.decide(argsOf({ target }));
				expect(status, `${target}: ${env.summary}`).toBe(2);
				expect(env).toMatchObject({ verdict: "broken", data: null });
			}
			expect(r.logFiles()).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it(
		"5b. docs/spec and docs/adr targets are allowed, given relative or absolute",
		() => {
			const r = repo();
			r.put("docs/spec/a.md", "x\n");
			r.put("docs/adr/0001-a.md", "x\n");
			for (const target of ["docs/spec/a.md", `${r.dir}/docs/adr/0001-a.md`]) {
				const { status, env } = r.decide(argsOf({ target }));
				expect(status, env.summary).toBe(0);
			}
			const targets = decisionsFor(r.dir).entries.map((e) => e.target);
			expect(targets.sort()).toEqual(["docs/adr/0001-a.md", "docs/spec/a.md"]);
		},
		TEST_TIMEOUT,
	);

	it(
		"B1: a decision can be recorded about a map file",
		() => {
			const r = repo();
			r.put("docs/maps/launch.md", "x\n");
			const { status, env } = r.decide(
				argsOf({ target: "docs/maps/launch.md" }),
			);
			expect(status, env.summary).toBe(0);
			expect(env.data).toMatchObject({
				decision: "recorded",
				target: "docs/maps/launch.md",
			});
			expect(decisionsFor(r.dir).entries.map((e) => e.target)).toEqual([
				"docs/maps/launch.md",
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"B2: a folder with a similar name is refused, naming every allowed folder",
		() => {
			const r = repo();
			r.put("docs/maps-old/a.md", "x\n");
			const { status, env } = r.decide(
				argsOf({ target: "docs/maps-old/a.md" }),
			);
			expect(status).toBe(2);
			expect(env).toMatchObject({ verdict: "broken", data: null });
			expect(JSON.stringify(env)).toContain(
				"--target must be under .odin/artifacts/, docs/spec/, docs/adr/ or docs/maps/: docs/maps-old/a.md",
			);
			expect(r.logFiles()).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it(
		"5c. a blank choice, source or rejected, a bad or missing owner and a bad or escaping cite are broken",
		() => {
			const r = repo();
			const calls = [
				argsOf({ choice: "  " }),
				argsOf({ source: "" }),
				argsOf({ rejected: ["A database table", " "] }),
				argsOf({ owner: "robot" }),
				argsOf({ owner: undefined }),
				...["src/a.ts", "src/a.ts:0", "../x.ts:1", "/etc/x:1", "C:/x.ts:1"].map(
					(cite) => argsOf({ cites: [cite] }),
				),
				[...lead, "--stray"],
			];
			for (const args of calls) {
				const { status, env } = r.decide(args);
				expect(status, `${args.join(" ")}: ${env.summary}`).toBe(2);
				expect(env).toMatchObject({ verdict: "broken", data: null });
			}
			expect(r.logFiles()).toEqual([]);
		},
		TEST_TIMEOUT,
	);
});

describe("odin decide: the secret gate", () => {
	it(
		"6. a token in a rejected option: exit 1, nothing written, the value never echoed",
		() => {
			const r = repo();
			const args = argsOf({
				rejected: ["A database table", `use ${TOKEN} here`],
			});
			const { status, stdout, env } = r.decide(args);
			expect(status).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(env.data).toEqual({
				decision: "blocked",
				reason: expect.any(String),
				blocked: [{ field: "rejected[1]", rule_id: "github-token" }],
			});
			expect(stdout).not.toContain(TOKEN);
			expect(r.logFiles()).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it(
		"6b. every field is checked: choice, source, target and each cite",
		() => {
			const r = repo();
			const secretTarget = `.odin/artifacts/${TOKEN}/a.md`;
			r.put(secretTarget, "x\n");
			const cases: [Partial<Fields>, string][] = [
				[{ choice: TOKEN }, "choice"],
				[{ source: TOKEN }, "source"],
				[{ target: secretTarget }, "target"],
				[{ cites: [`${TOKEN}.ts:3`] }, "cites[0]"],
			];
			for (const [over, field] of cases) {
				const { status, stdout, env } = r.decide(argsOf(over));
				expect(status, env.summary).toBe(1);
				expect(env.data?.blocked).toEqual([{ field, rule_id: "github-token" }]);
				expect(stdout).not.toContain(TOKEN);
			}
			expect(r.logFiles()).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	afterEach(() => vi.unstubAllEnvs());

	it(
		"6c. an ODIN_PRIVATE_TERMS term in any field: exit 1, nothing written, never echoed (W3 F1 Q67)",
		() => {
			const r = repo();
			const term = ["zorb", "lax"].join("");
			const terms = r.put("private-terms.txt", `${term}\n`);
			vi.stubEnv("ODIN_PRIVATE_TERMS", terms);
			const cases: [Partial<Fields>, string][] = [
				[{ choice: `Ship it for ${term}corp` }, "choice"],
				[{ source: `asked by ${term}` }, "source"],
				[{ rejected: ["A table", `${term} only`] }, "rejected[1]"],
			];
			for (const [over, field] of cases) {
				const { status, stdout, env } = r.decide(argsOf(over));
				expect(status, env.summary).toBe(1);
				expect(env.data?.blocked).toEqual([{ field, rule_id: "private-term" }]);
				expect(stdout.toLowerCase()).not.toContain(term);
			}
			expect(r.logFiles()).toEqual([]);
		},
		TEST_TIMEOUT,
	);
});

describe("odin decide: decisionsFor reads the log", () => {
	it(
		"8. a corrupt log file is skipped with a diagnostic naming it; the rest come newest first",
		() => {
			const r = repo();
			r.decideAt(Date.parse("2026-11-27T10:00:00.000Z"), lead);
			r.decideAt(
				Date.parse("2026-11-27T11:00:00.000Z"),
				argsOf({ choice: "Later" }),
			);
			r.put(
				`${LOG}/20261127T120000Z-none-0000.md`,
				"---\nkind: decision-log\n---\n",
			);
			r.put(
				`${LOG}/20261127T120001Z-bad-json-0001.md`,
				"```odin-decision\n{nope\n```\n",
			);
			r.put(
				`${LOG}/20261127T120002Z-bad-schema-0002.md`,
				`\`\`\`odin-decision\n${JSON.stringify({ schema_version: 2 })}\n\`\`\`\n`,
			);
			const { entries, diagnostics } = decisionsFor(r.dir);
			expect(entries.map((e) => e.choice)).toEqual([
				"Later",
				"Keep the queue in memory",
			]);
			expect(entries[0]?.file).toMatch(
				/^\.odin\/decisions\/log\/20261127T110000Z-later-/,
			);
			for (const name of ["none-0000", "bad-json-0001", "bad-schema-0002"])
				expect(
					diagnostics.some(
						(d) => d.includes(`${LOG}/20261127T12000`) && d.includes(name),
					),
					name,
				).toBe(true);
			expect(diagnostics).toHaveLength(3);
			const since = decisionsFor(r.dir, { since: "2026-11-27T10:30:00.000Z" });
			expect(since.entries.map((e) => e.choice)).toEqual(["Later"]);
			expect(
				decisionsFor(r.dir, { targets: ["docs/spec/x.md"] }).entries,
			).toEqual([]);
			expect(decisionsFor(r.dir, { targets: [TARGET] }).entries).toHaveLength(
				2,
			);
		},
		TEST_TIMEOUT,
	);
});

describe("odin decide: a linked worktree", () => {
	it(
		"11. with .odin/ gitignored and kept in the main checkout, the worker's own answer counts",
		() => {
			const main = repo(".odin/\n");
			const wt = checkout(`${TMP}/wt${count++}`);
			main.git("worktree", "add", "-q", "-b", "feat/w", wt.dir);
			// The main checkout answered; the worker did not.
			main.answer(Date.now() - MINUTE);
			const fromWorker = wt.decide(human);
			expect(fromWorker.status, fromWorker.env.summary).toBe(1);
			expect(fromWorker.env.summary).toBe(NO_ANSWER);
			// The worker answered in its own worktree: written, into the main checkout.
			wt.answer(Date.now() - 2 * MINUTE);
			const { status, env } = wt.decide(human);
			expect(status, env.summary).toBe(0);
			expect(main.logFiles()).toHaveLength(1);
			expect(existsSync(join(wt.dir, ".odin"))).toBe(false);
			const [name = ""] = main.logFiles();
			expect(main.blockOf(name).json.target).toBe(TARGET);
		},
		TEST_TIMEOUT,
	);
});

describe("odin decide: schema and help", () => {
	it(
		"12. --schema describes every envelope; --help lists decide (the smoke list: odin-decide-regen.test.mjs)",
		() => {
			const r = repo();
			r.answer(Date.now() - MINUTE);
			const schema = runOdin(["decide", "--schema"]).json();
			const envelopes = [
				r.decide(human).env,
				r.decide(lead).env,
				r.decide(argsOf({ rejected: [TOKEN] })).env,
				r.decide(argsOf({ target: "nope.md" })).env,
			];
			for (const envelope of envelopes)
				expect(validate(envelope, schema), envelope.summary).toEqual([]);
			const help = runOdin(["--help"]).json() as {
				data: { commands: { name: string }[] };
			};
			expect(help.data.commands.map((c) => c.name)).toContain("decide");
		},
		TEST_TIMEOUT,
	);
});
