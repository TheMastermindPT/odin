// inject-guidance.test.mjs — hooks/inject-guidance.mjs (PostToolUse on Read, Edit,
// Write, MultiEdit, NotebookEdit) and hooks/guidance-reset.mjs (PreCompact and
// SessionStart compact), W3c S5b.
//
// With `.odin/config.json` guidance.mode "shadow", the first touch of a file tells
// Claude the `.odin/guidance/<folder>/architecture.md` of every folder from the root
// down to the file's folder, once per (session, agent); a compaction resets that.
// Shadow off is silent and never runs git. Every hook run here has a PATH whose only
// `git` is a stub that records being run, so no test passes by calling git.
//
//   npx vitest run tests/inject-guidance.test.mjs

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { repoRootOf } from "../hooks/_guidance-seen.mjs";
import { danglingLink } from "./helpers/dangling-link.mjs";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { scaled } from "./helpers/timeout.mjs";
import { toldClaude } from "./helpers/told-claude.mjs";

const TIMEOUT = scaled(60_000);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const INJECT = join(ROOT, "hooks", "inject-guidance.mjs");
const RESET = join(ROOT, "hooks", "guidance-reset.mjs");
const CUT = "\n…cut";
const FILE_MAX = 4096;
const CALL_MAX = 16_384;

// ---- a PATH whose only git records being run ------------------------------------
// POSIX: a shell script. Windows: node spawns only .exe/.com from PATH, so the stub is
// a copy of node named git.exe, and a --require script records the run when the
// running binary is that copy.
let stub;

const makeGitStub = () => {
	const dir = mkdtempSync(join(tmpdir(), "odin-git-stub-"));
	const sentinel = join(dir, "git-was-run");
	const env = { GIT_STUB_SENTINEL: sentinel };
	if (process.platform === "win32") {
		copyFileSync(process.execPath, join(dir, "git.exe"));
		const hook = join(dir, "record-git.cjs");
		writeFileSync(
			hook,
			[
				'const { basename } = require("node:path");',
				"if (/^git(\\.exe)?$/i.test(basename(process.execPath))) {",
				'\trequire("node:fs").writeFileSync(process.env.GIT_STUB_SENTINEL, process.argv.slice(1).join(" "));',
				"\tprocess.exit(1);",
				"}",
				"",
			].join("\n"),
		);
		env.NODE_OPTIONS = `--require "${hook.replaceAll("\\", "/")}"`;
	} else {
		const script = join(dir, "git");
		writeFileSync(
			script,
			'#!/bin/sh\necho "$@" > "$GIT_STUB_SENTINEL"\nexit 1\n',
		);
		chmodSync(script, 0o755);
	}
	return { dir, sentinel, env };
};

beforeAll(() => {
	stub = makeGitStub();
});
afterAll(() => rmSync(stub.dir, { recursive: true, force: true }));

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
	const ranGit = existsSync(stub.sentinel);
	// Cleared before the check, so one test that ran git fails alone.
	rmSync(stub.sentinel, { force: true });
	expect(ranGit, "a hook ran git").toBe(false);
});

/** Runs `script` on `input` as Claude Code would, with only the git stub on PATH;
    returns what it told Claude for `event` and how long it took. A string `input` is
    sent as it is (a broken event). `cwd` is the hook's working folder; `env` is added
    (a NODE_OPTIONS there joins the stub's). */
const run = (
	script,
	input,
	event = input.hook_event_name,
	{ cwd, env = {} } = {},
) => {
	const started = Date.now();
	const options = [
		stub.env.NODE_OPTIONS ?? process.env.NODE_OPTIONS,
		env.NODE_OPTIONS,
	].filter(Boolean);
	const res = spawnSync(process.execPath, [script], {
		input: typeof input === "string" ? input : JSON.stringify(input),
		encoding: "utf-8",
		cwd,
		env: {
			...process.env,
			PATH: stub.dir,
			Path: stub.dir,
			...stub.env,
			...env,
			NODE_OPTIONS: options.join(" "),
		},
	});
	const ms = Date.now() - started;
	expect(res.status, res.stderr).toBe(0);
	return { said: toldClaude(event, res.stdout), stderr: res.stderr, ms };
};

// ---- fixtures -----------------------------------------------------------------

/** A git repository (made with the real git, before any hook runs) with `config` as
    its `.odin/config.json` (none when null). */
const SHADOW = { version: 1, guidance: { mode: "shadow" } };

