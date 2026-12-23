// tests/odin-status-all.test.mjs — `odin status --all` (W3c S3 T3): one row per worktree
// `git worktree list` names, none ever left out (a bare or prunable one, or one that
// cannot be read, is `unknown (<why>)`), each with who it waits on, how far it is
// behind its base (offline: `@{upstream}`, else origin/HEAD, else main, always named)
// and whether its dirty files would block a rebase; then the fleet checks (write-set
// overlaps between branch-owned slices, intent drift between worktrees with their own
// `.odin/`). `--all` with `--brief` is a broken call. It writes nothing: the file trees
// and git state are unchanged and every git command it runs is a read.

import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { contentHashOf } from "../skills/_shared/approval-match.mjs";
import { cycleShardPath } from "../skills/_shared/cycles.mjs";
import { runCli } from "../src/cli.ts";
import { validate } from "./helpers/json-schema.ts";
import { runOdin } from "./helpers/odin.ts";
import {
	commonDirOf,
	featureFile,
	git,
	gitDirOf,
	ignoredOdinRepo,
	initRepo,
	put,
	status,
	temps,
} from "./helpers/status.mjs";
import { gitState, gitTraceCommands, tree } from "./helpers/status-trace.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const CYCLE_HOOK = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"hooks",
	"record-cycle-event.mjs",
);
const { temp, clean } = temps("odin-status-all-");
afterEach(clean);

const all = (cwd) => status(cwd, ["--all"]);
const rowAt = (data, path) => data.worktrees.find((w) => w.path === path);

/** A main checkout with a gitignored `.odin/` holding features alpha (feat/a) and beta
    (feat/b), each with one slice writing `src/shared.ts`, and worktrees a and b. */
const fleet = () => {
	const dir = temp();
	const main = ignoredOdinRepo(dir);
	featureFile(main, "alpha", "intent.md", { id: "intent", branch: "feat/a" });
	featureFile(main, "alpha", "slices/01-s1.md", {
		id: "s1",
		branch: "feat/a",
		writes: ["src/shared.ts", "src/a.ts", "src/*.ts"],
	});
	featureFile(main, "beta", "intent.md", { id: "intent", branch: "feat/b" });
	featureFile(main, "beta", "slices/01-s1.md", {
		id: "s1",
		branch: "feat/b",
		writes: ["src/shared.ts", "src/b.ts"],
	});
	const a = `${dir}/a`;
	const b = `${dir}/b`;
	git(main, "worktree", "add", "-q", "-b", "feat/a", a);
	git(main, "worktree", "add", "-q", "-b", "feat/b", b);
	return { dir, main, a, b };
};

/** An ask marker as the cycle hook stores it. */
const ask = (common, name, marker) =>
	put(common, `odin/asks/${name}.json`, JSON.stringify(marker));

/** One dated cycle record of session `s` in the shard of `worktree`. */
const cycleAt = (common, worktree, branch, time) => {
	const file = cycleShardPath(common, worktree);
	mkdirSync(dirname(file), { recursive: true });
	appendFileSync(
		file,
		`${JSON.stringify({ v: 1, time, branch, session: "s", event: "stage", stage: "implement" })}\n`,
	);
};

