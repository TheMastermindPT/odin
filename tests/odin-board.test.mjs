// tests/odin-board.test.mjs — `odin board [--map <effort>] [--text]` (W3c S4a M3): one
// contract-1 envelope whose `data` is { mode, board, lines, text, path, html } (the
// last two are S4b's, odin-board-html.test.mjs). With no map it is
// the feature view (from `odin status --all`, in-process), with one map that map, with
// several and no `--map` a list (never a guess). The board composes the status rows,
// the map items and each worktree's last five commits; drift between the map and the
// work is computed, never written back; a map with issues reads its offline snapshot.
// Also: `map` and `board` in `--help`, `--schema` and the copied-plugin smoke list.

import { readFileSync, rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { REQUIRED_COMMANDS } from "../scripts/dev/smoke-copied-plugin.mjs";
import { danglingLink } from "./helpers/dangling-link.mjs";
import { validate } from "./helpers/json-schema.ts";
import { board, item, mapCheck, mapOf, putMap } from "./helpers/maps.mjs";
import { runOdin } from "./helpers/odin.ts";
import {
	featureFile,
	git,
	initRepo,
	put,
	status,
	temps,
} from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-board-");
afterEach(clean);

const SLICE = ".odin/artifacts/features/alpha/slices/01-s1.md";
const INTENT = ".odin/artifacts/features/alpha/intent.md";

/** A main checkout with feature alpha (branch feat/a) and a worktree `a` on feat/a
    that has one commit of its own. */
const fleet = () => {
	const dir = temp();
	const main = initRepo(`${dir}/main`);
	featureFile(main, "alpha", "intent.md", { id: "intent", branch: "feat/a" });
	featureFile(main, "alpha", "slices/01-s1.md", { id: "s1", branch: "feat/a" });
	const a = `${dir}/a`;
	git(main, "worktree", "add", "-q", "-b", "feat/a", a);
	put(a, "a.txt", "a");
	git(a, "add", "a.txt");
	git(a, "commit", "-q", "-m", "work on alpha");
	return { dir, main, a };
};

const ok = (result) => {
	expect(result.exitCode, JSON.stringify(result.envelope)).toBe(0);
	expect(result.envelope).toMatchObject({
		contract: 1,
		command: "board",
		status: "ok",
	});
	expect(Object.keys(result.envelope.data).sort()).toEqual([
		"board",
		"html",
		"lines",
		"mode",
		"path",
		"text",
	]);
	return result.envelope;
};

describe("odin board: which map", () => {
	it(
		"pin 5: with no maps it is the features view, from the status pipeline",
		() => {
			const { main, a } = fleet();
			const envelope = ok(board(main));
			expect(envelope.data.mode).toBe("features");
			const { board: view } = envelope.data;
			expect(view.worktrees.map((w) => w.path)).toEqual([main, a]);
			expect(view.features).toEqual(status(main).envelope.data.features);
			expect(envelope.data.text).toBeNull();
			expect(envelope.data.lines.join("\n")).toContain("alpha");
		},
		TIMEOUT,
	);

	it(
		"pin 4: two maps without --map is a list of both, never a guess; --map picks one",
		() => {
			const { main } = fleet();
			putMap(main, "one", mapOf("one", [item("a")]));
			putMap(main, "two", mapOf("two", [item("a")]));
			const envelope = ok(board(main));
			expect(envelope.data.mode).toBe("map-list");
			expect(envelope.data.board.maps).toEqual([
				{
					effort: "one",
					path: "docs/maps/one.md",
					title: "Effort one",
					state: "acceptable",
				},
				{
					effort: "two",
					path: "docs/maps/two.md",
					title: "Effort two",
					state: "acceptable",
				},
			]);
			expect(envelope.data.board).not.toHaveProperty("items");
			const picked = ok(board(main, ["--map", "two"]));
			expect(picked.data.mode).toBe("map");
			expect(picked.data.board.map.effort).toBe("two");
		},
		TIMEOUT,
	);

	it(
		"one map is picked by itself; --map naming a missing or broken map is broken",
		() => {
			const { main } = fleet();
			putMap(main, "solo", mapOf("solo", [item("a")]));
			const solo = ok(board(main));
			expect(solo.data.mode).toBe("map");
			expect(solo.data.board.map).toEqual({
				effort: "solo",
				title: "Effort solo",
				updated: "2026-11-27T10:00:00Z",
			});
			const missing = board(main, ["--map", "ghost"]);
			expect(missing.exitCode).toBe(2);
			expect(missing.envelope).toMatchObject({ status: "broken", data: null });
			putMap(main, "bad", mapOf("bad", [item("a", { depends_on: ["a"] })]));
			const bad = board(main, ["--map", "bad"]);
			expect(bad.exitCode).toBe(2);
			expect(bad.envelope.diagnostics.join("\n")).toMatch(/cycle a -> a/);
		},
		TIMEOUT,
	);

	it(
		"a Markdown file that is no map is not counted: alone it gives the features view, beside one map that map",
		() => {
			const { main } = fleet();
			putMap(main, "level1", "# Level 1\n\nA game level.\n");
			const note = "docs/maps/level1.md: not read as a map (no odin-map block)";
			const none = ok(board(main, ["--stdout"]));
			expect(none.data.mode).toBe("features");
			expect(none.diagnostics).toContain(note);
			putMap(main, "solo", mapOf("solo", [item("a")]));
			const { data, diagnostics } = ok(board(main, ["--stdout"]));
			expect(data.mode).toBe("map");
			expect(data.board.map.effort).toBe("solo");
			expect(diagnostics).toContain(note);
			putMap(main, "solo", "```odin-map\n{");
			const broken = board(main, ["--stdout"]);
			expect(broken.exitCode).toBe(2);
			expect(broken.envelope.diagnostics).toContain(note);
		},
		TIMEOUT,
	);

	it(
		"--text puts the plain lines in data.text",
		() => {
			const { main } = fleet();
			putMap(main, "solo", mapOf("solo", [item("a")]));
			const { data } = ok(board(main, ["--text"]));
			expect(data.text).toBe(data.lines.join("\n"));
			expect(data.text).toContain("solo");
		},
		TIMEOUT,
	);
});

describe("odin board: worktrees", () => {
	it(
		"pin 6: a prunable worktree row is unknown and kept; an unborn one has no commits; never a crash",
		() => {
			const { dir, main } = fleet();
			git(main, "worktree", "add", "-q", "-b", "feat/gone", `${dir}/gone`);
			rmSync(`${dir}/gone`, { recursive: true, force: true });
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
			putMap(main, "solo", mapOf("solo", [item("a")]));
			for (const args of [[], ["--map", "solo"]]) {
				const { data } = ok(board(main, args));
				const rows = data.board.worktrees;
				expect(rows.map((w) => w.path)).toContain(`${dir}/gone`);
				expect(rows.find((w) => w.path === `${dir}/gone`)).toMatchObject({
					branch: "feat/gone",
					state: "unknown (prunable)",
					commits: null,
				});
				expect(rows.find((w) => w.path === `${dir}/new`)).toMatchObject({
					state: "ok",
					commits: [],
				});
				expect(data.lines.join("\n")).toContain("unknown (prunable)");
			}
		},
		TIMEOUT,
	);

	it(
		"each worktree carries its last five commits, newest first",
		() => {
			const { main, a } = fleet();
			for (const n of [1, 2, 3, 4, 5]) {
				put(a, `n${n}.txt`, String(n));
				git(a, "add", "-A");
				git(a, "commit", "-q", "-m", `step ${n}`);
			}
			putMap(main, "solo", mapOf("solo", [item("a")]));
			const row = ok(board(main)).data.board.worktrees.find(
				(w) => w.path === a,
			);
			expect(row.commits.map((c) => c.subject)).toEqual([
				"step 5",
				"step 4",
				"step 3",
				"step 2",
				"step 1",
			]);
			expect(row.commits[0].sha).toBe(git(a, "rev-parse", "HEAD"));
		},
		TIMEOUT,
	);
});

describe("odin board: a row's commits are its branch's own (W3 F3b B2: Q70, G6)", () => {
	it(
		"commits are <base>..HEAD: a fresh worktree lists none and owns no drift; main's commits never show",
		() => {
			const { dir, main, a } = fleet();
			featureFile(main, "beta", "intent.md", {
				id: "intent",
				branch: "feat/b",
			});
			const b = `${dir}/b`;
			git(main, "worktree", "add", "-q", "-b", "feat/b", b);
			const ref = ".odin/artifacts/features/beta/intent.md";
			putMap(main, "solo", mapOf("solo", [item("beta", { ref })]));
			const { data } = ok(board(main, ["--stdout"]));
			const of = (path) => data.board.worktrees.find((w) => w.path === path);
			expect(of(b).commits).toEqual([]);
			expect(of(main).commits).toEqual([]);
			expect(of(a).commits.map((c) => c.subject)).toEqual(["work on alpha"]);
			expect(data.board.drift).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"with no base ref the commits are null with a diagnostic, never borrowed",
		() => {
			const main = initRepo(`${temp()}/main`);
			git(main, "branch", "-m", "trunk");
			const { envelope } = board(main, ["--stdout"]);
			const [row] = envelope.data.board.worktrees;
			expect(row.commits).toBeNull();
			expect(envelope.diagnostics).toContain(".: commits unknown: no base ref");
		},
		TIMEOUT,
	);
});

describe("odin board: why each row's feature is current, and its last stage", () => {
	it(
		"pin: current_by is branch where the intent names the branch, latest-change elsewhere, null for an unreadable row; last_stage is the cycle log's latest stage on the branch",
		() => {
			const { dir, main, a } = fleet();
			put(
				git(main, "rev-parse", "--path-format=absolute", "--git-common-dir"),
				"odin/cycles.jsonl",
				`${JSON.stringify({ v: 1, time: "2026-11-20T10:00:00.000Z", branch: "feat/a", session: "s1", event: "stage", stage: "implement", via: "skill" })}\n`,
			);
			git(main, "worktree", "add", "-q", "-b", "feat/gone", `${dir}/gone`);
			rmSync(`${dir}/gone`, { recursive: true, force: true });
			const rows = ok(board(main, ["--stdout"])).data.board.worktrees;
			const of = (path) => rows.find((w) => w.path === path);
			expect(of(main)).toMatchObject({
				feature: "alpha",
				current_by: "latest-change",
				last_stage: null,
			});
			expect(of(a)).toMatchObject({
				feature: "alpha",
				current_by: "branch",
				last_stage: "implement",
			});
			expect(of(`${dir}/gone`)).toMatchObject({
				state: "unknown (prunable)",
				current_by: null,
				last_stage: null,
			});
		},
		TIMEOUT,
	);
});

/** Every scalar under `value` with its path: [path, scalar]. */
const scalars = (value, at = "") => {
	if (value === null) return [];
	if (Array.isArray(value))
		return value.flatMap((v, i) => scalars(v, `${at}[${i}]`));
	if (typeof value === "object")
		return Object.entries(value).flatMap(([k, v]) => scalars(v, `${at}.${k}`));
	return [[at, value]];
};

describe("odin board: traceability", () => {
	it(
		"pin 11: every scalar in data.board traces to the status JSON, the map JSON or the git log",
		() => {
			const { main, a } = fleet();
			const map = mapOf("trace", [
				item("s1", { status: "doing", ref: SLICE, owner: "worker" }),
				item("intent", { ref: INTENT, depends_on: ["s1"], kind: "epic" }),
				item("later", { kind: "task", status: "blocked", owner: null }),
			]);
			putMap(main, "trace", map);
			// --stdout: a default run writes .odin/board.html, which would change the
			// untracked count the status read below sees.
			const { data } = ok(board(main, ["--stdout"]));
			expect(data.mode).toBe("map");
			expect(data.board.drift.length).toBeGreaterThan(0);
			const sources = [
				status(main, ["--all"]).envelope.data,
				status(main).envelope.data,
				// each row's current_by and last_stage: that worktree's own plain status
				status(a).envelope.data,
				// who waits, as the board reads it (status-waiting.ts waitingOn): `--all`
				// says who moves next there instead
				{ who: "unknown", reason: "no open question or lead step" },
				map,
				[main, a].map((wt) =>
					git(wt, "log", "-n", "5", "--format=%H%x09%s")
						.split("\n")
						.map((line) => line.split("\t")),
				),
			];
			const known = new Set(
				sources.flatMap((s) => scalars(s).map(([, v]) => v)),
			);
			const invented = scalars(data.board).filter(([, v]) => !known.has(v));
			expect(invented).toEqual([]);
		},
		TIMEOUT,
	);
});

describe("odin board: drift and snapshot", () => {
	it(
		"pin 13: drift notes are computed (unapproved ref in progress; a todo item a worktree branch owns), never written back",
		() => {
			const { main, a } = fleet();
			const map = mapOf("drift", [
				item("s1", { status: "review", ref: SLICE }),
				item("intent", { ref: INTENT }),
				item("free", { status: "done" }),
			]);
			const file = putMap(main, "drift", map);
			const before = readFileSync(file, "utf-8");
			const { data } = ok(board(main));
			expect(data.board.drift).toEqual([
				{ item: "s1", status: "review", ref: SLICE, approval: "none" },
				{
					item: "intent",
					status: "todo",
					worktree: a,
					branch: "feat/a",
					feature: "alpha",
				},
			]);
			const text = data.lines.join("\n");
			expect(text).toContain(
				`drift: s1 is review but ${SLICE} approval is none`,
			);
			expect(text).toContain(
				"drift: intent is todo but feat/a owns feature alpha",
			);
			expect(data.board.items.map((i) => i.status)).toEqual([
				"review",
				"todo",
				"done",
			]);
			expect(readFileSync(file, "utf-8")).toBe(before);
		},
		TIMEOUT,
	);

	it(
		"pin 12: a map with an issue reads its snapshot: missing, present, corrupt or dangling",
		(context) => {
			const { main } = fleet();
			putMap(main, "gh", mapOf("gh", [item("a", { issue: 12 })]));
			const snapshot = ".odin/maps/gh.snapshot.json";
			const missing = ok(board(main)).data;
			expect(missing.board.snapshot).toEqual({
				status: "missing",
				path: snapshot,
			});
			expect(missing.lines.join("\n")).toContain("run odin map sync gh");

			put(
				main,
				snapshot,
				JSON.stringify({ fetched_at: "2026-11-27T09:00:00Z" }),
			);
			const present = ok(board(main)).data;
			expect(present.board.snapshot).toEqual({
				status: "present",
				path: snapshot,
				fetched_at: "2026-11-27T09:00:00Z",
			});
			expect(present.lines.join("\n")).toContain(
				"snapshot from 2026-11-27T09:00:00Z",
			);

			put(main, snapshot, "{ corrupt");
			const corrupt = ok(board(main));
			expect(corrupt.data.board.snapshot).toMatchObject({
				status: "broken",
				path: snapshot,
			});
			expect(corrupt.diagnostics.join("\n")).toMatch(/gh\.snapshot\.json/);

			put(main, snapshot, JSON.stringify({ issues: [] }));
			expect(ok(board(main)).data.board.snapshot.status).toBe("broken");

			rmSync(`${main}/${snapshot}`);
			const why = danglingLink(`${main}/${snapshot}`);
			if (why) return context.skip(why);
			const dangling = ok(board(main));
			expect(dangling.data.board.snapshot.status).toBe("broken");
		},
		TIMEOUT,
	);

	it(
		"a map with no issue has no snapshot part",
		() => {
			const { main } = fleet();
			putMap(main, "plain", mapOf("plain", [item("a")]));
			expect(ok(board(main)).data.board.snapshot).toBeNull();
		},
		TIMEOUT,
	);
});

describe("odin map and odin board: schema and help", () => {
	it(
		"pin 14: --schema describes every envelope; --help lists both; the smoke requires both",
		() => {
			const { main } = fleet();
			const boardSchema = runOdin(["board", "--schema"]).json();
			const mapSchema = runOdin(["map", "--schema"]).json();
			const boards = [board(main).envelope];
			putMap(main, "one", mapOf("one", [item("a", { issue: 3 })]));
			boards.push(board(main, ["--text"]).envelope);
			put(main, ".odin/maps/one.snapshot.json", "{");
			boards.push(board(main).envelope);
			putMap(main, "two", mapOf("two", [item("a")]));
			boards.push(board(main).envelope, board(main, ["--map", "x"]).envelope);
			for (const envelope of boards)
				expect(validate(envelope, boardSchema), envelope.summary).toEqual([]);
			const maps = [mapCheck(main).envelope];
			putMap(main, "two", mapOf("two", [item("a", { depends_on: ["a"] })]));
			maps.push(mapCheck(main).envelope);
			putMap(
				main,
				"two",
				mapOf("two", [
					item("b"),
					item("a", { status: "done", depends_on: ["b"] }),
				]),
			);
			maps.push(mapCheck(main).envelope);
			expect(maps.map((m) => m.verdict)).toEqual([
				"acceptable",
				"broken",
				"uncertain",
			]);
			for (const envelope of maps)
				expect(validate(envelope, mapSchema), envelope.summary).toEqual([]);
			const help = runOdin(["--help"]).json();
			const names = help.data.commands.map((c) => c.name);
			expect(names).toEqual(expect.arrayContaining(["map", "board"]));
			expect(REQUIRED_COMMANDS).toEqual(
				expect.arrayContaining(["map", "board"]),
			);
		},
		TIMEOUT,
	);
});
