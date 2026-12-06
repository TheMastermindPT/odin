// tests/odin-board-html.test.mjs — `odin board` HTML (W3c S4b). By default the board is
// written, atomically and never through a link that leaves the repository, to
// `.odin/board.html` under the home of `.odin/` (the main checkout for a linked
// worktree); `--stdout` writes nothing and returns the page in `data.html`; `--open`
// writes it and opens it through an injected opener (never a real browser here);
// `--text` writes nothing (S4a). The three are mutually exclusive (exit 2). The page is
// inert: one escape for every value, no script, no handler, no non-http link, a CSP
// meta, `color-scheme`, and every value it shows traces to `data.board`. The board
// also carries the fleet checks (`data.board.fleet`: overlaps and brief drift).

import {
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { boardCommandWith } from "../src/board.ts";
import { renderBoardHtml } from "../src/board-html.ts";
import { gatePacket } from "../src/cross-gate.ts";
import { board, item, mapOf, putMap } from "./helpers/maps.mjs";
import {
	commonDirOf,
	featureFile,
	git,
	ignoredOdinRepo,
	initRepo,
	put,
	temps,
} from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-board-html-");
afterEach(clean);

const HTML_FILE = ".odin/board.html";

/** A main checkout (feature alpha on feat/a) and a worktree `a` with one commit. */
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

/** Two worktrees whose branch-owned slices both write `src/shared.ts`. */
const overlapFleet = () => {
	const dir = temp();
	const main = ignoredOdinRepo(dir);
	for (const [slug, branch] of [
		["alpha", "feat/a"],
		["beta", "feat/b"],
	]) {
		featureFile(main, slug, "intent.md", { id: "intent", branch });
		featureFile(main, slug, "slices/01-s1.md", {
			id: "s1",
			branch,
			writes: ["src/shared.ts"],
		});
	}
	git(main, "worktree", "add", "-q", "-b", "feat/a", `${dir}/a`);
	git(main, "worktree", "add", "-q", "-b", "feat/b", `${dir}/b`);
	return { dir, main, a: `${dir}/a`, b: `${dir}/b` };
};

const KEYS = ["board", "html", "lines", "mode", "path", "text"];

const ok = (result) => {
	expect(result.exitCode, JSON.stringify(result.envelope)).toBe(0);
	expect(result.envelope).toMatchObject({ command: "board", status: "ok" });
	expect(Object.keys(result.envelope.data).sort()).toEqual(KEYS);
	return result.envelope.data;
};

/** A link at `path` to `target`; undefined, or why none can be made here. */
const linkOr = (target, path) => {
	try {
		symlinkSync(target, path, "junction");
		return undefined;
	} catch (error) {
		if (error?.code === "EPERM" || error?.code === "EACCES")
			return `unavailable: cannot create a link here (${error.code})`;
		throw error;
	}
};

const fileLink = (target, path) => {
	try {
		symlinkSync(target, path, "file");
		return undefined;
	} catch (error) {
		if (error?.code === "EPERM" || error?.code === "EACCES")
			return `unavailable: cannot create a file link here (${error.code})`;
		throw error;
	}
};

// ---- inertness -------------------------------------------------------------------

const TAGS = new Set(
	"html head meta title style body main header div span h1 p strong section details summary svg path circle line dl dt dd ul li footer a".split(
		" ",
	),
);
const ATTRS = new Set(
	"lang charset name content http-equiv class style aria-hidden aria-label viewBox d fill stroke stroke-width stroke-linecap stroke-linejoin stroke-dasharray cx cy r x1 y1 x2 y2 open href".split(
		" ",
	),
);

const tagsOf = (html) =>
	[...html.matchAll(/<([a-zA-Z][\w-]*)([^>]*)>/g)].map(([, name, rest]) => ({
		name,
		attrs: [...rest.matchAll(/([^\s="/]+)(?:="([^"]*)")?/g)].map(
			([, attr, value]) => ({ attr, value }),
		),
	}));

/** The page has no live markup: known tags and attributes only, no handler, no
    script, no href but an http(s) one. */
const expectInert = (html) => {
	expect(html).not.toMatch(/<script/i);
	expect(html).not.toMatch(/<img/i);
	for (const { name, attrs } of tagsOf(html)) {
		expect(TAGS, name).toContain(name.toLowerCase());
		for (const { attr, value } of attrs) {
			expect(attr).not.toMatch(/^on/i);
			expect(ATTRS, `${name} ${attr}`).toContain(attr);
			if (attr === "href") expect(value).toMatch(/^https?:\/\//);
		}
	}
};

const expectHead = (html) => {
	expect(html.startsWith("<!doctype html>")).toBe(true);
	expect(html.trimEnd().endsWith("</html>")).toBe(true);
	expect(html).toContain(
		`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`,
	);
	expect(html).toContain("color-scheme: light dark");
	expect(html).toContain("--odin-fg: var(--foreground,");
	expect(html).toContain("@media (max-width: 520px)");
};

const esc = (s) =>
	s
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");

const HOSTILE = [
	`<script>alert('x')</script>`,
	`"><img src=x onerror=alert(1)>`,
	"javascript:alert(1)",
	`' onmouseover='alert(2)`,
];

/** A different hostile string for each call. */
const hostile = (() => {
	let n = 0;
	return () => `${HOSTILE[n++ % HOSTILE.length]}${n}`;
})();

const hostileRow = () => ({
	path: hostile(),
	name: hostile(),
	branch: hostile(),
	head: hostile(),
	feature: hostile(),
	next: { action: hostile(), reason: hostile(), target: hostile() },
	waiting_on: { who: "human", asked_at: hostile() },
	behind_base: {
		status: "ok",
		ref: hostile(),
		behind: 2,
		changed: [hostile()],
		note: hostile(),
	},
	rebase: { status: "blocked", files: [hostile()] },
	dirty: { changed: 1, untracked: 2 },
	state: hostile(),
	commits: [{ sha: hostile(), subject: hostile() }],
	current_by: "branch",
	last_stage: hostile(),
});

/** Readable hostile rows, one of each kind the agent rows tell apart. */
const hostileOkRows = () => [
	{
		...hostileRow(),
		state: "ok",
		waiting_on: { who: "human", asked_at: "2026-11-27T10:00:00.000Z" },
	},
	{
		...hostileRow(),
		state: "ok",
		waiting_on: { who: "unknown", reason: hostile() },
	},
	{
		...hostileRow(),
		state: "ok",
		next: { action: "approve", reason: hostile(), target: hostile() },
		waiting_on: { who: "lead", reason: hostile() },
	},
	{
		...hostileRow(),
		state: "ok",
		current_by: "latest-change",
		waiting_on: { who: "unknown", reason: hostile() },
		next: { action: "reconcile", reason: hostile(), target: hostile() },
	},
];

const hostileFleet = () => ({
	overlaps: [
		{
			worktrees: [hostile(), hostile()],
			slices: [hostile(), hostile()],
			paths: [hostile()],
		},
	],
	drift: [{ feature: hostile(), worktrees: [hostile(), hostile()] }],
});

const hostileViews = () => [
	{
		mode: "map",
		board: {
			map: { effort: hostile(), title: hostile(), updated: hostile() },
			items: ["todo", "doing", "review", "blocked", "done"].map((status) => ({
				id: hostile(),
				title: hostile(),
				kind: "slice",
				status,
				depends_on: [],
				ref: hostile(),
				issue: 7,
				owner: "worker",
			})),
			worktrees: [hostileRow(), ...hostileOkRows()],
			drift: [
				{
					item: hostile(),
					status: "doing",
					ref: hostile(),
					approval: hostile(),
				},
				{
					item: hostile(),
					status: "todo",
					worktree: hostile(),
					branch: hostile(),
					feature: hostile(),
				},
			],
			snapshot: { status: "broken", path: hostile(), reason: hostile() },
			fleet: hostileFleet(),
		},
	},
	{
		mode: "features",
		board: {
			features: [
				{
					slug: hostile(),
					path: hostile(),
					status: hostile(),
					current: true,
					branch: hostile(),
					last_changed: hostile(),
					intent: null,
					slices: [
						{
							id: hostile(),
							file: hostile(),
							title: hostile(),
							status: hostile(),
							approval: hostile(),
							provenance: null,
						},
					],
				},
			],
			worktrees: [hostileRow(), ...hostileOkRows()],
			fleet: hostileFleet(),
		},
	},
	{
		mode: "map-list",
		board: {
			maps: [
				{
					effort: hostile(),
					path: hostile(),
					title: hostile(),
					state: "broken",
				},
			],
			worktrees: [hostileRow(), ...hostileOkRows()],
			fleet: hostileFleet(),
		},
	},
];

/** Every string scalar under `value`. */
const stringsOf = (value) => {
	if (value === null || value === undefined) return [];
	if (Array.isArray(value)) return value.flatMap(stringsOf);
	if (typeof value === "object") return Object.values(value).flatMap(stringsOf);
	return typeof value === "string" ? [value] : [];
};

describe("odin board HTML: inert by construction", () => {
	it("pin: a board of hostile values in every mode renders no live markup, every value escaped", () => {
		for (const view of hostileViews()) {
			const html = renderBoardHtml(view);
			expectHead(html);
			expectInert(html);
			const special = stringsOf(view.board).filter((v) => /[&<>"']/.test(v));
			expect(special.length).toBeGreaterThan(10);
			for (const value of special) expect(html, view.mode).not.toContain(value);
			for (const row of view.board.worktrees)
				expect(html).toContain(esc(row.name));
			expect(html).toContain(esc(view.board.worktrees[1].last_stage));
			expect(html).toContain(esc(view.board.worktrees[3].next.target));
			expect(html).toContain(esc(view.board.fleet.overlaps[0].paths[0]));
		}
	});

	it(
		"pin: hostile map titles, branches and commit subjects through the real command stay inert",
		() => {
			const { main, a } = fleet();
			const branch =
				process.platform === "win32"
					? "feat/x'&y=z"
					: `feat/"><img-src=x-onerror=alert(1)>'`;
			git(a, "checkout", "-q", "-b", branch);
			put(a, "b.txt", "b");
			git(a, "add", "b.txt");
			git(a, "commit", "-q", "-m", `"><img src=x onerror=alert(1)> <script>`);
			const map = mapOf("xss", [
				item("a", { title: `<script>alert('a')</script>`, issue: 4 }),
				item("b", { title: `javascript:alert("b")`, status: "doing" }),
			]);
			map.title = `"><img src=x onerror=alert(1)>`;
			putMap(main, "xss", map);
			const data = ok(board(main, ["--stdout"]));
			expectInert(data.html);
			expect(data.html).toContain(esc(map.title));
			expect(data.html).toContain(esc(branch));
			expect(data.html).toContain(
				esc(`"><img src=x onerror=alert(1)> <script>`),
			);
		},
		TIMEOUT,
	);
});

// ---- traceability ------------------------------------------------------------------

/** Template text: words the page itself says, never data. */
const LABELS = new Set([
	// header, Brief and section heads
	"Click any row for technical details",
	"Features",
	"Choose an effort map",
	"Nothing needs you right now.",
	"things need you.",
	"One agent is waiting on your answer.",
	"One step is blocked and waiting on your decision.",
	"One plan needs your approval.",
	"One issue needs your attention before continuing.",
	"No agent is working right now.",
	"No agent is working right now, and",
	"checkout cannot be read.",
	"checkouts cannot be read.",
	"No agent is on a tracked step, though",
	"has uncommitted edits.",
	"checkouts have uncommitted edits.",
	"One agent is working on",
	"One agent on",
	"is paused waiting on your answer",
	"is waiting for review or handoff",
	"; the other checkout is idle.",
	"; the other",
	"checkouts are idle.",
	"other checkout has uncommitted edits.",
	"other checkouts have uncommitted edits.",
	"other checkout is idle.",
	"other checkouts are idle.",
	"agent is working and",
	"agents are working and",
	"is waiting on you.",
	"are waiting on you.",
	"is waiting for review or handoff.",
	"are waiting for review or handoff.",
	"agents are working right now.",
	"agents are paused waiting on your answer.",
	"agents are active across your checkouts.",
	"This effort map has no steps yet.",
	"All",
	"step",
	"steps",
	"are finished.",
	"of",
	"finished so far.",
	"You're",
	"in, with",
	"left.",
	"Feature plans could not be read.",
	"No features are tracked in this repo yet.",
	"feature",
	"features",
	"tracked, with no steps written yet.",
	"across",
	"are approved.",
	"approved across",
	"Pick a map to see progress:",
	", and",
	"more.",
	"Waiting on you",
	"What each agent is doing",
	"Heads-up",
	"Effort progress",
	"Features in this repo",
	"Effort maps",
	"item",
	"items",
	"note",
	"notes",
	"checkout",
	"checkouts",
	"map",
	"maps",
	// Waiting on you
	"An agent on",
	"An agent working on",
	"asked you a question",
	"Question",
	"is blocked and waiting on your decision.",
	"Blocked",
	"is",
	"in progress",
	"ready for review",
	...["in progress", "ready for review", "marked finished"].flatMap((s) => [
		`is ${s}, but its plan hasn't been approved yet.`,
		`is ${s}, but its plan changed after approval and needs a fresh look.`,
	]),
	"Needs approval",
	"Needs re-approval",
	"Needs attention",
	"The plan for",
	"is ready for your approval.",
	"changed after approval and needs a fresh look.",
	"has a state mismatch to fix before continuing.",
	// What each agent is doing
	"Working on",
	"Waiting on you: 1 question on",
	"Waiting on you: 1 question",
	"asked",
	"Waiting for plan approval",
	"Waiting for fresh plan approval",
	"Paused",
	"until a state mismatch is fixed",
	"Ready for the next step",
	"Ready for next step",
	"on",
	"No step of its own",
	"clean",
	"edited,",
	"new",
	"edited file",
	"edited files",
	"new file",
	"new files",
	"commit",
	"commits",
	"behind",
	"Base branch, idle",
	"Missing on disk",
	"safe to clean up",
	"Needs cleanup",
	"Bare repository",
	"Bare",
	"Checkout could not be read",
	"Unreadable",
	"Up to date",
	"Editing",
	"Idle",
	"Conflict",
	"File overlap",
	"Behind",
	"running",
	"exploring",
	"researching",
	"designing",
	"planning",
	"revising the plan",
	"implementing",
	"validating",
	"diagnosing",
	"reviewing",
	"reviewing architecture",
	"preparing a pull request",
	"committing",
	"updating the map",
	"updating guidance",
	"filing an issue",
	"writing changelog",
	"handing off",
	"drafting",
	"ready for next step",
	"drafting an issue",
	// Heads-up
	"and",
	"both plan to edit",
	"shared files.",
	"conflicts with newer changes on",
	"in",
	"file.",
	"files.",
	"differs across",
	"checkouts.",
	"Plan mismatch",
	"Checkout",
	"is missing on disk and can be cleaned up.",
	"could not be read.",
	"Missing folder",
	"The saved GitHub sync file could not be read.",
	"Sync error",
	// progress, features, maps
	"feature.",
	"features.",
	"step approved",
	"steps approved",
	"step left",
	"steps left",
	"step finished",
	"steps finished",
	"All finished",
	"left",
	"finished",
	"Every step is finished",
	"not started",
	"blocked",
	"Left",
	"more listed under Waiting on you",
	"Every remaining step is listed under Waiting on you above.",
	"work already active on",
	"In progress",
	"Ready for review",
	"Not started",
	"Finished",
	"Finished steps",
	"more needs approval above",
	"Click to show",
	"No features tracked yet. Start with /odin:discover or /odin:wayfinder.",
	"No steps written yet",
	"approved",
	"No effort map yet",
	"run /odin:wayfinder to create one",
	"no steps written yet",
	"Approved",
	"Unavailable",
	"Pick a map to see progress: run odin board --map <name>.",
	"Ready",
	"Has notes",
	"Needs repair",
	"odin board --map",
	// drawers
	"id",
	"status",
	"owner",
	"human",
	"plan file",
	"depends on",
	"issue",
	"synced",
	"approval",
	"active branch",
	"asked at",
	"none",
	"action",
	"file",
	"detail",
	"branch",
	"no commit",
	"by branch",
	"fallback",
	"stage",
	"state",
	"base",
	"up to date with",
	"unknown",
	"rebase",
	"rebase unknown",
	"waiting",
	"next step",
	"conflicts",
	"no commits",
	"slices",
	"files",
	"conflicting files",
	"reason",
	"path",
	"last changed",
	"intent",
	"effort",
	"command",
	// footer
	"Built from local git and docs/maps/",
	".md",
	"GitHub synced",
	"GitHub issues not synced yet",
	"run odin map sync",
	"GitHub sync file unreadable",
	"Built from local git",
	"Run git fetch for newer remote commits",
]);

const decode = (s) =>
	s
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&quot;", '"')
		.replaceAll("&#39;", "'")
		.replaceAll("&amp;", "&");

/** Only separators and punctuation: never data, never words. */
const PUNCT = /^[\s·,.;()#:]+$/;

/** The visible text nodes of the page body. */
const textNodes = (html) =>
	html
		.slice(html.indexOf("<body>"))
		.split(/<[^>]*>/)
		.map((t) => decode(t.trim()))
		.filter((t) => t !== "" && !PUNCT.test(t));

/** A template node's words: split at the page's own separators (` · `, brackets). */
const piecesOf = (t) =>
	t
		.split(/[·()\n]/)
		.map((p) => p.trim())
		.filter((p) => p !== "" && !PUNCT.test(p));

/** Every scalar under `value`, as text. */
const scalarsOf = (value) => {
	if (value === null || value === undefined) return [];
	if (Array.isArray(value)) return value.flatMap(scalarsOf);
	if (typeof value === "object") return Object.values(value).flatMap(scalarsOf);
	return [String(value)];
};

/** The counts the page can derive from the board: every whole number no larger than
    the number of things the board holds (rows, items, maps, features, slices, ...). */
const countsOf = (b) => {
	const features = Array.isArray(b.features) ? b.features : [];
	const size =
		b.worktrees.length +
		(b.items?.length ?? 0) +
		(b.drift?.length ?? 0) +
		(b.maps?.length ?? 0) +
		features.length +
		features.flatMap((f) => f.slices).length +
		b.fleet.overlaps.flatMap((o) => o.paths).length +
		b.worktrees.flatMap((w) =>
			w.rebase?.status === "blocked" ? w.rebase.files : [],
		).length;
	return new Set(Array.from({ length: size + 1 }, (_, n) => String(n)));
};

/** A relative ask time, told from a `waiting_on.asked_at` the board holds. */
const AGO = /^\d+[smhd] ago$/;

/** Text nodes the board does not account for: a node is a value of the board, a
    count, a short sha, a relative time, or template words. */
const untraced = (data) => {
	const known = new Set(scalarsOf(data.board));
	const shas = scalarsOf(
		data.board.worktrees.map((w) => (w.commits ?? []).map((c) => c.sha)),
	);
	const asked = data.board.worktrees.some((w) => w.waiting_on?.who === "human");
	const counts = countsOf(data.board);
	const traced = (t) =>
		LABELS.has(t) ||
		known.has(t) ||
		counts.has(t) ||
		(asked && AGO.test(t)) ||
		(t.length === 7 && shas.some((sha) => sha.startsWith(t)));
	return textNodes(data.html).filter(
		(t) => !traced(t) && !piecesOf(t).every(traced),
	);
};

describe("odin board HTML: every value traces to data.board", () => {
	it(
		"pin: map, features and map-list pages show nothing data.board does not hold",
		() => {
			const { main } = fleet();
			const features = ok(board(main, ["--stdout"]));
			expect(features.mode).toBe("features");
			expect(untraced(features)).toEqual([]);
			expect(features.html).toContain("alpha");
			putMap(
				main,
				"one",
				mapOf("one", [
					item("s1", {
						status: "review",
						ref: ".odin/artifacts/features/alpha/slices/01-s1.md",
						owner: "worker",
						issue: 9,
					}),
					item("i", {
						ref: ".odin/artifacts/features/alpha/intent.md",
						depends_on: ["s1"],
					}),
					item("b", { status: "blocked", kind: "task", owner: null }),
					item("d", { status: "done", kind: "epic" }),
					item("g", { status: "doing" }),
				]),
			);
			const map = ok(board(main, ["--stdout"]));
			expect(map.mode).toBe("map");
			expect(map.board.drift.length).toBeGreaterThan(0);
			expect(untraced(map)).toEqual([]);
			for (const label of [
				"Waiting on you",
				"What each agent is doing",
				"Effort progress",
				"Needs approval",
				"In progress",
				"Blocked",
				"Not started",
				"Finished steps",
			])
				expect(map.html).toContain(label);
			putMap(main, "two", mapOf("two", [item("a")]));
			const list = ok(board(main, ["--stdout"]));
			expect(list.mode).toBe("map-list");
			expect(untraced(list)).toEqual([]);
			expect(list.html).toContain("Effort two");
			for (const data of [features, map, list]) {
				expectHead(data.html);
				expectInert(data.html);
			}
		},
		TIMEOUT,
	);

	it(
		"pin: a write-set overlap is in data.board.fleet and on the page",
		() => {
			const { main, a, b } = overlapFleet();
			const data = ok(board(main, ["--stdout"]));
			expect(data.board.fleet.overlaps).toEqual([
				{
					worktrees: [a, b],
					slices: [
						".odin/artifacts/features/alpha/slices/01-s1.md",
						".odin/artifacts/features/beta/slices/01-s1.md",
					],
					paths: ["src/shared.ts"],
				},
			]);
			expect(data.board.fleet.drift).toEqual([]);
			expect(textNodes(data.html)).toEqual(
				expect.arrayContaining([
					"File overlap",
					"src/shared.ts",
					"feat/a",
					"feat/b",
				]),
			);
			expect(data.html).not.toContain(a);
			expect(untraced(data)).toEqual([]);
			putMap(main, "m", mapOf("m", [item("x")]));
			const map = ok(board(main, ["--stdout"]));
			expect(map.board.fleet.overlaps).toHaveLength(1);
			expect(textNodes(map.html)).toContain("File overlap");
		},
		TIMEOUT,
	);
});

// ---- no home path ------------------------------------------------------------------

/** A folder name no fixture uses, built from parts so this file names no one. */
const PERSON = ["ali", "ce"].join("");

/** A fleet under a home-like folder `<temp>/c/Users/<PERSON>`: `a` (feat/a) owns alpha
    and has a commit, `b` (feat/b) owns beta, both active slices write src/shared.ts
    (an overlap); a detached `c` holds its own, different alpha brief (brief drift)
    and has an open ask (waiting on human); a map item `i`, todo, refs alpha (drift). */
const homeFleet = () => {
	const home = [temp(), "c", "Users", PERSON].join("/");
	const main = ignoredOdinRepo(home);
	for (const [slug, branch] of [
		["alpha", "feat/a"],
		["beta", "feat/b"],
	]) {
		featureFile(main, slug, "intent.md", { id: "intent", branch });
		featureFile(main, slug, "slices/01-s1.md", {
			id: "s1",
			branch,
			writes: ["src/shared.ts"],
		});
	}
	const [a, b, c] = ["a", "b", "c"].map((name) => `${home}/${name}`);
	git(main, "worktree", "add", "-q", "-b", "feat/a", a);
	git(main, "worktree", "add", "-q", "-b", "feat/b", b);
	git(main, "worktree", "add", "-q", "--detach", c);
	put(a, "a.txt", "a");
	git(a, "add", "a.txt");
	git(a, "commit", "-q", "-m", "work on alpha");
	featureFile(c, "alpha", "intent.md", { id: "intent-revised" });
	put(
		commonDirOf(main),
		"odin/asks/toolu_1.json",
		JSON.stringify({ at: Date.now() - 120_000, worktree: c }),
	);
	putMap(
		main,
		"m",
		mapOf("m", [
			item("i", { ref: ".odin/artifacts/features/alpha/intent.md" }),
		]),
	);
	return { home, main, a, b, c };
};

describe("odin board: the shareable outputs name no home folder", () => {
	it(
		"pin: under a home-like path, the page and --text name worktrees by branch (or folder name), never by path",
		() => {
			const { home, main, a, b, c } = homeFleet();
			const page = ok(board(main, ["--stdout"]));
			const { board: data } = page;
			expect(data.drift).toMatchObject([{ item: "i", worktree: a }]);
			expect(data.fleet.overlaps).toMatchObject([{ worktrees: [a, b] }]);
			expect(data.fleet.drift).toEqual([
				{ feature: "alpha", worktrees: [main, c] },
			]);
			const detached = data.worktrees.find((w) => w.path === c);
			expect(detached).toMatchObject({
				branch: "(detached)",
				waiting_on: { who: "human" },
			});
			const text = ok(board(main, ["--text"])).text;
			for (const [file, out] of [
				["board.html", page.html],
				["board.txt", text],
			]) {
				expect(gatePacket(file, out), file).toEqual([]);
				expect(out, file).not.toContain(home);
				expect(out, file).not.toContain(PERSON);
			}
			expect(data.worktrees.map((w) => w.name)).toEqual([
				"main",
				"feat/a",
				"feat/b",
				"c",
			]);
			expect(textNodes(page.html)).toEqual(
				expect.arrayContaining(["branch", "feat/a", "feat/b", "c"]),
			);
			expect(untraced(page)).toEqual([]);
		},
		TIMEOUT,
	);
});

// ---- output modes ------------------------------------------------------------------

describe("odin board: where the page goes", () => {
	it(
		"default writes .odin/board.html and returns its path; --stdout and --text write nothing",
		() => {
			const { main } = fleet();
			const stdout = ok(board(main, ["--stdout"]));
			expect(stdout.path).toBeNull();
			expect(stdout.text).toBeNull();
			expect(existsSync(`${main}/${HTML_FILE}`)).toBe(false);
			const text = ok(board(main, ["--text"]));
			expect(text.html).toBeNull();
			expect(text.path).toBeNull();
			expect(text.text).toBe(text.lines.join("\n"));
			expect(existsSync(`${main}/${HTML_FILE}`)).toBe(false);
			const wrote = ok(board(main));
			expect(wrote.path).toBe(`${main}/${HTML_FILE}`);
			expect(wrote.html).toBeNull();
			expect(wrote.text).toBeNull();
			const page = readFileSync(wrote.path, "utf-8");
			expectHead(page);
			expect(page).toBe(stdout.html);
		},
		TIMEOUT,
	);

	it(
		"from a linked worktree the page goes under the main checkout's .odin/, like status",
		() => {
			const { main, a } = fleet();
			const data = ok(board(a));
			expect(data.path).toBe(`${main}/${HTML_FILE}`);
			expect(existsSync(`${main}/${HTML_FILE}`)).toBe(true);
			expect(existsSync(`${a}/${HTML_FILE}`)).toBe(false);
		},
		TIMEOUT,
	);

	it(
		"pin: --text, --stdout and --open are mutually exclusive (exit 2), and nothing is written",
		() => {
			const { main } = fleet();
			const opened = [];
			const command = boardCommandWith({ open: (p) => opened.push(p) });
			for (const args of [
				["--text", "--stdout"],
				["--text", "--open"],
				["--stdout", "--open"],
				["--text", "--stdout", "--open"],
			]) {
				const result = board(main, args);
				expect(result.exitCode, args.join(" ")).toBe(2);
				expect(result.envelope).toMatchObject({ status: "broken", data: null });
				expect(result.envelope.diagnostics.join("\n")).toMatch(
					/mutually exclusive/,
				);
				expect(() => command.run(args, { cwd: main })).toThrow(
					/mutually exclusive/,
				);
			}
			expect(existsSync(`${main}/${HTML_FILE}`)).toBe(false);
			expect(opened).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"pin: --open writes the page, then calls the opener with its path; a failing opener is broken",
		() => {
			const { main } = fleet();
			const opened = [];
			const command = boardCommandWith({
				open: (p) => {
					opened.push({ path: p, there: existsSync(p) });
				},
			});
			const result = command.run(["--open"], { cwd: main });
			expect(result.status).toBe("ok");
			expect(result.data.path).toBe(`${main}/${HTML_FILE}`);
			expect(opened).toEqual([{ path: result.data.path, there: true }]);
			const failing = boardCommandWith({
				open: () => {
					throw new Error("no browser");
				},
			});
			expect(() => failing.run(["--open"], { cwd: main })).toThrow(
				/board: wrote .*board\.html but could not open it: no browser/,
			);
		},
		TIMEOUT,
	);
});

describe("odin board: the write is atomic and never leaves the repository", () => {
	it(
		"pin: the page replaces the old one whole, leaves no temp file, and replaces a link instead of writing through it",
		(context) => {
			const { dir, main } = fleet();
			put(main, HTML_FILE, "old");
			ok(board(main));
			expect(readFileSync(`${main}/${HTML_FILE}`, "utf-8")).toMatch(
				/^<!doctype html>/,
			);
			expect(readdirSync(`${main}/.odin`).filter((n) => /tmp/.test(n))).toEqual(
				[],
			);
			const outside = `${dir}/outside.html`;
			writeFileSync(outside, "keep");
			const target = `${main}/${HTML_FILE}`;
			rmSync(target);
			const skip = fileLink(outside, target);
			if (skip) return context.skip(skip);
			ok(board(main));
			expect(readFileSync(outside, "utf-8")).toBe("keep");
			expect(lstatSync(target).isSymbolicLink()).toBe(false);
			expect(readFileSync(target, "utf-8")).toMatch(/^<!doctype html>/);
		},
		TIMEOUT,
	);

	it(
		"pin: a .odin/ that links outside the repository is refused (broken), nothing written there",
		(context) => {
			const { dir, main } = fleet();
			const outside = `${dir}/elsewhere`;
			mkdirSync(outside);
			const odin = `${main}/.odin`;
			rmSync(odin, { recursive: true, force: true });
			const why = linkOr(outside, odin);
			if (why) return context.skip(why);
			const result = board(main);
			expect(result.exitCode).toBe(2);
			expect(result.envelope.diagnostics.join("\n")).toMatch(
				/outside .* through a link/,
			);
			expect(existsSync(`${outside}/board.html`)).toBe(false);
			expect(readdirSync(outside)).toEqual([]);
		},
		TIMEOUT,
	);
});