describe("odin status --all: rows", () => {
	it(
		"pin 3: with only main, it is compared against main, and the ref is named",
		() => {
			const main = initRepo(`${temp()}/main`);
			const { exitCode, envelope } = all(main);
			expect(exitCode).toBe(0);
			const { data } = envelope;
			expect(data.worktrees).toHaveLength(1);
			expect(data.worktrees[0]).toMatchObject({
				path: main,
				branch: "main",
				state: "ok",
				behind_base: {
					status: "ok",
					ref: "main",
					behind: 0,
					changed: [],
					note: "fetch to see newer remote changes",
				},
				rebase: { status: "ready" },
				dirty: { changed: 0, untracked: 0 },
			});
			expect(data.lines[0]).toContain("behind main by 0");
		},
		TIMEOUT,
	);

	it(
		"pins 4 and 5: a dirty file the target also changed blocks a rebase (a rename's old name too); one it did not leaves it ready",
		() => {
			const dir = temp();
			const main = initRepo(`${dir}/main`);
			put(main, "g0.txt", "g0");
			git(main, "add", "-A");
			git(main, "commit", "-q", "-m", "g0");
			for (const name of ["b", "c", "d"])
				git(
					main,
					"worktree",
					"add",
					"-q",
					"-b",
					`feat/${name}`,
					`${dir}/${name}`,
				);
			put(main, "f.txt", "main moved on");
			put(main, "g0.txt", "g0 moved on");
			put(main, ".odin/decisions/log/x.md", "d");
			git(main, "add", "-A");
			git(main, "commit", "-q", "-m", "main moves");
			put(`${dir}/b`, "f.txt", "dirty in b");
			put(`${dir}/c`, "h.txt", "untracked, not on main");
			git(`${dir}/d`, "mv", "g0.txt", "renamed.txt");
			const { data } = all(main).envelope;
			const b = rowAt(data, `${dir}/b`);
			expect(b.behind_base).toMatchObject({
				status: "ok",
				ref: "main",
				behind: 1,
				changed: [".odin/decisions/log/x.md"],
			});
			expect(b.rebase).toEqual({ status: "blocked", files: ["f.txt"] });
			expect(rowAt(data, `${dir}/c`).rebase).toEqual({ status: "ready" });
			expect(rowAt(data, `${dir}/d`).rebase).toEqual({
				status: "blocked",
				files: ["g0.txt"],
			});
			expect(data.lines.join("\n")).toContain("rebase blocked (f.txt)");
		},
		TIMEOUT,
	);

	it(
		"pin 6: a prunable, a bare, an unborn and a detached worktree are each kept",
		() => {
			const dir = temp();
			const main = initRepo(`${dir}/main`);
			git(main, "worktree", "add", "-q", "-b", "feat/gone", `${dir}/gone`);
			rmSync(`${dir}/gone`, { recursive: true, force: true });
			git(main, "worktree", "add", "-q", "--detach", `${dir}/det`);
			git(
				main,
				"worktree",
				"add",
				"-q",
				"--orphan",
				"-b",
				"feat/new",
				`${dir}/new`,
			);
			const { exitCode, envelope } = all(main);
			expect(exitCode).toBe(0);
			const { data } = envelope;
			expect(data.worktrees.map((w) => w.path)).toEqual([
				main,
				`${dir}/det`,
				`${dir}/gone`,
				`${dir}/new`,
			]);
			expect(rowAt(data, `${dir}/gone`)).toMatchObject({
				branch: "feat/gone",
				state: "unknown (prunable)",
				next: null,
			});
			expect(rowAt(data, `${dir}/det`)).toMatchObject({
				branch: "(detached)",
				state: "ok",
			});
			expect(rowAt(data, `${dir}/new`)).toMatchObject({
				branch: "feat/new",
				head: null,
				state: "ok",
				behind_base: { status: "unknown", reason: "no commit yet" },
				rebase: { status: "unknown" },
			});
			expect(data.lines.some((l) => l.includes("unknown (prunable)"))).toBe(
				true,
			);

			const bareDir = temp();
			const src = initRepo(`${bareDir}/src`);
			git(bareDir, "clone", "-q", "--bare", src, `${bareDir}/bare.git`);
			git(`${bareDir}/bare.git`, "worktree", "add", "-q", `${bareDir}/wt1`);
			const bare = all(`${bareDir}/wt1`).envelope.data;
			expect(bare.worktrees.map((w) => w.state)).toEqual([
				"unknown (bare)",
				"ok",
			]);
		},
		TIMEOUT,
	);
});

