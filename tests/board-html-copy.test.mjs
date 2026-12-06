// tests/board-html-copy.test.mjs — `odin board`'s HTML copy (W3c S4 "Action Inbox"): a
// three-sentence Brief on top, then Waiting on you, What each agent is doing, a Heads-up
// group only when there is a hazard, and the effort's progress with its "Left" list and
// a collapsed "Finished steps". Every sentence is built from the board alone, by the
// Tech Lead's copy spec, and the page never lists one map item twice: an item shown
// under Waiting on you is left out of Left and Finished, with a note that keeps the
// counts honest. Rendered in-process from hand-built views, with a fixed clock.

import { describe, expect, it } from "vitest";
import { renderBoardHtml } from "../src/board-html.ts";

const NOW = Date.parse("2026-11-27T12:00:00.000Z");
const F = ".odin/artifacts/features";

/** A readable, clean, idle worktree row; `extra` laid over it. */
const row = (name, extra = {}) => ({
	path: `/repo/${name.replaceAll("/", "-")}`,
	name,
	branch: name,
	head: "abc1234",
	feature: null,
	next: null,
	waiting_on: { who: "unknown", reason: "nothing pending" },
	behind_base: {
		status: "ok",
		ref: "main",
		behind: 0,
		changed: [],
		note: "local refs",
	},
	rebase: { status: "ready" },
	dirty: { changed: 0, untracked: 0 },
	state: "ok",
	commits: [],
	current_by: null,
	last_stage: null,
	...extra,
});

const ITEMS = [
	{
		id: "s1",
		title: "Ask-marker provenance",
		kind: "slice",
		status: "done",
		depends_on: [],
		ref: `${F}/w3c/slices/01-provenance.md`,
		issue: 41,
		owner: "worker",
	},
	{
		id: "s2",
		title: "Typed decision log",
		kind: "slice",
		status: "review",
		depends_on: ["s1"],
		ref: `${F}/w3c/slices/02-decide.md`,
		issue: 42,
		owner: "lead",
	},
	{
		id: "s3",
		title: "Fleet view",
		kind: "slice",
		status: "done",
		depends_on: ["s1"],
		issue: 43,
		owner: "worker",
	},
	{
		id: "s4b",
		title: "Board HTML renderer",
		kind: "slice",
		status: "doing",
		depends_on: ["s2", "s3"],
		ref: `${F}/w3c/slices/04b-board-html.md`,
		issue: 45,
		owner: "worker",
	},
	{
		id: "s4c",
		title: "Wayfinder and map sync",
		kind: "slice",
		status: "blocked",
		depends_on: ["s4b"],
		owner: "human",
	},
	{
		id: "e1",
		title: "Orchestration epic",
		kind: "epic",
		status: "todo",
		depends_on: ["s4c"],
		ref: `${F}/w3c/intent.md`,
	},
];

const WORKING = row("feat/w3c", {
	feature: "w3c",
	current_by: "branch",
	dirty: { changed: 0, untracked: 1 },
	next: {
		action: "draft",
		reason: "finish intent.md",
		target: `${F}/w3c/intent.md`,
	},
});

/** The preview's board: one working agent, two idle checkouts, three items waiting. */
const mapView = (extra = {}) => ({
	mode: "map",
	board: {
		map: {
			effort: "wave-3c",
			title: "Wave 3c",
			updated: "2026-11-27T10:00:00Z",
		},
		items: ITEMS,
		worktrees: [
			row("main", { feature: "w3c", current_by: "latest-change" }),
			WORKING,
			row("spike/board-layout", {
				feature: "w3c",
				current_by: "latest-change",
			}),
		],
		drift: [
			{
				item: "s2",
				status: "review",
				ref: `${F}/w3c/slices/02-decide.md`,
				approval: "none",
			},
			{
				item: "s1",
				status: "done",
				ref: `${F}/w3c/slices/01-provenance.md`,
				approval: "none",
			},
			{
				item: "e1",
				status: "todo",
				worktree: WORKING.path,
				branch: "feat/w3c",
				feature: "w3c",
			},
		],
		snapshot: { status: "missing", path: ".odin/maps/wave-3c.snapshot.json" },
		fleet: { overlaps: [], drift: [] },
		...extra,
	},
});

