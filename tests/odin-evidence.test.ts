// odin-evidence.test.ts — `odin evidence` (W3b Slice 4): the Evidence Card of a PR's
// range `mergeBase..head`, its gates, danger and blast radius, `--out`, and the optional
// `--post` upsert (the danger's public-surface door is in evidence-surface-door.test.ts).
// Seams: bin/odin spawned in fixture repositories with an environment built from
// scratch (tests/helpers/evidence.ts), and a fake `gh` that records its calls.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	CONTRACT,
	callEvidence,
	cleanupEvidenceFixtures,
	evidenceRepo,
	ghWorld,
	HOOK_TEST,
	SLICE_FILE,
} from "./helpers/evidence.ts";
import { runOdin } from "./helpers/odin.ts";
import { shortAliasOf } from "./helpers/short-alias.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TEST_TIMEOUT = scaled(120_000);

afterEach(cleanupEvidenceFixtures);

type Gates = readonly { name: string; state: string; label: string }[];

const gate = (gates: Gates, name: string) =>
	gates.find((g) => g.name === name)?.label;

/** A feature branch with one matched slice (`feat: hook (s1)`) on top of main. */
const sliceRepo = () => {
	const r = evidenceRepo();
	const c1 = r.commit("feat: hook (s1)\n\nRed: seen\n", {
		[SLICE_FILE]: CONTRACT,
		"tests/hook.test.mjs": HOOK_TEST,
	});
	return { ...r, c1 };
};

const evidence = (
	cwd: string,
	args: readonly string[],
	world = ghWorld(),
	extra: NodeJS.ProcessEnv = {},
) => callEvidence(args, cwd, world.env(extra));

const okCard = (res: ReturnType<typeof callEvidence>) => {
	expect(res.env.status, res.env.summary).toBe("ok");
	const data = res.env.data;
	if (data === null) throw new Error("ok envelope without data");
	return data;
};

