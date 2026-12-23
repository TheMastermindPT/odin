// odin-packet.test.ts — `odin packet` (docs/design/w1-cli-and-slices.md section 4): the
// one Markdown packet a slice's reviewers read. Eight sections in a fixed order with
// Developer Context last; byte-identical across runs; never deferred work, the intent's
// Developer Context or another slice; a section that cannot be built says `not
// available` with a diagnostic; candidate-mode inputs that cannot be trusted (an
// unreadable patch, a prior review as evidence, a base that is not an ancestor) are
// broken, exit 2, data null.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { contentHashOf } from "../skills/_shared/approval-match.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { gatePacket } from "../src/cross-gate.ts";
import { validate } from "./helpers/json-schema.ts";
import { runOdin } from "./helpers/odin.ts";
import { odinHere } from "./helpers/printed.ts";
import { repoCopy } from "./helpers/repo-copy.ts";
import { scaled } from "./helpers/timeout.mjs";

const TEST_TIMEOUT = scaled(120_000);
const FEATURE = ".odin/artifacts/features/alpha";
const SLICE = `${FEATURE}/slices/01-s1.md`;

const HEADINGS = [
	"## 1. Identity and bindings",
	"## 2. Slice contract",
	"## 3. Intent excerpt",
	"## 4. Guardrails",
	"## 5. Known impact",
	"## 6. Already rejected",
	"## 7. Evidence and deterministic checks",
	"## 8. Developer Context",
];

const SECRETS = [
	"SECRET-DEFERRED",
	"SECRET-INTENT-CONTEXT",
	"SECRET-OTHER-SLICE",
	"SECRET-SLICE-LIST",
	"SECRET-UNCITED-DECISION",
];

const INTENT = `---
date: d
author: a
commit: c
branch: b
repository: r
status: ready
lane: normal
lane_reasons: ["no upstream lane"]
---

# Alpha

## Intent

Carts reject an item at capacity.

## Architecture

\`src/cart.ts\` owns the capacity rule.

## Decisions

- **D1**: capacity is checked before insert.
- **D2**: Shared carts wait. SECRET-UNCITED-DECISION.

## Slices

- s2: SECRET-SLICE-LIST

## Deferred Work

- SECRET-DEFERRED

## Developer Context

- SECRET-INTENT-CONTEXT
`;

const SLICE_TEXT = `---
date: d
author: a
commit: c
branch: b
repository: r
status: ready
lane: fast
lane_reasons: ["one file"]
---

# Slice s1

Follows D1.

## Write set

- \`src/cart.ts\`

### Test Contract: s1

- **Behavior B1**: At capacity, an item is rejected.
  - Example: capacity 2, [A, B], add C -> failure; [A, B] kept.
  - Test: \`B1: rejects at capacity\` -> \`tests/cart.test.ts\`
- **TDD-exempt**: the README line - documentation only.

## TDD Evidence (implement)

- B1 red then green: TDD-RECORD-MARK

## Developer Context

- DEV-CONTEXT-MARK: the developer chose a hard limit.
`;

const OTHER_SLICE = `# Slice s2\n\n- SECRET-OTHER-SLICE\n\n### Test Contract: s2\n\n- **Behavior C1**: other.\n`;

const dirs: string[] = [];
afterEach(() => {
	vi.unstubAllEnvs();
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

type Env = Record<string, unknown> & {
	readonly data: Record<string, unknown> & {
		readonly rendered: string;
		readonly sections: Record<string, Record<string, unknown>>;
	};
	readonly diagnostics: readonly string[];
};

/** A fresh folder; with `home`, one whose path reads as a person's home folder (a
    `home` segment then a user name, built below), so the personal-path rule sees it. */
const freshDir = (home: boolean): string => {
	const top = realPosix(mkdtempSync(join(tmpdir(), "odin-packet-")));
	dirs.push(top);
	if (!home) return top;
	const dir = join(top, "fake-", "home", "someone", "repo");
	mkdirSync(dir, { recursive: true });
	return realPosix(dir);
};

/** git, file writing and commits in the repository at `dir`. */
const toolsIn = (dir: string) => {
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: dir, encoding: "utf-8" }).trim();
	const put = (rel: string, text: string) => {
		const path = join(dir, ...rel.split("/"));
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, text);
		return path;
	};
	const commit = (message: string) => {
		git("add", "-A");
		git("commit", "-q", "-m", message);
		return git("rev-parse", "HEAD");
	};
	return { git, put, commit };
};

/** The history every test starts from, made in `dir`: three rounds that change two files
    together, then a base and a candidate commit. */
const history = (dir: string, intent: string | null) => {
	const { git, put, commit } = toolsIn(dir);
	git("init", "-q", "-b", "main");
	git("config", "user.email", "p@example.invalid");
	git("config", "user.name", "p");
	git("config", "core.autocrlf", "false");
	put(
		"CLAUDE.md",
		"# Rules\n\n## Standing Decisions\n\n- **keep-small** — keep it small.\n",
	);
	put("src/CLAUDE.md", "# src rules\n");
	put(
		"package.json",
		'{ "packageManager": "pnpm@9.0.0", "scripts": { "check": "pnpm test", "test": "vitest run", "test:watch": "vitest", "prepare": "x" } }\n',
	);
	for (const round of [1, 2, 3]) {
		put("src/cart.ts", `export const v = ${round};\n`);
		put("src/price.ts", `export const p = ${round};\n`);
		commit(`round ${round}`);
	}
	put("tests/cart.test.ts", 'it("B1: rejects at capacity", () => {});\n');
	if (intent !== null) put(`${FEATURE}/intent.md`, intent);
	put(SLICE, SLICE_TEXT);
	put(`${FEATURE}/slices/02-s2.md`, OTHER_SLICE);
	const base = commit("base");
	put("src/cart.ts", "export const v = 4;\nexport const cap = 2;\n");
	put("src/stray.ts", "export const s = 1;\n");
	put(`${FEATURE}/slices/01-s1.md`, `${SLICE_TEXT}\n- appended.\n`);
	const candidate = commit("candidate");
	put("out/s1.patch", git("diff", base, candidate) || "empty\n");
	return { base, candidate };
};