const repo = (config = SHADOW) => {
	const base = mkdtempSync(join(tmpdir(), "odin-guidance-"));
	dirs.push(base);
	const dir = initRepo(join(base, "proj"));
	if (config !== null) put(dir, ".odin/config.json", JSON.stringify(config));
	return { base, dir };
};

const put = (dir, rel, text) => {
	const file = join(dir, rel);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text);
	return file;
};

/** Writes the guidance of `folder` ("" for the root) holding `text`. */
const guide = (dir, folder, text) =>
	put(
		dir,
		folder === ""
			? ".odin/guidance/architecture.md"
			: `.odin/guidance/${folder}/architecture.md`,
		text,
	);

const read = (file, { session = "s1", agent, tool = "Read", cwd } = {}) => ({
	session_id: session,
	hook_event_name: "PostToolUse",
	tool_name: tool,
	cwd: cwd ?? dirname(file),
	tool_input:
		tool === "NotebookEdit" ? { notebook_path: file } : { file_path: file },
	...(agent === undefined ? {} : { agent_id: agent }),
});

const inject = (input) => run(INJECT, input).said;

const reset = (dir, session, event = "PreCompact") =>
	run(RESET, {
		session_id: session,
		hook_event_name: event,
		cwd: dir,
		...(event === "SessionStart" ? { source: "compact" } : {}),
	});

const sha = (text) =>
	createHash("sha256").update(text).digest("hex").slice(0, 32);

const seenRoot = (dir) =>
	join(
		git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir"),
		"odin",
		"guidance-seen",
	);

/** Sets the times of `path` to `days` days ago. */
const ageDays = (path, days) => {
	const then = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
	utimesSync(path, then, then);
};

/** Makes `path` a link to the folder `target`: a junction on Windows (no privilege
    needed; elsewhere Node makes a symlink). Undefined, or why no link can be made
    here, for the caller to skip with. */
const folderLink = (target, path) => {
	mkdirSync(dirname(path), { recursive: true });
	try {
		symlinkSync(target, path, "junction");
		return undefined;
	} catch (error) {
		if (error?.code === "EPERM" || error?.code === "EACCES")
			return `unavailable: cannot create a link here (${error.code})`;
		throw error;
	}
};

/** A stand-in home folder outside every repository, holding old files and folders
    (one named like a session hash): what a planted link must never reach. */
const decoyHome = (base, inner = "") => {
	const home = join(base, "decoy-home");
	const at = join(home, inner);
	const folders = [join(at, sha("s1"), "inner"), join(at, "Documents")];
	for (const folder of folders) mkdirSync(folder, { recursive: true });
	writeFileSync(join(at, "notes.txt"), "keep");
	for (const path of [...folders, join(at, sha("s1")), join(at, "notes.txt")])
		ageDays(path, 30);
	return home;
};

/** Every path under `dir`, sorted, `/`-separated. */
const tree = (dir) =>
	readdirSync(dir, { recursive: true })
		.map((path) => String(path).replaceAll("\\", "/"))
		.sort();

/** Text of `lines` numbered lines, each `width` bytes with its newline. */
const lines = (count, width = 64) =>
	Array.from(
		{ length: count },
		(_, i) => `${`line ${i}`.padEnd(width - 1, ".")}\n`,
	).join("");

describe("repoRootOf", () => {
	it(
		"starts at a file and finds the repository above it (POSIX answers ENOTDIR at file/.git)",
		() => {
			const dir = initRepo(mkdtempSync(join(tmpdir(), "odin-root-of-")));
			mkdirSync(join(dir, "src"), { recursive: true });
			writeFileSync(join(dir, "src", "a.ts"), "x");
			expect(repoRootOf(join(dir, "src", "a.ts"))).toBe(resolve(dir));
			rmSync(dir, { recursive: true, force: true });
		},
		TIMEOUT,
	);
});

describe("the git stub", () => {
	it("records a git run, so a hook that ran git fails its test", () => {
		const res = spawnSync("git", ["rev-parse", "--git-common-dir"], {
			encoding: "utf-8",
			env: { ...process.env, PATH: stub.dir, Path: stub.dir, ...stub.env },
		});
		expect(res.status).not.toBe(0);
		expect(readFileSync(stub.sentinel, "utf-8")).toContain("rev-parse");
		rmSync(stub.sentinel);
	});
});

