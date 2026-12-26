// tests/board-html-copy.test.mjs — what `odin board`'s HTML page says, and where. From top
// to bottom: how far the project is, what waits for the developer (one entry per piece
// of work), Now, Next, Later, Finished, and last, folded, every technical fact. It says
// only what the board proves: clock times and never "ago", a step's own status and never
// that someone is working, and a problem never as calm. Rendered in-process from
// hand-built boards (helpers/board-views.mjs) with a fixed clock.

import { describe, expect, it } from "vitest";
import { renderBoardHtml } from "../src/board-html.ts";
import {
	aboveFold,
	asked,
	bodyOf,
	entriesOf,
	FEATURES,
	feature,
	featuresView,
	fold,
	gate,
	listView,
	mapView,
	NOW,
	needs,
	next,
	owner,
	plans,
	row,
	sectionOf,
	slice,
	step,
	textOf,
	titlesOf,
} from "./helpers/board-views.mjs";

const render = (view) => renderBoardHtml(view, NOW);
const ALARMS = "2026-11-21_09-10-11_alarm-rules";
const LOOP = "2026-11-20_08-00-00_heat-control-loop";
const alarmsAsking = owner("k-04-alarm-rules", ALARMS, {
	waiting_on: asked(9),
});

/** Twelve steps: two finished, two started, one blocked by the first, seven to come. */
const STEPS = [
	step("K-01", "Skeleton", "done"),
	step("K-02", "Probe reader", "done", needs("K-01")),
	step("K-03", "Heat control loop", "doing", {
		...needs("K-02"),
		ref: "docs/roadmap/K-03-heat-control-loop.md",
	}),
	step("K-04", "Alarm rules and quiet hours", "doing", needs("K-02")),
	step("K-05", "Touch screen", "blocked", needs("K-03")),
	step("K-06", "Firing curves", "todo", needs("K-03", "K-05")),
	step("K-07", "Glaze library", "todo", needs("K-06")),
	step("K-08", "Shelf planner", "todo", needs("K-07")),
	step("K-09", "Cone offsets", "todo", needs("K-08")),
	step("K-10", "Quiet hours editor", "todo", needs("K-04")),
	step("K-11", "Studio calendar", "todo", needs("K-09")),
	step("K-12", "Public release", "todo", needs("K-11", "K-10")),
];

describe("odin board page: how far the project is", () => {
	it("counts the finished steps first, then the rest by the map's own statuses", () => {
		const html = render(mapView(STEPS));
		expect(aboveFold(html)).toMatch(
			/^Kiln controller As it was on 27 November 2026 at 14:52 2 of 12 steps finished 2 started, 1 blocked, 7 not started\. /,
		);
		expect(html).toContain(
			"<title>Kiln controller: 2 of 12 steps finished</title>",
		);
	});

	it.each([
		[0, 4, null],
		[1, 4, "A5.00 10 0 0 0"],
		[3, 4, "A5.00 10 0 0 1"],
		[4, 4, "full"],
	])("the big moon is lit by the finished part: %i of %i", (done, all, arc) => {
		const items = Array.from({ length: all }, (_, i) =>
			step(`s${i}`, `Step ${i}`, i < done ? "done" : "todo"),
		);
		const [moon] = render(mapView(items)).match(/<svg class="moon".*?<\/svg>/);
		if (arc === null) expect(moon).not.toContain('class="lit"');
		else if (arc === "full")
			expect(moon).toContain('<circle class="lit" r="10"/>');
		else expect(moon).toContain(arc);
	});

	it("a finished map says so, and shows no Now, Next or Later", () => {
		const html = render(mapView(STEPS.map((s) => ({ ...s, status: "done" }))));
		expect(aboveFold(html)).toContain("All 12 steps finished");
		expect(titlesOf(html)).toEqual(["Waiting for you", "Finished"]);
	});

	it("one step, and a map without steps, read as a person would say them", () => {
		const one = render(mapView([step("a", "Probe reader", "todo")]));
		expect(aboveFold(one)).toContain("0 of 1 step finished 1 not started.");
		expect(entriesOf(one, "Next")).toEqual(["Probe reader a Can start now"]);
		expect(aboveFold(render(mapView([])))).toContain(
			"No steps yet This map is empty.",
		);
	});
});

