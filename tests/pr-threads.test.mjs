// tests/pr-threads.test.mjs: unit and CLI tests for deep-review's deterministic
// GitHub PR thread triage helper (Phase 1B). Runs 100% offline using pure parser
// inputs, injectable gh runners, and stubbed CLI env overrides.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	classifyAuthor,
	fetchPrThreads,
	parsePrPayload,
	runCli,
	sanitizeUntrustedBody,
} from "../skills/deep-review/_helpers/pr-threads.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HELPER = join(
	ROOT,
	"skills",
	"deep-review",
	"_helpers",
	"pr-threads.mjs",
);

const tempDirs = [];
afterEach(() => {
	vi.unstubAllEnvs();
	for (const dir of tempDirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const makeTempStub = (code) => {
	const dir = mkdtempSync(join(tmpdir(), "odin-pr-threads-"));
	tempDirs.push(dir);
	const file = join(dir, "gh-stub.mjs");
	writeFileSync(file, code, "utf-8");
	return file;
};

// Drop inherited gh overrides so a stub exported in the developer's shell can
// never stand in for the binary a test names (or omits).
const runCliSubprocess = (args, env = {}) => {
	const {
		ODIN_GH_SCRIPT: _script,
		ODIN_GH_BIN: _bin,
		...inherited
	} = process.env;
	return spawnSync(process.execPath, [HELPER, ...args], {
		cwd: ROOT,
		encoding: "utf-8",
		maxBuffer: 64 * 1024 * 1024,
		env: { ...inherited, ...env },
	});
};

describe("classifyAuthor", () => {
	it("classifies bots by __typename, type, or [bot] suffix and prefixes external:", () => {
		expect(
			classifyAuthor({ login: "coderabbitai[bot]", __typename: "User" }),
		).toEqual({
			login: "coderabbitai[bot]",
			authorKind: "bot",
			source: "external:coderabbitai",
		});

		expect(
			classifyAuthor({ login: "coderabbitai", __typename: "Bot" }),
		).toEqual({
			login: "coderabbitai",
			authorKind: "bot",
			source: "external:coderabbitai",
		});

		expect(
			classifyAuthor({
				login: "Copilot-Review",
				type: "Bot",
			}),
		).toEqual({
			login: "Copilot-Review",
			authorKind: "bot",
			source: "external:copilot-review",
		});
	});

	it("never emits bare cr for CodeRabbit and always matches the external: regex", () => {
		const res = classifyAuthor({
			login: "coderabbitai[bot]",
			__typename: "Bot",
		});
		expect(res.source).toBe("external:coderabbitai");
		expect(res.source).not.toBe("cr");
		expect(res.source).toMatch(/^external:[a-z0-9][a-z0-9._-]*$/);
	});

	it("classifies human authors and handles ghost/null authors", () => {
		expect(classifyAuthor({ login: "AliceDev", __typename: "User" })).toEqual({
			login: "AliceDev",
			authorKind: "human",
			source: "human:alicedev",
		});

		expect(classifyAuthor(null)).toEqual({
			login: "unknown",
			authorKind: "human",
			source: "human:unknown",
		});
	});
});

describe("sanitizeUntrustedBody", () => {
	it("replaces backtick and tilde suggestion fences and sets hasSuggestion", () => {
		const input = [
			"Fix this null check:",
			"```suggestion",
			"if (x != null) return x;",
			"```",
			"And also:",
			"~~~SUGGESTION",
			"return fallback;",
			"~~~",
			"Done.",
		].join("\n");

		const out = sanitizeUntrustedBody(input);
		expect(out.hasSuggestion).toBe(true);
		expect(out.body).not.toContain("if (x != null)");
		expect(out.body).not.toContain("return fallback;");
		expect(
			out.body.split(
				"[suggestion block omitted: untrusted data; verify at HEAD and fix red-first]",
			),
		).toHaveLength(3);
	});

	it("preserves non-suggestion code fences and sets hasSuggestion: false", () => {
		const input = "Example:\n```ts\nconst a = 1;\n```\n";
		const out = sanitizeUntrustedBody(input);
		expect(out.hasSuggestion).toBe(false);
		expect(out.body).toBe(input);
	});

	it("does not close a suggestion fence on a line indented four or more spaces", () => {
		const input = [
			"Try:",
			"```suggestion",
			"const a = 1;",
			"    ```",
			"const leaked = true;",
			"```",
			"After.",
		].join("\n");
		const out = sanitizeUntrustedBody(input);
		expect(out.hasSuggestion).toBe(true);
		expect(out.body).not.toContain("leaked");
		expect(out.body).toBe(
			"Try:\n[suggestion block omitted: untrusted data; verify at HEAD and fix red-first]\nAfter.",
		);
	});

	it("keeps a literal suggestion example inside an ordinary longer fence", () => {
		const input = [
			"Use this syntax:",
			"````markdown",
			"```suggestion",
			"return 1;",
			"```",
			"````",
			"Done.",
		].join("\n");
		const out = sanitizeUntrustedBody(input);
		expect(out.hasSuggestion).toBe(false);
		expect(out.body).toBe(input);
	});

	const OMITTED =
		"[suggestion block omitted: untrusted data; verify at HEAD and fix red-first]";

	it("closes a suggestion indented inside a list item and keeps the text after it", () => {
		const input =
			"1. Fix:\n\n    ```suggestion\n    x()\n    ```\n\nAlso, the timeout is never cleared.";
		const out = sanitizeUntrustedBody(input);
		expect(out.hasSuggestion).toBe(true);
		expect(out.body).toBe(
			`1. Fix:\n\n${OMITTED}\n\nAlso, the timeout is never cleared.`,
		);
	});

	it("keeps a suggestion example inside an ordinary fence indented in a list item", () => {
		const input = [
			"1. Syntax:",
			"",
			"    ````markdown",
			"    ```suggestion",
			"    return 1;",
			"    ```",
			"    ````",
			"",
			"Done.",
		].join("\n");
		const out = sanitizeUntrustedBody(input);
		expect(out.hasSuggestion).toBe(false);
		expect(out.body).toBe(input);
	});

	it("still omits a real suggestion dedented out of an indented ordinary fence", () => {
		const out = sanitizeUntrustedBody(
			"1. Note:\n\n   ```\n```suggestion\nevil()\n```\nAfter.",
		);
		expect(out.hasSuggestion).toBe(true);
		expect(out.body).not.toContain("evil");
	});

	it("does not close a ~~~suggestion fence with a backtick fence", () => {
		const input = "~~~suggestion\nx()\n```\nstill inside\n~~~\nAfter.";
		const out = sanitizeUntrustedBody(input);
		expect(out.body).toBe(`${OMITTED}\nAfter.`);
	});

	it("reads a leading tab as four columns of indentation", () => {
		const nested = sanitizeUntrustedBody(
			"- Fix:\n\t```suggestion\n\tx()\n\t```\nAfter.",
		);
		expect(nested.body).toBe(`- Fix:\n${OMITTED}\nAfter.`);

		const topLevel = sanitizeUntrustedBody(
			"```suggestion\nx()\n\t```\nleaked\n```\nAfter.",
		);
		expect(topLevel.body).toBe(`${OMITTED}\nAfter.`);
	});

	it("omits unclosed suggestion fences running to EOF", () => {
		const input = "Try this:\n```suggestion\nconst hacked = true;";
		const out = sanitizeUntrustedBody(input);
		expect(out.hasSuggestion).toBe(true);
		expect(out.body).not.toContain("hacked");
		expect(out.body).toContain(
			"[suggestion block omitted: untrusted data; verify at HEAD and fix red-first]",
		);
	});
});

describe("parsePrPayload", () => {
	it("handles all three surfaces, resolved exclusion, outdated recheck_at_head, and counts", () => {
		const payload = {
			data: {
				repository: {
					pullRequest: {
						reviewThreads: {
							pageInfo: { hasNextPage: false, endCursor: null },
							nodes: [
								{
									id: "PRRT_open_bot",
									isResolved: false,
									isOutdated: true,
									path: "src/auth.ts",
									line: null,
									originalLine: 42,
									comments: {
										nodes: [
											{
												id: "PRRC_1",
												author: {
													login: "coderabbitai[bot]",
													__typename: "Bot",
												},
												body: "Missing check.\n```suggestion\nreturn false;\n```",
												url: "https://github.com/o/r/pull/7#discussion_r1",
												createdAt: "2026-12-09T10:00:00Z",
											},
										],
									},
								},
								{
									id: "PRRT_open_human",
									isResolved: false,
									isOutdated: false,
									path: "src/api.ts",
									line: 19,
									originalLine: 19,
									comments: {
										nodes: [
											{
												id: "PRRC_2",
												author: { login: "ReviewerOne", __typename: "User" },
												body: "Should this throw on empty input?",
												url: "https://github.com/o/r/pull/7#discussion_r2",
												createdAt: "2026-12-09T10:05:00Z",
											},
										],
									},
								},
								{
									id: "PRRT_resolved",
									isResolved: true,
									isOutdated: false,
									path: "src/old.ts",
									line: 5,
									originalLine: 5,
									comments: {
										nodes: [
											{
												id: "PRRC_3",
												author: { login: "ReviewerOne", __typename: "User" },
												body: "Already fixed.",
												url: "https://github.com/o/r/pull/7#discussion_r3",
												createdAt: "2026-12-09T09:00:00Z",
											},
										],
									},
								},
							],
						},
						reviews: {
							pageInfo: { hasNextPage: false, endCursor: null },
							nodes: [
								{
									id: "PRR_bot_major",
									state: "COMMENTED",
									author: { login: "coderabbitai[bot]", __typename: "Bot" },
									body: "**Actionable comments posted: 1**\n\n_⚠️ Potential issue_ | _🟠 Major_\nNull dereference in handler.",
									url: "https://github.com/o/r/pull/7#pullrequestreview-10",
									submittedAt: "2026-12-09T10:01:00Z",
								},
								{
									id: "PRR_bot_empty",
									state: "COMMENTED",
									author: { login: "coderabbitai[bot]", __typename: "Bot" },
									body: "   ",
									url: "https://github.com/o/r/pull/7#pullrequestreview-11",
									submittedAt: "2026-12-09T10:02:00Z",
								},
								{
									id: "PRR_human_lgtm",
									state: "APPROVED",
									author: { login: "ReviewerOne", __typename: "User" },
									body: "LGTM!",
									url: "https://github.com/o/r/pull/7#pullrequestreview-12",
									submittedAt: "2026-12-09T10:03:00Z",
								},
								{
									id: "PRR_bot_walkthrough",
									state: "COMMENTED",
									author: { login: "coderabbitai[bot]", __typename: "Bot" },
									body: "<!-- auto-generated -->\n**Actionable comments posted: 0**\n<details><summary>Review details</summary>All files reviewed.</details>",
									url: "https://github.com/o/r/pull/7#pullrequestreview-13",
									submittedAt: "2026-12-09T10:04:00Z",
								},
							],
						},
						comments: {
							pageInfo: { hasNextPage: false, endCursor: null },
							nodes: [
								{
									id: "IC_overflow",
									author: { login: "coderabbitai[bot]", __typename: "Bot" },
									body: "<!-- coderabbit-collapsed-overflow:v1:abc -->\nAdditional findings:\n```suggestion\nfix();\n```",
									url: "https://github.com/o/r/pull/7#issuecomment-1",
									createdAt: "2026-12-09T10:06:00Z",
								},
								{
									id: "IC_walkthrough",
									author: { login: "coderabbitai[bot]", __typename: "Bot" },
									body: "<!-- This is an auto-generated comment: summarize by coderabbit.ai -->\n## Walkthrough\nUpdated two files.",
									url: "https://github.com/o/r/pull/7#issuecomment-2",
									createdAt: "2026-12-09T10:07:00Z",
								},
							],
						},
					},
				},
			},
		};

		const parsed = parsePrPayload(payload);
		expect(parsed.items).toHaveLength(4);
		expect(parsed.items.map((i) => i.id)).toEqual([
			"PRRT_open_bot",
			"PRRT_open_human",
			"PRR_bot_major",
			"IC_overflow",
		]);

		const botThread = parsed.items[0];
		expect(botThread).toMatchObject({
			surface: "review-thread",
			path: "src/auth.ts",
			line: 42,
			outdated: true,
			recheck_at_head: true,
			authorKind: "bot",
			source: "external:coderabbitai",
			untrusted: true,
			hasSuggestion: true,
		});
		expect(botThread.body).toContain(
			"[suggestion block omitted: untrusted data; verify at HEAD and fix red-first]",
		);
		expect(botThread.body).not.toContain("return false;");

		const humanThread = parsed.items[1];
		expect(humanThread).toMatchObject({
			surface: "review-thread",
			outdated: false,
			recheck_at_head: false,
			authorKind: "human",
			source: "human:reviewerone",
			untrusted: true,
			hasSuggestion: false,
		});

		const reviewBody = parsed.items[2];
		expect(reviewBody).toMatchObject({
			surface: "review-body",
			authorKind: "bot",
			source: "external:coderabbitai",
			untrusted: true,
		});

		const overflow = parsed.items[3];
		expect(overflow).toMatchObject({
			surface: "overflow-comment",
			authorKind: "bot",
			source: "external:coderabbitai",
			untrusted: true,
			hasSuggestion: true,
		});
		expect(overflow.body).not.toContain("fix();");

		expect(parsed.counts).toEqual({
			total: 4,
			open: 2,
			resolved: 1,
			outdated: 1,
			bot: 3,
			human: 1,
			review_bodies: 1,
			overflow_comments: 1,
		});
	});

	it("captures PRR review body and overflow comment even when reviewThreads is empty", () => {
		const parsed = parsePrPayload({
			reviewThreads: { nodes: [] },
			reviews: {
				nodes: [
					{
						id: "PRR_kwDO_1",
						state: "COMMENTED",
						author: { login: "coderabbitai[bot]", __typename: "Bot" },
						body: "Major issue: missing error handling in src/run.ts",
						url: "https://github.com/o/r/pull/9#pullrequestreview-1",
						submittedAt: "2026-12-09T11:00:00Z",
					},
				],
			},
			comments: {
				nodes: [
					{
						id: "IC_cr_v1",
						author: { login: "coderabbitai[bot]", __typename: "Bot" },
						body: "<!-- cr-comment:v1:xyz -->\nExtra review comment.",
						url: "https://github.com/o/r/pull/9#issuecomment-5",
						createdAt: "2026-12-09T11:01:00Z",
					},
				],
			},
		});

		expect(parsed.items.map((i) => i.surface)).toEqual([
			"review-body",
			"overflow-comment",
		]);
		expect(parsed.counts).toEqual({
			total: 2,
			open: 0,
			resolved: 0,
			outdated: 0,
			bot: 2,
			human: 0,
			review_bodies: 1,
			overflow_comments: 1,
		});
	});

	const botReview = (id, body) => ({
		id,
		state: "COMMENTED",
		author: { login: "coderabbitai[bot]", __typename: "Bot" },
		body,
		url: `https://github.com/o/r/pull/11#${id}`,
		submittedAt: "2026-12-09T12:00:00Z",
	});

	it("keeps a bot review whose template heading is followed by real defect text", () => {
		const defect =
			"The request can wait forever when the server does not respond.";
		const parsed = parsePrPayload({
			reviewThreads: [],
			reviews: [
				botReview("PRR_heading", `## Review details\n${defect}`),
				botReview(
					"PRR_details_then_text",
					`<details><summary>Review details</summary>Config.</details>\n\n${defect}`,
				),
				botReview(
					"PRR_label_prefix",
					"Summary by the retry loop: it never stops on a 500.",
				),
			],
			comments: [],
		});
		expect(parsed.items.map((i) => i.id)).toEqual([
			"PRR_heading",
			"PRR_details_then_text",
			"PRR_label_prefix",
		]);
		expect(parsed.items[0].body).toContain(defect);
		expect(parsed.items[1].body).toContain(defect);
	});

	it("keeps a bot review whose text follows an unclosed template details block", () => {
		const body =
			"<details><summary>Walkthrough</summary>\nNotes\n\nThe retry loop never terminates on 503.";
		const parsed = parsePrPayload({
			reviewThreads: [],
			reviews: [botReview("PRR_unclosed", body)],
			comments: [],
		});
		expect(parsed.items.map((i) => i.id)).toEqual(["PRR_unclosed"]);
		expect(parsed.items[0].body).toContain(
			"The retry loop never terminates on 503.",
		);
	});

	it("drops a bot review that is template boilerplate as a whole, nested details included", () => {
		const parsed = parsePrPayload({
			reviewThreads: [],
			reviews: [
				botReview(
					"PRR_nested",
					[
						"**Actionable comments posted: 0**",
						"<details>",
						"<summary>Review details</summary>",
						"<details><summary>Configuration used</summary>Profile: chill</details>",
						"Files selected for processing (2)",
						"</details>",
					].join("\n"),
				),
				botReview(
					"PRR_no_actionable",
					"No actionable comments were generated in the recent review. 🎉",
				),
			],
			comments: [],
		});
		expect(parsed.items).toEqual([]);
	});

	it("keeps substantive human review bodies while skipping LGTM boilerplate", () => {
		const parsed = parsePrPayload({
			reviewThreads: [],
			reviews: [
				{
					id: "PRR_human_note",
					state: "COMMENTED",
					author: { login: "BobReviewer", __typename: "User" },
					body: "Please split the retry helper before merging.",
					url: "https://github.com/o/r/pull/10#pullrequestreview-1",
					submittedAt: "2026-12-09T12:00:00Z",
				},
				{
					id: "PRR_human_lgtm",
					state: "APPROVED",
					author: { login: "BobReviewer", __typename: "User" },
					body: "Looks good to me!",
					url: "https://github.com/o/r/pull/10#pullrequestreview-2",
					submittedAt: "2026-12-09T12:05:00Z",
				},
			],
			comments: [],
		});
		expect(parsed.items).toHaveLength(1);
		expect(parsed.items[0]).toMatchObject({
			id: "PRR_human_note",
			surface: "review-body",
			authorKind: "human",
			source: "human:bobreviewer",
			untrusted: true,
		});
	});
});

describe("fetchPrThreads pagination and degrade contract", () => {
	it("paginates across multiple GraphQL pages for threads, reviews, and comments", () => {
		const calls = [];
		const runGh = (args) => {
			calls.push(args);
			if (calls.length === 1) {
				return {
					status: 0,
					stdout: JSON.stringify({
						data: {
							repository: {
								pullRequest: {
									reviewThreads: {
										pageInfo: { hasNextPage: true, endCursor: "T_CUR_1" },
										nodes: [
											{
												id: "PRRT_p1",
												isResolved: false,
												isOutdated: false,
												path: "a.ts",
												line: 1,
												originalLine: 1,
												comments: {
													pageInfo: { hasNextPage: false },
													nodes: [
														{
															id: "C_1",
															author: { login: "alice", __typename: "User" },
															body: "Page 1 thread",
															url: "https://github.com/o/r/pull/12#r1",
															createdAt: "2026-12-09T10:00:00Z",
														},
													],
												},
											},
										],
									},
									reviews: {
										pageInfo: { hasNextPage: true, endCursor: "R_CUR_1" },
										nodes: [
											{
												id: "PRR_p1",
												state: "COMMENTED",
												author: { login: "bob", __typename: "User" },
												body: "Page 1 review note",
												url: "https://github.com/o/r/pull/12#prr1",
												submittedAt: "2026-12-09T10:00:00Z",
											},
										],
									},
									comments: {
										pageInfo: { hasNextPage: false, endCursor: null },
										nodes: [],
									},
								},
							},
						},
					}),
					stderr: "",
				};
			}
			return {
				status: 0,
				stdout: JSON.stringify({
					data: {
						repository: {
							pullRequest: {
								reviewThreads: {
									pageInfo: { hasNextPage: false, endCursor: null },
									nodes: [
										{
											id: "PRRT_p2",
											isResolved: false,
											isOutdated: true,
											path: "b.ts",
											line: 10,
											originalLine: 10,
											comments: {
												pageInfo: { hasNextPage: false },
												nodes: [
													{
														id: "C_2",
														author: {
															login: "coderabbitai[bot]",
															__typename: "Bot",
														},
														body: "Page 2 thread",
														url: "https://github.com/o/r/pull/12#r2",
														createdAt: "2026-12-09T10:10:00Z",
													},
												],
											},
										},
									],
								},
								reviews: {
									pageInfo: { hasNextPage: false, endCursor: null },
									nodes: [
										{
											id: "PRR_p2",
											state: "CHANGES_REQUESTED",
											author: { login: "carol", __typename: "User" },
											body: "Page 2 review note",
											url: "https://github.com/o/r/pull/12#prr2",
											submittedAt: "2026-12-09T10:11:00Z",
										},
									],
								},
							},
						},
					},
				}),
				stderr: "",
			};
		};

		const result = fetchPrThreads({ pr: 12, repo: "owner/repo", runGh });
		expect(calls).toHaveLength(2);
		expect(calls[1]).toContain("threadsCursor=T_CUR_1");
		expect(calls[1]).toContain("reviewsCursor=R_CUR_1");
		expect(result.status).toBe("ok");
		expect(result.exitCode).toBe(0);
		expect(result.items.map((i) => i.id)).toEqual([
			"PRRT_p1",
			"PRRT_p2",
			"PRR_p1",
			"PRR_p2",
		]);
		expect(result.counts).toEqual({
			total: 4,
			open: 2,
			resolved: 0,
			outdated: 1,
			bot: 1,
			human: 3,
			review_bodies: 2,
			overflow_comments: 0,
		});
	});

	const emptyConnection = () => ({
		pageInfo: { hasNextPage: false, endCursor: null },
		nodes: [],
	});
	const gqlReply = (pullRequest) => ({
		status: 0,
		stdout: JSON.stringify({ data: { repository: { pullRequest } } }),
		stderr: "",
	});

	it("returns broken, never ok with zero items, when the first page has no connections", () => {
		const res = fetchPrThreads({
			pr: 7,
			repo: "owner/repo",
			runGh: () => gqlReply({}),
		});
		expect(res.exitCode).toBe(1);
		expect(res.status).toBe("broken");
		expect(res.reason).toBe(
			"gh api graphql returned a malformed reviewThreads connection",
		);
		expect(res.items).toBeUndefined();
	});

	it.each([
		["nodes is not an array", { pageInfo: { hasNextPage: false }, nodes: {} }],
		["pageInfo is missing", { nodes: [] }],
		[
			"hasNextPage is not a boolean",
			{ pageInfo: { hasNextPage: "no" }, nodes: [] },
		],
	])("returns broken on a later page when %s", (_label, badReviews) => {
		let call = 0;
		const res = fetchPrThreads({
			pr: 7,
			repo: "owner/repo",
			runGh: () => {
				call += 1;
				if (call === 1) {
					return gqlReply({
						reviewThreads: emptyConnection(),
						reviews: {
							pageInfo: { hasNextPage: true, endCursor: "R1" },
							nodes: [],
						},
						comments: emptyConnection(),
					});
				}
				return gqlReply({ reviews: badReviews });
			},
		});
		expect(call).toBe(2);
		expect(res.exitCode).toBe(1);
		expect(res.status).toBe("broken");
		expect(res.reason).toBe(
			"gh api graphql returned a malformed reviews connection",
		);
		expect(res.items).toBeUndefined();
	});

	const threadWith = (comments) => ({
		id: "PRRT_x",
		isResolved: false,
		isOutdated: false,
		path: "a.ts",
		line: 1,
		originalLine: 1,
		comments,
	});
	const onePage = (thread) => () =>
		gqlReply({
			reviewThreads: {
				pageInfo: { hasNextPage: false, endCursor: null },
				nodes: [thread],
			},
			reviews: emptyConnection(),
			comments: emptyConnection(),
		});

	it("asks GraphQL for pageInfo on each thread's comments", () => {
		const calls = [];
		fetchPrThreads({
			pr: 7,
			repo: "owner/repo",
			runGh: (args) => {
				calls.push(args);
				return onePage(threadWith(emptyConnection()))();
			},
		});
		const query = calls[0].find((a) => a.startsWith("query="));
		expect(query).toMatch(
			/comments\(first: 100\) \{\s*pageInfo \{\s*hasNextPage\s*\}\s*nodes \{/,
		);
	});

	it.each([
		["an empty object", {}],
		["null", null],
		[
			"nodes that are not an array",
			{ pageInfo: { hasNextPage: false }, nodes: {} },
		],
	])("returns broken when a thread's comments are %s", (_label, comments) => {
		const res = fetchPrThreads({
			pr: 7,
			repo: "owner/repo",
			runGh: onePage(threadWith(comments)),
		});
		expect(res.exitCode).toBe(1);
		expect(res.status).toBe("broken");
		expect(res.reason).toBe(
			"gh api graphql returned a malformed comments connection on review thread PRRT_x",
		);
		expect(res.items).toBeUndefined();
	});

	it("returns broken, never a cut-off thread, when a thread has more than 100 comments", () => {
		const res = fetchPrThreads({
			pr: 7,
			repo: "owner/repo",
			runGh: onePage(
				threadWith({ pageInfo: { hasNextPage: true }, nodes: [] }),
			),
		});
		expect(res.exitCode).toBe(1);
		expect(res.status).toBe("broken");
		expect(res.reason).toBe(
			"review thread PRRT_x has more than 100 comments; pr-threads reads at most 100 per thread",
		);
		expect(res.items).toBeUndefined();
	});

	it("resolves owner/name via gh repo view when --repo is omitted", () => {
		const calls = [];
		const res = fetchPrThreads({
			pr: 15,
			runGh: (args) => {
				calls.push(args);
				if (args[0] === "repo") {
					return {
						status: 0,
						stdout: JSON.stringify({ nameWithOwner: "acme/odin" }),
						stderr: "",
					};
				}
				return {
					status: 0,
					stdout: JSON.stringify({
						data: {
							repository: {
								pullRequest: {
									reviewThreads: {
										pageInfo: { hasNextPage: false, endCursor: null },
										nodes: [],
									},
									reviews: {
										pageInfo: { hasNextPage: false, endCursor: null },
										nodes: [],
									},
									comments: {
										pageInfo: { hasNextPage: false, endCursor: null },
										nodes: [],
									},
								},
							},
						},
					}),
					stderr: "",
				};
			},
		});
		expect(calls).toHaveLength(2);
		expect(calls[0]).toEqual(["repo", "view", "--json", "nameWithOwner"]);
		expect(calls[1]).toContain("owner=acme");
		expect(calls[1]).toContain("name=odin");
		expect(res.status).toBe("ok");
		expect(res.repo).toBe("acme/odin");
	});

	it("returns status unavailable (exit 0) when gh is absent (ENOENT), never 0 open threads", () => {
		const err = Object.assign(new Error("spawn gh ENOENT"), {
			code: "ENOENT",
		});
		const res = fetchPrThreads({
			pr: 5,
			repo: "owner/repo",
			runGh: () => ({ status: null, stdout: "", stderr: "", error: err }),
		});
		expect(res.exitCode).toBe(0);
		expect(res.status).toBe("unavailable");
		expect(res.reason).toBe("gh not installed");
		expect(res.items).toBeUndefined();
		expect(res.counts).toBeUndefined();
	});

	it("returns broken with a clear reason when gh output overflows the read buffer (ENOBUFS)", () => {
		const err = Object.assign(new Error("spawnSync gh ENOBUFS"), {
			code: "ENOBUFS",
		});
		const res = fetchPrThreads({
			pr: 5,
			repo: "owner/repo",
			runGh: () => ({ status: null, stdout: "", stderr: "", error: err }),
		});
		expect(res.exitCode).toBe(1);
		expect(res.status).toBe("broken");
		expect(res.reason).toBe("gh output exceeded the 128 MiB read buffer");
		expect(res.items).toBeUndefined();
	});

	it("returns status broken (exit 1) on gh auth failure or invalid JSON, never empty thread list", () => {
		const authFail = fetchPrThreads({
			pr: 5,
			repo: "owner/repo",
			runGh: () => ({
				status: 1,
				stdout: "",
				stderr: "gh: To get started with GitHub CLI, run: gh auth login\nmore",
			}),
		});
		expect(authFail.exitCode).toBe(1);
		expect(authFail.status).toBe("broken");
		expect(authFail.reason).toContain("gh auth login");
		expect(authFail.items).toBeUndefined();

		const badJson = fetchPrThreads({
			pr: 5,
			repo: "owner/repo",
			runGh: () => ({ status: 0, stdout: "{not json", stderr: "" }),
		});
		expect(badJson.exitCode).toBe(1);
		expect(badJson.status).toBe("broken");
		expect(badJson.items).toBeUndefined();

		const gqlErr = fetchPrThreads({
			pr: 5,
			repo: "owner/repo",
			runGh: () => ({
				status: 0,
				stdout: JSON.stringify({
					errors: [{ message: "Resource not accessible by integration" }],
				}),
				stderr: "",
			}),
		});
		expect(gqlErr.exitCode).toBe(1);
		expect(gqlErr.status).toBe("broken");
		expect(gqlErr.reason).toContain("Resource not accessible");
		expect(gqlErr.items).toBeUndefined();
	});
});

describe("pr-threads CLI", () => {
	it.each([
		[[], "--pr"],
		[["--pr", "0"], "positive integer"],
		[["--pr", "-3"], "positive integer"],
		[["--pr", "abc"], "positive integer"],
		[["--pr"], "needs a value"],
		[["--pr", "4", "--repo"], "needs a value"],
		[["--pr", "4", "--bogus"], "unknown option"],
	])("exits 2 on bad CLI flags %j", (args, expected) => {
		const res = runCliSubprocess(args);
		expect(res.status).toBe(2);
		expect(res.stdout).toBe("");
		expect(res.stderr).toMatch(/^pr-threads: broken: /);
		expect(res.stderr).toContain(expected);
	});

	it("emits JSON error and exits 2 on bad flags when --json is passed", () => {
		const res = runCliSubprocess(["--pr", "nope", "--json"]);
		expect(res.status).toBe(2);
		const out = JSON.parse(res.stdout);
		expect(out.status).toBe("broken");
		expect(out.reason).toContain("positive integer");
		expect(out.items).toBeUndefined();
	});

	it("runs end-to-end with ODIN_GH_SCRIPT stub and emits JSON", () => {
		const stub = makeTempStub(`
			const payload = {
				data: {
					repository: {
						pullRequest: {
							reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
							reviews: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
							comments: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
						},
					},
				},
			};
			process.stdout.write(JSON.stringify(payload));
		`);
		const res = runCliSubprocess(["--pr", "42", "--repo", "o/r", "--json"], {
			ODIN_GH_SCRIPT: stub,
		});
		expect(res.status).toBe(0);
		expect(res.stderr).toBe("");
		const out = JSON.parse(res.stdout);
		expect(out).toEqual({
			status: "ok",
			pr: 42,
			repo: "o/r",
			items: [],
			counts: {
				total: 0,
				open: 0,
				resolved: 0,
				outdated: 0,
				bot: 0,
				human: 0,
				review_bodies: 0,
				overflow_comments: 0,
			},
		});
	});

	it("exits 0 with status unavailable via CLI when gh binary is missing", () => {
		const res = runCliSubprocess(["--pr", "42", "--repo", "o/r", "--json"], {
			ODIN_GH_BIN: "nonexistent-gh-binary-for-odin-test-xyz",
		});
		expect(res.status).toBe(0);
		const out = JSON.parse(res.stdout);
		expect(out.status).toBe("unavailable");
		expect(out.reason).toBe("gh not installed");
		expect(out.items).toBeUndefined();
	});

	it("reads a GraphQL reply larger than the 1 MiB spawnSync default", () => {
		const stub = makeTempStub(`
			const empty = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] };
			const payload = {
				data: {
					repository: {
						pullRequest: {
							reviewThreads: empty,
							reviews: {
								pageInfo: { hasNextPage: false, endCursor: null },
								nodes: [{
									id: "PRR_big",
									state: "COMMENTED",
									author: { login: "alice", __typename: "User" },
									body: "Big note. " + "x".repeat(2 * 1024 * 1024),
								}],
							},
							comments: empty,
						},
					},
				},
			};
			process.stdout.write(JSON.stringify(payload));
		`);
		const res = runCliSubprocess(["--pr", "42", "--repo", "o/r", "--json"], {
			ODIN_GH_SCRIPT: stub,
		});
		expect(res.stderr).toBe("");
		expect(res.status).toBe(0);
		const out = JSON.parse(res.stdout);
		expect(out.status).toBe("ok");
		expect(out.items.map((i) => i.id)).toEqual(["PRR_big"]);
	});

	it("reports a missing working directory as broken, not as gh not installed", () => {
		const stub = makeTempStub(`process.stdout.write("{}");`);
		vi.stubEnv("ODIN_GH_SCRIPT", stub);
		vi.stubEnv("ODIN_GH_BIN", "");
		const gone = mkdtempSync(join(tmpdir(), "odin-pr-threads-cwd-"));
		rmSync(gone, { recursive: true, force: true });

		const res = runCli(["--pr", "42", "--repo", "o/r", "--json"], {
			cwd: gone,
		});
		expect(res.exitCode).toBe(1);
		const out = JSON.parse(res.stdout);
		expect(out.status).toBe("broken");
		expect(out.reason).toBe(`working directory not found: ${gone}`);
		expect(out.items).toBeUndefined();
	});

	it("exits 1 with status broken via CLI when gh returns non-zero", () => {
		const stub = makeTempStub(`
			process.stderr.write("HTTP 401: Bad credentials\\n");
			process.exit(1);
		`);
		const res = runCliSubprocess(["--pr", "42", "--repo", "o/r", "--json"], {
			ODIN_GH_SCRIPT: stub,
		});
		expect(res.status).toBe(1);
		const out = JSON.parse(res.stdout);
		expect(out.status).toBe("broken");
		expect(out.reason).toContain("HTTP 401");
		expect(out.items).toBeUndefined();
	});

	it("emits plain text output when --json is omitted", () => {
		const unavail = runCliSubprocess(["--pr", "42", "--repo", "o/r"], {
			ODIN_GH_BIN: "nonexistent-gh-binary-for-odin-test-xyz",
		});
		expect(unavail.status).toBe(0);
		expect(unavail.stdout).toContain("status: unavailable");
		expect(unavail.stdout).toContain("gh not installed");

		const stub = makeTempStub(`
			process.stderr.write("network timeout\\n");
			process.exit(1);
		`);
		const broken = runCliSubprocess(["--pr", "42", "--repo", "o/r"], {
			ODIN_GH_SCRIPT: stub,
		});
		expect(broken.status).toBe(1);
		expect(broken.stdout).toBe("");
		expect(broken.stderr).toContain("pr-threads: broken: network timeout");
	});
});
