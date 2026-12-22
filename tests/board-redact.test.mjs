// tests/board-redact.test.mjs — `odin board` redacts paths in the reason strings it
// shows (W3c S4c item 0). A git- or file-derived reason (a worktree's `state`, its
// `next`, `waiting_on`, `behind_base` and `rebase` reasons, the features reason, the
// snapshot reason) can hold an absolute path; before rendering, one helper
// (src/board-redact.ts) replaces the repository root with `.` and the home folder
// with `~`, and the same redacted board feeds both the HTML page and `--text`.

import { rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { boardCommandWith } from "../src/board.ts";
import { renderBoardHtml } from "../src/board-html.ts";
import { linesOf } from "../src/board-lines.ts";
import { pathRedactor, redactView } from "../src/board-redact.ts";
import { danglingLink } from "./helpers/dangling-link.mjs";
import { item, mapOf, putMap } from "./helpers/maps.mjs";
import { initRepo, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-board-redact-");
afterEach(clean);

/** Every spelling a personal path can take in a reason: as given, with `\`, with `/`. */
const spellings = (path) => [
	...new Set([path, path.replaceAll("/", "\\"), path.replaceAll("\\", "/")]),
];

const hits = (text, path) =>
	spellings(path).filter((p) => text.toLowerCase().includes(p.toLowerCase()))
		.length;

const HOME = ["C:", "Users", "someone"].join("/");
const ROOT = `${HOME}/work/repo`;

const row = (why) => ({
	path: ROOT,
	name: "feat/a",
	branch: "feat/a",
	head: "abc1234",
	feature: null,
	next: { action: "unknown", reason: why("next"), target: null },
	waiting_on: { who: "unknown", reason: why("waiting") },
	behind_base: { status: "unknown", ref: null, reason: why("behind") },
	rebase: { status: "unknown", reason: why("rebase") },
	dirty: null,
	state: `unknown (${why("state")})`,
	commits: null,
});

const PLANS = { features: [], briefs: [], gates: [], unread: [] };
const FLEET = { overlaps: [], drift: [] };

/** A reason naming both a path inside the repository and one under the home folder,
    each in the other spelling too. */
const why = (what) =>
	`${what}: cannot read ${ROOT}/.git/x and ${HOME.replaceAll("/", "\\")}\\other\\y`;

/** A feature whose approval, status and acceptance could not be read because of `why`. */
const plan = (why) => ({
	slug: "alpha",
	path: "alpha",
	status: { status: "unavailable", reason: why },
	current: true,
	branch: null,
	last_changed: null,
	intent: null,
	slices: [
		{
			id: "s1",
			file: "s1.md",
			title: null,
			status: { status: "unavailable", reason: why },
			approval: `broken: ${why}`,
			provenance: null,
			acceptance: { state: "broken", commit: null, reason: why },
		},
	],
});

const views = () => [
	{
		mode: "features",
		plans: { ...PLANS, features: [plan(why("plan"))] },
		board: {
			features: [plan(why("plan"))],
			worktrees: [row(why)],
			fleet: FLEET,
		},
	},
	{
		mode: "map",
		plans: {
			...PLANS,
			features: [plan(why("map"))],
			briefs: [
				{
					kind: "designs",
					file: "b.md",
					title: null,
					status: "ready",
					approval: `broken: ${why("brief")}`,
				},
			],
			gates: [{ file: "s1.md", state: "unknown", reason: why("gate") }],
			unread: [why("unread")],
		},
		board: {
			map: { effort: "e", title: "E", updated: "2026-11-27" },
			items: [item("a", { issue: 3 })],
			worktrees: [row(why)],
			drift: [],
			snapshot: { status: "broken", path: "x", reason: why("snapshot") },
			fleet: FLEET,
		},
	},
	{
		mode: "features",
		plans: PLANS,
		board: {
			features: { status: "unavailable", reason: why("features") },
			worktrees: [row(why)],
			fleet: FLEET,
		},
	},
];

describe("odin board: reason strings never name a personal path", () => {
	it("pin: every reason the HTML and the lines render is redacted to . and ~", () => {
		const redact = pathRedactor({ root: ROOT, home: HOME });
		for (const view of views()) {
			const shown = redactView(view, redact);
			const html = renderBoardHtml(shown);
			const text = linesOf(shown).join("\n");
			expect(hits(JSON.stringify(shown.board.features ?? []), HOME)).toBe(0);
			expect(hits(JSON.stringify(shown.plans), HOME)).toBe(0);
			expect(hits(html, HOME), html).toBe(0);
			expect(hits(text, HOME), text).toBe(0);
			expect(html).toContain("./.git/x");
			expect(html).toContain("~\\other\\y");
		}
	});

	it("pin: a next step's target under the home folder renders with 0 personal-path hits", () => {
		const redact = pathRedactor({ root: ROOT, home: HOME });
		const target = `${HOME.replaceAll("/", "\\")}\\other\\plan.md`;
		const ok = {
			...row(why),
			state: "ok",
			current_by: "branch",
			last_stage: null,
			feature: "alpha",
			waiting_on: { who: "lead", reason: why("waiting") },
			next: { action: "approve", reason: why("next"), target },
		};
		const view = {
			mode: "features",
			plans: PLANS,
			board: { features: [], worktrees: [ok], fleet: FLEET },
		};
		const html = renderBoardHtml(redactView(view, redact));
		expect(html).toContain("~\\other\\plan.md");
		expect(hits(html, HOME), html).toBe(0);
	});

	it("the redactor maps the root before the home, both spellings, and leaves a longer name alone", () => {
		const redact = pathRedactor({ root: ROOT, home: HOME });
		expect(redact(`at ${ROOT}/a and ${ROOT.replaceAll("/", "\\")}\\b`)).toBe(
			"at ./a and .\\b",
		);
		expect(redact(`${HOME}/z`)).toBe("~/z");
		expect(redact(`${HOME}x/z`)).toBe(`${HOME}x/z`);
		expect(redact("no path")).toBe("no path");
	});

	it(
		"pin: a snapshot reason holding the fixture's home-like path renders with 0 personal-path hits (HTML and --text)",
		(context) => {
			const home = temp();
			const main = initRepo(`${home}/main`);
			putMap(main, "gh", mapOf("gh", [item("a", { issue: 12 })]));
			const snapshot = `${main}/.odin/maps/gh.snapshot.json`;
			rmSync(snapshot, { force: true });
			const skip = danglingLink(snapshot);
			if (skip) return context.skip(skip);
			const command = boardCommandWith({ open: () => {}, homeDir: home });
			const page = command.run(["--stdout"], { cwd: main });
			const text = command.run(["--text"], { cwd: main });
			expect(page.data.board.snapshot.status).toBe("broken");
			expect(hits(page.data.html, home)).toBe(0);
			expect(hits(text.data.text, home)).toBe(0);
			expect(hits(page.diagnostics.join("\n"), home)).toBe(0);
			expect(text.data.text).toMatch(/snapshot broken: .*\.[\\/]\.odin/);
		},
		TIMEOUT,
	);
});