describe("odin board page: waiting for you", () => {
	const alarms = (extra) => owner("k-04-alarm-rules", ALARMS, extra);

	it("a question and a needed approval of one piece of work are one entry, with what to do", () => {
		const html = render(
			mapView(STEPS, {
				worktrees: [
					alarms({
						waiting_on: asked(9),
						next: next("re-approve", `${FEATURES}/${ALARMS}/intent.md`),
					}),
				],
			}),
		);
		expect(entriesOf(html, "Waiting for you")).toEqual([
			"Alarm rules and quiet hours K-04: an agent asked you a question on 27 November at 14:43. Its plan also changed after it was approved, so it needs your yes again. Answer in the window where you started the work. Ask Odin what changed in the plan, then say yes or no.",
		]);
		expect(aboveFold(html)).toContain("1 thing waits for you.");
		expect(entriesOf(html, "Now")[0]).toMatch(
			/^K-04 Alarm rules and quiet hours Waiting for your answer/,
		);
	});

	it("a file that several worktrees and the map name waits once", () => {
		const ref = `${FEATURES}/${LOOP}/slices/01-s1.md`;
		const items = [
			step("K-03", "Heat control loop", "done", { ref }),
			step("K-04", "Alarm rules", "blocked", { owner: "human" }),
		];
		const html = render(
			mapView(items, {
				drift: [{ item: "K-03", status: "done", ref, approval: "none" }],
				worktrees: [
					row("a", { feature: LOOP, next: next("approve", `./${ref}`) }),
					row("b", {
						feature: LOOP,
						next: next("approve", ref.replaceAll("/", "\\")),
					}),
				],
			}),
		);
		expect(entriesOf(html, "Waiting for you")).toEqual([
			"Alarm rules K-04: it is blocked and waits for your decision. Tell Odin what you decided.",
			"Heat control loop K-03: it is marked finished, but its plan has no approval yet. Ask Odin to show you the plan, then say yes or what to change.",
		]);
	});

	it("names work the map does not hold without its date, and a question of no work by its branch", () => {
		const html = render(
			mapView(STEPS, {
				worktrees: [
					owner("feat/x", "2026-11-02_10-00-00_paper-cone_reader", {
						waiting_on: asked(60 * 24 * 400),
					}),
					row("spike", { waiting_on: { who: "human", asked_at: "soon" } }),
				],
			}),
		);
		const [first, second] = entriesOf(html, "Waiting for you");
		expect(first).toContain(
			"Paper cone reader: an agent asked you a question on 23 October 2025 at",
		);
		expect(second).toContain(
			"spike: an agent asked you a question, but the time could not be read.",
		);
	});

	it("says calmly that nothing waits only when Odin could check everything", () => {
		const said = (worktrees) =>
			textOf(
				sectionOf(render(mapView(STEPS, { worktrees })), "Waiting for you"),
			);
		expect(said([row("main")])).toBe(
			"Waiting for you No open question, and no plan that needs your yes.",
		);
		const untold = { who: "unknown", reason: "open ask: log unreadable" };
		for (const broken of [
			row("x", { state: "unknown (EACCES)" }),
			row("x", { waiting_on: untold }),
		])
			expect(said([row("main"), broken])).toContain(
				"it could not check 1 copy of the project",
			);
		const questions = ["asks/toolu_1.json: cannot read"];
		const halfRead = render(
			mapView(STEPS, {}, plans([], { unread: questions })),
		);
		expect(aboveFold(halfRead)).toContain("so something may still wait");
		expect(fold(halfRead)).toContain(questions[0]);
		const unknown = [feature("x", [slice("s1", { approval: "unknown: two" })])];
		const untoldPlan = render(mapView(STEPS, {}, plans(unknown)));
		expect(aboveFold(untoldPlan)).not.toContain("no plan that needs your yes");
		expect(fold(untoldPlan)).toContain("Unreadable approval");
		const unread = render(
			featuresView({ status: "unavailable", reason: "EACCES" }),
		);
		expect(aboveFold(unread)).toContain("The plans could not be read");
		expect(aboveFold(unread)).toContain("so something may still wait");
	});
});

