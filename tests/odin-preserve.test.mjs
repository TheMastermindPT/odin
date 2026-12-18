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
	rmSync,
	symlinkSync,
	truncateSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { runClean } from "../src/clean.ts";
import { runCli } from "../src/cli.ts";
import { runPreserve } from "../src/preserve.ts";
import { takeLock } from "../src/preserve-lock.ts";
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

describe("B5b: every copy is read back after it is written", () => {
	it(
		"a copy damaged after it was written is broken and nothing is removed",
		() => {
			const { main, wt, store } = setup();
			const result = runPreserve(["--worktree", wt, "--remove"], {
				cwd: main,
				now: Date.now,
				afterCopies: () => truncateSync(`${store}/objects/${sha("red\n")}`, 1),
			});
			expect(result.status).toBe("broken");
			expect(result.summary).toBe(
				`preserve: the copy of ${RED_LOG} does not match its snapshot`,
			);
			expect(existsSync(wt)).toBe(true);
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
		"a link made in a folder the delete walk already emptied: broken, partly deleted, the outside intact",
		() => {
			const { dir, main, wt } = setup();
			const outside = `${dir}/race-target`;
			put(outside, "sub/keep.txt", "keep\n");
			put(wt, ".gitignore", ".odin/*\n!.odin/config.json\nbuild/\n");
			git(wt, "commit", "-q", "-am", "ignore build");
			mkdirSync(`${wt}/build`);
			const result = runPreserve(["--worktree", wt, "--remove"], {
				cwd: main,
				now: Date.now,
				beforeRmdir: (rel) => {
					if (rel === "build")
						symlinkSync(outside, join(wt, "build", "late"), "junction");
				},
			});
			expect(result.status).toBe("broken");
			expect(result.summary).toMatch(
				/^preserve: the worktree was only partly deleted \(.*build.*\); nothing was followed; what remains is under .*wt-a; run the same command again to finish and the preserved snapshot .+\.json is kept$/,
			);
			expect(readFileSync(`${outside}/sub/keep.txt`, "utf-8")).toBe("keep\n");
			expect(git(main, "worktree", "list")).toContain("wt-a");
		},
		TIMEOUT,
	);

	it(
		"a link that appears in a folder not yet walked is removed itself; the outside is intact",
		() => {
			const { dir, main, wt } = setup();
			const outside = `${dir}/early-target`;
			put(outside, "sub/keep.txt", "keep\n");
			put(wt, ".gitignore", ".odin/*\n!.odin/config.json\naa/\nzz/\n");
			git(wt, "commit", "-q", "-am", "ignore aa and zz");
			put(wt, "aa/a.txt", "a\n");
			mkdirSync(`${wt}/zz`);
			const early = join(wt, "zz", "early");
			const result = runPreserve(["--worktree", wt, "--remove"], {
				cwd: main,
				now: Date.now,
				// The walk goes in name order, so `aa` is emptied before `zz` is read.
				beforeRmdir: (rel) => {
					if (rel === "aa") symlinkSync(outside, early, "junction");
				},
			});
			expect(result.status).toBe("ok");
			expect(result.data.links_removed).toContain("zz/early");
			expect(readFileSync(`${outside}/sub/keep.txt`, "utf-8")).toBe("keep\n");
			expect(existsSync(wt)).toBe(false);
			expect(git(main, "worktree", "list", "--porcelain")).not.toContain(
				"wt-a",
			);
		},
		TIMEOUT,
	);

	it(
		"a link that appears under .odin after the snapshot is broken and nothing is removed",
		() => {
			const { dir, main, wt } = setup();
			const outside = `${dir}/late-target`;
			put(outside, "keep.txt", "keep\n");
			const result = runPreserve(["--worktree", wt, "--remove"], {
				cwd: main,
				now: Date.now,
				beforeRecheck: () =>
					symlinkSync(outside, join(wt, ".odin", "late"), "junction"),
			});
			expect(result.status).toBe("broken");
			expect(result.summary).toBe(
				"preserve: .odin/late changed after it was preserved; run again",
			);
			expect(existsSync(wt)).toBe(true);
			expect(readFileSync(`${outside}/keep.txt`, "utf-8")).toBe("keep\n");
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
		"--remove removes the junction itself first: the target survives and the worktree goes",
		() => {
			const { main, wt, outside } = withJunction();
			const { env } = preserve(main, ["--worktree", wt, "--remove"]);
			expect(env.verdict).toBe("acceptable");
			expect(env.data.removed).toBe(true);
			expect(env.data.links_removed).toEqual([".odin/artifacts/j"]);
			expect(existsSync(wt)).toBe(false);
			expect(readFileSync(`${outside}/deep/x.txt`, "utf-8")).toBe("keep me\n");
		},
		TIMEOUT,
	);

	it(
		"a junction in node_modules pointing outside: the outside files survive",
		() => {
			const { dir, main, wt } = setup();
			const outside = `${dir}/store-pkg`;
			put(outside, "lib/index.js", "module.exports = 1;\n");
			mkdirSync(`${wt}/node_modules`);
			put(wt, ".gitignore", ".odin/*\n!.odin/config.json\nnode_modules/\n");
			git(wt, "commit", "-q", "-am", "ignore node_modules");
			symlinkSync(outside, `${wt}/node_modules/pkg`, "junction");
			const { env } = preserve(main, ["--worktree", wt, "--remove"]);
			expect(env.verdict).toBe("acceptable");
			expect(env.data.links_removed).toEqual(["node_modules/pkg"]);
			expect(existsSync(wt)).toBe(false);
			expect(readFileSync(`${outside}/lib/index.js`, "utf-8")).toBe(
				"module.exports = 1;\n",
			);
		},
		TIMEOUT,
	);

	it(
		"a junction under .odin whose target holds only empty folders: git lists nothing, the walk finds it, the folders survive",
		() => {
			const { dir, main, wt, store } = setup();
			const outside = `${dir}/empty-target`;
			mkdirSync(`${outside}/a/b`, { recursive: true });
			symlinkSync(outside, join(wt, ".odin", "artifacts", "e"), "junction");
			const { env } = preserve(main, ["--worktree", wt, "--remove"]);
			expect(env.verdict).toBe("acceptable");
			const snap = snapshotOf(store, snapshots(store)[0]);
			expect(snap.skipped).toEqual([
				{ side: "worktree", path: ".odin/artifacts/e", reason: "link" },
			]);
			expect(existsSync(wt)).toBe(false);
			expect(existsSync(`${outside}/a/b`)).toBe(true);
		},
		TIMEOUT,
	);

	it(
		"a junction on the git-dir side is skipped, removed itself, and its target survives",
		() => {
			const { dir, main, wt, gitDir, store } = setup();
			const outside = `${dir}/gd-target`;
			put(outside, "keep.txt", "keep\n");
			symlinkSync(outside, `${gitDir}/odin/j`, "junction");
			const { env } = preserve(main, ["--worktree", wt, "--remove"]);
			expect(env.verdict).toBe("acceptable");
			const snap = snapshotOf(store, snapshots(store)[0]);
			expect(snap.skipped).toEqual([
				{ side: "git-dir", path: "odin/j", reason: "link" },
			]);
			expect(env.data.links_removed).toEqual(["<git-dir>/odin/j"]);
			expect(existsSync(wt)).toBe(false);
			expect(readFileSync(`${outside}/keep.txt`, "utf-8")).toBe("keep\n");
		},
		TIMEOUT,
	);

	it.skipIf(process.platform === "win32")(
		"a POSIX symlink to an outside file is removed itself and the file survives",
		() => {
			const { dir, main, wt } = setup();
			const outside = put(dir, "outside-file.txt", "keep\n");
			put(wt, ".gitignore", ".odin/*\n!.odin/config.json\nlinked.txt\n");
			git(wt, "commit", "-q", "-am", "ignore linked");
			symlinkSync(outside, `${wt}/linked.txt`);
			const { env } = preserve(main, ["--worktree", wt, "--remove"]);
			expect(env.verdict).toBe("acceptable");
			expect(env.data.links_removed).toEqual(["linked.txt"]);
			expect(readFileSync(outside, "utf-8")).toBe("keep\n");
		},
		TIMEOUT,
	);

	it.skipIf(process.platform === "win32")(
		"a tracked symlink is removed itself: the worktree goes and its target survives",
		() => {
			const { dir, main, wt } = setup();
			const outside = put(dir, "tracked-target.txt", "keep\n");
			symlinkSync(outside, `${wt}/tracked-link`);
			git(wt, "add", "tracked-link");
			git(wt, "commit", "-q", "-m", "tracked link");
			const { env } = preserve(main, ["--worktree", wt, "--remove"]);
			expect(env.verdict).toBe("acceptable");
			expect(env.data.links_removed).toEqual(["tracked-link"]);
			expect(existsSync(wt)).toBe(false);
			expect(readFileSync(outside, "utf-8")).toBe("keep\n");
		},
		TIMEOUT,
	);

	it(
		"the removal walk over 5,000 entries stays fast",
		() => {
			const { main, wt } = setup();
			put(wt, ".gitignore", ".odin/*\n!.odin/config.json\nnode_modules/\n");
			git(wt, "commit", "-q", "-am", "ignore node_modules");
			for (let d = 0; d < 50; d++)
				for (let f = 0; f < 99; f++)
					put(wt, `node_modules/.pnpm/p${d}/f${f}.js`, "x");
			const started = performance.now();
			const { env } = preserve(main, ["--worktree", wt, "--remove"]);
			const ms = performance.now() - started;
			expect(env.verdict).toBe("acceptable");
			expect(existsSync(wt)).toBe(false);
			expect(ms).toBeLessThan(scaled(20_000));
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
		["an escaped ANSI code", `{"n":"\\u001b[32m${TOKEN}"}\n`],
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
		"an untracked file that is not ignored, and no link is removed first",
		() => {
			const fx = setup();
			const outside = `${fx.dir}/kept-target`;
			mkdirSync(outside);
			const link = join(fx.wt, ".odin", "artifacts", "j");
			symlinkSync(outside, link, "junction");
			refused(fx, ({ wt }) => put(wt, "notes.txt", "n\n"));
			expect(existsSync(link)).toBe(true);
		},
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

	it(
		"a secret file by name counts toward nothing",
		() => {
			const { wt } = setup();
			put(wt, ".odin/artifacts/.env", "x".repeat(1572864));
			const { env } = preserve(wt, ["--max-mb", "1"]);
			expect(env.verdict).toBe("acceptable");
		},
		TIMEOUT,
	);

	it(
		"a file over the one-file limit gets the budget message, never a read error",
		() => {
			const { main, wt } = setup();
			put(wt, ".odin/artifacts/huge.log", "y".repeat(40));
			const result = runPreserve(["--worktree", wt], {
				cwd: main,
				now: Date.now,
				maxFileBytes: 32,
			});
			expect(result.status).toBe("broken");
			expect(result.summary).toBe(
				"preserve: .odin/artifacts/huge.log is 0.0 MiB, over the one-file limit of 0.0 MiB; it cannot be copied",
			);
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

describe("B15: one run at a time", () => {
	it(
		"a live run's lock gives a clear message and writes nothing",
		() => {
			const { wt, store } = setup();
			put(
				store,
				"lock/owner.json",
				JSON.stringify({ pid: process.pid, host: hostname() }),
			);
			const { exitCode, env } = preserve(wt);
			expect(exitCode).toBe(2);
			expect(env.summary).toBe(
				`preserve: another preserve run is in progress (pid ${process.pid}); run again when it ends`,
			);
			expect(snapshots(store)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a dead run's lock is cleared and the run goes on",
		() => {
			const { wt, store } = setup();
			const dead = 2 ** 31 - 2;
			put(
				store,
				"lock/owner.json",
				JSON.stringify({ pid: dead, host: hostname() }),
			);
			const { env } = preserve(wt);
			expect(env.verdict).toBe("acceptable");
			expect(env.diagnostics).toContain(
				`preserve: cleared a stale lock of pid ${dead}`,
			);
			expect(existsSync(`${store}/lock`)).toBe(false);
		},
		TIMEOUT,
	);

	// A lock with no owner is judged by its age, which reads the clock: the second run
	// comes in at that very moment, after the first one read the lock and before it acts.
	it.each([1, 2])(
		"two runs that find the same stale lock: one holder (the second comes at look %i)",
		(at) => {
			const root = temp();
			const lock = `${root}/lock`;
			mkdirSync(lock);
			utimesSync(lock, 0, 0);
			const held = [];
			const take = (now) => {
				try {
					held.push(takeLock({ root }, now));
				} catch (error) {
					expect(error.message).toMatch(/another preserve run is /);
				}
			};
			let looks = 0;
			const clock = new Date();
			clock.getTime = () => {
				looks += 1;
				if (looks === at) take(new Date());
				return Date.now();
			};
			take(clock);
			expect(looks).toBeGreaterThan(0);
			expect(held).toHaveLength(1);
			expect(existsSync(`${lock}/owner.json`)).toBe(true);
			held[0].release();
			expect(readdirSync(root)).toEqual([]);
		},
		TIMEOUT,
	);

	it("a lock that is gone at the second look is not deleted: another run may be making its own", () => {
		const root = temp();
		mkdirSync(`${root}/lock`);
		utimesSync(`${root}/lock`, 0, 0);
		const held = [];
		let looks = 0;
		const clock = new Date();
		clock.getTime = () => {
			looks += 1;
			if (looks === 1) rmSync(`${root}/lock`, { recursive: true });
			if (looks === 2) held.push(takeLock({ root }, new Date()));
			return Date.now();
		};
		expect(() => held.push(takeLock({ root }, clock))).toThrow(
			/another preserve run is in progress/,
		);
		expect(held).toHaveLength(1);
	});

	it("a run that died while it cleared a lock refuses the next, and names the folder", () => {
		const root = temp();
		mkdirSync(`${root}/lock`);
		utimesSync(`${root}/lock`, 0, 0);
		mkdirSync(`${root}/lock.clearing`);
		expect(() => takeLock({ root }, new Date())).toThrow(
			/another preserve run is clearing a stale lock.*lock\.clearing/,
		);
		expect(existsSync(`${root}/lock`)).toBe(true);
	});
});

describe("B16: the output says what the secret scan does not recognise", () => {
	it(
		"the data names wrapped, URL-encoded, base64 and renamed-env secrets",
		() => {
			const { wt } = setup();
			const { data } = preserve(wt).env;
			expect(data.not_recognised).toBe(
				"tokens wrapped across lines, URL-encoded, base64 or HTML-entity tokens, and secrets in files renamed from .env",
			);
		},
		TIMEOUT,
	);
});

describe("B17: a delete stopped part way is finished by running again", () => {
	const busy = (where, at) => (rel, side) => {
		if (side === where && rel === at)
			throw Object.assign(new Error(`EBUSY: resource busy, rmdir '${rel}'`), {
				code: "EBUSY",
			});
	};
	const interrupted = (where, at) => {
		const fx = setup();
		put(fx.wt, ".gitignore", ".odin/*\n!.odin/config.json\nbuild/\n");
		git(fx.wt, "commit", "-q", "-am", "ignore build");
		put(fx.wt, "build/z.bin", "z");
		const first = runPreserve(["--worktree", fx.wt, "--remove"], {
			cwd: fx.main,
			now: Date.now,
			beforeRmdir: busy(where, at),
		});
		expect(first.status).toBe("broken");
		return fx;
	};
	const newest = (store) => snapshotOf(store, snapshots(store).at(-1));
	const rerun = (fx) => preserve(fx.main, ["--worktree", fx.wt, "--remove"]);
	const finished = ({ main, wt }) => {
		expect(existsSync(wt)).toBe(false);
		expect(git(main, "worktree", "list", "--porcelain")).not.toContain("wt-a");
		git(main, "branch", "-D", "feat/a");
		expect(git(main, "branch", "--list", "feat/a")).toBe("");
	};

	it(
		"a busy folder keeps .odin and the .git file; the re-run runs every step and finishes",
		() => {
			const fx = interrupted("worktree", "build");
			expect(existsSync(`${fx.wt}/.git`)).toBe(true);
			expect(readFileSync(`${fx.wt}/${RED_LOG}`, "utf-8")).toBe("red\n");
			const { env } = rerun(fx);
			expect(env.verdict).toBe("acceptable");
			expect(env.data.status).toBe("unchanged");
			expect(env.summary).toMatch(
				/; worktree removed; a removal started earlier is finished$/,
			);
			finished(fx);
		},
		TIMEOUT,
	);

	it(
		"work added after the stop: an untracked file makes the re-run refuse, and nothing is deleted",
		() => {
			const fx = interrupted("worktree", "build");
			put(fx.wt, ".odin/new-evidence.log", "new\n");
			put(fx.wt, "untracked-work.ts", "export {};\n");
			const { exitCode, env } = rerun(fx);
			expect(exitCode).toBe(2);
			expect(env.summary).toMatch(
				/^preserve: git worktree remove refused: the worktree has modified or untracked files; the preserved snapshot .+\.json is kept$/,
			);
			expect(readFileSync(`${fx.wt}/untracked-work.ts`, "utf-8")).toBe(
				"export {};\n",
			);
			expect(newest(fx.store).files.map((f) => f.path)).toContain(
				".odin/new-evidence.log",
			);
		},
		TIMEOUT,
	);

	it(
		"the .git file already gone: evidence added since is copied into a new snapshot before what remains is deleted and pruned",
		() => {
			const fx = interrupted("git-dir", "");
			expect(existsSync(fx.wt)).toBe(false);
			put(fx.wt, ".odin/new-evidence.log", "new\n");
			const { env } = rerun(fx);
			expect(env.verdict).toBe("acceptable");
			expect(env.data.status).toBe("written");
			expect(env.summary).toMatch(
				/; its \.git file was already gone, so what remained was deleted and git worktree prune ran$/,
			);
			const copied = newest(fx.store).files.find(
				(f) => f.path === ".odin/new-evidence.log",
			);
			expect(copied?.sha256).toBe(sha("new\n"));
			expect(readFileSync(`${fx.store}/objects/${sha("new\n")}`, "utf-8")).toBe(
				"new\n",
			);
			finished(fx);
		},
		TIMEOUT,
	);

	it(
		"the .git file gone and a file outside .odin arrived since: broken, it is named and survives, nothing is deleted",
		() => {
			const fx = interrupted("worktree", "");
			expect(existsSync(`${fx.wt}/.git`)).toBe(false);
			put(fx.wt, ".odin/late-evidence.log", "late\n");
			put(fx.wt, "my-work.ts", "work\n");
			const { exitCode, env } = rerun(fx);
			expect(exitCode).toBe(2);
			expect(env.summary).toMatch(
				/^preserve: my-work\.ts arrived after the removal started; nothing is deleted; move it out of .*wt-a and run again; the preserved snapshot .+\.json is kept$/,
			);
			expect(readFileSync(`${fx.wt}/my-work.ts`, "utf-8")).toBe("work\n");
			expect(readFileSync(`${fx.wt}/.odin/late-evidence.log`, "utf-8")).toBe(
				"late\n",
			);
			expect(
				readFileSync(`${fx.store}/objects/${sha("late\n")}`, "utf-8"),
			).toBe("late\n");
		},
		TIMEOUT,
	);

	it(
		"the .git file gone and only empty folders left outside .odin: the re-run finishes",
		() => {
			const fx = interrupted("worktree", "");
			mkdirSync(`${fx.wt}/build/empty`, { recursive: true });
			const { env } = rerun(fx);
			expect(env.verdict).toBe("acceptable");
			finished(fx);
		},
		TIMEOUT,
	);

	it(
		"a copy damaged since the stop is written again from the sources and the re-run finishes",
		() => {
			const fx = interrupted("worktree", "build");
			truncateSync(`${fx.store}/objects/${sha("red\n")}`, 1);
			const { env } = rerun(fx);
			expect(env.verdict).toBe("acceptable");
			expect(env.diagnostics).toContain(
				`preserve: the copy of ${RED_LOG} did not match; written again`,
			);
			expect(readFileSync(`${fx.store}/objects/${sha("red\n")}`, "utf-8")).toBe(
				"red\n",
			);
			finished(fx);
		},
		TIMEOUT,
	);

	it(
		"an unreadable snapshot is set aside and a fresh one taken; the next run finishes",
		() => {
			const fx = interrupted("worktree", "build");
			const [name] = snapshots(fx.store);
			writeFileSync(`${fx.store}/snapshots/${name}`, "{ not json");
			const first = rerun(fx);
			expect(first.exitCode).toBe(2);
			expect(first.env.summary).toBe(
				"preserve: a snapshot was unreadable and set aside; run again before removing",
			);
			const [fresh] = snapshots(fx.store);
			expect(fresh).not.toBe(name);
			expect(existsSync(`${fx.store}/snapshots/${name}.unreadable`)).toBe(true);
			const { env } = rerun(fx);
			expect(env.verdict).toBe("acceptable");
			expect(env.data.snapshot).toMatch(new RegExp(`${fresh}$`));
			finished(fx);
		},
		TIMEOUT,
	);

	it(
		"without --remove the re-run preserves and says a removal is unfinished",
		() => {
			const fx = interrupted("worktree", "build");
			const { env } = preserve(fx.main, ["--worktree", fx.wt]);
			expect(env.verdict).toBe("acceptable");
			expect(env.diagnostics.join("\n")).toMatch(
				/preserve: a removal of .*wt-a was started and not finished; run with --remove to finish it/,
			);
		},
		TIMEOUT,
	);

	it(
		"another worktree that took the freed git name is never touched",
		() => {
			const fx = interrupted("git-dir", "logs");
			rmSync(fx.wt, { recursive: true, force: true });
			rmSync(`${fx.main}/.git/worktrees/wt-a`, { recursive: true });
			const other = `${fx.main}-other/wt-a`;
			git(fx.main, "worktree", "add", "-q", other, "-b", "feat/other");
			put(other, "staged.txt", "staged\n");
			git(other, "add", "staged.txt");
			const { env } = rerun(fx);
			expect(env.verdict).toBe("broken");
			expect(env.summary).toMatch(/is not a worktree/);
			expect(git(other, "status", "--porcelain")).toMatch(/^A {2}staged\.txt/);
			rmSync(`${fx.main}-other`, { recursive: true, force: true });
		},
		TIMEOUT,
	);

	it(
		"a clone made at the old path is not touched",
		() => {
			const fx = interrupted("git-dir", "logs");
			rmSync(fx.wt, { recursive: true, force: true });
			git(fx.main, "clone", "-q", fx.main, fx.wt);
			const { env } = rerun(fx);
			expect(env.verdict).toBe("broken");
			expect(env.summary).not.toMatch(/EISDIR/);
			expect(existsSync(`${fx.wt}/.git/HEAD`)).toBe(true);
		},
		TIMEOUT,
	);

	it(
		"a new worktree whose git name differs is not the one whose git dir is half deleted",
		() => {
			const fx = interrupted("git-dir", "logs");
			expect(existsSync(`${fx.main}/.git/worktrees/wt-a/odin-removing`)).toBe(
				true,
			);
			rmSync(fx.wt, { recursive: true, force: true });
			git(fx.main, "worktree", "add", "-q", "-f", fx.wt, "-b", "feat/c");
			rmSync(`${fx.wt}/a.txt`, { force: true });
			const { env } = preserve(fx.main, ["--worktree", fx.wt]);
			expect(env.verdict).toBe("acceptable");
			expect(env.diagnostics.join("\n")).not.toMatch(/removal of .* started/);
		},
		TIMEOUT,
	);

	it(
		"a new worktree made at the same path is preserved afresh, never taken for the interrupted one",
		() => {
			const fx = interrupted("worktree", "build");
			git(fx.main, "worktree", "remove", "--force", fx.wt);
			git(fx.main, "worktree", "add", "-q", fx.wt, "-b", "feat/b");
			put(fx.wt, RED_LOG, "new red\n");
			// A disk may give the new git dir the old one's inode: the marker must not
			// rest on it, so it holds no number of the folder.
			const marker = JSON.parse(
				readFileSync(`${fx.store}/removing.json`, "utf-8"),
			);
			expect(marker.git_dir_id).toMatch(/^[0-9a-f]{16}$/);
			const { env } = rerun(fx);
			expect(env.verdict).toBe("acceptable");
			expect(env.data.status).toBe("written");
			expect(env.summary).not.toMatch(/started earlier/);
			expect(existsSync(`${fx.store}/objects/${sha("new red\n")}`)).toBe(true);
			expect(git(fx.main, "worktree", "list", "--porcelain")).not.toContain(
				"wt-a",
			);
		},
		TIMEOUT,
	);
});
