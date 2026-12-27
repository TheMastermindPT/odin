// tests/record-review.test.mjs: the hook that writes one review line when a reviewer
// hands back or stops (hooks/record-review.mjs), and the packet lines it joins, written by
// `odin packet` and `odin fix-packet`. Lines hold hashes, fixed words and counts only.

import {
	appendFileSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { contractHash } from "../skills/_shared/test-contract.mjs";
import { commit, odin, S1, world } from "./helpers/next-fixtures.mjs";
import {
	CODE,
	handBack,
	hookAtOnce,
	packetIn,
	recorded,
	reportOf,
	reviewsDir,
	row,
	runHook,
	stopped,
	VERIFIER,
} from "./helpers/review-fixtures.mjs";
import { git, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-record-review-");
afterEach(clean);

const OUT = ".odin/evidence/packet.md";

/** A candidate packet of `world`'s s1, and what a reviewer who read it would say. */
const packed = (w, { args = [], candidate = w.Y, out = OUT } = {}) => {
	const run = odin(w.dir, [
		"packet",
		"--mode",
		"candidate",
		"--slice-file",
		S1,
		"--base",
		w.X,
		"--candidate",
		candidate,
		"--out",
		out,
		...args,
	]);
	const text = readFileSync(join(w.dir, out), "utf-8");
	const sha = run.envelope.data.packet_sha256;
	return { run, packet: packetIn(text, sha, candidate) };
};

describe("the packet line", () => {
	it(
		"odin packet names the contract as the proof record does, and nothing readable",
		() => {
			const w = world(temp());
			const { run, packet } = packed(w);
			expect(run.exitCode).toBe(0);
			const [line, ...more] = recorded(w.dir);
			expect(more).toEqual([]);
			expect(line).toEqual({
				schema: 1,
				at: expect.stringMatching(/^\d{4}-.*Z$/),
				kind: "packet",
				mode: "candidate",
				feature: "alpha",
				slice: "parse-v1",
				contract: contractHash(
					readFileSync(join(w.dir, S1), "utf-8"),
					"parse-v1",
				),
				base: w.X,
				commit: w.Y,
				packet_sha256: packet.sha,
				lines: packet.lines,
				last_line_sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
			});
		},
		TIMEOUT,
	);

	it(
		"no line for another mode or a packet for another model",
		() => {
			const w = world(temp());
			odin(w.dir, ["packet", "--mode", "build", "--slice-file", S1]);
			packed(w, { args: ["--for-cross"] });
			expect(recorded(w.dir)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a record that cannot be written is told and the packet is still built",
		() => {
			const w = world(temp());
			mkdirSync(join(reviewsDir(w.dir), ".."), { recursive: true });
			writeFileSync(reviewsDir(w.dir), "a file\n");
			const { run } = packed(w);
			expect(run.exitCode).toBe(0);
			expect(run.envelope.diagnostics.join("\n")).toMatch(
				/^packet not recorded: /m,
			);
		},
		TIMEOUT,
	);

	it(
		"odin fix-packet names its full packet and the commit before the fix",
		() => {
			const w = world(temp());
			const prior = w.Y;
			const candidate = commit(
				w.dir,
				"src/a.mjs",
				"export const a = 1;\n",
				"fix",
			);
			const { packet } = packed(w, { candidate });
			put(
				w.dir,
				".odin/evidence/review-1.md",
				`| source | plan-loc | codebase-loc | severity | dimension | finding | recommendation | resolution |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n| code | s1 | \`src/a.mjs:1\` | blocker | code-quality | x | y | fixed: z |\n`,
			);
			const fix = odin(w.dir, [
				"fix-packet",
				"--mode",
				"candidate",
				"--full",
				OUT,
				"--findings",
				".odin/evidence/review-1.md",
				"--prior",
				prior,
				"--candidate",
				"HEAD",
				"--out",
				".odin/evidence/fix.md",
			]);
			expect(fix.envelope.data.packet).toBe("fix");
			expect(recorded(w.dir).at(-1)).toMatchObject({
				kind: "fix-packet",
				mode: "candidate",
				commit: candidate,
				prior_commit: prior,
				packet_sha256: fix.envelope.data.packet_sha256,
				full_packet_sha256: packet.sha,
			});
		},
		TIMEOUT,
	);
});

describe("the review line", () => {
	it(
		"a hand-back is recorded once, though the agent's stop comes after it",
		() => {
			const w = world(temp());
			const { packet } = packed(w);
			const report = reportOf(CODE, packet, {
				rows: [row("concern", "SECRET-FINDING")],
				concerns: 1,
				needsRun: 1,
			});
			const event = handBack(w.dir, CODE, report);
			expect(runHook(w.dir, event)).toEqual({
				status: 0,
				stdout: "",
				stderr: "",
			});
			const transcript = put(
				w.dir,
				"t.jsonl",
				`${JSON.stringify({
					type: "assistant",
					message: {
						content: [
							{
								type: "tool_use",
								name: "SubagentHandback",
								input: { message: report },
							},
						],
					},
				})}\n`,
			);
			runHook(w.dir, {
				...stopped(w.dir, CODE, "Done."),
				agent_transcript_path: transcript,
			});
			const [, ...reviews] = recorded(w.dir);
			expect(reviews).toEqual([
				{
					schema: 1,
					at: expect.any(String),
					kind: "review",
					role: CODE,
					agent_id: `agent-${CODE}`,
					via: "hand-back",
					packet_sha256: packet.sha,
					mode: "candidate",
					candidate: w.Y,
					read: "full",
					result: "read",
					doubt: null,
					inspection: "complete",
					blockers: 0,
					concerns: 1,
					suggestions: 0,
					needs_run: 1,
					open_choices: 0,
					small_choices: null,
				},
			]);
			expect(JSON.stringify(reviews)).not.toMatch(/SECRET|src\/a/);
		},
		TIMEOUT,
	);

	it(
		"an agent that ends in plain text is recorded at its stop, from any worktree folder",
		() => {
			const w = world(temp());
			const { packet } = packed(w);
			const event = stopped(
				join(w.dir, "tests"),
				VERIFIER,
				reportOf(VERIFIER, packet, { blockers: 1 }),
			);
			runHook(w.dir, event);
			expect(recorded(w.dir).at(-1)).toMatchObject({
				role: VERIFIER,
				via: "stop",
				read: "full",
				blockers: 1,
			});
		},
		TIMEOUT,
	);

	it.each([
		["a retry of an agent with no id", stopped, null],
		["a retry of an agent that ended in plain text before", stopped, "a1"],
		["a retry of an agent that handed back before", handBack, "a1"],
	])(
		"%s is recorded, though its first report said the same",
		(_, first, agent) => {
			const w = world(temp());
			const { packet } = packed(w);
			const report = reportOf(CODE, packet);
			runHook(w.dir, first(w.dir, CODE, report, agent));
			runHook(w.dir, stopped(w.dir, CODE, "I stopped early.", agent));
			runHook(w.dir, stopped(w.dir, CODE, report, agent));
			expect(
				recorded(w.dir)
					.slice(1)
					.map((r) => r.result),
			).toEqual(["read", "no-result-line", "read"]);
		},
		TIMEOUT,
	);

	it(
		"a report on no known packet, with no result line or no text, proves nothing",
		() => {
			const w = world(temp());
			const { packet } = packed(w);
			const strange = { ...packet, sha: "b".repeat(64) };
			runHook(w.dir, handBack(w.dir, CODE, reportOf(CODE, strange)));
			// With no result line, a known commit in the text tells what it is of.
			const named = `Commit ${w.Y.slice(0, 7)}.\n\n${row("blocker")}`;
			runHook(w.dir, handBack(w.dir, CODE, named));
			runHook(w.dir, handBack(w.dir, CODE, undefined));
			expect(
				recorded(w.dir)
					.slice(1)
					.map((r) => [r.candidate, r.read, r.result, r.doubt]),
			).toEqual([
				[w.Y, "unknown-packet", "read", null],
				[w.Y, "unknown-packet", "no-result-line", "blocker"],
				[null, "unknown-packet", "no-result-line", null],
			]);
		},
		TIMEOUT,
	);

	it(
		"hooks at once in a linked worktree lose no line",
		async () => {
			const w = world(temp());
			const { packet } = packed(w);
			git(w.dir, "switch", "-q", "main");
			const linked = join(temp(), "wt");
			git(w.dir, "worktree", "add", "-q", linked, "feat/s1");
			const agents = Array.from({ length: 8 }, (_, i) => `a${i}`);
			const report = reportOf(CODE, packet);
			await Promise.all(
				agents.map((id) =>
					hookAtOnce(linked, handBack(linked, CODE, report, id)),
				),
			);
			const reviews = recorded(w.dir).filter((r) => r.kind === "review");
			expect(reviews.map((r) => r.agent_id).sort()).toEqual(agents);
			expect(reviews.every((r) => r.read === "full")).toBe(true);
		},
		TIMEOUT,
	);

	it(
		"other agents, other tools and other plugins write nothing",
		() => {
			const w = world(temp());
			const event = handBack(w.dir, CODE, "It is fine.");
			runHook(w.dir, { ...event, agent_type: "Explore" });
			runHook(w.dir, { ...event, agent_type: `other:${CODE}` });
			runHook(w.dir, { ...event, tool_name: "Read" });
			runHook(w.dir, { ...event, agent_type: undefined });
			expect(recorded(w.dir)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a failure is one line on stderr and exit 0, and outside a repository nothing",
		() => {
			const w = world(temp());
			mkdirSync(join(reviewsDir(w.dir), ".."), { recursive: true });
			writeFileSync(reviewsDir(w.dir), "a file\n");
			const failed = runHook(w.dir, handBack(w.dir, CODE, "x"));
			expect(failed).toMatchObject({ status: 0, stdout: "" });
			expect(failed.stderr).toMatch(
				/^\[odin-hook\] review not recorded: .+\n$/,
			);
			expect(runHook(w.dir, "{ torn")).toMatchObject({ status: 0, stdout: "" });
			const out = temp();
			expect(runHook(out, handBack(out, CODE, "x"))).toEqual({
				status: 0,
				stdout: "",
				stderr: "",
			});
		},
		TIMEOUT,
	);

	it(
		"a torn line before it never swallows the review",
		() => {
			const w = world(temp());
			const { packet } = packed(w);
			const [name] = readdirSync(reviewsDir(w.dir));
			const shard = join(reviewsDir(w.dir), name);
			appendFileSync(shard, '\n{"schema":1,"kind":"rev');
			runHook(w.dir, handBack(w.dir, CODE, reportOf(CODE, packet)));
			const last = readFileSync(shard, "utf-8").trimEnd().split("\n").at(-1);
			expect(JSON.parse(last)).toMatchObject({ kind: "review", read: "full" });
		},
		TIMEOUT,
	);
});