describe("odin board page: nothing that waits is missed", () => {
	const awaiting = { state: "awaiting", commit: null, reason: null };
	const voided = { state: "void", commit: "abc", reason: "its plan changed" };
	const waitingIn = (read, items = STEPS, extra = {}) =>
		entriesOf(render(mapView(items, extra, read)), "Waiting for you");

	it("a ready plan without an approval waits, whatever feature is current; a draft does not", () => {
		const plan = (status) =>
			feature("paper-cone", [slice("s1", { approval: "none", status })]);
		for (const status of ["ready", "in-review"])
			expect(waitingIn(plans([plan(status)]))).toEqual([
				"Paper cone: its plan has no approval yet. Ask Odin to show you the plan, then say yes or what to change.",
			]);
		expect(waitingIn(plans([plan("draft")]))).toEqual([]);
		const changed = feature("paper-cone", [
			slice("s1", { approval: "reopens" }),
		]);
		expect(waitingIn(plans([changed]))[0]).toContain("changed after it was");
	});

	it("a plan that a session repairs first asks for no yes, nor does the intent above it", () => {
		const unread = { status: "in-review", approval: "none" };
		const faulty = { ...unread, contract_faults: ["B1 repeats"] };
		const of = (one) => {
			const it = feature("glaze", [slice("s1", one)]);
			return plans([{ ...it, intent: { ...it.intent, ...unread } }]);
		};
		expect(waitingIn(of(unread))[0]).toContain("no approval yet");
		expect(waitingIn(of(faulty))).toEqual([]);
	});

	it("a flat brief that is ready and not approved waits", () => {
		const brief = {
			kind: "designs",
			file: ".odin/artifacts/designs/2026-11-02_10-00-00_kiln-door.md",
			title: null,
			status: "ready",
			approval: "none",
		};
		expect(waitingIn(plans([], { briefs: [brief] }))[0]).toMatch(
			/^Kiln door: its plan has no approval yet/,
		);
	});

	/** Slice s1 of the feature `slug`, built, with what its proofs say. */
	const builtAs = (slug, state, acceptance = awaiting) => {
		const built = feature(slug, [slice("s1", { acceptance })]);
		const gates = state === null ? [] : [gate(built.slices[0].file, state)];
		return plans([built], { gates });
	};
	const reader = step("a", "Cone reader", "review", {
		ref: `${FEATURES}/glaze/slices/s1.md`,
	});
	const READY =
		"built and the record shows every proof, so have it reviewed or accept it. Ask Odin for a review, or try it and tell Odin that you accept it.";
	const FAILED =
		"built, but a check of it failed or could not finish, so you decide what happens. Ask Odin what the check found, then tell it what to do.";
	const VOID =
		"built, but your earlier yes to it no longer counts, so it needs a new one. Ask Odin what changed, then tell it if you still accept it.";

	it.each([
		["every proof is there", "ready", awaiting, READY],
		["a proof failed or broke", "failed", awaiting, FAILED],
		["its acceptance is void", null, voided, VOID],
	])("a built step waits when %s", (_, state, acceptance, said) => {
		const read = (slug) => builtAs(slug, state, acceptance);
		expect(waitingIn(read("paper-cone"))).toEqual([
			`Paper cone: a step of it is ${said}`,
		]);
		expect(waitingIn(read("glaze"), [reader])).toEqual([
			`Cone reader a: it is ${said}`,
		]);
	});

	it("a built step with proofs still missing does not wait: its card says it", () => {
		const html = render(mapView([reader], {}, builtAs("glaze", "owed")));
		expect(aboveFold(html)).toContain("No open question");
		expect(entriesOf(html, "Now")).toEqual([
			"a Cone reader Ready for review. Built, checks still missing.",
		]);
		expect(fold(html)).toContain("no warnings");
		expect(fold(html)).toContain("checks owed: owed at abc1234");
		// A step of a larger piece, and one of no step of the map.
		const plan = { ...reader, ref: `${FEATURES}/glaze/intent.md` };
		const whole = render(mapView([plan], {}, builtAs("glaze", "owed")));
		expect(entriesOf(whole, "Now")[0]).toContain(
			"A step of it is built, checks still missing.",
		);
		const other = render(mapView([reader], {}, builtAs("paper-cone", "owed")));
		expect(aboveFold(other)).toContain(
			"A step of Paper cone is built, checks still missing.",
		);
	});

	it("a finding that an agent fixes does not wait, and is a warning", () => {
		const html = render(mapView([reader], {}, builtAs("glaze", "fixing")));
		expect(aboveFold(html)).toContain("No open question");
		expect(entriesOf(html, "Now")[0]).toContain(
			"Built, but a check found something to fix.",
		);
		expect(fold(html)).toMatch(/1 warning.*Failed check.*fixing at abc1234/);
	});

	it.each([
		["the judge could not tell", "unknown"],
		["nobody asked the judge", null],
	])("a built step is never calm or accepted when %s", (_, state) => {
		const html = render(mapView([reader], {}, builtAs("glaze", state)));
		expect(aboveFold(html)).toContain(
			"it could not check every built step, so something may still wait for you.",
		);
		expect(aboveFold(html)).not.toContain("accept it");
		expect(entriesOf(html, "Now")[0]).toContain(
			"Built, but Odin could not check if its proofs are all there.",
		);
		expect(fold(html)).toMatch(/1 warning.*Not checked/);
	});

	it("an approval of a flat brief that cannot be read is told, with why", () => {
		const brief = {
			kind: "designs",
			file: ".odin/artifacts/designs/2026-11-02_10-00-00_kiln-door.md",
			title: null,
			status: "ready",
			approval: "broken: bad sidecar",
		};
		const html = render(mapView(STEPS, {}, plans([], { briefs: [brief] })));
		expect(aboveFold(html)).toContain("it could not check every plan");
		expect(fold(html)).toContain(
			`Unreadable approval: Odin could not tell if ${brief.file} is approved. reason broken: bad sidecar`,
		);
	});

	it("several plans of one piece that changed read as several", () => {
		const changed = ["s1", "s2"].map((id) =>
			slice(id, { approval: "reopens" }),
		);
		expect(waitingIn(plans([feature("paper-cone", changed)]))[0]).toContain(
			"2 of its plans changed after they were approved, so they need your yes again.",
		);
	});

	it("an old copy of a plan asks for nothing once the plan itself is approved", () => {
		const read = plans([feature("glaze", [slice("s1")])]);
		const at = (file) => ({
			worktrees: [
				row("old", {
					next: next("approve", `${FEATURES}/glaze/slices/${file}.md`),
				}),
			],
		});
		expect(waitingIn(read, STEPS, at("s1"))).toEqual([]);
		expect(waitingIn(read, STEPS, at("s2"))).toHaveLength(1);
	});

	it("two steps of one plan both show that it waits", () => {
		const file = `${FEATURES}/glaze/slices/s1.md`;
		const items = [
			step("a", "Glaze store", "todo", { ref: file }),
			step("b", "Glaze search", "todo", { ref: `./${file}` }),
		];
		const read = plans([
			feature("glaze", [slice("s1", { approval: "none", status: "ready" })]),
		]);
		expect(waitingIn(read, items)).toHaveLength(2);
		expect(entriesOf(render(mapView(items, {}, read)), "Next")).toEqual([
			"Glaze store a Waiting for your yes to its plan",
			"Glaze search b Waiting for your yes to its plan",
		]);
	});

	it("a question never lands on a finished step: it waits under its own name", () => {
		const items = [step("K-03", "Heat control loop", "done")];
		const worktrees = [owner("k-03-loop", LOOP, { waiting_on: asked(9) })];
		const html = render(mapView(items, { worktrees }));
		expect(entriesOf(html, "Waiting for you")[0]).toMatch(
			/^Heat control loop: an agent asked/,
		);
		expect(entriesOf(html, "Finished")).toEqual(["Heat control loop K-03"]);
	});

	it("the copies that could not be checked are told although something waits", () => {
		const gone = row("x", { state: "unknown (EACCES)" });
		const html = render(mapView(STEPS, { worktrees: [alarmsAsking, gone] }));
		expect(textOf(sectionOf(html, "Waiting for you"))).toContain(
			"Odin could not check 1 copy of the project, so something may still wait for you.",
		);
		expect(fold(html)).toContain(
			"Unreadable working copy: x could not be read.",
		);
	});
});

