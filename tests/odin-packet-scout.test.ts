// odin-packet-scout.test.ts — `odin packet --mode scout`: the problem a mechanism scout
// gets, never the chosen answer (agents/mechanism-scout.md). It carries the intent with
// its non-goals and constraints, the Test Contract's behaviour examples, the guardrails
// (standing decisions, GLOSSARY.md), the seam-fit line, the trigger, the do-not-read list
// and the base revision's seam quotes of the write-set's source files. It never carries
// Architecture, Decisions, Developer Context, TDD Evidence or what was already rejected.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { validate } from "./helpers/json-schema.ts";
import { runOdin } from "./helpers/odin.ts";
import { scaled } from "./helpers/timeout.mjs";

const TEST_TIMEOUT = scaled(60_000);
const FEATURE = ".odin/artifacts/features/alpha";
const SLICE = `${FEATURE}/slices/01-s1.md`;
const CHOSEN = "We chose a write-ahead log";

const INTENT = `---
status: ready
---

# Alpha

## Intent

Carts reject an item at capacity.

## Non-goals

- No per-user capacity.

## Constraints

- No new dependency.

### Approach

- APPROACH-MARK ${CHOSEN} behind the cart.

### Chosen mechanism

- MECHANISM-MARK ${CHOSEN}.

## Architecture

${CHOSEN} in \`src/cart.ts\`.

## Decisions

- **D1**: ${CHOSEN}.

## Already rejected

- REJECTED-MARK: a queue.

## Developer Context

- INTENT-CONTEXT-MARK ${CHOSEN}.
`;

const SLICE_TEXT = `---
status: ready
---

# Slice s1

Follows D1.

## Architecture

${CHOSEN} again.

## Decisions

- ${CHOSEN} (slice).

## Write set

- \`src/cart.ts\`
- \`src/new.ts\`

### Test Contract: s1

- **Behavior B1**: At capacity, an item is rejected.
  - Example: capacity 2, [A, B], add C -> failure; [A, B] kept.
  - Test: \`B1: rejects at capacity\` -> \`tests/cart.test.ts\`

## TDD Evidence (implement)

- TDD-MARK ${CHOSEN}

## Developer Context

- DEV-CONTEXT-MARK ${CHOSEN}.
`;

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const repo = () => {
	const dir = realPosix(mkdtempSync(join(tmpdir(), "odin-scout-")));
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
	put(
		"CLAUDE.md",
		"# Rules\n\n## Standing Decisions\n\n- **keep-small** — keep it small.\n",
	);
	put("GLOSSARY.md", "# Glossary\n\n- **cart**: the items a buyer holds.\n");
	put("src/cart.ts", "export const cap = 2;\nexport const add = () => {};\n");
	put("tests/cart.test.ts", 'it("B1: rejects at capacity", () => {});\n');
	put(`${FEATURE}/intent.md`, INTENT);
	put(SLICE, SLICE_TEXT);
	git("add", "-A");
	git("commit", "-q", "-m", "base");
	const base = git("rev-parse", "HEAD");
	put("src/cart.ts", "export const cap = 3;\n");
	return { dir, base };
};

type Env = {
	readonly data: { readonly rendered: string } & Record<string, unknown>;
	readonly diagnostics: readonly string[];
	readonly next: string;
};