// ---- shadow off -----------------------------------------------------------------

describe("inject-guidance: shadow off is silent and never runs git", () => {
	it(
		"no config, an inline config, or no guidance section: nothing, fast",
		() => {
			for (const config of [
				null,
				{ version: 1 },
				{ version: 1, guidance: { mode: "inline" } },
			]) {
				const { dir } = repo(config);
				guide(dir, "", "ROOT GUIDANCE");
				const file = put(dir, "src/a.ts", "x");
				const { said, ms } = run(INJECT, read(file));
				expect(said).toBe("");
				// Generous: a node start on a loaded machine; the bound is that no git
				// or tree walk runs, which the stub already pins.
				expect(ms).toBeLessThan(scaled(3_000));
			}
		},
		TIMEOUT,
	);

	it(
		"a file outside any repository: nothing",
		() => {
			const base = mkdtempSync(join(tmpdir(), "odin-guidance-norepo-"));
			dirs.push(base);
			const file = put(base, "loose/a.ts", "x");
			expect(inject(read(file))).toBe("");
		},
		TIMEOUT,
	);

	it(
		"a broken config fails open: no guidance, one [odin-hook] note",
		() => {
			const { dir } = repo(null);
			put(dir, ".odin/config.json", "{ not json");
			guide(dir, "", "ROOT GUIDANCE");
			const file = put(dir, "src/a.ts", "x");
			const said = inject(read(file));
			expect(said).toMatch(/^\[odin-hook\] guidance not injected: /);
			expect(said).toContain(".odin/config.json");
			expect(said).not.toContain("ROOT GUIDANCE");
		},
		TIMEOUT,
	);

	it(
		"a config that is a link to a missing file is broken, never absent",
		(ctx) => {
			const { dir } = repo(null);
			const skip = danglingLink(join(dir, ".odin", "config.json"));
			if (skip) return ctx.skip(skip);
			const file = put(dir, "src/a.ts", "x");
			expect(inject(read(file))).toMatch(
				/^\[odin-hook\] guidance not injected: .*link to a missing file/,
			);
		},
		TIMEOUT,
	);
});

// ---- shadow on ------------------------------------------------------------------