/** The ids of the section titled `title`, in order. */
const idsIn = (html, title) =>
	[...(sectionOf(html, title) ?? "").matchAll(/class="id">([^<]*)/g)].map(
		(m) => m[1],
	);

describe("odin board page: Now, Next, Later, Finished", () => {
	it("puts every step once, in the part it belongs to", () => {
		const html = render(mapView(STEPS));
		expect(titlesOf(html)).toEqual([
			"Waiting for you",
			"Now",
			"Next",
			"Later",
			"Finished",
		]);
		expect(idsIn(html, "Now")).toEqual(["K-03", "K-04", "K-05"]);
		expect(idsIn(html, "Next")).toEqual([
			"K-06",
			"K-10",
			"K-07",
			"K-08",
			"K-09",
			"K-11",
		]);
		expect(idsIn(html, "Later")).toEqual(["K-12"]);
		expect(idsIn(html, "Finished")).toEqual(["K-01", "K-02"]);
	});

	it("a card says what its step waits for and how many steps hang on it", () => {
		const html = render(mapView(STEPS));
		expect(entriesOf(html, "Now")).toEqual([
			"K-03 Heat control loop Started. 7 of the 10 steps left wait for this one.",
			"K-04 Alarm rules and quiet hours Started.",
			"K-05 Touch screen Blocked. It waits for Heat control loop.",
		]);
		expect(entriesOf(html, "Next").slice(0, 2)).toEqual([
			"Firing curves K-06 After Heat control loop and Touch screen",
			"Quiet hours editor K-10 After Alarm rules and quiet hours",
		]);
	});

	it("next never holds more than six, and the rest stays in sight under Later", () => {
		const free = Array.from({ length: 9 }, (_, i) =>
			step(`f${i}`, `Free ${i}`, "todo"),
		);
		const html = render(mapView(free));
		expect(idsIn(html, "Next")).toHaveLength(6);
		expect(entriesOf(html, "Later")).toEqual([
			"Free 6 f6",
			"Free 7 f7",
			"Free 8 f8",
		]);
		expect(html.indexOf("Free 8")).toBeLessThan(html.indexOf("<details"));
	});

	it("a blocked step without a reason says so, and many reasons are counted", () => {
		const items = [
			step("a", "Alone", "blocked"),
			...["b", "c", "d", "e"].map((id) => step(id, `Dep ${id}`, "doing")),
			step("f", "Crowded", "review", needs("b", "c", "d", "e")),
		];
		const now = entriesOf(render(mapView(items)), "Now");
		expect(now[0]).toBe(
			"a Alone Blocked. The map does not say what it waits for.",
		);
		expect(now[5]).toBe(
			"f Crowded Ready for review. It waits for Dep b, Dep c, Dep d and 1 more.",
		);
	});

	it("never says that someone works, whatever stage was recorded last", () => {
		const html = render(
			mapView(STEPS, {
				worktrees: [
					owner("k-03-heat-control-loop", LOOP, {
						last_stage: "implement",
						next: next("implement", "x.md"),
					}),
				],
			}),
		);
		expect(entriesOf(html, "Now")[0]).toMatch(
			/^K-03 Heat control loop Started\./,
		);
		expect(textOf(bodyOf(html))).not.toMatch(/working on|is working|\bago\b/i);
		expect(fold(html)).toContain("last stage implement");
	});

	it.each([
		["commits", { commits: [{ sha: "1234567890", subject: "a draft" }] }],
		["a handoff", { next: next("handoff", "plan.md") }],
		["an open question", { waiting_on: asked(5) }],
		["an edited file", { dirty: { changed: 1, untracked: 0 } }],
		["a new file", { dirty: { changed: 0, untracked: 1 } }],
		["a recorded stage", { last_stage: "design" }],
	])(
		"%s in its own worktree count as work on a step not started",
		(_, extra) => {
			const free = [step("K-12", "Public release", "todo")];
			const at = (more) =>
				render(
					mapView(free, { worktrees: [owner("k-12-release", "r", more)] }),
				);
			expect(idsIn(at(extra), "Now")).toEqual(["K-12"]);
			expect(textOf(sectionOf(at(extra), "Now"))).toContain(
				"Work is open in k-12-release, but the map still says not started.",
			);
			expect(idsIn(at({}), "Next")).toEqual(["K-12"]);
		},
	);

	it("open work that is on no step of the map is named, never passed over", () => {
		const worktrees = [
			owner("feat/x", "paper-cone", { dirty: { changed: 1, untracked: 0 } }),
		];
		const items = [step("a", "Walls", "todo")];
		expect(
			textOf(sectionOf(render(mapView(items, { worktrees })), "Now")),
		).toBe(
			"Now The map calls no step started. Work is open on Paper cone, which is not on this map.",
		);
	});

	it("a step in Next says what is wrong with its work and what waits in it", () => {
		const idle = owner("k-10-editor", "quiet-hours", {
			next: next("approve", `${FEATURES}/quiet-hours/intent.md`),
			rebase: { status: "blocked", files: ["a.ts"] },
		});
		expect(
			entriesOf(render(mapView(STEPS, { worktrees: [idle] })), "Next")[1],
		).toBe(
			"Quiet hours editor K-10 Waiting for your yes to its plan After Alarm rules and quiet hours Some files with open edits here also changed in the main version.",
		);
	});

	it("work on a step the map still calls not started is in Now, and says both", () => {
		const commits = [{ sha: "1234567890", subject: "first draft" }];
		const html = render(
			mapView(STEPS, {
				worktrees: [owner("feat/k-12-release", "public-release", { commits })],
			}),
		);
		expect(entriesOf(html, "Now")).toContain(
			"K-12 Public release Work is open in feat/k-12-release, but the map still says not started. It waits for Studio calendar and Quiet hours editor.",
		);
		expect(idsIn(html, "Later")).toEqual([]);
	});

	it("a step marked finished before one it depends on is not shown as fine", () => {
		const html = render(
			mapView([
				step("a", "Roof", "done", needs("b")),
				step("b", "Walls", "todo"),
			]),
		);
		expect(entriesOf(html, "Finished")).toEqual([
			"Roof a Marked finished before Walls.",
		]);
		expect(fold(html)).toContain("(1 copy, 1 warning)");
	});
});