describe("odin status --all: waiting on", () => {
	it(
		"pin 2: an open ask in b, newer than its session's last record, is human; elsewhere it is not",
		() => {
			const { main, a, b } = fleet();
			const common = commonDirOf(main);
			const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
			cycleAt(common, b, "feat/b", hourAgo);
			cycleAt(common, a, "feat/a", hourAgo);
			ask(common, "toolu_1", {
				at: Date.now() - 120_000,
				session_id: "s",
				worktree: b,
				branch: "feat/b",
			});
			ask(common, "toolu_old", {
				at: Date.now() - 7_200_000,
				session_id: "s",
				worktree: a,
			});
			ask(common, "toolu_none", { at: Date.now() });
			const { data } = all(main).envelope;
			expect(rowAt(data, b).waiting_on).toMatchObject({ who: "human" });
			expect(rowAt(data, a).waiting_on.who).not.toBe("human");
			expect(rowAt(data, main).waiting_on.who).not.toBe("human");
			expect(data.lines.join("\n")).toMatch(
				/waiting on human \(asked 2m ago\)/,
			);
		},
		TIMEOUT,
	);

	it(
		"W4e A: an edit the cycle hook records for the asking session after its ask is activity, so the ask is answered",
		() => {
			const { main, b } = fleet();
			const common = commonDirOf(main);
			cycleAt(
				common,
				b,
				"feat/b",
				new Date(Date.now() - 3_600_000).toISOString(),
			);
			ask(common, "toolu_1", {
				at: Date.now() - 120_000,
				session_id: "s",
				worktree: b,
			});
			expect(rowAt(all(main).envelope.data, b).waiting_on.who).toBe("human");
			put(b, "src/b.ts", "export const b = 1;\n");
			const hook = spawnSync(process.execPath, [CYCLE_HOOK], {
				input: JSON.stringify({
					hook_event_name: "PostToolUse",
					tool_name: "Write",
					session_id: "s",
					cwd: b,
					tool_input: { file_path: `${b}/src/b.ts` },
					tool_response: {},
				}),
				encoding: "utf-8",
				timeout: 10_000,
			});
			expect(hook.stdout).toBe("");
			expect(rowAt(all(main).envelope.data, b).waiting_on.who).not.toBe(
				"human",
			);
		},
		TIMEOUT,
	);

	it(
		"an ask older than its session's last stage is answered; a corrupt marker is a diagnostic",
		() => {
			const { main, b } = fleet();
			const common = commonDirOf(main);
			cycleAt(common, b, "feat/b", new Date().toISOString());
			ask(common, "toolu_1", {
				at: Date.now() - 600_000,
				session_id: "s",
				worktree: b,
			});
			put(common, "odin/asks/toolu_bad.json", "{not json");
			const { envelope } = all(main);
			expect(rowAt(envelope.data, b).waiting_on.who).not.toBe("human");
			expect(envelope.diagnostics).toEqual(
				expect.arrayContaining([expect.stringMatching(/toolu_bad\.json/)]),
			);
		},
		TIMEOUT,
	);

	it(
		"a pending handoff waits on the lead, a file to approve on the human",
		() => {
			const { main, a, b } = fleet();
			const intent = `${main}/.odin/artifacts/features/beta/intent.md`;
			put(
				gitDirOf(a),
				"odin/handoff.json",
				JSON.stringify({
					v: 1,
					next: "/odin:implement",
					time: "2026-11-20T10:00:00Z",
					branch: "feat/a",
					artifact: null,
				}),
			);
			writeFileSync(
				intent,
				readFileSync(intent, "utf-8").replace("in-progress", "in-review"),
			);
			const { data } = all(main).envelope;
			expect(rowAt(data, a).waiting_on).toMatchObject({ who: "lead" });
			expect(rowAt(data, b).next.action).toBe("approve");
			const file = ".odin/artifacts/features/beta/intent.md";
			expect(rowAt(data, b).waiting_on).toEqual({
				who: "human",
				reason: `approve ${file}`,
			});
			expect(data.lines.join("\n")).toContain(
				`waiting on human (approve ${file})`,
			);
			// `odin next` in that worktree names the same person.
			const next = JSON.parse(runCli(["next"], { cwd: b }).text);
			expect(next.data).toMatchObject({ who: "human" });
		},
		TIMEOUT,
	);
});

describe("odin status --all: fleet checks", () => {
	it(
		"pin 7: two branch-owned slices writing one concrete file is an overlap line",
		() => {
			const { main, a, b } = fleet();
			const { data } = all(main).envelope;
			expect(data.fleet.overlaps).toEqual([
				{
					worktrees: [a, b],
					slices: [
						".odin/artifacts/features/alpha/slices/01-s1.md",
						".odin/artifacts/features/beta/slices/01-s1.md",
					],
					paths: ["src/shared.ts"],
				},
			]);
			expect(data.lines.at(-1)).toMatch(/^fleet: 3 worktrees/);
			expect(data.lines.at(-1)).toContain("overlap: src/shared.ts");
		},
		TIMEOUT,
	);

	it(
		"a write-set token not read as a file is named on its row's path",
		() => {
			const { main, a } = fleet();
			featureFile(main, "alpha", "slices/01-s1.md", {
				id: "s1",
				branch: "feat/a",
				writes: ["src/shared.ts", "load()"],
			});
			expect(all(main).envelope.diagnostics).toContain(
				`${a}: write-set of .odin/artifacts/features/alpha/slices/01-s1.md: not read as a file: \`load()\` (put each file on its own list item)`,
			);
		},
		TIMEOUT,
	);

	it(
		"two worktrees with their own intent.md of one feature, different, is brief drift",
		() => {
			const dir = temp();
			const main = initRepo(`${dir}/main`);
			git(main, "worktree", "add", "-q", "-b", "feat/a", `${dir}/a`);
			git(main, "worktree", "add", "-q", "-b", "feat/b", `${dir}/b`);
			const one = featureFile(`${dir}/a`, "alpha", "intent.md", {
				id: "intent",
				branch: "feat/a",
			});
			const two = featureFile(`${dir}/b`, "alpha", "intent.md", {
				id: "intent-revised",
				branch: "feat/b",
			});
			expect(contentHashOf(readFileSync(one, "utf-8"))).not.toBe(
				contentHashOf(readFileSync(two, "utf-8")),
			);
			const { data } = all(main).envelope;
			expect(data.fleet.drift).toEqual([
				{ feature: "alpha", worktrees: [`${dir}/a`, `${dir}/b`] },
			]);
			expect(data.lines.at(-1)).toContain("brief drift: alpha");
		},
		TIMEOUT,
	);
});