describe("inject-guidance: shadow on tells each guidance once per session and agent", () => {
	it(
		"the first Read tells the root and folder guidance, root first; a second Read in the folder tells nothing",
		() => {
			const { dir } = repo();
			guide(dir, "", "ROOT GUIDANCE\n");
			guide(dir, "src/a", "A GUIDANCE\n");
			guide(dir, "other", "OTHER GUIDANCE\n");
			const file = put(dir, "src/a/x.ts", "x");
			const said = inject(read(file));
			expect(said).toContain(".odin/guidance/architecture.md");
			expect(said).toContain(".odin/guidance/src/a/architecture.md");
			expect(said.indexOf("ROOT GUIDANCE")).toBeGreaterThan(-1);
			expect(said.indexOf("ROOT GUIDANCE")).toBeLessThan(
				said.indexOf("A GUIDANCE"),
			);
			expect(said).not.toContain("OTHER GUIDANCE");
			expect(inject(read(put(dir, "src/a/y.ts", "y")))).toBe("");
			// A file in a folder with guidance of its own tells only that one.
			const other = inject(read(put(dir, "other/z.ts", "z")));
			expect(other).toContain("OTHER GUIDANCE");
			expect(other).not.toContain("ROOT GUIDANCE");
		},
		TIMEOUT,
	);

	it(
		"another agent, or another session, is told again; the main session and agent_id are apart",
		() => {
			const { dir } = repo();
			guide(dir, "", "ROOT GUIDANCE\n");
			const file = put(dir, "a.ts", "x");
			expect(inject(read(file))).toContain("ROOT GUIDANCE");
			expect(inject(read(file, { agent: "agent-1" }))).toContain(
				"ROOT GUIDANCE",
			);
			expect(inject(read(file, { agent: "agent-1" }))).toBe("");
			expect(inject(read(file, { agent: "agent-2" }))).toContain(
				"ROOT GUIDANCE",
			);
			expect(inject(read(file, { session: "s2" }))).toContain("ROOT GUIDANCE");
			expect(inject(read(file))).toBe("");
		},
		TIMEOUT,
	);

	it(
		"the seen markers sit under the git common dir, named by hashes only",
		() => {
			const { dir } = repo();
			guide(dir, "", "ROOT GUIDANCE\n");
			inject(read(put(dir, "a.ts", "x"), { session: "sess", agent: "ag" }));
			const marker = join(
				seenRoot(dir),
				sha("sess"),
				sha("ag"),
				sha(".odin/guidance/architecture.md"),
			);
			expect(existsSync(marker)).toBe(true);
			inject(read(put(dir, "b.ts", "x"), { session: "sess" }));
			expect(existsSync(join(seenRoot(dir), sha("sess"), sha("main")))).toBe(
				true,
			);
		},
		TIMEOUT,
	);

	it(
		"Edit, Write and NotebookEdit (notebook_path) tell it too",
		() => {
			const { dir } = repo();
			guide(dir, "", "ROOT GUIDANCE\n");
			const nb = put(dir, "n/book.ipynb", "{}");
			expect(inject(read(nb, { tool: "NotebookEdit" }))).toContain(
				"ROOT GUIDANCE",
			);
			const fresh = join(dir, "new", "made.ts");
			expect(inject(read(fresh, { tool: "Write", session: "s2" }))).toContain(
				"ROOT GUIDANCE",
			);
			expect(
				inject(read(put(dir, "e.ts", "x"), { tool: "Edit", session: "s3" })),
			).toContain("ROOT GUIDANCE");
		},
		TIMEOUT,
	);

	it(
		"a relative file_path is read from the event's cwd",
		() => {
			const { dir } = repo();
			guide(dir, "sub", "SUB GUIDANCE\n");
			put(dir, "sub/a.ts", "x");
			const said = inject({
				...read(join(dir, "x")),
				cwd: dir,
				tool_input: { file_path: "sub/a.ts" },
			});
			expect(said).toContain("SUB GUIDANCE");
		},
		TIMEOUT,
	);

	it(
		"a 10 KB guidance is cut to 4,096 bytes on a line boundary, ending …cut",
		() => {
			const { dir } = repo();
			const text = lines(160); // 10,240 bytes
			guide(dir, "", text);
			const said = inject(read(put(dir, "a.ts", "x")));
			expect(said).toContain(CUT);
			const body = said.slice(said.indexOf("line 0"), said.indexOf(CUT));
			expect(Buffer.byteLength(body)).toBeLessThanOrEqual(FILE_MAX);
			// Whole lines only: 64 lines of 64 bytes, with the last newline left out.
			expect(`${body}\n`).toBe(lines(64));
			expect(said).not.toContain("line 64.");
		},
		TIMEOUT,
	);

	it(
		"a cut never splits a UTF-8 character when a line is longer than the limit",
		() => {
			const { dir } = repo();
			guide(dir, "", "é".repeat(5000));
			const said = inject(read(put(dir, "a.ts", "x")));
			expect(said).toContain(CUT);
			expect(said).not.toContain("�");
			const body = said.slice(said.indexOf("é"), said.indexOf(CUT));
			expect(Buffer.byteLength(body)).toBeLessThanOrEqual(FILE_MAX);
			expect(Buffer.byteLength(body)).toBeGreaterThan(FILE_MAX - 2);
		},
		TIMEOUT,
	);

	it(
		"over 16 KB in one call: what is left out is not marked seen and comes on the next Read",
		() => {
			const { dir } = repo();
			const folders = ["", "a", "a/b", "a/b/c", "a/b/c/d"];
			for (const [i, folder] of folders.entries())
				guide(dir, folder, `GUIDE-${i}\n${lines(160)}`);
			const file = put(dir, "a/b/c/d/x.ts", "x");
			const first = inject(read(file));
			expect(Buffer.byteLength(first)).toBeLessThanOrEqual(CALL_MAX);
			const told = (text) =>
				folders.map((_, i) => i).filter((i) => text.includes(`GUIDE-${i}\n`));
			const firstTold = told(first);
			expect(firstTold.length).toBeGreaterThan(0);
			expect(firstTold.length).toBeLessThan(folders.length);
			expect(firstTold).toEqual(firstTold.map((_, i) => i));
			const second = inject(read(file));
			expect(Buffer.byteLength(second)).toBeLessThanOrEqual(CALL_MAX);
			expect([...firstTold, ...told(second)]).toEqual(folders.map((_, i) => i));
			expect(inject(read(file))).toBe("");
		},
		TIMEOUT,
	);

	it(
		"a file inside .odin/guidance/ is skipped",
		() => {
			const { dir } = repo();
			const own = guide(dir, "", "ROOT GUIDANCE\n");
			expect(inject(read(own, { tool: "Edit" }))).toBe("");
			expect(inject(read(guide(dir, "src", "SRC\n")))).toBe("");
		},
		TIMEOUT,
	);

	it(
		"a file outside the repository is skipped, even when the session's cwd is in it",
		() => {
			const { base, dir } = repo();
			guide(dir, "", "ROOT GUIDANCE\n");
			const loose = put(base, "loose/f.ts", "x");
			expect(inject(read(loose, { cwd: dir }))).toBe("");
		},
		TIMEOUT,
	);

	it(
		"a path through a link that leaves the repository is skipped",
		(ctx) => {
			const { base, dir } = repo();
			guide(dir, "", "ROOT GUIDANCE\n");
			guide(dir, "ext", "EXT GUIDANCE\n");
			const outside = join(base, "outside");
			put(outside, "f.ts", "x");
			try {
				symlinkSync(outside, join(dir, "ext"), "junction");
			} catch (error) {
				return ctx.skip(`cannot create a link here (${error?.code})`);
			}
			expect(inject(read(join(dir, "ext", "f.ts")))).toBe("");
		},
		TIMEOUT,
	);

	it(
		"a guidance file that is a link to a missing file is skipped, with a note",
		(ctx) => {
			const { dir } = repo();
			guide(dir, "", "ROOT GUIDANCE\n");
			const skip = danglingLink(
				join(dir, ".odin", "guidance", "src", "architecture.md"),
			);
			if (skip) return ctx.skip(skip);
			const said = inject(read(put(dir, "src/a.ts", "x")));
			expect(said).toContain("ROOT GUIDANCE");
			expect(said).toMatch(
				/\[odin-hook\] .*\.odin\/guidance\/src\/architecture\.md.*link to a missing file/,
			);
		},
		TIMEOUT,
	);

	it.each([
		[".odin", ".odin/guidance/architecture.md"],
		[".odin/guidance", ".odin/guidance/architecture.md"],
		[".odin/guidance/src", ".odin/guidance/src/architecture.md"],
	])(
		"guidance reached through a linked %s that leaves the repository is never read, and is named",
		(linked, named, ctx) => {
			const whole = linked === ".odin";
			const { base, dir } = repo(whole ? null : undefined);
			const outside = join(base, "outside");
			if (whole) put(outside, "config.json", JSON.stringify(SHADOW));
			if (linked === ".odin/guidance/src") guide(dir, "", "ROOT GUIDANCE\n");
			const below = whole ? "guidance/architecture.md" : "architecture.md";
			put(outside, below, "OUTSIDE GUIDANCE\n");
			const skip = folderLink(outside, join(dir, linked));
			if (skip) return ctx.skip(skip);
			const said = inject(read(put(dir, "src/a.ts", "x")));
			expect(said).not.toContain("OUTSIDE GUIDANCE");
			expect(said).toContain(
				`[odin-hook] guidance skipped: ${named} is reached through a link out of the repository`,
			);
			if (linked === ".odin/guidance/src")
				expect(said).toContain("ROOT GUIDANCE");
		},
		TIMEOUT,
	);

	it(
		"a file where a guidance folder should be reads as no guidance there; the root guidance is still told",
		() => {
			const { dir } = repo();
			guide(dir, "", "ROOT GUIDANCE\n");
			put(dir, ".odin/guidance/src", "a file, not a folder\n");
			const said = inject(read(put(dir, "src/a.ts", "x")));
			expect(said).toContain("ROOT GUIDANCE");
			expect(said).not.toContain("broke");
		},
		TIMEOUT,
	);

	it.each([
		["not JSON", "{not json", /the hook event is not valid JSON/],
		["JSON but no object", "42", /the hook event is not a JSON object/],
	])(
		"an event that is %s says the hook is broken, never silent",
		(_, input, why) => {
			const said = run(INJECT, input, "PostToolUse").said;
			expect(said).toMatch(/^\[odin-hook\] guidance not injected: /);
			expect(said).toMatch(why);
		},
		TIMEOUT,
	);

	it(
		"a linked worktree keeps its markers in the main repository's common dir",
		() => {
			const { base, dir } = repo();
			git(dir, "add", "-A");
			git(dir, "commit", "-q", "-m", "config");
			const wt = join(base, "wt");
			git(dir, "worktree", "add", "-q", wt);
			guide(wt, "", "WT GUIDANCE\n");
			expect(inject(read(put(wt, "a.ts", "x"), { session: "w" }))).toContain(
				"WT GUIDANCE",
			);
			expect(existsSync(join(seenRoot(dir), sha("w")))).toBe(true);
			reset(wt, "w");
			expect(existsSync(join(seenRoot(dir), sha("w")))).toBe(false);
		},
		TIMEOUT,
	);

	it(
		"a write sweeps session folders older than 7 days and keeps the rest",
		() => {
			const { dir } = repo();
			guide(dir, "", "ROOT GUIDANCE\n");
			const seen = seenRoot(dir);
			const old = join(seen, sha("old-session"));
			const recent = join(seen, sha("recent-session"));
			for (const folder of [old, recent])
				mkdirSync(folder, { recursive: true });
			ageDays(old, 8);
			inject(read(put(dir, "a.ts", "x")));
			expect(readdirSync(seen).sort()).toEqual(
				[sha("s1"), sha("recent-session")].sort(),
			);
		},
		TIMEOUT,
	);

	it(
		"the sweep deletes only a real folder named like a session hash; an old file, an old folder of another name and a link stay",
		(ctx) => {
			const { base, dir } = repo();
			guide(dir, "", "ROOT GUIDANCE\n");
			const seen = seenRoot(dir);
			const other = join(seen, "old-other-name");
			mkdirSync(other, { recursive: true });
			const file = join(seen, sha("old-file"));
			writeFileSync(file, "x");
			const target = join(base, "link-target");
			mkdirSync(target);
			writeFileSync(join(target, "keep.txt"), "keep");
			const link = join(seen, sha("old-link"));
			const skip = folderLink(target, link);
			if (skip) return ctx.skip(skip);
			for (const path of [other, file, target]) ageDays(path, 8);
			inject(read(put(dir, "a.ts", "x")));
			expect(readdirSync(seen).sort()).toEqual(
				[sha("s1"), "old-other-name", sha("old-file"), sha("old-link")].sort(),
			);
			expect(readdirSync(target)).toEqual(["keep.txt"]);
		},
		TIMEOUT,
	);

	it(
		"markers that cannot be written fail open: the guidance is told, with a note",
		() => {
			const { dir } = repo();
			guide(dir, "", "ROOT GUIDANCE\n");
			const seen = seenRoot(dir);
			mkdirSync(dirname(seen), { recursive: true });
			writeFileSync(seen, "not a folder\n");
			const said = inject(read(put(dir, "a.ts", "x")));
			expect(said).toContain("ROOT GUIDANCE");
			expect(said).toMatch(/\[odin-hook\] guidance seen-marks not written: /);
		},
		TIMEOUT,
	);
});