describe("odin board page: which map item a piece of work is", () => {
	const nameOf = (items, worktree) => {
		const html = render(
			mapView(items, { worktrees: [{ ...worktree, waiting_on: asked(1) }] }),
		);
		return entriesOf(html, "Waiting for you")[0].split(":")[0];
	};
	const B05 = step("B-05", "On-site kiln log", "todo");
	const B06 = step("B-06", "Probe mount", "todo");

	it.each([
		["its id, in its own form", owner("feat/b-05-kiln", "x-y")],
		["its whole title", owner("feat/on-site-kiln-log", "x-y")],
		[
			"its folder's name",
			owner("topic", "2026-11-14_09-10-11_on-site-kiln-log"),
		],
		["its folder's id alone", owner("topic", "b-05")],
	])("finds the item by %s", (_, worktree) => {
		expect(nameOf([B05, B06], worktree)).toBe("On-site kiln log B-05");
	});

	it.each([
		["the id starts another name", owner("feat/b-051-kiln", "b-051-kiln")],
		["only a part of the title fits", owner("feat/on-site", "kiln-log")],
		["a number follows the id", owner("feat/b-05-3-hotfix", "b-05-3-hotfix")],
	])("takes no item when %s", (_, worktree) => {
		expect(nameOf([B05, B06], worktree)).not.toContain("On-site");
	});

	it("a bare number is no id to match on, whatever words the names share", () => {
		const items = [step("2", "Alarm rules and quiet hours", "doing")];
		const at = (branch) => nameOf(items, owner(branch, "x-y"));
		expect(at("2-factor-login-and-sessions")).toBe("X y");
		expect(at("2-alarm-rules-and-quiet-hours")).toBe(
			"Alarm rules and quiet hours 2",
		);
	});

	it("takes no item when the branch and the folder name two", () => {
		expect(nameOf([B05, B06], owner("b-05-kiln-log", "b-06-probe-mount"))).toBe(
			"B 06 probe mount",
		);
	});

	it("among the steps of one feature folder, takes the one being built, or the file that waits", () => {
		const at = (n) => ({ ref: `${FEATURES}/${LOOP}/slices/0${n}.md` });
		const items = [
			step("s1", "First", "done", at(1)),
			step("s2", "Second", "doing", at(2)),
			step("s3", "Third", "todo", at(3)),
		];
		const work = (action) =>
			owner("loop", LOOP, { next: next(action, at(3).ref) });
		expect(nameOf(items, work("implement"))).toBe("Second s2");
		expect(nameOf(items, work("approve"))).toBe("Third s3");
		const two = items.map((i) => ({ ...i, status: "todo" }));
		expect(nameOf(two, owner("loop", LOOP))).toBe("Heat control loop");
	});
});

