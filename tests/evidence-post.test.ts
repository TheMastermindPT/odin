// evidence-post.test.ts — `odin evidence --post`'s upsert in-process (src/evidence-post.ts)
// against the fake gh (tests/fixtures/evidence/fake-gh.mjs, reached only through the
// test PATH tests/helpers/evidence.ts builds): a null comment body, a bounded gh call,
// and both read-only refusals. spawnToolSync is wrapped (not replaced) to record the
// options of every gh call.

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { postCard } from "../src/evidence-post.ts";
import { cleanupEvidenceFixtures, ghWorld } from "./helpers/evidence.ts";
import { scaled } from "./helpers/timeout.mjs";

type SpawnTool = typeof import("../skills/_shared/spawn-tool.mjs");

const spawned = vi.hoisted(() => [] as { bin: string; timeout?: number }[]);

vi.mock("../skills/_shared/spawn-tool.mjs", async (importOriginal) => {
	const real = await importOriginal<SpawnTool>();
	return {
		...real,
		spawnToolSync: (...call: Parameters<typeof real.spawnToolSync>) => {
			const [bin, , options] = call;
			spawned.push({ bin, timeout: options?.timeout });
			return real.spawnToolSync(...call);
		},
	};
});

afterEach(() => {
	cleanupEvidenceFixtures();
	spawned.length = 0;
});

const MARKER = "<!-- odin-evidence-card -->";
const FILTER = `.[] | select((.body // "") | contains("${MARKER}")) | {id, login: (.user.login // "")}`;
const USER_CALL = ["api", "user", "--jq", ".login"];
// The fake gh's signed-in login (tests/fixtures/evidence/fake-gh.mjs DEFAULT_LOGIN).
const ME = "odin-dev";
const BOT = "github-actions[bot]";
const TARGET = { repo: "acme/app", pr: "7" };
const TEST_TIMEOUT = scaled(60_000);

const postWorld = (extra: NodeJS.ProcessEnv = {}) => {
	const world = ghWorld();
	const env = world.env({
		GH_TOKEN: "t",
		GITHUB_STEP_SUMMARY: world.files.summary,
		...extra,
	});
	return { ...world, env };
};

const jqAvailable = !spawnSync("jq", ["--version"]).error;