// ---- the seen marks never leave the repository's own git dir (S1) ---------------

describe("seen marks: a planted link or a fake git dir is refused, nothing outside is touched", () => {
	/** A shadow repository with root guidance whose `<common>/<inner>` is a link to a
        decoy home; the decoy, or why no link can be made here. */
	const linkedAt = (inner, decoyInner) => {
		const { base, dir } = repo();
		guide(dir, "", "ROOT GUIDANCE\n");
		const home = decoyHome(base, decoyInner);
		const skip = folderLink(home, join(dir, ".git", inner));
		return { dir, home, skip };
	};

	it(
		"a guidance-seen folder that links out: the marker write touches nothing there and says why",
		(ctx) => {
			const { dir, home, skip } = linkedAt(join("odin", "guidance-seen"), "");
			if (skip) return ctx.skip(skip);
			const before = tree(home);
			const said = inject(read(put(dir, "a.ts", "x")));
			expect(tree(home)).toEqual(before);
			expect(said).toContain("ROOT GUIDANCE");
			expect(said).toMatch(
				/\[odin-hook\] guidance seen-marks not written: .*link/,
			);
		},
		TIMEOUT,
	);

	it(
		"an odin folder that links out: the marker write touches nothing there and says why",
		(ctx) => {
			const { dir, home, skip } = linkedAt("odin", "guidance-seen");
			if (skip) return ctx.skip(skip);
			const before = tree(home);
			const said = inject(read(put(dir, "a.ts", "x")));
			expect(tree(home)).toEqual(before);
			expect(said).toMatch(
				/\[odin-hook\] guidance seen-marks not written: .*link/,
			);
		},
		TIMEOUT,
	);

	it(
		"a .git file whose gitdir names a folder that is no git dir: nothing there is touched",
		() => {
			const base = mkdtempSync(join(tmpdir(), "odin-guidance-"));
			dirs.push(base);
			const dir = join(base, "proj");
			put(
				dir,
				".odin/config.json",
				JSON.stringify({ version: 1, guidance: { mode: "shadow" } }),
			);
			guide(dir, "", "ROOT GUIDANCE\n");
			const home = decoyHome(base, join("odin", "guidance-seen"));
			put(dir, ".git", "gitdir: ../decoy-home\n");
			const before = tree(home);
			const said = inject(read(put(dir, "a.ts", "x")));
			expect(tree(home)).toEqual(before);
			expect(said).toContain("ROOT GUIDANCE");
			expect(said).toMatch(
				/\[odin-hook\] guidance seen-marks not written: .*HEAD/,
			);
		},
		TIMEOUT,
	);

	it(
		"a .git that is itself a link is refused, even to a real git dir: nothing there is touched",
		(ctx) => {
			const base = mkdtempSync(join(tmpdir(), "odin-guidance-"));
			dirs.push(base);
			const real = initRepo(join(base, "real"));
			const seen = join(real, ".git", "odin", "guidance-seen");
			mkdirSync(join(seen, sha("old")), { recursive: true });
			ageDays(join(seen, sha("old")), 30);
			const dir = join(base, "proj");
			put(
				dir,
				".odin/config.json",
				JSON.stringify({ version: 1, guidance: { mode: "shadow" } }),
			);
			guide(dir, "", "ROOT GUIDANCE\n");
			const skip = folderLink(join(real, ".git"), join(dir, ".git"));
			if (skip) return ctx.skip(skip);
			const before = tree(seen);
			const said = inject(read(put(dir, "a.ts", "x")));
			expect(tree(seen)).toEqual(before);
			expect(said).toMatch(
				/\[odin-hook\] guidance not injected: .*\.git.*link/,
			);
		},
		TIMEOUT,
	);

	it(
		"guidance-reset through a guidance-seen folder that links out deletes nothing there and says why",
		(ctx) => {
			const { dir, home, skip } = linkedAt(join("odin", "guidance-seen"), "");
			if (skip) return ctx.skip(skip);
			const before = tree(home);
			const { said } = reset(dir, "s1", "SessionStart");
			expect(tree(home)).toEqual(before);
			expect(said).toMatch(/\[odin-hook\] guidance not reset: .*link/);
		},
		TIMEOUT,
	);
});