describe("odin board page: no problem hides", () => {
	const loop = owner("k-03-heat-control-loop", LOOP, {
		rebase: { status: "blocked", files: ["AGENTS.md"] },
		behind_base: {
			status: "ok",
			ref: "origin/main",
			behind: 7,
			changed: [],
			note: "",
		},
	});
	const alarms = owner("k-04-alarm-rules", ALARMS);
	const gone = row("old-try", { state: "unknown (prunable)", dirty: null });
	const fleet = {
		overlaps: [
			{
				worktrees: [loop.path, alarms.path],
				slices: ["s/1.md", "s/2.md"],
				paths: ["src/shared.ts"],
			},
		],
		drift: [{ feature: LOOP, worktrees: [loop.path, "/repo/other"] }],
	};
	const html = render(
		mapView(STEPS, {
			worktrees: [loop, alarms, gone],
			fleet,
			snapshot: { status: "broken", path: "snap.json", reason: "bad token" },
		}),
	);

	it("the cards in Now say in plain words what is wrong with their work", () => {
		const [first, second] = entriesOf(html, "Now");
		expect(first).toContain(
			"Shares files with K-04. Some files with open edits here also changed in the main version.",
		);
		expect(first).toContain(
			"Its plan is not the same in every copy of the project.",
		);
		expect(second).toContain("Shares files with K-03.");
	});

	it("red is kept for what waits for the developer: a warning has the soft ink", () => {
		const css = html.slice(0, html.indexOf("<body>"));
		const red = [...css.matchAll(/([^{}]+)\{[^{}]*var\(--odin-seal\)/g)];
		expect(red.map(([, rule]) => rule.trim()).sort()).toEqual([
			".you",
			".you h2",
			"p.ask",
		]);
		expect(sectionOf(html, "Now")).toContain('<p class="note">');
		expect(css).toMatch(/\.note \{[^}]*color: var\(--odin-soft\)/);
	});

	it("the fold is closed, counts every warning in its title, and holds the detail", () => {
		expect(html).toMatch(/<details><summary>/);
		const text = fold(html);
		expect(text).toMatch(
			/^Working copies and warnings \(3 copies, 5 warnings\)/,
		);
		for (const said of [
			"File overlap: k-03-heat-control-loop and k-04-alarm-rules both plan to edit 1 shared file. files src/shared.ts",
			"Conflict: k-03-heat-control-loop has uncommitted changes to 1 file that also changed on origin/main. conflicting files AGENTS.md",
			`Plan mismatch: The plan of ${LOOP} differs across 2 working copies.`,
			"Missing folder: The folder of old-try is gone.",
			"GitHub copy unreadable: The saved copy of the GitHub issues could not be read. file snap.json reason bad token",
		])
			expect(text).toContain(said);
	});

	it("above the fold there is no git word, path or folder name", () => {
		expect(aboveFold(html)).not.toMatch(
			/worktree|rebase|commit|branch|origin|\.ts|\.md|\.odin|_|—/,
		);
	});

	it("a problem of no step is one plain line above the fold", () => {
		const spike = row("spike", { rebase: { status: "blocked", files: ["a"] } });
		const snapshot = { status: "broken", path: "s.json", reason: "bad" };
		const loose = render(mapView(STEPS, { worktrees: [spike], snapshot }));
		expect(aboveFold(loose)).toContain(
			"Some files with open edits in spike also changed in the main version. The saved copy of the GitHub issues could not be read.",
		);
		// A problem a card tells is not told twice.
		expect(aboveFold(html).match(/also changed in the main/g)).toHaveLength(1);
	});

	it("a calm board counts no warnings", () => {
		expect(fold(render(mapView(STEPS)))).toMatch(
			/^Working copies and warnings \(1 copy, no warnings\)/,
		);
	});
});

describe("odin board page: every technical fact is in the fold", () => {
	it("a working copy keeps its branch, files, base, stage, next step and commits", () => {
		const worktree = owner("feat/k-03-loop", LOOP, {
			commits: [{ sha: "0123456789", subject: "Read it twice" }],
			dirty: { changed: 2, untracked: 1 },
			last_stage: "design",
			waiting_on: { who: "lead", reason: "pending handoff: go" },
			next: next("handoff", "plan.md"),
			behind_base: {
				status: "ok",
				ref: "main",
				behind: 3,
				changed: [],
				note: "",
			},
			rebase: { status: "unknown", reason: "no merge base" },
		});
		expect(fold(render(mapView(STEPS, { worktrees: [worktree] })))).toContain(
			`feat/k-03-loop, on Heat control loop commit abc1234 feature ${LOOP}, named by its branch last stage design files 2 edited, 1 new base 3 commits behind main rebase unknown: no merge base waiting on lead: pending handoff: go next step handoff: handoff plan.md last commits 0123456 Read it twice`,
		);
	});

	it("a step keeps its status, kind, owner, file, dependencies, drift and issue link", () => {
		const ref = `${FEATURES}/${LOOP}/intent.md`;
		const items = [
			step("a", "Walls", "done"),
			step("b", "Roof", "doing", {
				...needs("a"),
				ref,
				issue: 12,
				owner: "lead",
			}),
			step("c", "Door", "todo", { issue: 13 }),
		];
		const issue = (n, url) => ({ issue: n, state: "open", title: null, url });
		const html = render(
			mapView(items, {
				drift: [{ item: "b", status: "doing", ref, approval: "none" }],
				snapshot: {
					status: "present",
					path: "snap.json",
					fetched_at: "2026-11-27T09:00:00Z",
					issues: [
						issue(12, "https://example.com/12"),
						issue(13, "javascript:x"),
					],
				},
			}),
		);
		expect(fold(html)).toContain(
			`b Roof status doing (slice) owner lead file ${ref} after a (done) issue #12, open approval none for ${ref}`,
		);
		expect(fold(html)).toContain("are as saved at 2026-11-27T09:00:00Z");
		expect([...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1])).toEqual([
			"https://example.com/12",
		]);
	});
});