describe("odin status: a broken read never reads clean (W3 F3b B3)", () => {
	it(
		"Q78: --all keeps each worktree's read diagnostics, on its row's path",
		() => {
			const { main, a } = fleet();
			const { envelope } = all(main);
			expect(
				envelope.diagnostics.filter((d) =>
					d.startsWith(`${a}: .odin/ read from the main checkout `),
				),
			).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"Q79: an ask whose cycle log is unreadable is unknown, never waiting on a human",
		() => {
			const { main, b } = fleet();
			const common = commonDirOf(main);
			ask(common, "toolu_1", { at: Date.now() - 60_000, worktree: b });
			mkdirSync(cycleShardPath(common, b), { recursive: true });
			const { envelope } = all(main);
			expect(rowAt(envelope.data, b).waiting_on).toMatchObject({
				who: "unknown",
			});
			expect(rowAt(envelope.data, b).waiting_on.reason).toMatch(
				/cycle log unreadable/,
			);
		},
		TIMEOUT,
	);

	it(
		"Q77: a broken shard read names the shard, not the legacy cycles.jsonl",
		() => {
			const { main, b } = fleet();
			const shard = cycleShardPath(commonDirOf(main), b);
			mkdirSync(shard, { recursive: true });
			const plain = status(b).envelope;
			const name = shard.split(/[\\/]/).at(-1);
			const broken = plain.diagnostics.filter((d) =>
				d.includes("cannot read the cycle log"),
			);
			expect(broken).toHaveLength(1);
			expect(broken[0]).toContain(name);
			expect(broken[0]).not.toMatch(/^\S*cycles\.jsonl:/);
		},
		TIMEOUT,
	);
});

describe("odin status --all: calls, schema and writes", () => {
	it(
		"pin 11: --all with --brief is a broken call, exit 2",
		() => {
			const main = initRepo(`${temp()}/main`);
			const { exitCode, envelope } = status(main, ["--all", "--brief"]);
			expect(exitCode).toBe(2);
			expect(envelope.status).toBe("broken");
			expect(envelope.diagnostics[0]).toMatch(/--all and --brief/);
			expect(envelope.diagnostics).toContain(
				"usage: odin status [--all | --brief | --resolve [<slice>]]",
			);
		},
		TIMEOUT,
	);

	it(
		"pin 13: --schema validates the plain, --all, --brief and broken envelopes",
		() => {
			const schema = runOdin(["status", "--schema"]).json();
			const { main, b } = fleet();
			put(b, "dirty.txt", "x");
			const envelopes = [
				status(main).envelope,
				all(main).envelope,
				status(b, ["--brief"]).envelope,
				status(initRepo(`${temp()}/u`, { unborn: true }), ["--brief"]).envelope,
				status(temp(), ["--all"]).envelope,
				status(main, ["--all", "--brief"]).envelope,
			];
			for (const envelope of envelopes)
				expect(validate(envelope, schema), envelope.summary).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"pin 12: --all and --brief write nothing, and every git command they run is a read",
		() => {
			const { dir, main, a, b } = fleet();
			put(b, "dirty.txt", "x");
			put(gitDirOf(a), "odin/handoff.json", "{");
			const files = tree(dir);
			const before = [main, a, b].map(gitState);
			const commands = [
				...gitTraceCommands(["status", "--all"], main, temp()),
				...gitTraceCommands(["status", "--brief"], b, temp()),
			];
			expect(tree(dir)).toEqual(files);
			expect([main, a, b].map(gitState)).toEqual(before);
			const allowed = [
				/^rev-parse\b/,
				/^symbolic-ref\b/,
				/^log\b/,
				/^status\b/,
				/^worktree list\b/,
				/^rev-list\b/,
				/^merge-base\b/,
				/^diff --name-only\b/,
				// decision-home.ts: is the decision log gitignored here (a read)
				/^check-ignore -q --no-index -- \.odin\/decisions\/log\/probe\.md$/,
			];
			expect(commands.length).toBeGreaterThan(0);
			expect(commands.filter((c) => !allowed.some((re) => re.test(c)))).toEqual(
				[],
			);
		},
		TIMEOUT,
	);
});