// ---- reset on compaction ----------------------------------------------------------

describe("guidance-reset: a compaction forgets what this session was told", () => {
	it(
		"after PreCompact, or SessionStart(compact), the guidance is told again; other sessions keep theirs",
		() => {
			const { dir } = repo();
			guide(dir, "", "ROOT GUIDANCE\n");
			const file = put(dir, "a.ts", "x");
			for (const event of ["PreCompact", "SessionStart"]) {
				expect(inject(read(file))).toContain("ROOT GUIDANCE");
				expect(inject(read(file, { session: "keep" }))).not.toBe("");
				expect(inject(read(file))).toBe("");
				expect(reset(dir, "s1", event).said).toBe("");
				expect(inject(read(file))).toContain("ROOT GUIDANCE");
				expect(inject(read(file, { session: "keep" }))).toBe("");
				reset(dir, "s1", event);
				reset(dir, "keep", event);
			}
		},
		TIMEOUT,
	);

	it(
		"nothing to reset, or no repository, is silent",
		() => {
			const { dir } = repo();
			expect(reset(dir, "never-seen").said).toBe("");
			const base = mkdtempSync(join(tmpdir(), "odin-guidance-norepo-"));
			dirs.push(base);
			expect(reset(base, "s1", "SessionStart").said).toBe("");
		},
		TIMEOUT,
	);

	it(
		"an event that is not JSON says the reset did not happen, never silent",
		() => {
			const { dir } = repo();
			const { said, stderr } = run(RESET, "{not json", "PreCompact", {
				cwd: dir,
			});
			expect(said).toBe("");
			expect(stderr).toMatch(
				/\[odin-hook\] guidance not reset: the hook event is not valid JSON/,
			);
		},
		TIMEOUT,
	);

	it(
		"an event with no session_id says the reset did not happen, never silent",
		() => {
			const { dir } = repo();
			const input = {
				hook_event_name: "SessionStart",
				source: "compact",
				cwd: dir,
			};
			expect(run(RESET, input).said).toMatch(
				/\[odin-hook\] guidance not reset: the hook event has no session_id/,
			);
			const pre = run(RESET, { hook_event_name: "PreCompact", cwd: dir });
			expect(pre.stderr).toMatch(/guidance not reset: .*no session_id/);
		},
		TIMEOUT,
	);

	it(
		"an fs error while finding the repository (EACCES) is a problem line and exit 0, never a crash",
		() => {
			const { base, dir } = repo();
			const preload = join(base, "fail-lstat.cjs");
			writeFileSync(
				preload,
				[
					'const fs = require("node:fs");',
					"const real = fs.lstatSync;",
					"fs.lstatSync = (path, ...rest) => {",
					'\tif (String(path).replaceAll("\\\\", "/").endsWith(process.env.FAIL_LSTAT_END))',
					'\t\tthrow Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });',
					"\treturn real(path, ...rest);",
					"};",
					'require("node:module").syncBuiltinESMExports();',
					"",
				].join("\n"),
			);
			const input = {
				session_id: "s1",
				hook_event_name: "SessionStart",
				source: "compact",
				cwd: join(dir, "sub"),
			};
			const { said } = run(RESET, input, "SessionStart", {
				env: {
					NODE_OPTIONS: `--require "${preload.replaceAll("\\", "/")}"`,
					FAIL_LSTAT_END: "/sub/.git",
				},
			});
			expect(said).toMatch(/\[odin-hook\] guidance not reset: .*EACCES/);
		},
		TIMEOUT,
	);

	it(
		"an event with no cwd finds the repository as inject-guidance does (the hook's own working folder), not CLAUDE_PROJECT_DIR",
		() => {
			const { dir } = repo();
			const other = repo().dir;
			guide(dir, "", "ROOT GUIDANCE\n");
			const file = put(dir, "a.ts", "x");
			expect(inject(read(file))).toContain("ROOT GUIDANCE");
			run(
				RESET,
				{ session_id: "s1", hook_event_name: "PreCompact" },
				"PreCompact",
				{
					cwd: dir,
					env: { CLAUDE_PROJECT_DIR: other },
				},
			);
			expect(existsSync(join(seenRoot(dir), sha("s1")))).toBe(false);
		},
		TIMEOUT,
	);
});