describe("odin board page: without one map", () => {
	it("features: counts finished steps, never approved plans, and says what waits", () => {
		const accepted = { state: "accepted", commit: "abc", reason: null };
		const awaiting = { state: "awaiting", commit: null, reason: null };
		const html = render(
			featuresView(
				[
					feature("2026-11-20_09-10-11_glaze-library", [
						slice("s1", { acceptance: accepted }),
						slice("s2", { acceptance: awaiting }),
						slice("s3", { approval: "broken: bad sidecar" }),
						slice("s4", { title: null }),
						slice("s5", { title: "S5" }),
					]),
					feature("shelf-planner", []),
					feature("cone-offsets", [slice("s1", { status: "done" })]),
				],
				{},
				[
					gate(
						`${FEATURES}/2026-11-20_09-10-11_glaze-library/slices/s2.md`,
						"ready",
					),
				],
			),
		);
		expect(aboveFold(html)).toContain("2 of 6 steps finished 3 features,");
		expect(entriesOf(html, "Waiting for you")).toEqual([
			"Glaze library: a step of it is built and the record shows every proof, so have it reviewed or accept it. Ask Odin for a review, or try it and tell Odin that you accept it. Odin could not check every plan and question, so something may still wait for you. The last part of this page says why.",
		]);
		const open = textOf(sectionOf(html, "Features"));
		expect(open).toContain(
			"Glaze library Have it reviewed or accept it 1 of 5 steps finished. Plan approved. Odin could not tell if its plan is approved.",
		);
		expect(open).toContain("Step s1 s1 Finished");
		// A step without a title, or titled as its id, shows the id once.
		expect(open).toMatch(/ approved s4 Plan approved S5 Plan approved/);
		expect(open).toContain("Shelf planner No steps written yet.");
		expect(textOf(sectionOf(html, "Finished"))).toContain("Cone offsets");
		expect(fold(html)).toContain("1 warning");
	});

	it.each([
		["ready", "Built, the record shows every proof"],
		["failed", "Built, but a check of it failed or could not finish"],
		["fixing", "Built, but a check found something to fix"],
		["owed", "Built, checks still missing"],
		["unknown", "Built, but Odin could not check if its proofs are all there"],
	])("features: a built step whose proofs are %s says so", (state, said) => {
		const acceptance = { state: "awaiting", commit: null, reason: null };
		const glaze = feature("glaze", [slice("s1", { acceptance })]);
		const gates = [gate(glaze.slices[0].file, state)];
		const html = render(featuresView([glaze], {}, gates));
		expect(textOf(sectionOf(html, "Features"))).toContain(`Step s1 s1 ${said}`);
		expect(fold(html)).toContain(`checks ${state}: ${state} at abc1234`);
	});

	it("an empty project says how to begin", () => {
		const html = render(featuresView([]));
		expect(aboveFold(html)).toContain("Nothing planned yet");
		expect(textOf(sectionOf(html, "How to begin"))).toMatch(
			/\/odin:discover .*\/odin:wayfinder/,
		);
	});

	it("several maps: each with the command that shows it, notes or a broken one never as fine", () => {
		const map = (effort, state) => ({
			effort,
			path: `docs/maps/${effort}.md`,
			title: state === "broken" ? null : `Map ${effort}`,
			state,
		});
		const html = render(
			listView([
				map("kiln", "acceptable"),
				map("studio", "uncertain"),
				map("shop", "broken"),
			]),
		);
		expect(aboveFold(html)).toContain("3 maps to choose from");
		expect(aboveFold(html)).toContain("1 of them is broken.");
		expect(entriesOf(html, "Maps")).toEqual([
			"kiln Map kiln To see it: odin board --map kiln",
			"studio Map studio The map check has notes on it: odin map check studio To see it: odin board --map studio",
			"shop shop This map is broken and cannot be shown. To see why: odin map check shop",
		]);
		expect(fold(html)).toContain("Broken map: The map docs/maps/shop.md");
	});
});

