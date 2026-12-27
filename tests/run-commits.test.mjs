// tests/run-commits.test.mjs: the commits of a session of `odin run` are those that git told
// it (src/run-commits.ts), and the run log keeps them. What follows from it for a trial that
// is dropped is in odin-run-branches.test.mjs. The real `claude` is never called.

import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { commitsTold } from "../src/run-commits.ts";
import { RunLog } from "../src/run-log.ts";
import { readRepo } from "../src/status-git.ts";
import { atCall, run, twoWorktrees } from "./helpers/run-window.mjs";
import { temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const { temp, clean } = temps("odin-run-commits-");
afterEach(clean);

const back = (content, parent_tool_use_id = null) => ({
	type: "user",
	parent_tool_use_id,
	message: { content: [{ type: "tool_result", content }] },
});

describe("the commits that git told a session", () => {
	it.each([
		["one", "[feat/s1 abc1234] s1\n 1 file changed\n", ["abc1234"]],
		[
			"the first of a repository",
			"[main (root-commit) abc1234] s1",
			["abc1234"],
		],
		["one on no branch", "[detached HEAD abc1234def] s1", ["abc1234def"]],
		[
			"two in one command, in parts",
			[{ type: "text", text: "ok\n[a abc1234] x\n[a def5678] y" }],
			["abc1234", "def5678"],
		],
		["a list of commits", "abc1234 s1\ndef5678 [a] s2\n", []],
	])("%s", (_, content, ids) => {
		expect(commitsTold(back(content))).toEqual(ids);
		expect(commitsTold(back(content, "agent-call"))).toEqual(ids);
	});

	it("are none in what the session itself says", () => {
		const content = [{ type: "text", text: "[a abc1234] x" }];
		expect(commitsTold({ type: "assistant", message: { content } })).toEqual(
			[],
		);
		expect(commitsTold({ type: "result" })).toEqual([]);
	});

	it(
		"are in the run log at the end of its turn",
		() => {
			const w = twoWorktrees(temp());
			const during = [
				atCall(w, 1, () => {
					w.claude.print(back("[feat/s1 abc1234] s1"));
					w.claude.end();
				}),
			];
			run(w, ["--max-steps", "1"], { during });
			const { file } = new RunLog(readRepo(w.dir));
			const lines = readFileSync(file, "utf-8").trim().split("\n");
			const ends = lines.map(JSON.parse).filter((l) => l.event === "ended");
			expect(ends.map(({ commits }) => commits)).toEqual([["abc1234"]]);
		},
		scaled(120_000),
	);
});