// ---- registration -----------------------------------------------------------------

describe("hooks.json registers both hooks", () => {
	const hooks = JSON.parse(
		readFileSync(join(ROOT, "hooks", "hooks.json"), "utf-8"),
	).hooks;
	const commandOf = (name) => `node "\${CLAUDE_PLUGIN_ROOT}/hooks/${name}"`;
	const uses = (name) => (entry) =>
		entry.hooks.some((hook) => hook.command === commandOf(name));

	it("the injector runs after Read, Edit, Write, MultiEdit and NotebookEdit only", () => {
		const entries = hooks.PostToolUse.filter(uses("inject-guidance.mjs"));
		expect(entries).toHaveLength(1);
		expect(entries[0].hooks).toHaveLength(1);
		expect(entries[0].hooks[0].timeout).toBeLessThanOrEqual(10);
		const full = new RegExp(`^(?:${entries[0].matcher})$`);
		for (const tool of ["Read", "Edit", "Write", "MultiEdit", "NotebookEdit"])
			expect(full.test(tool), tool).toBe(true);
		for (const tool of ["Bash", "Grep", "ReadX", "Glob"])
			expect(full.test(tool), tool).toBe(false);
	});

	it("the reset is the second command of the SessionStart compact and PreCompact entries", () => {
		const compact = hooks.SessionStart.filter(
			(entry) => entry.matcher === "compact",
		);
		expect(compact).toHaveLength(1);
		expect(compact[0].hooks.map((hook) => hook.command)).toEqual([
			commandOf("session-state-restore.mjs"),
			commandOf("guidance-reset.mjs"),
		]);
		expect(hooks.PreCompact).toHaveLength(1);
		expect(hooks.PreCompact[0].hooks.map((hook) => hook.command)).toEqual([
			commandOf("session-state-preserve.mjs"),
			commandOf("guidance-reset.mjs"),
		]);
		expect(
			Object.values(hooks).flat().filter(uses("guidance-reset.mjs")),
		).toHaveLength(2);
	});
});