describe("odin board page: one light file for every reader", () => {
	it("inline, it leaves out the fonts and the picture and keeps every word", () => {
		const view = mapView(STEPS);
		const inline = renderBoardHtml(view, NOW, { inline: true });
		expect(inline).not.toMatch(/base64|@font-face/);
		expect(Buffer.byteLength(inline)).toBeLessThan(20 * 1024);
		expect(inline).toContain('<svg class="moon"');
		const words = (page) => textOf(bodyOf(page)).replace(/ Odin after.*$/, "");
		expect(words(inline)).toBe(words(render(view)));
	});

	it("is the same for the same board and time, and under 180 KB for fifty steps", () => {
		const many = Array.from({ length: 50 }, (_, i) =>
			step(`K-${i}`, `A step with a name of usual length ${i}`, "todo", {
				ref: `docs/roadmap/features/K-${i}-a-step-with-a-name.md`,
			}),
		);
		const rows = Array.from({ length: 8 }, (_, i) =>
			owner(`feat/k-${i}`, `feature-${i}`, {
				next: next("approve", `${i}.md`),
			}),
		);
		const view = mapView(many, { worktrees: rows });
		const html = render(view);
		expect(render(structuredClone(view))).toBe(html);
		expect(Buffer.byteLength(html)).toBeLessThan(180 * 1024);
	});

	it("a name the embedded fonts cannot write whole is set in the system's font", () => {
		const html = render(
			mapView([
				step("a", "Déjà vu: 1 to 2", "doing"),
				step("b", "Čtečka", "doing"),
				step("c", "قارئ المسبار", "doing"),
			]),
		);
		expect(html).toContain("<h3><bdi>Déjà vu: 1 to 2</bdi></h3>");
		expect(html).toContain('<h3><bdi class="sys">Čtečka</bdi></h3>');
		expect(html).toContain('<h3><bdi class="sys">قارئ المسبار</bdi></h3>');
	});

	it("text has a contrast of at least 4.5 to 1 on the darkest and lightest ground it stands on", () => {
		const css = render(mapView([]));
		const colour = (name) =>
			css.match(new RegExp(`--odin-${name}: (#\\w{6})`))[1];
		const luminance = (hex) =>
			[1, 3, 5]
				.map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
				.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
				.reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
		const contrast = (a, b) => {
			const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
			return (hi + 0.05) / (lo + 0.05);
		};
		for (const text of ["ink", "soft", "seal"])
			for (const ground of [colour("snow"), "#f5eedf", "#fdfaf2"])
				expect(contrast(colour(text), ground), text).toBeGreaterThan(4.5);
		expect(contrast("#f4efe2", "#2d4d6c")).toBeGreaterThan(4.5);
		expect(css).toContain("linear-gradient(#16243b, #2d4d6c)");
		expect(css).toContain("color: #f4efe2");
	});
});
