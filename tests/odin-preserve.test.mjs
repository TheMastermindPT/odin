// tests/odin-preserve.test.mjs: `odin preserve [--worktree <path>] [--max-mb <n>]
// [--remove]` copies a linked worktree's untracked `.odin/` files and its git-dir
// `odin/` files to `<git-common-dir>/odin/preserved/<wt-id>/` (content-addressed
// `objects/<sha256>` plus one `snapshots/<stamp>.json` per change) before the worktree
// is removed, so the evidence outlives `git worktree remove`. Each describe names its
// behaviour (B1..B14) from the design.
//
// Every case runs on throwaway repositories; secret-shaped tokens are built at run
// time, never written as literals.

import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	symlinkSync,
	truncateSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { runClean } from "../src/clean.ts";
import { runCli } from "../src/cli.ts";
import { runPreserve } from "../src/preserve.ts";
import {
	commonDirOf,
	git,
	gitDirOf,
	initRepo,
	put,
	temps,
} from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);
const { temp, clean } = temps("odin-preserve-");
afterEach(clean);

const RED_LOG = ".odin/artifacts/s1/b1-red.log";
const VERDICTS = "odin/verdicts.jsonl";
const TOKEN = `ghp_${"A".repeat(36)}`;
const sha = (text) => createHash("sha256").update(text).digest("hex");

/** A main checkout with a tracked `.odin/config.json` and an ignored rest, and a linked
    worktree `wt-a` holding one ignored red log and one git-dir verdict line. */
const setup = () => {
	const dir = temp();
	const main = initRepo(`${dir}/main`);
	writeFileSync(join(main, ".gitignore"), ".odin/*\n!.odin/config.json\n");
	put(main, ".odin/config.json", "{}\n");
	git(main, "add", ".gitignore", ".odin/config.json");
	git(main, "commit", "-q", "-m", "odin");
	const wt = `${dir}/wt-a`;
	git(main, "worktree", "add", "-q", wt, "-b", "feat/a");
	put(wt, RED_LOG, "red\n");
	const gitDir = gitDirOf(wt);
	put(gitDir, VERDICTS, '{"verdict":"acceptable"}\n');
	const store = `${commonDirOf(main)}/odin/preserved/${cycleShardId(wt)}`;
	return { dir, main, wt, gitDir, store };
};

const preserve = (cwd, args = []) => {
	const { text, exitCode } = runCli(["preserve", ...args], { cwd });
	return { exitCode, env: JSON.parse(text) };
};

const snapshots = (store) =>
	existsSync(`${store}/snapshots`)
		? readdirSync(`${store}/snapshots`)
				.filter((name) => name.endsWith(".json"))
				.sort()
		: [];

const snapshotOf = (store, name) =>
	JSON.parse(readFileSync(`${store}/snapshots/${name}`, "utf-8"));

const paths = (entries) => entries.map((e) => `${e.side}:${e.path}`).sort();

/** Runs `odin preserve` in `wt` with `file` written at `rel` and returns the skip
    reason given for it (or undefined when it was copied). */
const skipReasonOf = (rel, content) => {
	const { wt, store } = setup();
	put(wt, rel, "");
	writeFileSync(join(wt, ...rel.split("/")), content);
	const { env } = preserve(wt);
	expect(env.verdict).toBe("acceptable");
	const snap = snapshotOf(store, snapshots(store)[0]);
	return snap.skipped.find((s) => s.path === rel)?.reason;
};

describe("B1: both sides are copied and named in a snapshot", () => {
	it(
		"the red log and the git-dir verdict log are copied by content",
		() => {
			const { wt, store } = setup();
			const { exitCode, env } = preserve(wt);
			expect(exitCode).toBe(0);
			expect(env.status).toBe("ok");
			expect(env.verdict).toBe("acceptable");
			expect(env.data).toMatchObject({
				status: "written",
				files: 2,
				removed: false,
			});
			const [name] = snapshots(store);
			expect(env.data.snapshot).toBe(`${store}/snapshots/${name}`);
			const snap = snapshotOf(store, name);
			expect(snap.schema).toBe(1);
			expect(snap.branch).toBe("feat/a");
			expect(snap.files).toEqual([
				{
					side: "git-dir",
					path: VERDICTS,
					size: 25,
					sha256: sha('{"verdict":"acceptable"}\n'),
				},
				{ side: "worktree", path: RED_LOG, size: 4, sha256: sha("red\n") },
			]);
			expect(readFileSync(`${store}/objects/${sha("red\n")}`, "utf-8")).toBe(
				"red\n",
			);
		},
		TIMEOUT,
	);
});