const repo = (options: { intent?: string | null; home?: boolean } = {}) => {
	const dir = freshDir(options.home ?? false);
	const intent = options.intent === undefined ? INTENT : options.intent;
	const { base, candidate } = repoCopy(
		`packet history ${JSON.stringify(intent)}`,
		dir,
		(at) => history(at, intent),
	);
	const { git, put, commit } = toolsIn(dir);
	const patch = join(dir, "out", "s1.patch");
	// In this process: the tests that name `runOdin` run the real `odin packet`.
	const packet = (...args: string[]) => {
		const { text, exitCode } = odinHere(["packet", ...args], dir);
		return { status: exitCode, env: JSON.parse(text) as Env };
	};
	const candidateArgs = [
		"--mode",
		"candidate",
		"--slice-file",
		SLICE,
		"--base",
		base,
		"--candidate",
		candidate,
		"--patch",
		patch,
	];
	return { dir, base, candidate, git, put, commit, packet, candidateArgs };
};

const schemaOf = (cwd: string) =>
	JSON.parse(odinHere(["packet", "--schema"], cwd).text);

const headingsOf = (rendered: string) =>
	rendered.split("\n").filter((line) => /^## /.test(line));

describe("odin packet sections", () => {
	it.each(["build", "intent"] as const)(
		"%s mode: eight sections in order, Developer Context last, nothing deferred",
		(mode) => {
			const r = repo();
			const { status, env } = r.packet("--mode", mode, "--slice-file", SLICE);
			expect(status).toBe(0);
			expect(validate(env, schemaOf(r.dir))).toEqual([]);
			const { rendered, sections } = env.data;
			expect(
				rendered.startsWith(`# Review packet: alpha / s1 (${mode})\n`),
			).toBe(true);
			expect(headingsOf(rendered)).toEqual(HEADINGS);
			const last = rendered.slice(rendered.indexOf("## 8. Developer Context"));
			expect(last).toContain("Read last — after forming your own view");
			expect(last).toContain("DEV-CONTEXT-MARK");
			expect(rendered.indexOf("DEV-CONTEXT-MARK")).toBe(
				rendered.lastIndexOf("DEV-CONTEXT-MARK"),
			);
			for (const secret of SECRETS) expect(rendered).not.toContain(secret);
			expect(rendered).toContain("capacity is checked before insert");
			expect(rendered).not.toContain("TDD-RECORD-MARK");
			expect(rendered).toContain(
				"## 7. Evidence and deterministic checks\n\nnone (pre-build)\n",
			);
			expect(env.data).toMatchObject({
				mode,
				feature: "alpha",
				slice_id: "s1",
			});
			expect(sections.contract).toEqual({
				status: "built",
				behaviors: ["B1"],
				tdd_exempt: 1,
			});
			expect(sections.guardrails).toMatchObject({
				write_set: ["src/cart.ts", "tests/cart.test.ts"],
				out_of_scope: [],
			});
			expect(sections.evidence).toEqual({ status: "none", paths: [] });
			expect(env.diagnostics).toContain(
				"graph not provided: hub fan-in not checked",
			);
			expect(rendered).toContain("lane: fast (slice frontmatter)");
			expect(rendered).toContain(`repository_path: \`${r.dir}\``);
			// The binding names the reviewer agents read, so no prose has to add them.
			for (const name of ["workflow_path", "artifact_path"])
				expect(rendered).toMatch(new RegExp(`^- ${name}: \``, "m"));
			expect(rendered).toMatch(new RegExp(`^- mode: ${mode}$`, "m"));
			expect(rendered).toMatch(/^- slice_id: s1$/m);
			expect(rendered).not.toMatch(/^- slice: /m);
			expect(rendered).toMatch(
				/^- requirements: section 2 \(the slice contract\) of this packet; behaviors B1$/m,
			);
			expect(rendered).toMatch(
				/^- workflow_path: `[^`]*skills\/_shared\/candidate-workflow\.md`$/m,
			);
			expect(rendered).toContain("- **keep-small** — keep it small.");
			expect(rendered).toContain("`pnpm run check`: `pnpm test`");
			expect(rendered).not.toContain("test:watch");
			expect(rendered).toContain("- `src/CLAUDE.md`");
			expect(rendered).toMatch(
				/`src\/price\.ts` with `src\/cart\.ts`: support 3, confidence 75%/,
			);
			expect(rendered).toContain(
				"Companion tests (test files named after a touched source file):\n\n- `tests/cart.test.ts`",
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"candidate mode: revisions, diff stats, out-of-scope files, evidence and TDD record",
		() => {
			const r = repo();
			const evidence = r.put(
				"out/preflight.json",
				JSON.stringify({
					command: "preflight",
					status: "ok",
					verdict: "acceptable",
					summary: "preflight clean for s1",
					data: { findings: [], unchecked: [] },
				}),
			);
			const { status, env } = r.packet(
				...r.candidateArgs,
				"--evidence",
				evidence,
			);
			expect(status).toBe(0);
			expect(validate(env, schemaOf(r.dir))).toEqual([]);
			const { rendered, sections } = env.data;
			expect(headingsOf(rendered)).toEqual(HEADINGS);
			expect(rendered).toContain(`- base_commit: \`${r.base}\``);
			expect(rendered).toContain(
				`- candidate_revision: \`${r.candidate}\` (base_commit is an ancestor)`,
			);
			expect(rendered).toMatch(
				/- patch_path: `out\/s1\.patch`, \d+ bytes, sha256 `[0-9a-f]{64}`/,
			);
			expect(rendered).toMatch(/^- evidence_paths: `[^`]+`$/m);
			expect(sections.guardrails?.out_of_scope).toEqual(["src/stray.ts"]);
			expect(sections.impact?.touched).toEqual(["src/cart.ts", "src/stray.ts"]);
			expect(rendered).toContain("- `src/cart.ts` +2 -1");
			expect(rendered).toContain(
				"preflight ok, verdict acceptable: preflight clean for s1",
			);
			expect(rendered).toContain("TDD-RECORD-MARK");
			expect(sections.evidence).toEqual({
				status: "built",
				paths: ["out/preflight.json"],
			});
			for (const secret of SECRETS) expect(rendered).not.toContain(secret);
		},
		TEST_TIMEOUT,
	);

	it(
		"is byte-identical across two runs, and --out writes exactly the rendered text",
		() => {
			const r = repo();
			const first = r.packet(...r.candidateArgs).env.data;
			const out = join(r.dir, "out", "packet.md");
			const second = r.packet(...r.candidateArgs, "--out", out).env.data;
			expect(second.rendered).toBe(first.rendered);
			expect(second.packet_sha256).toBe(first.packet_sha256);
			expect(second.packet_bytes).toBe(Buffer.byteLength(first.rendered));
			expect(first).not.toHaveProperty("packet_path");
			expect(second.packet_path).toBe(realPosix(out));
			expect(readFileSync(out, "utf-8")).toBe(first.rendered);
		},
		TEST_TIMEOUT,
	);

	it(
		"a missing intent.md makes section 3 not available, with a diagnostic",
		() => {
			const r = repo({ intent: null });
			const { status, env } = r.packet(
				"--mode",
				"build",
				"--slice-file",
				SLICE,
			);
			expect(status).toBe(0);
			expect(env.data.rendered).toContain(
				"## 3. Intent excerpt\n\nnot available: no intent.md in .odin/artifacts/features/alpha/\n",
			);
			expect(env.data.sections.intent).toEqual({
				status: "not-available",
				bytes: null,
				excerpt_bytes: null,
				left_out: null,
			});
			expect(env.diagnostics).toContain(
				`intent.md not found: ${FEATURE}/intent.md`,
			);
		},
		TEST_TIMEOUT,
	);

	const ARCH_LINE = "`src/cart.ts` owns the capacity rule.";
	// 2 bytes but 1 character each, so a size taken as a string length is caught.
	const WIDE = "é".repeat(100);
	/** INTENT with WIDE and `pad` more bytes added to its Architecture section. */
	const paddedIntent = (pad: number) =>
		INTENT.replace(ARCH_LINE, `${ARCH_LINE}\n\n${WIDE}${"y".repeat(pad)}`);
	/** The excerpt section 3 of `rendered` shows, without the left-out note after it. */
	const shownExcerpt = (rendered: string) => {
		const start = rendered.indexOf("## 3. Intent excerpt\n\n") + 22;
		const end = rendered.indexOf("\n**Left out of this excerpt", start);
		return rendered.slice(start, end).replace(/\n+$/, "");
	};
	const LIMIT = 24 * 1024;
	const overNote = (excerpt: number) =>
		`intent.md excerpt is ${excerpt} bytes, over 24 KB: keep the intent and architecture sections short`;
	const buildIntent = (r: ReturnType<typeof repo>) => {
		const { env } = r.packet("--mode", "build", "--slice-file", SLICE);
		const intent = env.data.sections.intent as {
			bytes: number;
			excerpt_bytes: number;
		};
		return { env, intent };
	};

	it(
		"a Developer Context that takes intent.md over 24 KB gives no size warning: only the rendered excerpt is measured",
		() => {
			const answers = "- the developer answered a question here\n".repeat(700);
			const r = repo({ intent: `${INTENT}${answers}` });
			const { env, intent } = buildIntent(r);
			expect(intent.bytes).toBeGreaterThan(LIMIT);
			expect(intent.excerpt_bytes).toBeLessThan(1024);
			expect(env.diagnostics.join("\n")).not.toMatch(
				/intent\.md (excerpt )?is \d+ bytes/,
			);
			expect(env.data.rendered).not.toContain("Note: this intent.md excerpt");
			expect(validate(env, schemaOf(r.dir))).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it(
		"excerpt_bytes is the rendered excerpt's size and bytes the raw file's",
		() => {
			const r = repo({ intent: paddedIntent(1000) });
			const { env, intent } = buildIntent(r);
			const shown = shownExcerpt(env.data.rendered as string);
			expect(shown).toContain(WIDE);
			expect(intent.excerpt_bytes).toBe(Buffer.byteLength(shown));
			expect(intent.bytes).toBe(Buffer.byteLength(paddedIntent(1000)));
		},
		TEST_TIMEOUT,
	);

	it(
		"an excerpt of exactly 24 KB does not warn; one byte more warns with both sizes",
		() => {
			const probe = buildIntent(repo({ intent: paddedIntent(1000) })).intent;
			const pad = 1000 + LIMIT - probe.excerpt_bytes;
			const at = buildIntent(repo({ intent: paddedIntent(pad) }));
			expect(at.intent.excerpt_bytes).toBe(LIMIT);
			expect(Buffer.byteLength(shownExcerpt(at.env.data.rendered))).toBe(LIMIT);
			expect(at.env.diagnostics.join("\n")).not.toMatch(/intent\.md excerpt/);
			expect(at.env.data.rendered).not.toContain("Note: this intent.md");

			const r = repo({ intent: paddedIntent(pad + 1) });
			const over = buildIntent(r);
			const { bytes, excerpt_bytes } = over.intent;
			expect(excerpt_bytes).toBe(LIMIT + 1);
			expect(bytes).toBe(Buffer.byteLength(paddedIntent(pad + 1)));
			expect(over.env.diagnostics).toContain(overNote(excerpt_bytes));
			expect(over.env.data.rendered).toContain(
				`## 3. Intent excerpt\n\nNote: this intent.md excerpt is ${excerpt_bytes} bytes, over 24 KB (raw file: ${bytes} bytes); keep the intent and architecture sections short.\n\n`,
			);
			expect(validate(over.env, schemaOf(r.dir))).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a graph names the touched hubs",
		() => {
			const r = repo();
			const graph = r.put(
				"out/graph.json",
				JSON.stringify({
					"a.ts": ["src/cart.ts"],
					"b.ts": ["src/cart.ts"],
					"c.ts": ["src/cart.ts"],
				}),
			);
			const { env } = r.packet(
				"--mode",
				"build",
				"--slice-file",
				SLICE,
				"--graph",
				graph,
			);
			expect(env.data.rendered).toContain(
				"hubs (imported by 3+ modules, `out/graph.json`): `src/cart.ts`",
			);
			expect(env.diagnostics).not.toContain(
				"graph not provided: hub fan-in not checked",
			);
		},
		TEST_TIMEOUT,
	);
});

