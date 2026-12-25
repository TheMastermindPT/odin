// odin-cross.test.ts — `odin cross run`: a second opinion from a headless CLI (agy) on a
// packet, in a throwaway detached worktree at the reviewed revision. The other model here
// is always tests/fixtures/cross/fake-agy.mjs on a test PATH: no test ever calls a model.
// Pinned: a valid review is normalised; a model that changes the worktree (a file, a
// commit) is broken; a known sign-in failure is unavailable and points to the T3 path,
// any other failure is broken; no agy is unavailable; a timeout is broken and the
// worktree still goes; a packet or a prompt with a secret is blocked before anything
// runs; cross-model review is off without `review.cross`; the packet reaches the model
// by a repository-free relative path, never on argv nor inside the worktree; agy always
// gets a print timeout, plan mode and the sandbox, never --disable-slash-commands, and a
// stdin of the null device; a cleanup failure is only a diagnostic. `--base` (review
// only, a commit) puts `git diff <base> <rev>` beside the packet as diff.patch, gated
// like the packet, and the prompt names it; the prompt always says there is no shell.

import {
	existsSync,
	mkdirSync,
	readdirSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { isAbsolute, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { crossCommand } from "../src/cross.ts";
import { DRIVERS } from "../src/cross-drivers.ts";
import { gatePacket } from "../src/cross-gate.ts";
import { answerSchemaFile } from "../src/cross-result.ts";
import {
	callCross,
	cleanupCrossFixtures,
	crossRepo,
	finding,
} from "./helpers/cross.ts";
import { runOdin } from "./helpers/odin.ts";
import { scaled } from "./helpers/timeout.mjs";

const TEST_TIMEOUT = scaled(60_000);
const T3_POINTER = "use the T3 delegate_task path and odin cross ingest";

afterEach(() => {
	cleanupCrossFixtures();
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

const reviewArgs = (r: ReturnType<typeof crossRepo>, ...extra: string[]) => [
	"run",
	"--role",
	"review",
	"--packet",
	r.files.packet,
	"--rev",
	r.rev,
	...extra,
];

/** The run folders left under `<git-common-dir>/odin/cross`. */
const runFolders = (r: ReturnType<typeof crossRepo>): string[] => {
	const root = join(r.commonDir(), "odin", "cross");
	return existsSync(root) ? readdirSync(root) : [];
};

/** The value after `name` in `argv`. */
const flagOf = (argv: readonly string[], name: string) =>
	argv[argv.indexOf(name) + 1];

describe("odin cross run with agy", () => {
	it(
		"a valid agy review is acceptable and normalised, and the worktree is gone after",
		() => {
			const r = crossRepo();
			r.answer({ findings: [finding("F1"), finding("F2")] });
			const { status, env } = callCross(reviewArgs(r), r.dir, r.env());
			expect(status).toBe(0);
			expect(env.command).toBe("cross");
			expect(env.verdict).toBe("acceptable");
			expect(env.data).toEqual({
				role: "review",
				driver: "agy",
				provider: "agy",
				model: "default",
				rev: r.rev,
				schema_version: 1,
				findings: [
					{ ...finding("F1"), ingest_status: "ok" },
					{ ...finding("F2"), ingest_status: "ok" },
				],
				rejected_count: 0,
			});
			expect(r.worktrees()).toHaveLength(1);
			expect(runFolders(r)).toEqual([]);
			expect(existsSync(join(r.commonDir(), "odin", "peer"))).toBe(false);
		},
		TEST_TIMEOUT,
	);

	it(
		"agy runs read-only and sandboxed in the worktree at the revision; the packet comes by path, never argv",
		() => {
			const r = crossRepo();
			r.answer({ findings: [] });
			writeFileSync(
				r.files.packet,
				`# Review packet\n\nPACKET-BODY-MARK ${"x".repeat(4000)}\n`,
			);
			const { env } = callCross(
				reviewArgs(r, "--model", "m-1", "--effort", "high"),
				r.dir,
				r.env(),
			);
			expect(env.verdict).toBe("acceptable");
			expect(env.data).toMatchObject({ model: "m-1", findings: [] });
			const log = r.agyLog();
			expect(log.packetRead).toBe(true);
			expect(log.prompt.length).toBeLessThan(600);
			expect(log.prompt).not.toContain("\n");
			expect(log.argv.join(" ")).not.toContain("PACKET-BODY-MARK");
			const wt = log.cwd.replaceAll("\\", "/");
			const packet = String(log.packetPath).replaceAll("\\", "/");
			expect(wt).toMatch(/\/odin\/cross\/[^/]+\/wt$/);
			expect(packet.startsWith(`${wt}/`)).toBe(false);
			expect(packet.startsWith(wt.replace(/\/wt$/, "/in/"))).toBe(true);
			const flag = (name: string) => flagOf(log.argv, name);
			expect(flag("--output-format")).toBe("json");
			expect(flag("--mode")).toBe("plan");
			expect(log.argv).toContain("--sandbox");
			expect(flag("--model")).toBe("m-1");
			expect(flag("--effort")).toBe("high");
			expect(flag("--print-timeout")).toBe("2400s");
			// --disable-slash-commands turns plan mode off (agy 1.5.18 warns so); stdin is
			// "ignore", so a sign-in prompt meets EOF at once instead of the timeout.
			expect(log.argv).not.toContain("--disable-slash-commands");
			expect(log.stdinNull).toBe(true);
			expect(String(flag("--json-schema")).replaceAll("\\", "/")).toMatch(
				/\/in\/review-answer\.schema\.json$/,
			);
			expect(isAbsolute(String(flag("--json-schema")))).toBe(true);
			expect(isAbsolute(String(flag("--add-dir")))).toBe(true);
		},
		TEST_TIMEOUT,
	);

	it(
		"the prompt names the packet and schema relative to the worktree: no absolute path, no user name",
		() => {
			vi.stubEnv("ODIN_PRIVATE_TERMS", "");
			const r = crossRepo();
			r.answer({ options: [], fewer_than_two_reason: "one seam" });
			const scoutArgs = reviewArgs(r).map((a) =>
				a === "review" ? "scout" : a,
			);
			callCross(scoutArgs, r.dir, r.env());
			const log = r.agyLog();
			const { prompt } = log;
			expect(log.packetRead).toBe(true);
			expect(prompt).toContain("../in/packet.md");
			expect(prompt).toContain("../in/scout-answer.schema.json");
			expect(prompt).not.toMatch(/(?:^|[\s"'`(])(?:[A-Za-z]:[\\/]|\/)/);
			expect(prompt).not.toContain(r.io);
			expect(prompt).not.toContain(r.dir);
			expect(gatePacket("prompt", prompt)).toEqual([]);
			const name = userInfo().username;
			expect(prompt).not.toMatch(new RegExp(`\\b${name}\\b`, "i"));
		},
		TEST_TIMEOUT,
	);

	it(
		"--timeout reaches agy as --print-timeout in whole seconds, rounded up",
		() => {
			const r = crossRepo();
			r.answer({ findings: [] });
			callCross(reviewArgs(r, "--timeout", "2500"), r.dir, r.env());
			expect(flagOf(r.agyLog().argv, "--print-timeout")).toBe("3s");
		},
		TEST_TIMEOUT,
	);

	it.each([
		["write", "a file in the worktree"],
		["commit", "a commit with a clean status (HEAD moved)"],
	])(
		"a model that leaves %s is broken: cross model changed the worktree",
		(mode) => {
			const r = crossRepo();
			r.answer({ findings: [finding("F1")] });
			const { status, env } = callCross(
				reviewArgs(r),
				r.dir,
				r.env({ FAKE_AGY_MODE: mode }),
			);
			expect(status).toBe(2);
			expect(env.verdict).toBe("broken");
			expect(env.summary).toMatch(/cross model changed the worktree/);
			expect(r.worktrees()).toHaveLength(1);
		},
		TEST_TIMEOUT,
	);

	it(
		"a known agy sign-in failure is unavailable, pointing to the T3 path",
		() => {
			const r = crossRepo();
			const { status, env } = callCross(
				reviewArgs(r),
				r.dir,
				r.env({ FAKE_AGY_MODE: "auth" }),
			);
			expect(status).toBe(0);
			expect(env.verdict).toBe("uncertain");
			expect(env.summary).toMatch(/^unavailable: /);
			expect(env.summary).toContain(T3_POINTER);
			expect(env.data).toMatchObject({ role: "review" });
			expect(r.worktrees()).toHaveLength(1);
		},
		TEST_TIMEOUT,
	);

	it.each([
		["fail", /agy failed \(exit 1\)/],
		["garbage", /agy output is not the documented JSON/],
	])(
		"agy %s is broken, never unavailable",
		(mode, why) => {
			const r = crossRepo();
			const { status, env } = callCross(
				reviewArgs(r),
				r.dir,
				r.env({ FAKE_AGY_MODE: mode }),
			);
			expect(status).toBe(2);
			expect(env.verdict).toBe("broken");
			expect(env.summary).toMatch(why);
		},
		TEST_TIMEOUT,
	);

	it(
		"no agy (auto or agy) is unavailable/uncertain with the T3 pointer, never acceptable",
		() => {
			const r = crossRepo({ agy: false });
			for (const driver of ["auto", "agy"]) {
				const { status, env } = callCross(
					reviewArgs(r, "--driver", driver),
					r.dir,
					r.env(),
				);
				expect(status).toBe(0);
				expect(env.verdict).toBe("uncertain");
				expect(env.summary).toBe(`unavailable: agy: not found; ${T3_POINTER}`);
				expect(env.data).toEqual({
					role: "review",
					unavailable: `agy: not found; ${T3_POINTER}`,
					tried: ["agy: not found"],
				});
			}
		},
		TEST_TIMEOUT,
	);

	it(
		"a timeout is broken and the worktree is removed",
		() => {
			const r = crossRepo();
			const { status, env } = callCross(
				reviewArgs(r, "--timeout", String(scaled(3000))),
				r.dir,
				r.env({ FAKE_AGY_MODE: "sleep" }),
			);
			expect(status).toBe(2);
			expect(env.summary).toMatch(/agy timed out after \d+ ms/);
			expect(r.worktrees()).toHaveLength(1);
			expect(runFolders(r)).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a cleanup failure is a diagnostic only: the verdict stands",
		() => {
			const r = crossRepo();
			r.answer({ findings: [finding("F1")] });
			const { status, env } = callCross(
				reviewArgs(r),
				r.dir,
				r.env({ FAKE_AGY_MODE: "lock" }),
			);
			expect(status).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(env.diagnostics.some((d) => d.startsWith("cleanup: "))).toBe(true);
		},
		TEST_TIMEOUT,
	);

	it(
		"run folders older than a day are pruned under odin/cross; a fresh one is kept",
		() => {
			const r = crossRepo();
			r.answer({ findings: [] });
			const root = join(r.commonDir(), "odin", "cross");
			for (const name of ["stale", "fresh"])
				mkdirSync(join(root, name, "in"), { recursive: true });
			const old = new Date(Date.now() - 2 * 24 * 3600 * 1000);
			utimesSync(join(root, "stale"), old, old);
			const { env } = callCross(reviewArgs(r), r.dir, r.env());
			expect(env.verdict).toBe("acceptable");
			expect(runFolders(r)).toEqual(["fresh"]);
		},
		TEST_TIMEOUT,
	);
});

describe("odin cross run before anything spawns", () => {
	it(
		"a packet holding a token is blocked: changes-required, no value echoed, nothing spawned",
		() => {
			const r = crossRepo();
			const token = ["ghp", "_", "A1b2C3d4".repeat(5)].join("");
			writeFileSync(
				r.files.packet,
				`# Packet\n\nfine line\nthe key is ${token}\nsee \`config/.env\`\n`,
			);
			const res = runOdin(["cross", ...reviewArgs(r)], r.dir, r.env());
			expect(res.stdout).not.toContain(token);
			const { status, env } = callCross(reviewArgs(r), r.dir, r.env());
			expect(status).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(env.data).toEqual({
				role: "review",
				blocked: [
					{ file: r.files.packet, line: 4, rule_id: "github-token" },
					{ file: r.files.packet, line: 5, rule_id: "tracked-env-file" },
				],
			});
			expect(r.spawned()).toBe(false);
		},
		TEST_TIMEOUT,
	);

	it(
		"a prompt holding a token is blocked like a packet: changes-required, nothing spawned",
		() => {
			const r = crossRepo();
			// In-process: the test environment only, and a driver that can never reach a
			// real agy, even if the gate let the prompt through.
			for (const [key, value] of Object.entries(r.env()))
				if (/^(?:PATH|LOCALAPPDATA|ODIN_PRIVATE_TERMS|FAKE_AGY_\w+)$/.test(key))
					vi.stubEnv(key, value ?? "");
			const token = ["ghp", "_", "Z9y8X7w6".repeat(5)].join("");
			const agy = DRIVERS.agy;
			if (!agy) throw new Error("no agy driver");
			const never = () => {
				throw new Error("the prompt gate let the prompt through");
			};
			vi.spyOn(agy, "resolve").mockImplementation(never);
			vi.spyOn(agy, "probe").mockImplementation(never);
			vi.spyOn(agy, "run").mockImplementation(never);
			vi.spyOn(agy, "prompt").mockReturnValue(`Read the packet. ${token}`);
			const result = crossCommand.run(reviewArgs(r), { cwd: r.dir });
			expect(result).toMatchObject({
				status: "ok",
				exitCode: 1,
				verdict: "changes-required",
				data: {
					role: "review",
					blocked: [{ file: "agy prompt", line: 1, rule_id: "github-token" }],
				},
			});
			expect(JSON.stringify(result)).not.toContain(token);
			expect(r.spawned()).toBe(false);
		},
		TEST_TIMEOUT,
	);

	it(
		"without review.cross, cross-model review is off and nothing spawns; an explicit --driver with a fresh answer runs",
		() => {
			for (const config of [null, { version: 1 }]) {
				const r = crossRepo({ config });
				r.answer({ findings: [] });
				const { status, env } = callCross(reviewArgs(r), r.dir, r.env());
				expect(status).toBe(0);
				expect(env.verdict).toBe("uncertain");
				expect(env.summary).toBe("unavailable: cross-model review is off");
				expect(r.spawned()).toBe(false);
				r.lastAnswer(Date.now());
				const explicit = callCross(
					reviewArgs(r, "--driver", "agy"),
					r.dir,
					r.env(),
				);
				expect(explicit.env.verdict).toBe("acceptable");
				expect(r.spawned()).toBe(true);
			}
		},
		TEST_TIMEOUT,
	);

	it.each([
		["missing", (r: ReturnType<typeof crossRepo>) => join(r.io, "nope.md")],
		["a folder", (r: ReturnType<typeof crossRepo>) => r.io],
	])(
		"cross off, no --driver, a --packet that is %s is broken, never off",
		(_name, packetOf) => {
			const r = crossRepo({ config: null });
			const args = reviewArgs(r);
			args[args.indexOf("--packet") + 1] = packetOf(r);
			const { status, env } = callCross(args, r.dir, r.env());
			expect(status).toBe(2);
			expect(env.verdict).toBe("broken");
			expect(env.summary).toContain("--packet");
			expect(r.spawned()).toBe(false);
		},
		TEST_TIMEOUT,
	);

	const ASK_FIRST =
		"cross-model review is off: ask the developer before sending to a second model, then run again";

	it.each([
		["no answer", () => undefined],
		[
			"a stale answer",
			(r: ReturnType<typeof crossRepo>) =>
				r.lastAnswer(Date.now() - 16 * 60_000),
		],
		[
			"an all-null answer",
			(r: ReturnType<typeof crossRepo>) => r.lastAnswer(Date.now(), [null]),
		],
	])(
		"cross off, --driver agy, %s: changes-required, nothing spawned, no worktree",
		(_name, setup) => {
			const r = crossRepo({ config: null });
			r.answer({ findings: [] });
			setup(r);
			const { status, env } = callCross(
				reviewArgs(r, "--driver", "agy"),
				r.dir,
				r.env(),
			);
			expect(status).toBe(1);
			expect(env.status).toBe("ok");
			expect(env.verdict).toBe("changes-required");
			expect(env.summary).toBe(ASK_FIRST);
			expect(env.data).toMatchObject({ role: "review", driver: "agy" });
			expect(typeof env.data?.reason).toBe("string");
			expect(r.spawned()).toBe(false);
			expect(r.worktrees()).toHaveLength(1);
			expect(runFolders(r)).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it(
		"cross off, --driver agy, a corrupt last-answer.json is broken, never no answer",
		() => {
			const r = crossRepo({ config: null });
			r.answer({ findings: [] });
			r.lastAnswer(Date.now(), [], "{not json");
			const { status, env } = callCross(
				reviewArgs(r, "--driver", "agy"),
				r.dir,
				r.env(),
			);
			expect(status).toBe(2);
			expect(env.verdict).toBe("broken");
			expect(env.summary).toContain("not JSON");
			expect(r.spawned()).toBe(false);
		},
		TEST_TIMEOUT,
	);

	it(
		"cross on in config runs with no human answer at all (the config is the consent)",
		() => {
			const r = crossRepo();
			r.answer({ findings: [] });
			r.lastAnswer(Date.now(), [], "{not json");
			const { status, env } = callCross(
				reviewArgs(r, "--driver", "agy"),
				r.dir,
				r.env(),
			);
			expect(status).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(r.spawned()).toBe(true);
		},
		TEST_TIMEOUT,
	);

	it(
		"bad calls are broken with the usage",
		() => {
			const r = crossRepo();
			for (const args of [
				[],
				["fly"],
				["run", "--role", "judge", "--packet", r.files.packet, "--rev", r.rev],
				["run", "--role", "review", "--rev", r.rev],
				[...reviewArgs(r), "--driver", "codex"],
				[...reviewArgs(r), "--timeout", "soon"],
				[
					"run",
					"--role",
					"review",
					"--packet",
					r.files.packet,
					"--rev",
					"nope",
				],
			]) {
				const { status, env } = callCross(args, r.dir, r.env());
				expect(status, args.join(" ")).toBe(2);
				expect(env.verdict).toBe("broken");
			}
			expect(r.spawned()).toBe(false);
		},
		TEST_TIMEOUT,
	);
});

/** A second commit on `r` that changes the cap: its id. */
const changeCap = (r: ReturnType<typeof crossRepo>): string => {
	writeFileSync(join(r.dir, "src/cart.ts"), "export const cap = 3;\n");
	r.git("commit", "-q", "-am", "cap 3");
	return r.git("rev-parse", "HEAD");
};

/** A home-folder name that is not neutral, so a path into it is a personal path. Built
    from parts, so this file never holds a personal path itself. */
const HOME_NAME = ["ali", "ce"].join("");
const HOME_LINE = `const home = "${["", "home", HOME_NAME, "src"].join("/")}";`;

/** The config crossRepo writes by default, plus one `secrets.allow` entry. */
const withAllow = (entry: { path: string; rule_id: string }) => ({
	version: 1,
	review: { cross: { driver: "auto" } },
	secrets: { allow: [{ ...entry, reason: "fixture" }] },
});

/** Commits `file` as `a` and a personal path line, then commits it with that line
    removed: the review args of that removal (base the first commit, rev the second).
    Its patch has the removed line on patch line 7. */
const removeHomeLine = (r: ReturnType<typeof crossRepo>, file: string) => {
	mkdirSync(join(r.dir, file, ".."), { recursive: true });
	writeFileSync(join(r.dir, file), `a\n${HOME_LINE}\n`);
	r.git("add", file);
	r.git("commit", "-q", "-m", "home line");
	const base = r.git("rev-parse", "HEAD");
	writeFileSync(join(r.dir, file), "a\n");
	r.git("commit", "-q", "-am", "drop home line");
	const args = reviewArgs(r, "--base", base);
	args[args.indexOf("--rev") + 1] = r.git("rev-parse", "HEAD");
	return args;
};

/** Commits a new `config/.env` on top of `r.rev`: the commit's id. */
const addEnvFile = (r: ReturnType<typeof crossRepo>) => {
	mkdirSync(join(r.dir, "config"));
	writeFileSync(join(r.dir, "config/.env"), "MODE=test\n");
	r.git("add", "config/.env");
	r.git("commit", "-q", "-m", "env");
	return r.git("rev-parse", "HEAD");
};

/** `odin cross run --role review` of `rev` with `--base <r.rev>`. */
const baseArgs = (r: ReturnType<typeof crossRepo>, rev: string) => {
	const args = reviewArgs(r, "--base", r.rev);
	args[args.indexOf("--rev") + 1] = rev;
	return args;
};

describe("odin cross run --base: a shell-free review packet", () => {
	it(
		"writes git diff <base> <rev> as ../in/diff.patch; the one-line prompt names it and says there is no shell",
		() => {
			const r = crossRepo();
			r.answer({ findings: [] });
			const { env } = callCross(baseArgs(r, changeCap(r)), r.dir, r.env());
			expect(env.verdict).toBe("acceptable");
			const log = r.agyLog();
			expect(log.patch).toContain("diff --git a/src/cart.ts b/src/cart.ts");
			expect(log.patch).toContain("+export const cap = 3;");
			expect(log.prompt).toContain("../in/diff.patch");
			expect(log.prompt).toMatch(/no shell/);
			expect(log.prompt).not.toContain("\n");
			expect(log.prompt).not.toMatch(/(?:^|[\s"'`(])(?:[A-Za-z]:[\\/]|\/)/);
			expect(gatePacket("prompt", log.prompt)).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it(
		"without --base no patch is written and the prompt names none",
		() => {
			const r = crossRepo();
			r.answer({ findings: [] });
			callCross(reviewArgs(r), r.dir, r.env());
			const log = r.agyLog();
			expect(log.patch).toBeNull();
			expect(log.prompt).not.toContain("diff.patch");
			expect(log.prompt).toMatch(/no shell/);
		},
		TEST_TIMEOUT,
	);

	it(
		"a patch holding a token is blocked like a packet: changes-required, nothing spawned",
		() => {
			const r = crossRepo();
			const token = ["ghp", "_", "Q1w2E3r4".repeat(5)].join("");
			writeFileSync(
				join(r.dir, "src/cart.ts"),
				`export const key = "${token}";\n`,
			);
			r.git("commit", "-q", "-am", "key");
			const { status, env } = callCross(
				baseArgs(r, r.git("rev-parse", "HEAD")),
				r.dir,
				r.env(),
			);
			expect(status).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(env.data).toMatchObject({
				role: "review",
				blocked: [{ file: "diff.patch", rule_id: "github-token" }],
			});
			expect(JSON.stringify(env)).not.toContain(token);
			expect(r.spawned()).toBe(false);
		},
		TEST_TIMEOUT,
	);

	it(
		"a removed personal path in a file secrets.allow accepts is suppressed by source: the run proceeds, no text echoed",
		() => {
			const r = crossRepo({
				config: withAllow({
					path: "tests/no-personal-paths.test.mjs",
					rule_id: "personal-path",
				}),
			});
			r.answer({ findings: [] });
			const args = removeHomeLine(r, "tests/no-personal-paths.test.mjs");
			const { status, env } = callCross(args, r.dir, r.env());
			expect(status).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(env.data).toMatchObject({
				suppressed: [
					{
						source: "tests/no-personal-paths.test.mjs",
						rule_id: "personal-path",
						count: 1,
					},
				],
			});
			expect(r.spawned()).toBe(true);
			expect(JSON.stringify(env)).not.toContain(HOME_NAME);
		},
		TEST_TIMEOUT,
	);

	it(
		"the same removed personal path in a file no entry accepts is blocked, and the hit names its source",
		() => {
			const r = crossRepo({
				config: withAllow({
					path: "tests/no-personal-paths.test.mjs",
					rule_id: "personal-path",
				}),
			});
			const args = removeHomeLine(r, "src/notes.ts");
			const { status, env } = callCross(args, r.dir, r.env());
			expect(status).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(env.data).toEqual({
				role: "review",
				blocked: [
					{
						file: "diff.patch",
						line: 7,
						rule_id: "personal-path",
						source: "src/notes.ts",
					},
				],
			});
			expect(JSON.stringify(env)).not.toContain(HOME_NAME);
			expect(r.spawned()).toBe(false);
		},
		TEST_TIMEOUT,
	);

	it(
		"a .env named only in the patch headers is blocked: tracked-env-file on each header that names it",
		() => {
			const r = crossRepo();
			const rev = addEnvFile(r);
			const { status, env } = callCross(baseArgs(r, rev), r.dir, r.env());
			expect(status).toBe(1);
			const hit = { file: "diff.patch", rule_id: "tracked-env-file" };
			expect(env.data).toEqual({
				role: "review",
				blocked: [
					{ ...hit, line: 1, source: "config/.env" },
					{ ...hit, line: 5, source: "config/.env" },
				],
			});
			expect(r.spawned()).toBe(false);
		},
		TEST_TIMEOUT,
	);

	it(
		"a .env that secrets.allow accepts is suppressed in the headers too: the run proceeds",
		() => {
			const r = crossRepo({
				config: withAllow({
					path: "config/*.env",
					rule_id: "tracked-env-file",
				}),
			});
			r.answer({ findings: [] });
			const rev = addEnvFile(r);
			const { status, env } = callCross(baseArgs(r, rev), r.dir, r.env());
			expect(status).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(env.data).toMatchObject({
				suppressed: [
					{ source: "config/.env", rule_id: "tracked-env-file", count: 2 },
				],
			});
			expect(r.spawned()).toBe(true);
		},
		TEST_TIMEOUT,
	);

	it(
		"--base is for --role review only, and must name a commit: broken, nothing spawned",
		() => {
			const r = crossRepo();
			const scout = reviewArgs(r, "--base", r.rev).map((a) =>
				a === "review" ? "scout" : a,
			);
			const unknown = reviewArgs(r, "--base", "no-such-rev");
			for (const args of [scout, unknown]) {
				const { status, env } = callCross(args, r.dir, r.env());
				expect(status, args.join(" ")).toBe(2);
				expect(env.verdict).toBe("broken");
			}
			expect(callCross(scout, r.dir, r.env()).env.summary).toMatch(
				/--base is for --role review only/,
			);
			expect(callCross(unknown, r.dir, r.env()).env.summary).toMatch(
				/--base no-such-rev does not name a commit/,
			);
			expect(r.spawned()).toBe(false);
		},
		TEST_TIMEOUT,
	);
});

/** `odin cross run --role review --base <base> --rev <rev>` with no --packet. */
const rangeArgs = (base: string, rev: string) => [
	"run",
	"--role",
	"review",
	"--base",
	base,
	"--rev",
	rev,
];

describe("odin cross run --role review --base without --packet: a built range packet", () => {
	it(
		"builds the range packet, writes it to in/ as packet.md, and the run works",
		() => {
			const r = crossRepo();
			r.answer({ findings: [] });
			writeFileSync(join(r.dir, "AGENTS.md"), "# Rules\n");
			r.git("add", "AGENTS.md");
			const rev = changeCap(r);
			const { status, env } = callCross(rangeArgs(r.rev, rev), r.dir, r.env());
			expect(status).toBe(0);
			expect(env.verdict).toBe("acceptable");
			const log = r.agyLog();
			expect(log.packetRead).toBe(true);
			expect(String(log.packetPath).replaceAll("\\", "/")).toMatch(
				/\/in\/packet\.md$/,
			);
			expect(log.patch).toContain("+export const cap = 3;");
			const oneline = r.git(
				"log",
				"--oneline",
				"--no-merges",
				`${r.rev}..${rev}`,
			);
			expect(log.packet).toBe(
				[
					`# Review of ${r.rev.slice(0, 7)}..${rev.slice(0, 7)}`,
					"",
					`Range: \`${r.rev}..${rev}\``,
					"",
					"## Commits",
					"",
					"From `git log --oneline --no-merges <base>..<rev>`:",
					"",
					`- ${oneline}`,
					"",
					"## Changed files",
					"",
					"From `git diff --name-status <base> <rev>`:",
					"",
					"- A AGENTS.md",
					"- M src/cart.ts",
					"",
					"## Rules that apply to the changed paths (read them)",
					"",
					`Listed from the tree of ${rev.slice(0, 7)}, so each is in the reviewed checkout; git-ignored files such as .odin/guidance are left out.`,
					"",
					"- `AGENTS.md`",
					"",
					"## What to do",
					"",
					"Review ../in/diff.patch and answer in the review schema.",
					"",
				].join("\n"),
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"CR2: a rule file only in the working tree, or only in git-ignored guidance, is never listed",
		() => {
			const r = crossRepo();
			r.answer({ findings: [] });
			const rev = changeCap(r);
			writeFileSync(join(r.dir, "AGENTS.md"), "# Untracked rules\n");
			mkdirSync(join(r.dir, "src"), { recursive: true });
			writeFileSync(join(r.dir, "src/CLAUDE.md"), "# Untracked too\n");
			mkdirSync(join(r.dir, ".odin/guidance/src"), { recursive: true });
			writeFileSync(
				join(r.dir, ".odin/guidance/src/architecture.md"),
				"# Ignored guidance\n",
			);
			const { status } = callCross(rangeArgs(r.rev, rev), r.dir, r.env());
			expect(status).toBe(0);
			const { packet } = r.agyLog();
			expect(packet).not.toContain("AGENTS.md`");
			expect(packet).not.toContain("src/CLAUDE.md");
			expect(packet).not.toContain("architecture.md`");
			expect(packet).toContain(
				"git-ignored files such as .odin/guidance are left out",
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"the built packet goes through the pre-send gate: a token in a commit subject blocks it, nothing spawned",
		() => {
			const r = crossRepo();
			const token = ["ghp", "_", "M1n2B3v4".repeat(5)].join("");
			writeFileSync(join(r.dir, "src/cart.ts"), "export const cap = 4;\n");
			r.git("commit", "-q", "-am", `cap 4 ${token}`);
			const rev = r.git("rev-parse", "HEAD");
			const { status, env } = callCross(rangeArgs(r.rev, rev), r.dir, r.env());
			expect(status).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(env.data).toMatchObject({
				role: "review",
				blocked: [{ file: "packet.md", rule_id: "github-token" }],
			});
			expect(JSON.stringify(env)).not.toContain(token);
			expect(r.spawned()).toBe(false);
		},
		TEST_TIMEOUT,
	);

	/** A made-up private term, built from parts so this file never holds it whole. */
	const TERM = ["Zephyr", "quill"].join("");
	const TERM_PATH = `fixtures/clients/${TERM}/note.txt`;
	const WITHHELD = "<path withheld: it holds a gate hit>";

	/** Commits `TERM_PATH` with the subject `subject` on `r`, and writes the terms file:
	    the terms file (for the run's ODIN_PRIVATE_TERMS) and the new commit. */
	const termPathCommit = (r: ReturnType<typeof crossRepo>, subject: string) => {
		mkdirSync(join(r.dir, TERM_PATH, ".."), { recursive: true });
		writeFileSync(join(r.dir, TERM_PATH), "x\n");
		r.git("add", TERM_PATH);
		r.git("commit", "-q", "-m", subject);
		const terms = join(r.io, "terms.txt");
		writeFileSync(terms, `${TERM}\n`);
		return { terms, rev: r.git("rev-parse", "HEAD") };
	};

	const allowTermPath = withAllow({
		path: "fixtures/clients/**",
		rule_id: "private-term",
	});

	it(
		"G6: a changed-files line whose path secrets.allow accepts is suppressed like its patch: the run proceeds",
		() => {
			const r = crossRepo({ config: allowTermPath });
			r.answer({ findings: [] });
			const { terms, rev } = termPathCommit(r, "add a note");
			const { status, env } = callCross(
				rangeArgs(r.rev, rev),
				r.dir,
				r.env({ ODIN_PRIVATE_TERMS: terms }),
			);
			expect(status).toBe(0);
			expect(env.verdict).toBe("acceptable");
			// The packet's changed-files line, and the patch's `diff --git` and `+++` headers.
			expect(env.data).toMatchObject({
				suppressed: [{ source: WITHHELD, rule_id: "private-term", count: 3 }],
			});
			expect(r.spawned()).toBe(true);
			expect(JSON.stringify(env)).not.toContain(TERM);
		},
		TEST_TIMEOUT,
	);

	it(
		"G6: the same changed-files line with no allow entry is blocked on packet.md, its path withheld",
		() => {
			const r = crossRepo();
			const { terms, rev } = termPathCommit(r, "add a note");
			const { status, env } = callCross(
				rangeArgs(r.rev, rev),
				r.dir,
				r.env({ ODIN_PRIVATE_TERMS: terms }),
			);
			expect(status).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(env.data).toMatchObject({
				role: "review",
				blocked: [
					{ file: "packet.md", rule_id: "private-term", source: WITHHELD },
				],
			});
			expect(JSON.stringify(env)).not.toContain(TERM);
			expect(r.spawned()).toBe(false);
		},
		TEST_TIMEOUT,
	);

	it(
		"G6: a private term in a commit subject is still blocked, though its path is allowed",
		() => {
			const r = crossRepo({ config: allowTermPath });
			const { terms, rev } = termPathCommit(r, `note for ${TERM}`);
			const { status, env } = callCross(
				rangeArgs(r.rev, rev),
				r.dir,
				r.env({ ODIN_PRIVATE_TERMS: terms }),
			);
			expect(status).toBe(1);
			expect(env.verdict).toBe("changes-required");
			const blocked = (env.data?.blocked ?? []) as { source?: string }[];
			expect(blocked).toEqual([
				expect.objectContaining({ file: "packet.md", rule_id: "private-term" }),
			]);
			expect(blocked[0]?.source).toBeUndefined();
			expect(JSON.stringify(env)).not.toContain(TERM);
			expect(r.spawned()).toBe(false);
		},
		TEST_TIMEOUT,
	);

	it(
		"without --base a review still needs --packet, and a scout always does: broken, naming the flags",
		() => {
			const r = crossRepo();
			const review = callCross(
				["run", "--role", "review", "--rev", r.rev],
				r.dir,
				r.env(),
			);
			expect(review.status).toBe(2);
			expect(review.env.verdict).toBe("broken");
			expect(review.env.summary).toContain("--packet");
			expect(review.env.summary).toContain("--base");
			const scout = callCross(
				["run", "--role", "scout", "--rev", r.rev],
				r.dir,
				r.env(),
			);
			expect(scout.status).toBe(2);
			expect(scout.env.summary).toContain("--packet is required");
			expect(r.spawned()).toBe(false);
		},
		TEST_TIMEOUT,
	);
});

describe("odin cross schema", () => {
	it.each(["review", "scout", "verify", "sweep"] as const)(
		"--role %s prints the answer schema a run hands the driver, in the contract-1 envelope; nothing spawns",
		(role) => {
			const r = crossRepo();
			const { status, env } = callCross(
				["schema", "--role", role],
				r.dir,
				r.env(),
			);
			expect(status).toBe(0);
			expect(env.command).toBe("cross");
			expect(env.verdict).toBe("acceptable");
			expect(env.data).toEqual({
				role,
				answer_schema: answerSchemaFile(role),
			});
			expect(r.spawned()).toBe(false);
		},
		TEST_TIMEOUT,
	);

	it(
		"a schema call without --role, or with a run option, is broken",
		() => {
			const r = crossRepo();
			for (const args of [
				["schema"],
				["schema", "--role", "judge"],
				["schema", "--role", "review", "--rev", r.rev],
			]) {
				const { status, env } = callCross(args, r.dir, r.env());
				expect(status, args.join(" ")).toBe(2);
				expect(env.verdict).toBe("broken");
			}
		},
		TEST_TIMEOUT,
	);
});

describe("odin cross --schema and --help", () => {
	it(
		"--schema needs no repository, and --help lists cross, not peer",
		() => {
			const schema = runOdin(["cross", "--schema"], tmpdir());
			expect(schema.status).toBe(0);
			expect(schema.json()).toMatchObject({
				title: "odin cross envelope (contract 1)",
			});
			const help = runOdin(["--help"], tmpdir()).json() as {
				data: { commands: { name: string }[] };
			};
			const names = help.data.commands.map((c) => c.name);
			expect(names).toContain("cross");
			expect(names).not.toContain("peer");
		},
		TEST_TIMEOUT,
	);
});