describe("B2: tracked files are not copied", () => {
	it(
		"the tracked .odin/config.json is neither copied nor skipped",
		() => {
			const { wt, store } = setup();
			preserve(wt);
			const snap = snapshotOf(store, snapshots(store)[0]);
			expect(paths([...snap.files, ...snap.skipped])).not.toContain(
				"worktree:.odin/config.json",
			);
		},
		TIMEOUT,
	);
});

describe("B3/B4: unchanged writes nothing, a change adds a snapshot", () => {
	it(
		"a second run with nothing changed names the same snapshot",
		() => {
			const { wt, store } = setup();
			const first = preserve(wt).env.data.snapshot;
			const again = preserve(wt);
			expect(again.env.verdict).toBe("acceptable");
			expect(again.env.data.status).toBe("unchanged");
			expect(again.env.data.snapshot).toBe(first);
			expect(snapshots(store)).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"a changed log makes a second snapshot and keeps the first byte for byte",
		() => {
			const { wt, store } = setup();
			preserve(wt);
			const [firstName] = snapshots(store);
			const firstBytes = readFileSync(`${store}/snapshots/${firstName}`);
			put(wt, RED_LOG, "red\nagain\n");
			expect(preserve(wt).env.data.status).toBe("written");
			expect(snapshots(store)).toHaveLength(2);
			expect(readFileSync(`${store}/snapshots/${firstName}`)).toEqual(
				firstBytes,
			);
		},
		TIMEOUT,
	);
});

describe("B5: a damaged copy is never trusted", () => {
	it(
		"a truncated copy is written again and read back before the removal",
		() => {
			const { main, wt, store } = setup();
			preserve(wt);
			truncateSync(`${store}/objects/${sha("red\n")}`, 0);
			const { env } = preserve(main, ["--worktree", wt, "--remove"]);
			expect(env.verdict).toBe("acceptable");
			expect(env.diagnostics).toContain(
				`preserve: the copy of ${RED_LOG} did not match; written again`,
			);
			expect(readFileSync(`${store}/objects/${sha("red\n")}`, "utf-8")).toBe(
				"red\n",
			);
			expect(env.data.removed).toBe(true);
			expect(existsSync(wt)).toBe(false);
		},
		TIMEOUT,
	);

	it(
		"a copy that cannot be written is broken and nothing is removed",
		() => {
			const { dir, wt, store } = setup();
			mkdirSync(`${store}/objects/${sha("red\n")}/x`, { recursive: true });
			const { exitCode, env } = preserve(`${dir}/main`, [
				"--worktree",
				wt,
				"--remove",
			]);
			expect(exitCode).toBe(2);
			expect(env.status).toBe("broken");
			expect(env.summary).toContain(
				`preserve: cannot write the copy of ${RED_LOG}`,
			);
			expect(existsSync(join(wt, RED_LOG))).toBe(true);
		},
		TIMEOUT,
	);
});

describe("B6: --remove removes only after the copies verify and the sources match", () => {
	it(
		"from the main checkout, the worktree is removed and its evidence stays",
		() => {
			const { main, wt, store } = setup();
			const { env } = preserve(main, ["--worktree", wt, "--remove"]);
			expect(env.verdict).toBe("acceptable");
			expect(env.data.removed).toBe(true);
			expect(existsSync(wt)).toBe(false);
			expect(git(main, "worktree", "list")).not.toContain("wt-a");
			expect(readFileSync(`${store}/objects/${sha("red\n")}`, "utf-8")).toBe(
				"red\n",
			);
		},
		TIMEOUT,
	);

	it(
		"a source changed after preserving is broken and nothing is removed",
		() => {
			const { main, wt } = setup();
			const result = runPreserve(["--worktree", wt, "--remove"], {
				cwd: main,
				now: Date.now,
				beforeRecheck: () => put(wt, RED_LOG, "changed\n"),
			});
			expect(result.status).toBe("broken");
			expect(result.summary).toBe(
				`preserve: ${RED_LOG} changed after it was preserved; run again`,
			);
			expect(existsSync(wt)).toBe(true);
		},
		TIMEOUT,
	);
});

describe("B7: links are never followed", () => {
	const withJunction = () => {
		const fx = setup();
		const outside = `${fx.dir}/outside`;
		put(outside, "deep/x.txt", "keep me\n");
		symlinkSync(outside, join(fx.wt, ".odin", "artifacts", "j"), "junction");
		return { ...fx, outside };
	};

	it(
		"a junction is skipped once and nothing under it is copied",
		() => {
			const { wt, store } = withJunction();
			const { env } = preserve(wt);
			expect(env.verdict).toBe("acceptable");
			const snap = snapshotOf(store, snapshots(store)[0]);
			expect(snap.skipped).toEqual([
				{ side: "worktree", path: ".odin/artifacts/j", reason: "link" },
			]);
			expect(paths(snap.files)).toEqual([
				`git-dir:${VERDICTS}`,
				`worktree:${RED_LOG}`,
			]);
		},
		TIMEOUT,
	);

	it(
		"--remove refuses while a link is there, and the link's target survives",
		() => {
			const { main, wt, outside } = withJunction();
			const { exitCode, env } = preserve(main, ["--worktree", wt, "--remove"]);
			expect(exitCode).toBe(2);
			expect(env.summary).toBe(
				"preserve: .odin/artifacts/j is a link; git worktree remove can delete what a junction points to, so remove the link first",
			);
			expect(existsSync(wt)).toBe(true);
			expect(readFileSync(`${outside}/deep/x.txt`, "utf-8")).toBe("keep me\n");
		},
		TIMEOUT,
	);

	it(
		"a link on the store's own path is broken and nothing is written there",
		() => {
			const { dir, main, wt } = setup();
			const elsewhere = `${dir}/elsewhere`;
			mkdirSync(elsewhere);
			mkdirSync(`${commonDirOf(main)}/odin`, { recursive: true });
			symlinkSync(elsewhere, `${commonDirOf(main)}/odin/preserved`, "junction");
			const { exitCode, env } = preserve(wt);
			expect(exitCode).toBe(2);
			expect(env.summary).toContain("is a link, never followed");
			expect(readdirSync(elsewhere)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a nested repository under .odin is broken",
		() => {
			const { wt } = setup();
			initRepo(`${wt}/.odin/artifacts/nested`);
			const { exitCode, env } = preserve(wt);
			expect(exitCode).toBe(2);
			expect(env.summary).toBe(
				"preserve: .odin/artifacts/nested/ is a nested repository; its files are not listed",
			);
		},
		TIMEOUT,
	);
});

describe("B8: secret files on both sides are never copied when a rule recognises them", () => {
	it(
		"an env file by name and a token in a git-dir handoff are skipped, and the summary says so",
		() => {
			const { wt, gitDir, store } = setup();
			put(wt, ".odin/artifacts/.env.local", "A=1\n");
			put(gitDir, "odin/handoff.json", `{"note":"${TOKEN}"}\n`);
			const { env } = preserve(wt);
			expect(env.verdict).toBe("acceptable");
			expect(env.summary).toMatch(
				/; secret files are never copied when a rule recognises them$/,
			);
			const snap = snapshotOf(store, snapshots(store)[0]);
			expect(snap.skipped).toEqual([
				{
					side: "git-dir",
					path: "odin/handoff.json",
					reason: "secret: github-token",
				},
				{
					side: "worktree",
					path: ".odin/artifacts/.env.local",
					reason: "secret: env file",
				},
			]);
			expect(readdirSync(`${store}/objects`)).not.toContain(
				sha(`{"note":"${TOKEN}"}\n`),
			);
		},
		TIMEOUT,
	);

	it(
		"a token in a worktree log is skipped on the worktree side",
		() => {
			expect(skipReasonOf(".odin/artifacts/run.log", `ok ${TOKEN}\n`)).toBe(
				"secret: github-token",
			);
		},
		TIMEOUT,
	);
});

describe("B9: the scan reads what a person would see", () => {
	const half = TOKEN.slice(0, 20);
	const rest = TOKEN.slice(20);
	it.each([
		["ANSI codes", `\x1b[31m${half}\x1b[0m${rest}\n`],
		["a JSON \\u escape", `{"n":"ghp_\\u0041${"A".repeat(35)}"}\n`],
		["a JSON \\n inside a string", `{"n":"x\\n${TOKEN}"}\n`],
		["UTF-16LE with a BOM", Buffer.from(`\ufeffok ${TOKEN}\n`, "utf16le")],
		["UTF-16LE without a BOM", Buffer.from(`ok ${TOKEN}\n`, "utf16le")],
	])(
		"a token behind %s is skipped",
		(_, content) => {
			expect(skipReasonOf(".odin/artifacts/out.log", content)).toBe(
				"secret: github-token",
			);
		},
		TIMEOUT,
	);

	it.each([
		["a PNG header", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0x0d, 1])],
		["invalid UTF-8", Buffer.from([0xc3, 0x28, 0x41])],
	])(
		"%s is skipped as binary or undecodable",
		(_, content) => {
			expect(skipReasonOf(".odin/artifacts/shot.bin", content)).toBe(
				"binary or undecodable",
			);
		},
		TIMEOUT,
	);
});

describe("B10: each refusal from git is broken and the snapshot is kept", () => {
	const refused = (fx, prepare) => {
		prepare(fx);
		const { exitCode, env } = preserve(fx.main, [
			"--worktree",
			fx.wt,
			"--remove",
		]);
		expect(exitCode).toBe(2);
		expect(env.summary).toMatch(
			/^preserve: git worktree remove refused: .+; the preserved snapshot .+\.json is kept$/,
		);
		expect(existsSync(fx.wt)).toBe(true);
		expect(snapshots(fx.store)).toHaveLength(1);
	};

	it(
		"an untracked file that is not ignored",
		() => refused(setup(), ({ wt }) => put(wt, "notes.txt", "n\n")),
		TIMEOUT,
	);

	it(
		"a locked worktree",
		() => refused(setup(), ({ main, wt }) => git(main, "worktree", "lock", wt)),
		TIMEOUT,
	);

	it(
		"a worktree with a submodule",
		() =>
			refused(setup(), ({ dir, wt }) => {
				const sub = initRepo(`${dir}/sub`);
				git(
					wt,
					"-c",
					"protocol.file.allow=always",
					"submodule",
					"add",
					"-q",
					sub,
					"sub",
				);
				git(wt, "commit", "-q", "-m", "sub");
			}),
		TIMEOUT,
	);

	it(
		"the worktree that is the current directory is broken before git runs",
		() => {
			const { wt } = setup();
			const { exitCode, env } = preserve(wt, ["--remove"]);
			expect(exitCode).toBe(2);
			expect(env.summary).toBe(
				"preserve: the worktree is the current directory; run from another checkout",
			);
			expect(existsSync(wt)).toBe(true);
		},
		TIMEOUT,
	);
});

describe("B11: a size budget, never truncation", () => {
	it(
		"1.5 MiB over a 1 MiB budget is broken and writes nothing",
		() => {
			const { wt, store } = setup();
			put(wt, ".odin/artifacts/big.log", "x".repeat(1572864 - 4));
			const { exitCode, env } = preserve(wt, ["--max-mb", "1"]);
			expect(exitCode).toBe(2);
			expect(env.summary).toBe(
				"preserve: 1.5 MiB is over the 1 MiB budget; pass --max-mb to raise it",
			);
			expect(existsSync(store)).toBe(false);
		},
		TIMEOUT,
	);

	it.each([["0"], ["1.5"], ["x"]])(
		"--max-mb %s is a usage error",
		(value) => {
			const { wt } = setup();
			const { exitCode, env } = preserve(wt, ["--max-mb", value]);
			expect(exitCode).toBe(2);
			expect(env.summary).toBe(
				`--max-mb takes a whole number of MiB, at least 1: ${value}`,
			);
		},
		TIMEOUT,
	);
});

describe("B12: an unreadable snapshot and leftover temp files", () => {
	it(
		"an unreadable snapshot is set aside: uncertain, no removal, and the next run removes",
		() => {
			const { main, wt, store } = setup();
			preserve(wt);
			const [name] = snapshots(store);
			writeFileSync(`${store}/snapshots/${name}`, "{torn");
			const first = preserve(main, ["--worktree", wt, "--remove"]);
			expect(first.exitCode).toBe(2);
			expect(first.env.diagnostics).toContain(
				`preserve: snapshot ${name} is unreadable; set aside as ${name}.unreadable`,
			);
			expect(existsSync(wt)).toBe(true);
			expect(existsSync(`${store}/snapshots/${name}.unreadable`)).toBe(true);
			const second = preserve(main, ["--worktree", wt, "--remove"]);
			expect(second.env.verdict).toBe("acceptable");
			expect(existsSync(wt)).toBe(false);
		},
		TIMEOUT,
	);

	it(
		"without --remove an unreadable snapshot is uncertain and a fresh one is written",
		() => {
			const { wt, store } = setup();
			preserve(wt);
			const [name] = snapshots(store);
			writeFileSync(`${store}/snapshots/${name}`, "{torn");
			const { exitCode, env } = preserve(wt);
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("uncertain");
			expect(env.data.status).toBe("written");
			expect(snapshots(store)).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"an old leftover is deleted, a young one is left, and neither blocks removal",
		() => {
			const { main, wt, store } = setup();
			const old = put(store, "objects/aa.tmp-1-0000", "x");
			const hours = (Date.now() - 2 * 3_600_000) / 1000;
			utimesSync(old, hours, hours);
			put(store, "snapshots/bb.json.tmp-1-0000", "x");
			const { env } = preserve(main, ["--worktree", wt, "--remove"]);
			expect(env.verdict).toBe("acceptable");
			expect(env.diagnostics).toEqual(
				expect.arrayContaining([
					"preserve: removed the leftover aa.tmp-1-0000 (older than 60 min)",
					"preserve: left the leftover bb.json.tmp-1-0000 (younger than 60 min; another run may be writing it)",
				]),
			);
			expect(existsSync(old)).toBe(false);
			expect(existsSync(wt)).toBe(false);
		},
		TIMEOUT,
	);
});

describe("B13: unsure is broken", () => {
	it(
		"the main worktree is never preserved",
		() => {
			const { main } = setup();
			const { exitCode, env } = preserve(main);
			expect(exitCode).toBe(2);
			expect(env.summary).toBe(
				"preserve: the main worktree is never preserved or removed",
			);
		},
		TIMEOUT,
	);

	it(
		"a --worktree that is not a worktree is broken",
		() => {
			const { dir, main } = setup();
			const { exitCode, env } = preserve(main, [
				"--worktree",
				`${dir}/missing`,
			]);
			expect(exitCode).toBe(2);
			expect(env.summary).toMatch(/^preserve: .*missing is not a worktree/);
		},
		TIMEOUT,
	);
});

describe("B14: odin clean never sweeps the preserved store", () => {
	it(
		"a store far past the bar survives clean --apply",
		() => {
			const { dir, main, wt, store } = setup();
			preserve(wt);
			mkdirSync(`${dir}/tmp`);
			const result = runClean(["--apply"], {
				cwd: main,
				tempRoot: `${dir}/tmp`,
				now: () => Date.now() + 1000 * 3_600_000,
			});
			const named = [...result.data.items, ...result.data.kept].map(
				(e) => e.path,
			);
			expect(named.filter((p) => p.includes("preserved"))).toEqual([]);
			expect(snapshots(store)).toHaveLength(1);
		},
		TIMEOUT,
	);
});