describe("odin packet broken calls", () => {
	const broken = (res: { status: number | null; env: Env }, why: RegExp) => {
		expect(res.status).toBe(2);
		expect(res.env).toMatchObject({ status: "broken", data: null });
		expect(res.env).not.toHaveProperty("verdict");
		expect(String(res.env.summary)).toMatch(why);
	};

	it.each([
		[
			"under .odin/artifacts/reviews/",
			".odin/artifacts/reviews/2026-01-01_x.md",
			"# notes\n",
		],
		["named review-*.md", "out/review-s1.md", "# notes\n"],
		[
			"with review frontmatter",
			"out/notes.md",
			"---\nkind: review\n---\n# notes\n",
		],
	])(
		"a prior review as evidence (%s) is broken",
		(_name, rel, text) => {
			const r = repo();
			r.put(rel, text);
			const res = r.packet(...r.candidateArgs, "--evidence", rel);
			broken(res, /is a prior review report/);
			expect(validate(res.env, schemaOf(r.dir))).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a missing patch in candidate mode is broken",
		() => {
			const r = repo();
			const args = [...r.candidateArgs];
			args[args.indexOf("--patch") + 1] = "out/absent.patch";
			broken(r.packet(...args), /--patch is not a readable file/);
		},
		TEST_TIMEOUT,
	);

	it(
		"a base that is not an ancestor of the candidate is broken",
		() => {
			const r = repo();
			const args = [...r.candidateArgs];
			args[args.indexOf("--base") + 1] = r.candidate;
			args[args.indexOf("--candidate") + 1] = r.base;
			broken(r.packet(...args), /is not an ancestor of --candidate/);
		},
		TEST_TIMEOUT,
	);

	it(
		"a missing evidence file is broken",
		() => {
			const r = repo();
			broken(
				r.packet(...r.candidateArgs, "--evidence", "out/none.log"),
				/evidence is not a readable file: out\/none\.log/,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"a slice file outside the feature layout is broken",
		() => {
			const r = repo();
			const flat = r.put(".odin/artifacts/designs/brief.md", SLICE_TEXT);
			broken(
				r.packet("--mode", "build", "--slice-file", flat),
				/not in the feature layout/,
			);
		},
		TEST_TIMEOUT,
	);

	it.each([
		[["--slice-file", SLICE], /--mode is required/],
		[
			["--mode", "build", "--slice-file", SLICE, "--candidate", "HEAD"],
			/--candidate is for candidate mode only/,
		],
		[
			[
				"--mode",
				"candidate",
				"--slice-file",
				SLICE,
				"--base",
				"HEAD",
				"--candidate",
				"HEAD",
			],
			/^cannot write the patch: base HEAD and candidate HEAD are one commit; pass --patch <path>$/,
		],
		[["--mode", "review", "--slice-file", SLICE], /unknown mode: review/],
	])(
		"odin packet %j is broken with the usage",
		(args, why) => {
			const r = repo();
			const res = r.packet(...args);
			broken(res, why);
			expect(res.env.diagnostics).toContainEqual(
				expect.stringMatching(/^usage: odin packet /),
			);
		},
		TEST_TIMEOUT,
	);
});

/** Section `n` of a rendered packet, up to the next `## ` section. */
const sectionText = (rendered: string, n: number) => {
	const start = rendered.indexOf(`## ${n}. `);
	const end = rendered.indexOf("\n## ", start + 1);
	return rendered.slice(start, end === -1 ? undefined : end);
};

const lf = (text: string) => text.replace(/\r\n/g, "\n");
const sha256 = (text: string) =>
	createHash("sha256").update(lf(text)).digest("hex");

describe("odin packet in a linked worktree", () => {
	it(
		"reviews the worktree while the slice file stays in the main checkout",
		() => {
			const r = repo();
			r.put(".gitignore", ".odin/\n");
			r.git("rm", "-r", "-q", "--cached", ".odin");
			r.commit("ignore .odin");
			const wt = `${r.dir}-wt`;
			dirs.push(wt);
			r.git("worktree", "add", "-q", "-b", "feat", wt);
			const wtGit = (...args: string[]) =>
				execFileSync("git", args, { cwd: wt, encoding: "utf-8" }).trim();
			writeFileSync(
				join(wt, "CLAUDE.md"),
				"# Rules\n\n## Standing Decisions\n\n- **wt-rule** — the worktree's rule.\n",
			);
			writeFileSync(
				join(wt, ".odin-lanes.json"),
				'{ "fast": { "maxFiles": 0 } }\n',
			);
			wtGit("add", "-A");
			wtGit("commit", "-q", "-m", "worktree rules");
			const slice = join(r.dir, ...SLICE.split("/"));
			const res = runOdin(
				["packet", "--mode", "build", "--slice-file", slice],
				wt,
			);
			expect(res.status).toBe(0);
			const { rendered } = (res.json() as Env).data;
			const wtReal = realPosix(wt);
			expect(rendered).toContain(`repository_path: \`${wtReal}\``);
			expect(rendered).toContain("- **wt-rule** — the worktree's rule.");
			expect(rendered).not.toContain("keep-small");
			expect(rendered).toMatch(
				/lane\.mjs: normal; reasons: files: \d+ changed outside tests and fixtures > 0/,
			);
			const artifact = /^- artifact_path: `([^`]+)`/m.exec(rendered)?.[1];
			expect(artifact).toBe(realPosix(slice));
			// Absolute, so a reviewer in the worktree can open it.
			expect(existsSync(artifact ?? "missing")).toBe(true);
			expect(rendered).toContain(
				`intent: \`${realPosix(r.dir)}/${FEATURE}/intent.md\``,
			);
		},
		TEST_TIMEOUT,
	);
});