const decode = (s) =>
	s
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&quot;", '"')
		.replaceAll("&#39;", "'")
		.replaceAll("&amp;", "&");

/** The visible text of an HTML fragment, whitespace collapsed. */
const textOf = (html) =>
	decode(html.replace(/<[^>]*>/g, ""))
		.replace(/\s+/g, " ")
		.trim();

const briefOf = (html) =>
	textOf(html.match(/<p class="brief[^"]*">(.*?)<\/p>/s)[1]);

/** The `<section>` labelled `label`, or undefined. */
const sectionOf = (html, label) =>
	html.match(
		new RegExp(
			`<section class="section" aria-label="${label}">(.*?)</section>`,
			"s",
		),
	)?.[1];

const count = (html, text) => html.split(text).length - 1;

describe("odin board HTML: the Brief", () => {
	it("pin: is exactly three sentences, one per question, for the preview fixture", () => {
		const brief = briefOf(renderBoardHtml(mapView(), NOW));
		expect(brief).toBe(
			"3 things need you. One agent is working on Board HTML renderer; the other 2 checkouts are idle. You're 2 of 6 steps in, with 4 left.",
		);
		expect(brief.split(/(?<=\.) (?=[A-Z0-9])/)).toHaveLength(3);
	});

	it("pin: with nothing waiting it opens with Nothing needs you right now., and so does Waiting on you", () => {
		const html = renderBoardHtml(
			mapView({ items: ITEMS.filter((i) => i.id === "s4b"), drift: [] }),
			NOW,
		);
		expect(briefOf(html)).toBe(
			"Nothing needs you right now. One agent is working on Board HTML renderer; the other 2 checkouts are idle. 0 of 1 step finished so far.",
		);
		expect(html).toMatch(/<p class="brief is-calm">/);
		expect(textOf(sectionOf(html, "Waiting on you"))).toBe(
			"Waiting on you Nothing needs you right now.",
		);
	});

	it("a finished map rails green and says every step is finished", () => {
		const done = ITEMS.map((i) => ({ ...i, status: "done", owner: "worker" }));
		const html = renderBoardHtml(mapView({ items: done, drift: [] }), NOW);
		expect(html).toMatch(/<p class="brief is-done">/);
		expect(briefOf(html)).toMatch(/ All 6 steps are finished\.$/);
	});
});

describe("odin board HTML: nothing is listed twice, the counts reconcile", () => {
	it("pin: an item under Waiting on you is not repeated under Left or Finished steps", () => {
		const html = renderBoardHtml(mapView(), NOW);
		const waiting = textOf(sectionOf(html, "Waiting on you"));
		expect(waiting).toContain(
			"Wayfinder and map sync is blocked and waiting on your decision.",
		);
		expect(waiting).toContain(
			"Typed decision log is ready for review, but its plan hasn't been approved yet.",
		);
		expect(waiting).toContain(
			"Ask-marker provenance is marked finished, but its plan hasn't been approved yet.",
		);
		for (const title of [
			"Wayfinder and map sync",
			"Typed decision log",
			"Ask-marker provenance",
		])
			expect(count(html, title), title).toBe(1);
		const progress = textOf(sectionOf(html, "Effort progress"));
		expect(progress).toContain("4 steps left");
		expect(progress).toContain("2 of 6 steps finished");
		expect(progress).toContain(
			"1 in progress · 1 ready for review · 1 blocked · 1 not started",
		);
		// Left: 2 shown + 2 above = 4 left; Finished: 1 shown + 1 above = 2 done.
		expect(progress).toContain("Left (2) 2 more listed under Waiting on you");
		expect(progress).toContain(
			"Finished steps (1) 1 more needs approval above · Click to show",
		);
		expect(progress).toContain(
			"Orchestration epic · work already active on feat/w3c",
		);
		expect(
			count(sectionOf(html, "Effort progress"), '<details class="item">'),
		).toBe(3);
	});

	it("when every remaining step is waiting, Left says so in one quiet line", () => {
		const items = ITEMS.filter((i) => ["s1", "s4c"].includes(i.id));
		const html = renderBoardHtml(mapView({ items, drift: [] }), NOW);
		expect(textOf(sectionOf(html, "Effort progress"))).toContain(
			"Every remaining step is listed under Waiting on you above.",
		);
	});

	it("pin: worktree approvals are deduped by their normalised target, and skip a target the drift already covers", () => {
		const approve = (name, target) =>
			row(name, {
				feature: "w3c",
				current_by: "branch",
				waiting_on: { who: "lead", reason: "approve" },
				next: { action: "approve", reason: `approve ${target}`, target },
			});
		const html = renderBoardHtml(
			mapView({
				worktrees: [
					approve("feat/a", `./${F}/w3c/slices/04b-board-html.md`),
					approve("feat/b", `${F}/w3c/slices/04b-board-html.md`),
					approve("feat/c", `${F}/w3c/slices/02-decide.md`),
				],
			}),
			NOW,
		);
		const waiting = textOf(sectionOf(html, "Waiting on you"));
		expect(count(waiting, "is ready for your approval.")).toBe(1);
		expect(waiting).toContain(
			"The plan for Board HTML renderer is ready for your approval.",
		);
		expect(waiting).toMatch(/^Waiting on you 4 items /);
	});
});

describe("odin board HTML: what each agent is doing", () => {
	it("pin: a branch-owning row shows its step and stage; a latest-change row has no step of its own; a waiting human is waiting on you", () => {
		const html = renderBoardHtml(
			mapView({
				items: ITEMS.filter((i) => i.id === "s4b"),
				drift: [],
				worktrees: [
					row("feat/w3c", {
						feature: "w3c",
						current_by: "branch",
						last_stage: "implement",
						behind_base: {
							status: "ok",
							ref: "main",
							behind: 2,
							changed: [],
							note: "n",
						},
					}),
					row("feat/side", {
						feature: "w3c",
						current_by: "latest-change",
						dirty: { changed: 2, untracked: 1 },
					}),
					row("feat/ask", {
						feature: "w3c",
						current_by: "branch",
						waiting_on: {
							who: "human",
							asked_at: new Date(NOW - 120_000).toISOString(),
						},
					}),
				],
			}),
			NOW,
		);
		const agents = textOf(sectionOf(html, "What each agent is doing"));
		expect(agents).toContain(
			"feat/w3c · Working on Board HTML renderer (implementing) · 2 commits behind main Behind main",
		);
		expect(agents).toContain(
			"feat/side · No step of its own · 2 edited, 1 new Editing",
		);
		expect(agents).toContain(
			"feat/ask · Waiting on you: 1 question on Board HTML renderer (asked 2m ago) Waiting on you",
		);
		expect(agents.indexOf("feat/ask")).toBeLessThan(agents.indexOf("feat/w3c"));
		expect(textOf(sectionOf(html, "Waiting on you"))).toContain(
			"An agent working on Board HTML renderer asked you a question (2m ago).",
		);
		expect(briefOf(html)).toMatch(/^One agent is waiting on your answer\. /);
	});

	it("names a base branch as idle and an unreadable checkout as unreadable", () => {
		const html = renderBoardHtml(
			mapView({
				worktrees: [
					row("main"),
					row("gone", { state: "unknown (prunable)", dirty: null }),
				],
			}),
			NOW,
		);
		const agents = textOf(sectionOf(html, "What each agent is doing"));
		expect(agents).toContain("main · Base branch, idle Idle");
		expect(agents).toContain(
			"gone · Missing on disk · safe to clean up Needs cleanup",
		);
	});
});

describe("odin board HTML: Heads-up", () => {
	it("pin: appears only with a hazard: absent on a calm board, present for an overlap or a rebase block", () => {
		expect(
			sectionOf(renderBoardHtml(mapView(), NOW), "Heads-up"),
		).toBeUndefined();
		const a = row("feat/a", { feature: "alpha", current_by: "branch" });
		const b = row("feat/b", { feature: "beta", current_by: "branch" });
		const overlap = renderBoardHtml(
			mapView({
				worktrees: [a, b],
				fleet: {
					overlaps: [
						{
							worktrees: [a.path, b.path],
							slices: ["x", "y"],
							paths: ["src/shared.ts"],
						},
					],
					drift: [],
				},
			}),
			NOW,
		);
		expect(textOf(sectionOf(overlap, "Heads-up"))).toContain(
			"feat/a and feat/b both plan to edit src/shared.ts.",
		);
		const blocked = renderBoardHtml(
			mapView({
				worktrees: [
					row("feat/r", {
						rebase: { status: "blocked", files: ["a.ts", "b.ts"] },
					}),
				],
			}),
			NOW,
		);
		expect(textOf(sectionOf(blocked, "Heads-up"))).toContain(
			"feat/r conflicts with newer changes on main in 2 files.",
		);
	});
});

describe("odin board HTML: features-only and map-list wording", () => {
	const slice = (id, approval) => ({
		id,
		file: `${F}/a/slices/${id}.md`,
		title: id,
		status: "draft",
		approval,
		provenance: null,
	});

	it("pin: features-only counts approved slices", () => {
		const html = renderBoardHtml(
			{
				mode: "features",
				board: {
					features: [
						{
							slug: "alpha",
							path: `${F}/alpha`,
							status: "draft",
							current: true,
							branch: "feat/a",
							last_changed: null,
							intent: null,
							slices: [slice("s1", "matches"), slice("s2", "none")],
						},
					],
					worktrees: [row("main")],
					fleet: { overlaps: [], drift: [] },
				},
			},
			NOW,
		);
		expect(briefOf(html)).toBe(
			"Nothing needs you right now. No agent is working right now. 1 of 2 steps approved across 1 feature.",
		);
		expect(html).toContain("<h1>Features</h1>");
		const features = textOf(sectionOf(html, "Features in this repo"));
		expect(features).toContain("1 of 2 steps approved");
		expect(features).toContain(
			"No effort map yet · run /odin:wayfinder to create one",
		);
		expect(features).toContain("alpha · 1 of 2 approved In progress");
	});

	it("pin: map-list asks for a pick and names at most three maps", () => {
		const maps = ["a", "b", "c", "d"].map((effort) => ({
			effort,
			path: `docs/maps/${effort}.md`,
			title: `Effort ${effort}`,
			state: "acceptable",
		}));
		const html = renderBoardHtml(
			{
				mode: "map-list",
				board: {
					maps,
					worktrees: [row("main")],
					fleet: { overlaps: [], drift: [] },
				},
			},
			NOW,
		);
		expect(html).toContain("<h1>Choose an effort map</h1>");
		expect(briefOf(html)).toMatch(
			/ Pick a map to see progress: a, b, c, and 1 more\.$/,
		);
		expect(textOf(sectionOf(html, "Effort maps"))).toContain(
			"Effort a · a Ready",
		);
	});
});

describe("odin board HTML: theme and layout", () => {
	it("pin: carries light and dark colours and the mobile layout", () => {
		const html = renderBoardHtml(mapView(), NOW);
		expect(html).toContain("color-scheme: light dark");
		expect(html).toContain("@media (prefers-color-scheme: light)");
		expect(html).toContain("@media (max-width: 520px)");
		expect(html).toContain("Click any row for technical details");
		expect(textOf(html.match(/<footer class="foot">(.*?)<\/footer>/s)[1])).toBe(
			"Built from local git and docs/maps/wave-3c.md · GitHub issues not synced yet (run odin map sync wave-3c) Run git fetch for newer remote commits",
		);
	});
});