describe("odin evidence: gates and card", () => {
	it(
		"pin 1: a local run without --reprove leaves reprove-red not run, counted on the first line",
		() => {
			const r = sliceRepo();
			const res = evidence(r.dir, ["--base", "main", "--head", "HEAD"]);
			expect(res.status).toBe(0);
			const { card, markdown } = okCard(res);
			expect(gate(card.gates, "preflight")).toBe("passed");
			expect(gate(card.gates, "reprove-red")).toBe(
				"not run (pass --reprove, or see CI)",
			);
			expect(gate(card.gates, "checks")).toBe("not run (CI)");
			expect(card.line).toBe(
				"⚠️ 3 gates passed · 3 not run · two-way door · 1 file in 1 area",
			);
			expect(res.env.verdict).toBe("uncertain");
			expect(markdown.split("\n")[0]).toBe(card.line);
			expect(card.slices).toEqual([
				expect.objectContaining({
					file: SLICE_FILE,
					id: "s1",
					base: r.base,
					candidate: r.c1,
					preflight: "passed",
				}),
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"pin 2: a review store at an older head is stale; one at head passes",
		() => {
			const r = evidenceRepo();
			const first = r.commit("feat: one\n");
			r.commit("feat: two\n");
			const head = r.git("rev-parse", "HEAD");
			const store = (commit: string) =>
				r.put(
					".odin/artifacts/reviews/r.json",
					JSON.stringify({
						schema: 1,
						target: "x",
						review: { branch: "feat/x", commit },
						findings: [{ kind: "dr", lens: "Q", status: "accepted" }],
					}),
				);
			store(first);
			const stale = okCard(
				evidence(r.dir, ["--base", "main", "--head", "HEAD"]),
			);
			expect(gate(stale.card.gates, "reviews")).toBe(
				`stale (${first.slice(0, 12)})`,
			);
			store(head);
			const current = okCard(
				evidence(r.dir, ["--base", "main", "--head", "HEAD"]),
			);
			expect(gate(current.card.gates, "reviews")).toBe("passed");
			expect(current.markdown).toContain("1 store(s), deep-review:Q 1");
		},
		TEST_TIMEOUT,
	);

	it(
		"pin 3: a migration is a one-way door that lists the path",
		() => {
			const r = evidenceRepo();
			r.commit("feat: schema\n", {
				"db/migrations/001_init.sql": "create table t (id int);\n",
			});
			const { card, markdown } = okCard(
				evidence(r.dir, ["--base", "main", "--head", "HEAD"]),
			);
			expect(card.danger).toEqual({
				door: "one-way",
				paths: [{ path: "db/migrations/001_init.sql", kinds: ["migration"] }],
			});
			expect(card.line).toContain("· one-way door ·");
			expect(markdown).toContain("  - `db/migrations/001_init.sql`: migration");
		},
		TEST_TIMEOUT,
	);

	it(
		"W4g B: a configured ratchet is a gate: passed at its baseline, failed above it",
		() => {
			const r = evidenceRepo();
			r.commit("feat: one\n");
			const none = okCard(
				evidence(r.dir, ["--base", "main", "--head", "HEAD"], ghWorld()),
			);
			expect(gate(none.card.gates, "ratchets")).toBeUndefined();
			r.commit("feat: ratchet\n", {
				".odin/config.json": JSON.stringify({
					version: 1,
					ratchets: [{ id: "todo", pattern: "TODO", paths: ["src/**"] }],
				}),
				".odin/ratchets.json": '{"todo":1}\n',
				"src/a.ts": "// TODO\n",
			});
			const held = okCard(
				evidence(r.dir, ["--base", "main", "--head", "HEAD"]),
			);
			expect(gate(held.card.gates, "ratchets")).toBe("passed");
			r.commit("feat: more\n", { "src/b.ts": "// TODO\n" });
			const rose = okCard(
				evidence(r.dir, ["--base", "main", "--head", "HEAD"]),
			);
			expect(gate(rose.card.gates, "ratchets")).toBe("failed (todo 1 -> 2)");
			expect(rose.card.verdict).toBe("changes-required");
		},
		TEST_TIMEOUT,
	);

	it(
		"W4h C: an added migration is a gate: failed in production without the marker, and a range lowering maturity cannot pass it",
		() => {
			const r = evidenceRepo();
			r.git("switch", "-q", "main");
			r.commit("chore: production\n", {
				".odin/config.json": '{"version":1,"maturity":"production"}',
			});
			r.git("switch", "-q", "feat/x");
			r.git("merge", "-q", "--ff-only", "main");
			r.commit("feat: one\n");
			const none = okCard(
				evidence(r.dir, ["--base", "main", "--head", "HEAD"], ghWorld()),
			);
			expect(gate(none.card.gates, "migrations")).toBeUndefined();
			r.commit("feat: drop\n", {
				"db/migrations/0002_drop.sql": "DROP TABLE t;\n",
				"db/migrations/0002_drop.down.sql": "CREATE TABLE t (x int);\n",
			});
			const failed = okCard(
				evidence(r.dir, ["--base", "main", "--head", "HEAD"]),
			);
			expect(gate(failed.card.gates, "migrations")).toBe(
				"failed (1 destructive without a contract step)",
			);
			expect(failed.card.verdict).toBe("changes-required");
			r.commit("chore: standard\n", {
				".odin/config.json": '{"version":1,"maturity":"standard"}',
			});
			const lowered = okCard(
				evidence(r.dir, ["--base", "main", "--head", "HEAD"]),
			);
			expect(gate(lowered.card.gates, "migrations")).toBe(
				"failed (1 destructive without a contract step)",
			);
			expect(gate(lowered.card.gates, "policy")).toBe(
				"uncertain (maturity lowered in this range: production -> standard)",
			);
			expect(gate(failed.card.gates, "policy")).toBeUndefined();
			expect(lowered.card.verdict).toBe("changes-required");
		},
		TEST_TIMEOUT,
	);

	it(
		"pin 4: an open disputed cross-verify fails the reviews gate: ❌",
		() => {
			const r = evidenceRepo();
			const head = r.commit("feat: cart\n", {
				"src/cart.ts": "export const cap = 2;\n",
			});
			const arch = (finding: Record<string, unknown>) => {
				r.put(
					".odin/artifacts/architecture-reviews/ar.md",
					`---\ncommit: ${head}\nbranch: feat/x\n---\n\n# AR\n`,
				);
				r.put(
					".odin/artifacts/architecture-reviews/ar.json",
					JSON.stringify({
						schema: 1,
						target: "src",
						findings: [
							{
								kind: "ar",
								crossVerify: "disputed",
								crossVerifyNote: "n",
								...finding,
							},
						],
					}),
				);
			};
			arch({ status: "open" });
			const res = evidence(r.dir, [
				"--base",
				"main",
				"--head",
				"HEAD",
				"--checks-passed=true",
			]);
			const { card } = okCard(res);
			expect(gate(card.gates, "reviews")).toBe(
				"failed (1 open disputed cross-verify)",
			);
			expect(res.env.verdict).toBe("changes-required");
			expect(card.line.startsWith("❌ ")).toBe(true);
			expect(res.status).toBe(0);

			arch({ status: "accepted", statusNote: "kept: the human ruled" });
			const triaged = okCard(
				evidence(r.dir, ["--base", "main", "--head", "HEAD"]),
			);
			expect(gate(triaged.card.gates, "reviews")).toBe("passed");
		},
		TEST_TIMEOUT,
	);

	it(
		"pin 7: a broken slice preflight breaks that gate, and the card still renders",
		() => {
			const r = evidenceRepo();
			r.commit("feat: empty (s1)\n", {
				[SLICE_FILE]: "### Test Contract: s1\n\nnothing yet\n",
			});
			const res = evidence(r.dir, ["--base", "main", "--head", "HEAD"]);
			const { card, markdown } = okCard(res);
			expect(gate(card.gates, "preflight")).toMatch(
				/^broken \(.*no Behavior entries/,
			);
			expect(res.env.verdict).toBe("changes-required");
			expect(markdown).toContain("| preflight | broken (");
		},
		TEST_TIMEOUT,
	);

	it(
		"pin 9: a flat brief with no feature slices leaves preflight and reprove-red not run",
		() => {
			const r = evidenceRepo();
			r.commit("docs: brief\n", {
				".odin/artifacts/designs/d.md": "# D\n",
				"src/a.ts": "a\n",
			});
			const { card } = okCard(
				evidence(r.dir, ["--base", "main", "--head", "HEAD", "--reprove"]),
			);
			const why = "not run (no tracked feature slices in checkout)";
			expect(gate(card.gates, "preflight")).toBe(why);
			expect(gate(card.gates, "reprove-red")).toBe(why);
			expect(card.slices).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it(
		"pin 12: a slice whose commits are not contiguous is uncertain",
		() => {
			const r = evidenceRepo();
			r.commit("feat: hook (s1)\n", {
				[SLICE_FILE]: CONTRACT,
				"tests/hook.test.mjs": HOOK_TEST,
			});
			r.commit("chore: unrelated\n");
			r.commit("feat: more of s1\n");
			const { card } = okCard(
				evidence(r.dir, ["--base", "main", "--head", "HEAD"]),
			);
			expect(gate(card.gates, "preflight")).toBe(
				"uncertain (slice spans non-contiguous commits)",
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"matches a slice by a Contract: paragraph first, spans contiguous commits, and leaves a shared commit uncertain",
		() => {
			const r = evidenceRepo();
			const first = r.commit("feat: part one\n\nContract: 01-s1.md B1\n", {
				[SLICE_FILE]: CONTRACT,
			});
			const last = r.commit("feat: part two\n\nContract: s1\n", {
				"tests/hook.test.mjs": HOOK_TEST,
			});
			const { card } = okCard(
				evidence(r.dir, ["--base", "main", "--head", "HEAD"]),
			);
			expect(card.slices).toEqual([
				expect.objectContaining({
					base: r.base,
					candidate: last,
					preflight: "passed",
				}),
			]);
			expect(first).not.toBe(last);

			const two = evidenceRepo();
			const second = ".odin/artifacts/features/alpha/slices/02-s2.md";
			two.commit("feat: both (s1, s2)\n", {
				[SLICE_FILE]: CONTRACT,
				[second]: CONTRACT.replace("s1", "s2"),
				"tests/hook.test.mjs": HOOK_TEST,
			});
			const both = okCard(
				evidence(two.dir, ["--base", "main", "--head", "HEAD"]),
			);
			expect(both.card.slices.map((s) => s.preflight)).toEqual([
				expect.stringMatching(/^uncertain \(commit \w+ matches 2 slices\)$/),
				expect.stringMatching(/^uncertain \(commit \w+ matches 2 slices\)$/),
			]);

			const three = evidenceRepo();
			three.commit("feat: all (s1, s2, s3)\n", {
				[SLICE_FILE]: CONTRACT,
				[second]: CONTRACT.replace("s1", "s2"),
				".odin/artifacts/features/alpha/slices/03-s3.md": CONTRACT.replace(
					"s1",
					"s3",
				),
				"tests/hook.test.mjs": HOOK_TEST,
			});
			const all = okCard(
				evidence(three.dir, ["--base", "main", "--head", "HEAD"]),
			);
			expect(all.card.slices.map((s) => s.preflight)).toEqual(
				Array(3).fill(
					expect.stringMatching(/^uncertain \(commit \w+ matches 3 slices\)$/),
				),
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"pin 13: commits the target gained after the branch left it are never scanned",
		() => {
			const r = evidenceRepo();
			r.commit("feat: a\n", { "src/a.ts": "export const a = 1;\n" });
			r.git("switch", "-q", "main");
			const key = ["AKIA", "ABCDEFGHIJKLMNOP"].join("");
			r.commit("chore: main moves\n", {
				"leak.txt": `key = ${key}\n`,
				"db/migrations/002.sql": "drop table t;\n",
			});
			r.git("switch", "-q", "feat/x");
			const { card } = okCard(
				evidence(r.dir, ["--base", "main", "--head", "feat/x"]),
			);
			expect(gate(card.gates, "scan")).toBe("passed");
			expect((card.danger as { door: string }).door).toBe("two-way");
			expect((card.blast as { files: string[] }).files).toEqual(["src/a.ts"]);
			expect(card.merge_base).toBe(r.base);
		},
		TEST_TIMEOUT,
	);

	it(
		"pin 14 and 15: --checks-passed reads true|false only; --fail-on sets exit 1",
		() => {
			const r = sliceRepo();
			const maybe = evidence(r.dir, [
				"--base",
				"main",
				"--head",
				"HEAD",
				"--checks-passed=maybe",
			]);
			expect(maybe.status).toBe(2);
			expect(maybe.env).toMatchObject({
				status: "broken",
				verdict: "broken",
				data: null,
			});
			expect(maybe.env.summary).toContain(
				"--checks-passed must be true or false",
			);

			const failed = [
				"--base",
				"main",
				"--head",
				"HEAD",
				"--checks-passed=false",
			];
			const plain = evidence(r.dir, failed);
			expect(gate(okCard(plain).card.gates, "checks")).toBe("failed");
			expect(plain.status).toBe(0);
			expect(evidence(r.dir, [...failed, "--fail-on", "broken"]).status).toBe(
				0,
			);
			expect(evidence(r.dir, [...failed, "--fail-on", "failed"]).status).toBe(
				1,
			);
			const passed = okCard(
				evidence(r.dir, [
					"--base",
					"main",
					"--head",
					"HEAD",
					"--checks-passed=true",
				]),
			);
			expect(gate(passed.card.gates, "checks")).toBe("passed");
		},
		TEST_TIMEOUT,
	);

	it(
		"command-level broken: unknown revisions, unrelated histories, nothing past the merge-base",
		() => {
			const r = sliceRepo();
			const broken = (args: readonly string[], text: string) => {
				const res = evidence(r.dir, args);
				expect(res.status).toBe(2);
				expect(res.env).toMatchObject({ status: "broken", data: null });
				expect(res.env.summary).toContain(text);
			};
			broken(
				["--base", "nope", "--head", "HEAD"],
				"--base nope does not name a commit",
			);
			broken(["--base", "main", "--head", "main"], "nothing to evidence");
			r.git("switch", "-q", "--orphan", "lone");
			r.commit("lone\n");
			broken(["--base", "main", "--head", "HEAD"], "no merge-base");
			broken(["--head", "HEAD"], "--base is required");
		},
		TEST_TIMEOUT,
	);
});

describe("odin evidence --out", () => {
	it(
		"pin 10: refuses a tracked work-tree path, writes under the git dir",
		() => {
			const r = sliceRepo();
			const refused = evidence(r.dir, [
				"--base",
				"main",
				"--head",
				"HEAD",
				"--out",
				"card.md",
			]);
			expect(refused.status).toBe(2);
			expect(refused.env.summary).toContain("not ignored by git");
			expect(refused.env.summary).toContain(".git/odin/evidence-card.md");
			expect(existsSync(join(r.dir, "card.md"))).toBe(false);

			const out = join(r.dir, ".git", "odin", "evidence-card.md");
			const res = evidence(r.dir, [
				"--base",
				"main",
				"--head",
				"HEAD",
				"--out",
				out,
			]);
			expect(readFileSync(out, "utf-8")).toBe(okCard(res).markdown);
		},
		TEST_TIMEOUT,
	);

	const outCall = (dir: string, out: string) =>
		evidence(dir, ["--base", "main", "--head", "HEAD", "--out", out]);

	it(
		"a root file or folder whose name starts with `..` is inside the work tree",
		() => {
			const r = sliceRepo();
			for (const out of ["..card.md", "..foo/card.md"]) {
				const refused = outCall(r.dir, out);
				expect(refused.status, out).toBe(2);
				expect(refused.env.summary).toContain("not ignored by git");
				expect(existsSync(join(r.dir, ...out.split("/")))).toBe(false);
			}
			const inGit = join(r.dir, ".git", "..foo", "card.md");
			expect(outCall(r.dir, inGit).status).toBe(0);
			expect(existsSync(inGit)).toBe(true);
		},
		TEST_TIMEOUT,
	);

	it(
		"--out naming the git dir itself is refused",
		() => {
			const r = sliceRepo();
			const res = outCall(r.dir, join(r.dir, ".git"));
			expect(res.status).toBe(2);
			expect(res.env).toMatchObject({ status: "broken", data: null });
			expect(res.env.summary).toContain("is the git dir");
		},
		TEST_TIMEOUT,
	);

	it.runIf(process.platform === "win32")(
		"a short-name or drive-case variant of the work tree is the same work tree",
		() => {
			const r = sliceRepo();
			const short = shortAliasOf(r.dir);
			const drive = r.dir.replace(/^[A-Za-z]:/, (d) =>
				d === d.toLowerCase() ? d.toUpperCase() : d.toLowerCase(),
			);
			for (const root of new Set([short, drive])) {
				const out = join(root, "card.md");
				const refused = outCall(r.dir, out);
				expect(refused.status, out).toBe(2);
				expect(refused.env.summary).toContain("not ignored by git");
				expect(existsSync(join(r.dir, "card.md"))).toBe(false);
			}
		},
		TEST_TIMEOUT,
	);
});

describe("odin evidence --post", () => {
	const PR = { GITHUB_REPOSITORY: "acme/app" };
	const withEvent = (world: ReturnType<typeof ghWorld>) => {
		writeFileSync(
			world.files.event,
			JSON.stringify({ pull_request: { number: 7 } }),
		);
		return {
			...PR,
			GITHUB_EVENT_PATH: world.files.event,
			GITHUB_STEP_SUMMARY: world.files.summary,
		};
	};

	it(
		"pin 5: a fork with no token writes the step summary, exit 0, and never calls gh",
		() => {
			const r = sliceRepo();
			const world = ghWorld();
			const res = evidence(
				r.dir,
				["--base", "main", "--head", "HEAD", "--post"],
				world,
				withEvent(world),
			);
			expect(res.status).toBe(0);
			const { markdown } = okCard(res);
			expect(readFileSync(world.files.summary, "utf-8")).toBe(`${markdown}\n`);
			expect(world.calls()).toEqual([]);
			expect(res.env.diagnostics).toContainEqual(
				expect.stringContaining("no token"),
			);

			const denied = ghWorld();
			const forbidden = evidence(
				r.dir,
				["--base", "main", "--head", "HEAD", "--post"],
				denied,
				{
					...withEvent(denied),
					GH_TOKEN: "t",
					FAKE_GH_MODE: "403",
				},
			);
			expect(forbidden.status).toBe(0);
			expect(readFileSync(denied.files.summary, "utf-8")).toContain(
				markdown.split("\n")[0] ?? "",
			);
			expect(forbidden.env.diagnostics).toContainEqual(
				expect.stringContaining("HTTP 403"),
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"pin 6: a second post edits the same comment, never a duplicate",
		() => {
			const r = sliceRepo();
			const world = ghWorld();
			const env = { ...withEvent(world), GH_TOKEN: "t" };
			const args = ["--base", "main", "--head", "HEAD", "--post"];
			const first = evidence(r.dir, args, world, env);
			r.commit("feat: more (s1)\n");
			const second = evidence(
				r.dir,
				[...args, "--repo", "acme/app", "--pr", "7"],
				world,
				env,
			);
			expect([first.status, second.status]).toEqual([0, 0]);
			const comments = world.comments();
			expect(comments).toHaveLength(1);
			expect(comments[0]?.body).toBe(
				`<!-- odin-evidence-card -->\n${okCard(second).markdown}`,
			);
			const calls = world.calls();
			const user = ["api", "user", "--jq", ".login"];
			const list = [
				"api",
				"--paginate",
				"repos/acme/app/issues/7/comments",
				"--jq",
				'.[] | select((.body // "") | contains("<!-- odin-evidence-card -->")) | {id, login: (.user.login // "")}',
			];
			expect(calls.map((c) => c.slice(0, 5))).toEqual([
				user,
				list,
				[
					"api",
					"--method",
					"POST",
					"repos/acme/app/issues/7/comments",
					"--input",
				],
				user,
				list,
				[
					"api",
					"--method",
					"PATCH",
					`repos/acme/app/issues/comments/${comments[0]?.id}`,
					"--input",
				],
			]);
			expect(existsSync(world.files.summary)).toBe(false);
		},
		TEST_TIMEOUT,
	);

	it(
		"pin 8: a card holding a private term is never posted or summarised: exit 2, no echo",
		() => {
			const r = sliceRepo();
			const world = ghWorld();
			const term = ["zorb", "lax"].join("");
			writeFileSync(world.files.terms, `${term}\n`);
			const res = evidence(
				r.dir,
				[
					"--base",
					"main",
					"--head",
					"HEAD",
					"--feature",
					`${term}corp`,
					"--post",
				],
				world,
				{
					...withEvent(world),
					GH_TOKEN: "t",
					ODIN_PRIVATE_TERMS: world.files.terms,
				},
			);
			expect(res.status).toBe(2);
			expect(res.env).toMatchObject({ status: "broken", data: null });
			expect(res.env.diagnostics).toContainEqual(
				expect.stringMatching(
					/^gate: \{"file":"evidence-card\.md","line":\d+,"rule_id":"private-term"\}$/,
				),
			);
			expect(res.stdout.toLowerCase()).not.toContain(term);
			expect(world.calls()).toEqual([]);
			expect(existsSync(world.files.summary)).toBe(false);
		},
		TEST_TIMEOUT,
	);
});

describe("odin evidence: slices are read at the range head", () => {
	const slice = (card: { slices: readonly Record<string, unknown>[] }) =>
		card.slices[0];

	it(
		"reads the slice contract and preflights it at --head while main is checked out",
		() => {
			const r = sliceRepo();
			r.git("switch", "-q", "main");
			const { card } = okCard(
				evidence(r.dir, [
					"--base",
					"main",
					"--head",
					"feat/x",
					"--feature",
					"alpha",
				]),
			);
			expect(slice(card)).toMatchObject({
				id: "s1",
				base: r.base,
				candidate: r.c1,
				preflight: "passed",
			});
			expect(r.git("worktree", "list", "--porcelain")).not.toContain(
				"odin/evidence",
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"ignores an uncommitted edit of the slice file in the working tree",
		() => {
			const r = sliceRepo();
			r.put(SLICE_FILE, `${CONTRACT}\n${CONTRACT.replace("s1", "s9")}`);
			const { card } = okCard(
				evidence(r.dir, ["--base", "main", "--head", "HEAD"]),
			);
			expect(slice(card)).toMatchObject({ id: "s1", preflight: "passed" });
		},
		TEST_TIMEOUT,
	);

	it(
		"places a slice whose branch merged the advanced target back in (H15)",
		() => {
			const r = sliceRepo();
			r.git("switch", "-q", "main");
			r.commit("chore: main moves\n", { "src/m.ts": "export const m = 1;\n" });
			r.git("switch", "-q", "feat/x");
			r.git("merge", "-q", "--no-ff", "--no-edit", "main");
			const { card } = okCard(
				evidence(r.dir, ["--base", "main", "--head", "HEAD"]),
			);
			expect(slice(card)).toMatchObject({
				id: "s1",
				base: r.base,
				candidate: r.c1,
				preflight: "passed",
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"says broken, never crashes, when the slice commit is a root merged in",
		() => {
			const r = evidenceRepo();
			r.git("switch", "-q", "--orphan", "side");
			const root = r.commit("feat: hook (s1)\n", {
				[SLICE_FILE]: CONTRACT,
				"tests/hook.test.mjs": HOOK_TEST,
			});
			r.git("switch", "-q", "-f", "feat/x");
			r.git("merge", "-q", "--no-edit", "--allow-unrelated-histories", "side");
			const { card } = okCard(
				evidence(r.dir, ["--base", "main", "--head", "HEAD"]),
			);
			expect(slice(card)).toMatchObject({
				preflight: `broken (slice commit ${root.slice(0, 7)} has no parent to base it on)`,
			});
		},
		TEST_TIMEOUT,
	);
});

describe("odin evidence: the gates tell broken apart", () => {
	it(
		"a malformed .odin-lanes.json makes the lane gate broken, never passed",
		() => {
			const r = sliceRepo();
			r.put(".odin-lanes.json", "{ not json");
			const { card } = okCard(
				evidence(r.dir, ["--base", "main", "--head", "HEAD"]),
			);
			expect(gate(card.gates, "lane")).toMatch(
				/^broken \(.*\.odin-lanes\.json.*invalid JSON/,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"an unmatched slice file with two contracts is broken, not not run",
		() => {
			const r = evidenceRepo();
			r.commit("feat: one\n", {
				[SLICE_FILE]: `${CONTRACT}\n${CONTRACT.replace("s1", "s2")}`,
			});
			r.commit("feat: two\n");
			const { card } = okCard(
				evidence(r.dir, ["--base", "main", "--head", "HEAD"]),
			);
			expect(card.slices[0]).toMatchObject({
				id: null,
				preflight: `broken (2 Test Contract sections in ${SLICE_FILE})`,
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"a later commit that deletes the slice's own test fails its proof through head",
		() => {
			const r = sliceRepo();
			r.git("rm", "-q", "tests/hook.test.mjs");
			r.commit("chore: tidy\n");
			const { card } = okCard(
				evidence(r.dir, ["--base", "main", "--head", "HEAD"]),
			);
			expect(card.slices[0]).toMatchObject({
				candidate: r.c1,
				preflight: "failed (1 new preflight finding(s) through head)",
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"an own test an accepted later slice renamed is uncertain through head, never passed",
		() => {
			const r = sliceRepo();
			const renamed = "asks before each git push";
			const later = SLICE_FILE.replace("01-s1", "02-s2");
			const c2 = r.commit("feat: rename (s2)\n", {
				[later]: `### Test Contract: s2

- **Behavior B1**: It logs.
  - Test: \`logs\` -> \`tests/log.test.mjs\`

## TDD Evidence (implement)

- Touches s1: tests/hook.test.mjs :: asks before any git push -> ${renamed} -- clearer
`,
				"tests/log.test.mjs": 'it("logs", () => {});\n',
				"tests/hook.test.mjs": HOOK_TEST.replace("any", "each"),
			});
			const accepted = (file: string, commit: string) => ({
				[`${file.replace("/artifacts/", "/evidence/").replace(/\.md$/, "")}/accepted-${commit.slice(0, 12)}-1.json`]:
					JSON.stringify({
						commit,
						contract_hash: "0".repeat(64),
						build_branch: null,
						recorded_at: "2026-12-01T00:00:00.000Z",
						provenance: null,
					}),
			});
			r.commit("chore: accept\n", {
				...accepted(SLICE_FILE, r.c1),
				...accepted(later, c2),
			});
			const { card } = okCard(
				evidence(r.dir, ["--base", "main", "--head", "HEAD"]),
			);
			expect(card.slices[0]).toMatchObject({
				candidate: r.c1,
				preflight: "uncertain (own tests renamed or retired through head)",
			});
		},
		TEST_TIMEOUT,
	);
});

describe("odin evidence --reprove: runners of the caller's checkout (W3 F6 B4)", () => {
	const VITEST = "node_modules/vitest/vitest.mjs";
	const TAIL = `-- node ${VITEST} run --reporter=junit --outputFile={report} {tests}`;

	/** sliceRepo with node_modules gitignored and vitest installed only in the
	    working tree, so the head snapshot has no runner of its own. */
	const installedRepo = () => {
		const r = sliceRepo();
		r.commit("chore: ignore\n", { ".gitignore": "node_modules/\n" });
		r.put(VITEST, "");
		return r;
	};

	/** The first slice's reprove calls and the reprove-red gate's label. */
	const reproved = ({ dir }: { readonly dir: string }) => {
		const { card } = okCard(
			evidence(dir, ["--base", "main", "--head", "HEAD", "--reprove"]),
		);
		const calls = card.slices[0].calls as readonly string[];
		expect(calls.length).toBeGreaterThan(0);
		return { calls, label: gate(card.gates, "reprove-red") };
	};

	it(
		"a gitignored installed runner gives every reprove line its tail, and the gate is not broken for a missing command",
		() => {
			const { calls, label } = reproved(installedRepo());
			expect(calls.filter((call) => !call.endsWith(TAIL))).toEqual([]);
			expect(label).not.toMatch(/missing command/);
		},
		TEST_TIMEOUT,
	);

	it(
		"with no runner in either checkout, the lines stop before -- as today",
		() => {
			const { calls } = reproved(sliceRepo());
			expect(calls.filter((call) => / -- /.test(call))).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it(
		"still never reads a slice contract edited only in the working tree (H9)",
		() => {
			const r = installedRepo();
			r.put(SLICE_FILE, CONTRACT.replace(/any git push/, "any edit"));
			const { calls } = reproved(r);
			expect(calls.join("\n")).toMatch(/asks before any git push/);
			expect(calls.join("\n")).not.toMatch(/asks before any edit/);
		},
		TEST_TIMEOUT,
	);
});

describe("odin evidence registry", () => {
	it(
		"pin 16: --schema and odin --help list evidence (the smoke list: evidence-prose.test.mjs)",
		() => {
			const schema = runOdin(["evidence", "--schema"]).json();
			expect(schema.title).toBe("odin evidence envelope (contract 1)");
			const help = runOdin(["--help"]).json() as {
				data: { commands: { name: string; usage: string }[] };
			};
			const entry = help.data.commands.find((c) => c.name === "evidence");
			expect(entry?.usage).toContain("--checks-passed=true|false");
		},
		TEST_TIMEOUT,
	);
});