describe("odin packet rule-file staleness", () => {
	it(
		"a rule file says (uncommitted) or (stale: N commits) beside it; a fresh one says nothing",
		() => {
			const r = repo();
			r.put("AGENTS.md", "# agents\n");
			const rulesOf = () => {
				const { status, env } = r.packet(
					"--mode",
					"build",
					"--slice-file",
					SLICE,
				);
				expect(status).toBe(0);
				const { rendered } = env.data;
				const start = rendered.indexOf("Rules that apply to the touched paths");
				return rendered.slice(
					start,
					rendered.indexOf("Standing decisions:", start),
				);
			};
			expect(rulesOf()).toContain(
				"- `AGENTS.md` (uncommitted)\n- `CLAUDE.md`\n- `src/CLAUDE.md`\n",
			);
			r.commit("agents");
			for (let i = 0; i < 21; i++) {
				r.put("src/cart.ts", `export const v = ${10 + i};\n`);
				r.commit(`cart ${i}`);
			}
			expect(rulesOf()).toContain(
				"- `AGENTS.md`\n- `CLAUDE.md`\n- `src/CLAUDE.md` (stale: 24 commits)\n",
			);
		},
		TEST_TIMEOUT,
	);
});

describe("odin packet review fixes", () => {
	it(
		"a stored `## Plan Review` table is a prior review; one inside a code fence is not",
		() => {
			const r = repo();
			const table =
				"# Triage\n\n## Plan Review (candidate)\n\n| source | finding |\n| --- | --- |\n";
			r.put(".odin/evidence/features/alpha/s1-triage.md", table);
			const broken = r.packet(
				...r.candidateArgs,
				"--evidence",
				".odin/evidence/features/alpha/s1-triage.md",
			);
			expect(broken.status).toBe(2);
			expect(String(broken.env.summary)).toMatch(
				/is a prior review report \(it holds a `## Plan Review \(candidate\)` review table\)/,
			);
			r.put(
				".odin/evidence/features/alpha/notes.md",
				"# Notes\n\n```markdown\n## Plan Review (x)\n```\n",
			);
			const ok = r.packet(
				...r.candidateArgs,
				"--evidence",
				".odin/evidence/features/alpha/notes.md",
			);
			expect(ok.status).toBe(0);
		},
		TEST_TIMEOUT,
	);

	it(
		"lane signals leave out a changed media file, as lane.mjs does",
		() => {
			const r = repo();
			r.put("assets/logo.png", "\u0000PNG\u0000binary\u0000");
			const candidate = r.commit("logo");
			const patch = r.put(
				"out/logo.patch",
				r.git("diff", "--binary", r.base, candidate),
			);
			const { status, env } = r.packet(
				"--mode",
				"candidate",
				"--slice-file",
				SLICE,
				"--base",
				r.base,
				"--candidate",
				candidate,
				"--patch",
				patch,
			);
			expect(status).toBe(0);
			const impact = sectionText(env.data.rendered, 5);
			expect(impact).toContain("`assets/logo.png` (binary)");
			expect(impact).toContain(
				"- signal note: excluded generated/media files: 1",
			);
			expect(impact).not.toContain("lines unknown");
		},
		TEST_TIMEOUT,
	);

	it(
		"a decision range in the slice cites every decision between its ends",
		() => {
			const intent = INTENT.replace(
				"- **D2**: Shared carts wait. SECRET-UNCITED-DECISION.",
				"- **D2**: the MIDDLE-MARK.\n- **D3**: the END-MARK.\n- **D4**: Later. The PAST-MARK.",
			);
			const r = repo({ intent });
			const read = (cite: string) => {
				r.put(SLICE, SLICE_TEXT.replace("Follows D1.", `Follows ${cite}.`));
				return r.packet("--mode", "intent", "--slice-file", SLICE).env;
			};
			const excerpt = sectionText(read("D1 to D3").data.rendered, 3);
			expect(excerpt).toContain("MIDDLE-MARK");
			expect(excerpt).toContain("END-MARK");
			expect(excerpt).not.toContain("PAST-MARK");
			expect(read("D1 to D900").diagnostics).toContain(
				"decision range not expanded (descending or over 100 ids): D1 to D900",
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"keeps ID-less decisions and a `Cross-slice` section; drops uncited IDs and the slice list",
		() => {
			const intent = INTENT.replace(
				"- **D2**: Shared carts wait. SECRET-UNCITED-DECISION.",
				"- **D2**: Shared carts wait. SECRET-UNCITED-DECISION.\n- Every cart keeps HTTP2-IDLESS-MARK.",
			).replace(
				"## Slices",
				"## Cross-slice invariants\n\n- CROSS-SLICE-MARK\n\n## Slices",
			);
			const r = repo({ intent });
			const { env } = r.packet("--mode", "build", "--slice-file", SLICE);
			const excerpt = sectionText(env.data.rendered, 3);
			expect(excerpt).toContain("HTTP2-IDLESS-MARK");
			expect(excerpt).toContain("CROSS-SLICE-MARK");
			expect(excerpt).toContain("capacity is checked before insert");
			expect(excerpt).not.toContain("SECRET-UNCITED-DECISION");
			expect(excerpt).not.toContain("SECRET-SLICE-LIST");
		},
		TEST_TIMEOUT,
	);

	it(
		"reads the write-set from `Changes Required` and `Affected source/test paths`, `\\` read as `/`",
		() => {
			const r = repo();
			r.put(
				SLICE,
				SLICE_TEXT.replace(
					"## Write set\n\n- `src/cart.ts`\n",
					"### Changes Required:\n\n- `src/cart.ts`: the capacity check.\n\n- **Affected source/test paths**: `src\\win\\path.ts`, `tests/extra.test.ts`\n",
				),
			);
			const { env } = r.packet("--mode", "build", "--slice-file", SLICE);
			expect(env.data.sections.guardrails?.write_set).toEqual([
				"src/cart.ts",
				"src/win/path.ts",
				"tests/cart.test.ts",
				"tests/extra.test.ts",
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"says when the slice has no write-set section, and which prose tokens it left out",
		() => {
			const r = repo();
			const read = (text: string) => {
				r.put(SLICE, SLICE_TEXT.replace("## Write set", text));
				return r.packet("--mode", "build", "--slice-file", SLICE).env;
			};
			expect(read("## Touched").diagnostics).toContainEqual(
				expect.stringMatching(
					/^the slice lists no file under a write-set heading: only its Test Contract paths count; accepted headings: .*headings in the slice: .*`Touched`/,
				),
			);
			const prose = read("## Write set\n\nIt calls `config.load`.");
			expect(prose.data.sections.guardrails?.write_set).toEqual([
				"src/cart.ts",
				"tests/cart.test.ts",
			]);
			const left =
				"not read as a file: `config.load` (put each file on its own list item)";
			expect(prose.diagnostics).toContain(`write-set: ${left}`);
			expect(sectionText(prose.data.rendered, 4)).toContain(
				`\n\nIn the write-set, ${left}\n`,
			);
			r.put("tools/config.load", "x\n");
			r.commit("a tracked file with a code-like name");
			const tracked = read("## Write set\n\nIt changes `config.load`.");
			expect(tracked.data.sections.guardrails?.write_set).toContain(
				"config.load",
			);
			expect(tracked.data.rendered).not.toContain("In the write-set, not read");
		},
		TEST_TIMEOUT,
	);

	it(
		"shows a fix round's Test Contract from Developer Context in section 2",
		() => {
			const r = repo();
			r.put(
				SLICE,
				`${SLICE_TEXT}\n- 2026-11-25: fix round fix1 agreed.\n\n#### Test Contract: fix1\n\n- **Behavior F1**: rejects a negative capacity FIX-MARK.\n  - Test: \`F1: rejects a negative capacity\` -> \`tests/cart.test.ts\`\n`,
			);
			const { status, env } = r.packet(
				"--mode",
				"build",
				"--slice-file",
				SLICE,
				"--slice",
				"fix1",
			);
			expect(status).toBe(0);
			const contract = sectionText(env.data.rendered, 2);
			expect(contract).toContain(
				"**Test Contract fix1, from the slice's `## Developer Context`:**",
			);
			expect(contract).toContain("FIX-MARK");
			expect(env.data.sections.contract?.behaviors).toEqual(["F1"]);
			expect(sectionText(env.data.rendered, 8)).toContain("FIX-MARK");
			// The slice's own id: its contract is already in the normative body.
			const own = r.packet("--mode", "build", "--slice-file", SLICE).env;
			expect(sectionText(own.data.rendered, 2)).not.toContain("FIX-MARK");
		},
		TEST_TIMEOUT,
	);

	it(
		"referenced contracts skip fenced lines, URLs, absolute and `..` paths, and folders",
		() => {
			const r = repo();
			mkdirSync(join(r.dir, "docs", "dir.md"), { recursive: true });
			r.put("docs/real.md", "# Real\n");
			r.put(
				SLICE,
				SLICE_TEXT.replace(
					"Follows D1.",
					"Follows D1 and `docs/real.md`, not `https://example.invalid/a/b.md`, `/etc/x/y.md`, `../out/z.md` or `docs/dir.md`.\n\n```text\n`docs/fenced/c.md`\n```",
				),
			);
			const { status, env } = r.packet(
				"--mode",
				"build",
				"--slice-file",
				SLICE,
			);
			expect(status).toBe(0);
			const refs = env.data.rendered.slice(
				env.data.rendered.indexOf("Referenced contracts:"),
				env.data.rendered.indexOf("## 2. "),
			);
			expect(refs).toMatch(/- `docs\/real\.md`: content_hash `[0-9a-f]{64}`/);
			for (const skipped of ["example.invalid", "/etc/", "../out", "fenced"])
				expect(refs).not.toContain(skipped);
			expect(refs).toContain("- `docs/dir.md`: not available: file not found");
		},
		TEST_TIMEOUT,
	);
});

describe("odin packet: what the intent excerpt leaves out", () => {
	const NOTE =
		/\n\n\*\*Left out of this excerpt\*\* \(read it in `\.odin\/artifacts\/features\/alpha\/intent\.md`, under the heading named\):\n\n- 1 decision\(s\) this slice does not cite, under Decisions: D2 Shared carts wait\n- 4 section\(s\): ## Slices; ## Deferred Work; ## Developer Context \(only after your own view\); ### Test Contract: s2$/;
	const CONTRACT = "### Test Contract: s2\n\n- SECRET-OTHER-SLICE\n\n";

	it.each(["build", "intent", "candidate"] as const)(
		"%s mode: uncited decisions and dropped headings are named after the excerpt, not their text",
		(mode) => {
			const intent = INTENT.replace("## Slices", `${CONTRACT}## Slices`);
			const r = repo({ intent });
			const plain = ["--mode", mode, "--slice-file", SLICE];
			const args = mode === "candidate" ? r.candidateArgs : plain;
			const { env } = r.packet(...args);
			expect(validate(env, schemaOf(r.dir))).toEqual([]);
			const { rendered, packet_bytes, packet_sha256 } = env.data;
			expect(sectionText(rendered, 3).trimEnd()).toMatch(NOTE);
			for (const secret of SECRETS) expect(rendered).not.toContain(secret);
			expect(packet_bytes).toBe(Buffer.byteLength(rendered));
			expect(packet_sha256).toBe(sha256(rendered));
		},
		TEST_TIMEOUT,
	);
});

describe("odin packet approval lines", () => {
	/** Writes an approved copy of the slice holding `text`, recorded at `at`. */
	const approve = (
		r: ReturnType<typeof repo>,
		text: string,
		at: string,
		fileSha = sha256(text),
	) => {
		const name = `approved-${contentHashOf(lf(text))}`;
		const dir = ".odin/evidence/features/alpha/slices/01-s1";
		r.put(`${dir}/${name}.md`, text);
		r.put(
			`${dir}/${name}.json`,
			JSON.stringify({
				content_hash: contentHashOf(lf(text)),
				file_sha256: fileSha,
				recorded_at: at,
			}),
		);
		return `${dir}/${name}.md`;
	};
	const sliceApproval = (r: ReturnType<typeof repo>) => {
		const { env } = r.packet("--mode", "build", "--slice-file", SLICE);
		const line = /^- slice approval: (.*)$/m.exec(env.data.rendered)?.[1];
		return { line: line ?? "", diagnostics: env.diagnostics };
	};
	const APPENDED = `${SLICE_TEXT}\n- appended.\n`;

	it(
		"names the newest approved copy: matches, append-only keep, reopened",
		() => {
			const r = repo();
			r.put(SLICE, SLICE_TEXT);
			const copy = approve(r, SLICE_TEXT, "2026-11-01T00:00:00.000Z");
			expect(sliceApproval(r).line).toBe(
				`newest approved copy \`${copy}\` matches this file`,
			);
			r.put(SLICE, APPENDED);
			expect(sliceApproval(r).line).toBe(
				`newest approved copy \`${copy}\`; only append-only additions since (\`odin approve check\` keeps it)`,
			);
			r.put(SLICE, SLICE_TEXT.replace("is rejected", "is dropped"));
			const reopened = sliceApproval(r);
			expect(reopened.line).toMatch(
				/; changes beyond the append-only rule since \(approval reopened: \d+ change\(s\), run `odin approve check`\)$/,
			);
			expect(reopened.diagnostics).toContainEqual(
				expect.stringMatching(/changes beyond the append-only rule since/),
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"a file reverted to a superseded copy reopens the approval",
		() => {
			const r = repo();
			approve(r, SLICE_TEXT, "2026-11-01T00:00:00.000Z");
			approve(r, APPENDED, "2026-11-02T00:00:00.000Z");
			r.put(SLICE, SLICE_TEXT);
			expect(sliceApproval(r).line).toMatch(/approval reopened/);
		},
		TEST_TIMEOUT,
	);

	it(
		"a tampered approved copy is broken, with a diagnostic",
		() => {
			const r = repo();
			r.put(SLICE, SLICE_TEXT);
			approve(r, SLICE_TEXT, "2026-11-01T00:00:00.000Z", "0".repeat(64));
			const seen = sliceApproval(r);
			expect(seen.line).toMatch(
				/^broken: approved copy changed after it was recorded/,
			);
			expect(seen.diagnostics).toContainEqual(
				expect.stringMatching(/approval broken: approved copy changed/),
			);
		},
		TEST_TIMEOUT,
	);
});

describe("odin packet broken candidate inputs", () => {
	it(
		"an empty --patch while base..candidate changes files is broken",
		() => {
			const r = repo();
			const args = [...r.candidateArgs];
			args[args.indexOf("--patch") + 1] = r.put("out/empty.patch", "");
			const res = r.packet(...args);
			expect(res.status).toBe(2);
			expect(String(res.env.summary)).toMatch(
				/--patch out\/empty\.patch is empty, but base\.\.candidate changes 3 file\(s\)/,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"a candidate equal to its base is broken",
		() => {
			const r = repo();
			const args = [...r.candidateArgs];
			args[args.indexOf("--base") + 1] = r.candidate;
			const res = r.packet(...args);
			expect(res.status).toBe(2);
			expect(String(res.env.summary)).toMatch(/--candidate equals --base/);
		},
		TEST_TIMEOUT,
	);
});

describe("odin packet --for-cross", () => {
	// An absolute path: a drive, or a `/` that starts a path after a space, quote or `(`.
	const ABSOLUTE = /(?:^|[\s`'"(])(?:[A-Za-z]:[\\/]|\/[\w.~-])/m;

	it.each(["build", "intent", "candidate"] as const)(
		"%s: only repository-relative paths, so the pre-send gate passes; without the flag it blocks",
		(mode) => {
			vi.stubEnv("ODIN_PRIVATE_TERMS", "");
			const r = repo({ home: true });
			const outside = dirname(r.dir);
			const evidence = join(outside, "run-notes.txt");
			writeFileSync(evidence, "B1 green\n");
			const args: string[] =
				mode === "candidate"
					? [...r.candidateArgs, "--evidence", evidence]
					: ["--mode", mode, "--slice-file", SLICE];
			if (mode === "candidate") {
				const at = args.indexOf("--patch") + 1;
				const patch = join(outside, "s1.patch");
				writeFileSync(patch, readFileSync(String(args[at])));
				args[at] = patch;
			}
			const cross = r.packet(...args, "--for-cross");
			expect(cross.status).toBe(0);
			expect(validate(cross.env, schemaOf(r.dir))).toEqual([]);
			const { rendered } = cross.env.data;
			expect(rendered).toMatch(/^- repository_path: `\.`$/m);
			expect(rendered).not.toContain(r.dir);
			expect(rendered).not.toContain(outside);
			expect(rendered).not.toMatch(ABSOLUTE);
			if (mode === "candidate") {
				expect(rendered).toContain("patch_path: `s1.patch`");
				expect(rendered).toContain("evidence_paths: `run-notes.txt`");
			}
			expect(gatePacket("packet.md", rendered)).toEqual([]);
			const plain = r.packet(...args);
			expect(plain.status).toBe(0);
			const hits = gatePacket("packet.md", plain.env.data.rendered);
			expect(hits.map((h) => h.rule_id)).toContain("personal-path");
		},
		TEST_TIMEOUT,
	);

	// Seeds for the pre-send gate, built from parts so this file holds none of them.
	const TERM = ["zorb", "lax"].join("");
	const SEEDS = {
		"aws-access-key-id": ["AKIA", "ABCDEFGHIJKLMNOP"].join(""),
		"personal-path": `\`${["", "home", "someone", "notes.md"].join("/")}\``,
		"private-term": `${TERM}corp`,
	} as const;
	const MODES_ARGS = {
		build: ["--mode", "build", "--slice-file", SLICE],
		intent: ["--mode", "intent", "--slice-file", SLICE],
		scout: ["--mode", "scout", "--slice-file", SLICE],
	} as const;
	const CASES = (["build", "intent", "candidate", "scout"] as const).flatMap(
		(mode) =>
			(Object.keys(SEEDS) as (keyof typeof SEEDS)[]).map(
				(rule) => [mode, rule] as const,
			),
	);

	it.each(CASES)(
		"%s with a seeded %s: --for-cross is broken, names {file, line, rule_id} only, prints and writes no packet (W3 F1 CR5)",
		(mode, rule) => {
			const seed = SEEDS[rule];
			const intent = INTENT.replace(
				"Carts reject an item at capacity.",
				`Carts reject an item at capacity. See ${seed}.`,
			);
			const r = repo({ intent });
			const terms = join(dirname(r.dir), "terms.txt");
			writeFileSync(terms, `${TERM}\n`);
			vi.stubEnv("ODIN_PRIVATE_TERMS", terms);
			const args =
				mode === "candidate" ? [...r.candidateArgs] : [...MODES_ARGS[mode]];
			const plain = r.packet(...args);
			expect(plain.status).toBe(0);
			expect(plain.env.data.rendered).toContain(seed);
			const res = runOdin(
				["packet", ...args, "--for-cross", "--out", "out/cross.md"],
				r.dir,
			);
			expect(res.status).toBe(2);
			const env = res.json() as Env;
			expect(env).toMatchObject({ status: "broken", data: null });
			expect(env.diagnostics).toContainEqual(
				expect.stringMatching(
					new RegExp(
						`^gate: \\{"file":"out/cross\\.md","line":\\d+,"rule_id":"${rule}"\\}$`,
					),
				),
			);
			expect(res.stdout).not.toContain(seed.replaceAll("`", ""));
			expect(res.stdout.toLowerCase()).not.toContain(TERM);
			expect(existsSync(join(r.dir, "out", "cross.md"))).toBe(false);
		},
		TEST_TIMEOUT,
	);

	it(
		"a repository-relative --patch keeps its repository path",
		() => {
			const r = repo();
			const args = [...r.candidateArgs];
			args[args.indexOf("--patch") + 1] = "out/s1.patch";
			const cross = r.packet(...args, "--for-cross");
			expect(cross.status).toBe(0);
			expect(cross.env.data.rendered).toContain("patch_path: `out/s1.patch`");
		},
		TEST_TIMEOUT,
	);
});

describe("odin packet --schema and --help", () => {
	it("--schema needs no repository, and --help lists packet", () => {
		const schemaRun = runOdin(["packet", "--schema"], tmpdir());
		expect(schemaRun.status).toBe(0);
		expect(schemaRun.json()).toMatchObject({
			title: "odin packet envelope (contract 1)",
		});
		const help = runOdin(["--help"], tmpdir()).json() as {
			data: { commands: { name: string }[] };
		};
		expect(help.data.commands.map((c) => c.name)).toContain("packet");
	});

	it("--schema gives sections.intent raw bytes and excerpt_bytes, each an integer or null", () => {
		const schema = runOdin(["packet", "--schema"], tmpdir()).json();
		// The ok envelope's data is the first branch of each oneOf.
		const path = ["oneOf", 0, "properties", "data", "oneOf", 0];
		const intentPath = [
			...path,
			"properties",
			"sections",
			"properties",
			"intent",
		];
		const intent = intentPath.reduce<unknown>(
			(node, key) =>
				(node as Record<string | number, unknown> | undefined)?.[key],
			schema,
		);
		const integerOrNull = { oneOf: [{ type: "integer" }, { type: "null" }] };
		expect(intent).toMatchObject({
			properties: { bytes: integerOrNull, excerpt_bytes: integerOrNull },
			required: expect.arrayContaining(["status", "bytes", "excerpt_bytes"]),
		});
	});
});