describe("odin packet --mode scout", () => {
	it(
		"reads a `Paths` write-set; with no write-set heading it names those it accepts and those it saw",
		() => {
			const r = repo();
			const scout = (heading: string) => {
				writeFileSync(
					join(r.dir, ...SLICE.split("/")),
					SLICE_TEXT.replace("## Write set", `## ${heading}`),
				);
				return runOdin(
					["packet", "--mode", "scout", "--slice-file", SLICE],
					r.dir,
				).json() as unknown as Env;
			};
			expect(scout("Paths").data.seam).toEqual(["src/cart.ts", "src/new.ts"]);
			const none = scout("Touched");
			expect(none.data.seam).toEqual([]);
			expect(none.diagnostics).toContainEqual(
				expect.stringMatching(
					/^the write-set names no source file: .*accepted headings: `Write set`.*headings in the slice: .*`Touched`/,
				),
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"carries the problem and never the chosen mechanism",
		() => {
			const r = repo();
			const res = runOdin(
				[
					"packet",
					"--mode",
					"scout",
					"--slice-file",
					SLICE,
					"--base",
					r.base,
					"--trigger",
					"two reviewers split on the storage",
					"--seam-fit",
					"seam-fit: 1 area, 1 module, 1 layer",
					"--do-not-read",
					"src/draft.ts",
					"--do-not-read",
					SLICE,
				],
				r.dir,
			);
			expect(res.status).toBe(0);
			const env = res.json() as unknown as Env;
			expect(
				validate(env, runOdin(["packet", "--schema"], tmpdir()).json()),
			).toEqual([]);
			const { rendered } = env.data;
			expect(env.data).toMatchObject({ mode: "scout", slice_id: "s1" });
			expect(rendered).not.toContain(CHOSEN);
			for (const mark of [
				"APPROACH-MARK",
				"MECHANISM-MARK",
				"REJECTED-MARK",
				"INTENT-CONTEXT-MARK",
				"DEV-CONTEXT-MARK",
				"TDD-MARK",
				"Follows D1",
			])
				expect(rendered).not.toContain(mark);
			expect(rendered).not.toMatch(
				/Architecture|Decisions|Approach|Chosen mechanism/,
			);
			expect(rendered).toContain("Carts reject an item at capacity.");
			expect(rendered).toContain("No per-user capacity.");
			expect(rendered).toContain("No new dependency.");
			expect(rendered).toContain(
				"Example: capacity 2, [A, B], add C -> failure; [A, B] kept.",
			);
			expect(rendered).toContain("- **keep-small** — keep it small.");
			expect(rendered).toContain("**cart**: the items a buyer holds.");
			expect(rendered).toContain("seam-fit: 1 area, 1 module, 1 layer");
			expect(rendered).toContain("two reviewers split on the storage");
			expect(rendered).toContain(`do not read: \`src/draft.ts\`, \`${SLICE}`);
			// The seam as it is at the base revision, not on disk.
			expect(rendered).toContain("`src/cart.ts:1-2`");
			expect(rendered).toContain("export const cap = 2;");
			expect(rendered).not.toContain("export const cap = 3;");
			expect(rendered).toContain("`src/new.ts`: not at the base revision");
			expect(rendered).not.toContain("tests/cart.test.ts:");
			expect(rendered).not.toContain(r.dir);
		},
		TEST_TIMEOUT,
	);

	it.each([
		{
			name: "before the contract: the outcomes, with no diagnostic about them",
			text: SLICE_TEXT.replace(
				/### Test Contract: s1[\s\S]*?(?=## TDD)/,
				"## Outcomes\n\n- A full cart refuses one more item.\n\n### Approach\n\n- OUTCOME-MARK a lock.\n\n",
			),
			shows: "A full cart refuses one more item.",
			hides: /OUTCOME-MARK|not available: no/,
			says: [],
		},
		{
			name: "beside a contract: the outcomes, never the contract",
			text: SLICE_TEXT.replace(
				"### Test Contract",
				"## Outcomes\n\n- A full cart refuses one more item.\n\n### Test Contract",
			),
			shows: "A full cart refuses one more item.",
			hides: /capacity 2, \[A, B\]/,
			says: [/^slice s1: it has Outcomes and a Test Contract, and the scout/],
		},
		{
			name: "an empty Outcomes is said, and the contract is not shown in its place",
			text: SLICE_TEXT.replace(
				"### Test Contract",
				"## Outcomes\n\n### Test Contract",
			),
			shows: "not available: the Outcomes section is empty",
			hides: /capacity 2, \[A, B\]/,
			says: [
				/^slice s1: it has Outcomes and a Test Contract, and the scout/,
				/^slice s1: the Outcomes section is empty$/,
			],
		},
		{
			name: "two Outcomes sections are both shown, and said",
			text: SLICE_TEXT.replace(
				/### Test Contract: s1[\s\S]*?(?=## TDD)/,
				"## Outcomes:\n\n- A full cart refuses one more item.\n\n## Outcomes\n\n- Another slice's.\n\n",
			),
			shows: "A full cart refuses one more item.",
			hides: /not available: no/,
			says: [
				/^slice s1: 2 Outcomes sections, all shown; keep only this slice's$/,
			],
		},
		{
			name: "only a contract: it is shown, and said to be able to anchor",
			text: SLICE_TEXT,
			shows: "capacity 2, [A, B], add C",
			hides: /## 2\. Outcomes/,
			says: [
				/^slice s1: no Outcomes section, so the scout sees the Test Contract, which can give the mechanism away$/,
			],
		},
	])(
		"the outcomes a scout gets, $name",
		({ text, shows, hides, says }) => {
			const r = repo();
			writeFileSync(join(r.dir, ...SLICE.split("/")), text);
			const env = runOdin(
				["packet", "--mode", "scout", "--slice-file", SLICE],
				r.dir,
			).json() as unknown as Env;
			expect(env.data.rendered).toContain(shows);
			expect(env.data.rendered).not.toMatch(hides);
			const said = env.diagnostics.filter((d) => d.startsWith("slice s1:"));
			expect(said).toEqual(says.map((re) => expect.stringMatching(re)));
		},
		TEST_TIMEOUT,
	);

	it(
		"names the model the project's config gives the scout, in data and in next, never in the packet",
		() => {
			const r = repo();
			const scout = (config?: object) => {
				if (config !== undefined) {
					mkdirSync(join(r.dir, ".odin"), { recursive: true });
					writeFileSync(
						join(r.dir, ".odin", "config.json"),
						JSON.stringify({ version: 1, ...config }),
					);
				}
				const args = ["packet", "--mode", "scout", "--slice-file", SLICE];
				return runOdin([...args, "--out", "p.md"], r.dir);
			};
			const plain = scout().json() as unknown as Env;
			expect(plain.data.model).toBeNull();
			expect(plain.next).toMatch(
				/^none \(hand .*p\.md to the mechanism scout\)$/,
			);

			const named = scout({ models: { mechanism_scout: "fable" } });
			expect(named.status).toBe(0);
			const env = named.json() as unknown as Env;
			expect(env.data.model).toBe("fable");
			expect(env.next).toMatch(
				/^none \(hand .*p\.md to the mechanism scout, started with the Agent tool's model: "fable"\)$/,
			);
			expect(env.data.rendered).toBe(plain.data.rendered);
			expect(
				validate(env, runOdin(["packet", "--schema"], tmpdir()).json()),
			).toEqual([]);

			const bad = scout({ models: { mechanism_scout: "huge" } });
			expect(bad.status).toBe(2);
			expect(bad.json().summary).toContain(
				"models.mechanism_scout must be one of sonnet, opus, haiku, fable",
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"--for-cross is accepted in scout mode as a no-op: the same bytes",
		() => {
			const r = repo();
			const args = ["packet", "--mode", "scout", "--slice-file", SLICE];
			const plain = runOdin(args, r.dir).json() as unknown as Env;
			const cross = runOdin([...args, "--for-cross"], r.dir);
			expect(cross.status).toBe(0);
			const env = cross.json() as unknown as Env;
			expect(env.data.rendered).toBe(plain.data.rendered);
			expect(env.data.rendered).not.toContain(r.dir);
		},
		TEST_TIMEOUT,
	);

	it(
		"scout-only options are usage errors in another mode, and back",
		() => {
			const r = repo();
			const build = runOdin(
				["packet", "--mode", "build", "--slice-file", SLICE, "--trigger", "x"],
				r.dir,
			);
			expect(build.status).toBe(2);
			expect(build.json().summary).toBe("--trigger is for scout mode only");
			const scout = runOdin(
				["packet", "--mode", "scout", "--slice-file", SLICE, "--patch", "p"],
				r.dir,
			);
			expect(scout.status).toBe(2);
		},
		TEST_TIMEOUT,
	);

	it(
		"Q76: --graph in scout mode is a usage error, never silently ignored",
		() => {
			const r = repo();
			const scout = runOdin(
				["packet", "--mode", "scout", "--slice-file", SLICE, "--graph", "g"],
				r.dir,
			);
			expect(scout.status).toBe(2);
			expect(scout.json().summary).toBe("--graph is not for scout mode");
		},
		TEST_TIMEOUT,
	);

	it(
		"Q80: only git's 'path not in revision' is a new file; another git show failure is a broken seam line",
		() => {
			const r = repo();
			const git = (...args: string[]) =>
				execFileSync("git", args, { cwd: r.dir, encoding: "utf-8" }).trim();
			const blob = git("rev-parse", `${r.base}:src/cart.ts`);
			const objects = git("rev-parse", "--git-path", "objects");
			rmSync(join(r.dir, objects, blob.slice(0, 2), blob.slice(2)), {
				force: true,
			});
			const res = runOdin(
				["packet", "--mode", "scout", "--slice-file", SLICE, "--base", r.base],
				r.dir,
			);
			expect(res.status).toBe(0);
			const env = res.json() as unknown as Env;
			const { rendered } = env.data;
			expect(rendered).not.toContain("`src/cart.ts`: not at the base revision");
			expect(rendered).toMatch(/- `src\/cart\.ts`: broken: git show failed: /);
			expect(rendered).toContain("`src/new.ts`: not at the base revision");
			expect(
				env.diagnostics.some((d) =>
					d.startsWith("seam src/cart.ts: git show failed"),
				),
			).toBe(true);
		},
		TEST_TIMEOUT,
	);
});