describe("postCard", () => {
	it(
		"finds the marked comment when another comment's body is null, and edits it",
		() => {
			const world = postWorld();
			writeFileSync(
				world.files.state,
				JSON.stringify({
					comments: [
						{ id: 5, body: null },
						{ id: 6, body: `${MARKER}\nold card`, user: { login: ME } },
					],
					next: 7,
				}),
			);
			expect(postCard("new card", TARGET, world.env)).toEqual([
				"post: comment 6 edited",
			]);
			expect(world.calls().slice(0, 2)).toEqual([
				USER_CALL,
				[
					"api",
					"--paginate",
					"repos/acme/app/issues/7/comments",
					"--jq",
					FILTER,
				],
			]);
			expect(world.comments()[1]?.body).toBe(`${MARKER}\nnew card`);
		},
		TEST_TIMEOUT,
	);

	it.runIf(jqAvailable)("the real jq runs the filter over a null body", () => {
		const sample = JSON.stringify([
			{ id: 5, body: null },
			{ id: 6, body: `${MARKER}\nx`, user: { login: ME } },
			{ id: 7, body: `${MARKER}\ny`, user: null },
		]);
		const run = spawnSync("jq", ["-c", FILTER], {
			input: sample,
			encoding: "utf-8",
		});
		expect(run.status).toBe(0);
		// The Windows jq ends its lines with CRLF; ghPaginate splits on /\r?\n/ too.
		expect(run.stdout.trim().split(/\r?\n/)).toEqual([
			`{"id":6,"login":"${ME}"}`,
			'{"id":7,"login":""}',
		]);
	});

	it(
		"bounds every gh call at 30 s by default",
		() => {
			const world = postWorld();
			postCard("card", TARGET, world.env);
			const gh = spawned.filter((s) => s.bin === "gh");
			expect(gh).toHaveLength(3);
			expect(gh.map((s) => s.timeout)).toEqual([30_000, 30_000, 30_000]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a marked comment by anyone else is ignored: a new card comment is created and theirs is untouched (W3 F1 S3)",
		() => {
			const world = postWorld();
			const planted = {
				id: 6,
				body: `${MARKER}\nplanted`,
				user: { login: "mallory" },
			};
			writeFileSync(
				world.files.state,
				JSON.stringify({ comments: [planted], next: 7 }),
			);
			expect(postCard("card", TARGET, world.env)).toEqual([
				"post: comment created",
			]);
			const comments = world.comments();
			expect(comments[0]).toEqual(planted);
			expect(comments[1]).toMatchObject({
				id: 7,
				body: `${MARKER}\ncard`,
			});
			// The login is matched in odin, never written into the jq filter.
			for (const call of world.calls())
				expect(call.join(" ")).not.toContain(ME);
		},
		TEST_TIMEOUT,
	);

	it(
		"in GitHub Actions a 403 on gh api user means the Actions token: github-actions[bot]'s card is edited (W3 F1 S3)",
		() => {
			const world = postWorld({
				GITHUB_ACTIONS: "true",
				FAKE_GH_USER_MODE: "403",
			});
			writeFileSync(
				world.files.state,
				JSON.stringify({
					comments: [
						{ id: 5, body: `${MARKER}\nplanted`, user: { login: "mallory" } },
						{ id: 6, body: `${MARKER}\nold card`, user: { login: BOT } },
					],
					next: 7,
				}),
			);
			expect(postCard("card", TARGET, world.env)).toEqual([
				"post: comment 6 edited",
			]);
			expect(world.comments()[0]?.body).toBe(`${MARKER}\nplanted`);
			expect(world.comments()[1]?.body).toBe(`${MARKER}\ncard`);
		},
		TEST_TIMEOUT,
	);

	it.each([
		["outside GitHub Actions, a 403", {}, "403"],
		["in GitHub Actions, an HTTP 500", { GITHUB_ACTIONS: "true" }, "server"],
	])(
		"%s on gh api user is no silent fallback: nothing is written, the failure is said (W3 F1 S3)",
		(_, extra, mode) => {
			const world = postWorld({ ...extra, FAKE_GH_USER_MODE: mode });
			const notes = postCard("card", TARGET, world.env);
			expect(notes[0]).toMatch(/^post: reading the signed-in login failed: /);
			expect(world.calls()).toEqual([USER_CALL]);
			expect(world.comments()).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a gh call that outlives its timeout falls back to the step summary, never hangs",
		() => {
			const world = postWorld({
				FAKE_GH_MODE: "sleep",
				FAKE_GH_SLEEP_MS: "20000",
			});
			const started = Date.now();
			const notes = postCard("card", TARGET, world.env, { timeoutMs: 3_000 });
			expect(Date.now() - started).toBeLessThan(15_000);
			expect(notes).toEqual([
				"post: reading the signed-in login failed: gh timed out after 3000 ms",
				"post: gh timed out; the card was written to the step summary",
			]);
			expect(readFileSync(world.files.summary, "utf-8")).toBe("card\n");
		},
		TEST_TIMEOUT,
	);

	it.each([
		["http-403", "HTTP 403: Forbidden", "HTTP 403"],
		["integration", "Resource not accessible by integration", "HTTP 403"],
		// W3 F1 Q56: gh unavailable as map-github reads it.
		["401", "HTTP 401: Bad credentials", "gh unavailable"],
		["offline", "error connecting to api.github.com", "gh unavailable"],
	])(
		"a read-only refusal or gh unavailable (%s) writes the step summary",
		(mode, text, why) => {
			const world = postWorld({ FAKE_GH_MODE: mode });
			const notes = postCard("card", TARGET, world.env);
			expect(notes[0]).toContain(text);
			expect(notes[1]).toBe(
				`post: ${why}; the card was written to the step summary`,
			);
			expect(readFileSync(world.files.summary, "utf-8")).toBe("card\n");
		},
		TEST_TIMEOUT,
	);
});
