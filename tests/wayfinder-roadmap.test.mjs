// tests/wayfinder-roadmap.test.mjs: the roadmap guidance of skills/wayfinder. The mode
// table and the shared limits of SKILL.md, where each guide is linked, what each guide
// must say, and the two parts a program can run: the create guide's sample map goes
// through the real `odin map check`, the save command through the real handoff.mjs.

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parseFences } from "../skills/_shared/fences.mjs";
import { boardCommand } from "../src/board.ts";
import { decideCommand } from "../src/decide.ts";
import { mapCommand } from "../src/map.ts";
import { runCommand } from "../src/run.ts";
import { statusCommand } from "../src/status.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SKILL = "skills/wayfinder/SKILL.md";
const GUIDES = [
	"roadmap-create",
	"roadmap-reorg",
	"roadmap-review",
	"next-phase",
];
const TEST_TIMEOUT = 60_000;

/** The bash the skill's commands run in: on Windows the one shipped with git, since a
    plain `bash` there may be the WSL launcher. */
const bashPath = () => {
	if (process.platform !== "win32") return "bash";
	const at = spawnSync("git", ["--exec-path"], { encoding: "utf-8" });
	return join(at.stdout.trim(), "..", "..", "..", "bin", "bash.exe");
};
const BASH = bashPath();

const read = (rel) =>
	readFileSync(join(ROOT, rel), "utf-8").replace(/\r\n/g, "\n");
const guide = (name) => read(`skills/wayfinder/references/${name}.md`);
/** One line of text, so a wrapped sentence still matches. */
const flat = (text) => text.replace(/\s+/g, " ");
const linkOf = (name) =>
	`\${CLAUDE_PLUGIN_ROOT}/skills/wayfinder/references/${name}.md`;

/** The `##` section of `text` that holds position `at`: its heading line and its body. */
const sectionAt = (text, at) => {
	const start = text.lastIndexOf("\n## ", at) + 1;
	const next = text.indexOf("\n## ", at);
	const body = text.slice(start, next < 0 ? undefined : next);
	return { heading: body.split("\n")[0], body };
};

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});
const tempRepo = () => {
	const dir = mkdtempSync(join(tmpdir(), "odin-wayfinder-"));
	dirs.push(dir);
	const init = spawnSync("git", ["init", "-q"], { cwd: dir });
	expect(init.status).toBe(0);
	return dir;
};

const MODE_ROWS = [
	"The words ask for sync, import, publish or the board",
	"`docs/maps/` cannot be read",
	"No map, and an old roadmap document exists",
	"The words ask to create, or name an effort that has no map file",
	"No map and no roadmap document",
	"More than one map and none named",
	"The chosen map exists but is broken",
	"The words ask to reorganise, review or update",
	"The chosen map has no items",
	"It has open items but no open phase",
	"A phase that has items has all of them done but is not closed, or a done item comes before unfinished work",
	"The board reports any other disagreement",
	"Every item is done",
	"No unblocked item in `start_now` is ready to start, or active work already fills `run.max_features` slots (from `.odin/config.json`, default 2)",
	"None of these",
];

describe("wayfinder SKILL.md", () => {
	it("B3: the mode table has its rows in order, read from the top, the first that fits wins", () => {
		const skill = read(SKILL);
		const rows = [...skill.matchAll(/^\| (\d+) \| ([^|]+) \| ([^|]+) \|$/gm)];
		expect(rows.map((m) => Number(m[1]))).toEqual(
			MODE_ROWS.map((_, i) => i + 1),
		);
		expect(rows.map((m) => m[2].trim())).toEqual(MODE_ROWS);
		expect(flat(skill)).toMatch(/first row that fits wins/i);
		const action = (n) => rows[n - 1][3];
		expect(action(2)).toMatch(/stops?/);
		expect(action(3)).toMatch(/offers? to reorganise from it/);
		expect(action(4)).toMatch(/offers? to create/);
		expect(action(6)).toMatch(/row 7/);
		expect(action(12)).toMatch(/no review/);
		// A map written before needs is not a disagreement to update statuses for.
		expect(action(12)).toMatch(
			/`needs-missing` notes alone do not trigger this row/,
		);
		expect(action(8)).toMatch(/Update statuses/);
		expect(action(14)).toMatch(/no handover/);
		expect(action(14)).toMatch(/Update statuses/);
		expect(action(15)).toMatch(/offers? the handover/);
		// Every ready item is handed over, up to the slots, not one phase at a time.
		expect(action(15)).toMatch(
			/up to `run\.max_features` ready phases or items from `start_now`/,
		);
	});

	it("B4: each guide is linked once, in its own step", () => {
		const skill = read(SKILL);
		const headings = GUIDES.map((name) => {
			expect(skill.split(linkOf(name)), name).toHaveLength(2);
			expect(
				existsSync(join(ROOT, `skills/wayfinder/references/${name}.md`)),
				name,
			).toBe(true);
			return sectionAt(skill, skill.indexOf(linkOf(name))).heading;
		});
		for (const heading of headings)
			expect(heading).not.toMatch(/Read First|GitHub|Board|Choose the Mode/i);
		const at = GUIDES.map((name) => skill.indexOf(linkOf(name)));
		expect([...at].sort((a, b) => a - b)).toEqual(at);
	});

	it("B3: sync and publish ask which map, and the chosen map's own board is read", () => {
		const skill = read(SKILL);
		const github = sectionAt(
			skill,
			skill.indexOf("Sync, Import, or Publish with GitHub"),
		).body;
		const opening = flat(github.slice(0, github.indexOf("\n### ")));
		expect(opening).toMatch(/sync or publish/i);
		expect(opening).toMatch(/ask/);
		expect(opening).toMatch(/never guess/i);
		const choose = flat(skill.slice(0, skill.indexOf("\n| 1 |")));
		expect(choose).toContain("odin board --map <effort> --text");
	});

	it("B3: a repaired map goes back to the developer's request, other edits to row 9", () => {
		const skill = read(SKILL);
		const at = skill.indexOf("### Validate every edit");
		const step = flat(skill.slice(at, skill.indexOf("\n## ", at)));
		expect(step.split("from row 8 after a repair from row 7")).toHaveLength(3);
		expect(step.split("or from row 9 after any other edit")).toHaveLength(3);
	});

	it("B3: a phase with any item doing, in review or done is under way", () => {
		const meaning = /under way[^.]*`doing`, `review`,? or `done`/;
		const skill = read(SKILL);
		expect(flat(skill.slice(0, skill.indexOf("\n| 1 |")))).toMatch(meaning);
		expect(flat(guide("next-phase"))).toMatch(meaning);
	});

	it("B3: only row 15 leads to the handover", () => {
		const skill = read(SKILL);
		expect(flat(skill)).not.toMatch(/validate and proceed to Section 3/);
		const handover = flat(
			sectionAt(skill, skill.indexOf(linkOf("next-phase"))).body,
		);
		expect(handover).toMatch(/only from row 15/i);
		const step = flat(guide("next-phase"));
		expect(step).toMatch(/no open `epic`[^.]*stop[^.]*row 13/i);
		expect(step).toMatch(/blocked[^.]*under way[^.]*stop[^.]*row 14/i);
	});

	it("B12: the edit modes ask first, warn about the branch, then check and say it is not committed", () => {
		const skill = flat(read(SKILL));
		expect(skill).toContain(
			"Creating, updating, reorganising, and reviewing edit nothing without an answer from the developer.",
		);
		expect(skill).toContain("ask via `ask_user_question` before writing");
		expect(skill).toMatch(/default branch/);
		expect(skill).toMatch(/unknown/);
		expect(skill).toMatch(/no branch is checked out|detached/i);
		expect(skill).toMatch(/not committed/);
		expect(skill).toContain("odin map check <effort>");
	});

	it("B13: the limits stand in the shared rules, before the modes", () => {
		const skill = read(SKILL);
		const shared = flat(skill.slice(0, skill.indexOf("\n| 1 |")));
		expect(shared).toMatch(/never invent(s)? dates or effort/i);
		expect(shared).toContain("`unknown`");
		expect(shared).toMatch(/never permits code changes/i);
		expect(shared).toMatch(/status lives only in the map/i);
	});
});

describe("the create guide's sample map", () => {
	const sample = () => {
		const fence = parseFences(guide("roadmap-create")).fences.find(
			(f) => f.lang === "markdown",
		);
		expect(fence, "a markdown fence with the sample map").toBeDefined();
		return fence.lines.join("\n");
	};
	/** `odin map <sub> launch` on a repository holding `text` as the launch map. */
	const odinMap = (sub, text) => {
		const dir = tempRepo();
		mkdirSync(join(dir, "docs/maps"), { recursive: true });
		writeFileSync(join(dir, "docs/maps/launch.md"), text);
		const run = spawnSync(
			process.execPath,
			[join(ROOT, "bin/odin"), "map", sub, "launch"],
			{ cwd: dir, encoding: "utf-8" },
		);
		return JSON.parse(run.stdout);
	};
	const check = (text) => odinMap("check", text);
	/** `text` with its map's item `id` changed by `change`. */
	const withItem = (text, id, change) => {
		const block = parseFences(text).fences.find((f) => f.lang === "odin-map");
		const json = block.lines.join("\n");
		const map = JSON.parse(json);
		change(map.items.find((i) => i.id === id));
		return text.replace(json, () => JSON.stringify(map, null, 2));
	};
	const withDone = (text, id) =>
		withItem(text, id, (item) => {
			item.status = "done";
		});

	it(
		"B5: the sample is valid with a reason for every dependency, and a phase closed early or work done too soon is named",
		() => {
			const text = sample();
			const valid = check(text);
			expect(valid).toMatchObject({ verdict: "acceptable" });
			expect(valid.diagnostics.join("\n")).not.toContain("needs-missing");
			const early = check(withDone(text, "p1"));
			expect(early.verdict).toBe("uncertain");
			expect(early.diagnostics.join("\n")).toContain(
				"item p1 is done but depends on p1-login (todo)",
			);
			const ahead = check(withDone(text, "p2-board"));
			expect(ahead.verdict).toBe("uncertain");
			expect(ahead.diagnostics.join("\n")).toContain(
				"item p2-board is done but depends on p1-login (todo)",
			);
			const unexplained = check(
				withItem(text, "p2-board", (item) => {
					delete item.needs;
				}),
			);
			expect(unexplained.verdict).toBe("uncertain");
			expect(unexplained.diagnostics.join("\n")).toContain("needs-missing");
		},
		TEST_TIMEOUT,
	);

	it(
		"B5: a later phase's items depend on the items they need, not the earlier epic, so the plan starts two items side by side",
		() => {
			const text = sample();
			const block = parseFences(text).fences.find((f) => f.lang === "odin-map");
			const { items } = JSON.parse(block.lines.join("\n"));
			const kindOf = new Map(items.map((i) => [i.id, i.kind]));
			for (const item of items.filter((i) => i.kind !== "epic"))
				for (const dep of item.depends_on)
					expect(kindOf.get(dep), `${item.id} on ${dep}`).not.toBe("epic");
			const plan = odinMap("plan", text);
			expect(plan.verdict).toBe("acceptable");
			expect(plan.data.waves[0]).toHaveLength(2);
			expect(plan.data.start_now).toEqual(plan.data.waves[0]);
			expect(plan.data.max_features).toBe(2);
		},
		TEST_TIMEOUT,
	);

	it("B5: each phase has its own heading with an outcome and open decisions", () => {
		const text = sample();
		for (const id of ["p1", "p2"]) {
			const at = text.search(new RegExp(`^#{2,} .*\\b${id}\\b`, "m"));
			expect(at, `a heading for ${id}`).toBeGreaterThan(-1);
			const rest = text.slice(text.indexOf("\n", at));
			const end = rest.search(/\n#{1,} |\n`{3,}/);
			const part = end < 0 ? rest : rest.slice(0, end);
			expect(part, id).toMatch(/outcome/i);
			expect(part, id).toMatch(/open decisions/i);
		}
	});
});

describe("the guides", () => {
	it.each(["roadmap-create", "roadmap-reorg", "roadmap-review"])(
		"B6: %s requires the order check before it recommends",
		(name) => {
			const text = flat(guide(name));
			expect(text).toMatch(/from start to finish/);
			expect(text).toContain("`must come first`");
			expect(text).toContain("`can wait`");
			expect(text).toMatch(/two or three concrete orders/i);
			expect(text).toMatch(
				/what each order \*\*gains\*\* and what it \*\*costs\*\*/,
			);
			expect(text).toContain(
				"Recommend keeping the current order when it is sound",
			);
		},
	);

	it("B7: the reorganise guide reads the repository and lists what it could not check", () => {
		const text = flat(guide("roadmap-reorg"));
		for (const source of [
			/git history/i,
			/branches/i,
			/worktrees/i,
			/\.odin\/artifacts\//,
			/linked issues/i,
		])
			expect(text).toMatch(source);
		expect(text).toContain("`not checked`");
		expect(text).toMatch(/never reported as clean or absent/);
		expect(text).toMatch(
			/every finding in your audit must cite its concrete source/i,
		);
	});

	it("B8: the map and the old document are one question, and its rules stay", () => {
		const text = flat(guide("roadmap-reorg"));
		expect(text).toContain(
			"ask **one** `ask_user_question`: a **yes** writes both, a **no** writes neither",
		);
		expect(text).toContain("with its past decisions kept in the map's prose");
		// Order and dependency are two things: an item depends only on what it needs,
		// says why in needs, and a shared area is a warning, never a dependency.
		expect(text).toContain(
			"Each phase is an `epic` whose `depends_on` lists the required items that must finish before it can close",
		);
		expect(text).toContain(
			"A later phase's items depend on the specific items they need, not on the whole earlier `epic`",
		);
		expect(text).toMatch(
			/Separate \*\*map order\*\*[^.]*from \*\*`depends_on`\*\*/,
		);
		expect(text).toMatch(
			/every `epic -> epic` dependency, a concrete `needs` reason/,
		);
		expect(text).toContain("`unsure:`");
		// A reason comes from the developer or the repository, never invented.
		expect(text).toMatch(/Never invent a reason/);
		expect(text).toMatch(
			/from the developer or from repository evidence \(a commit, a file, or a spec\)/,
		);
		expect(text).toMatch(
			/shared areas\*\* as prose warnings, not as `depends_on`/,
		);
		expect(text).toMatch(
			/\*\*only\*\* its status table and dependency drawing/,
		);
		expect(text).toMatch(/leaving every rule and policy untouched/);
	});

	it("B8: starting new beside an old document replaces its status list in the same question", () => {
		const text = flat(guide("roadmap-create"));
		expect(text).toMatch(/old roadmap document/i);
		expect(text).toMatch(/pointer/i);
		expect(text).toMatch(/status table and dependency drawing/i);
		expect(text).toContain("a yes writes both, a no writes neither");
	});

	it("B9: the review guide names its triggers and leaves a single finished slice alone", () => {
		const text = flat(guide("roadmap-review"));
		expect(text).toMatch(/row 11/);
		expect(text).toMatch(/main risk/i);
		expect(text).toMatch(/even with no new evidence/i);
		expect(text).toMatch(/developer explicitly asks to review/);
		expect(text).toContain(
			"When one slice is `done` and the next slice is `todo` on the same active branch inside an open phase, do **not** run a roadmap review",
		);
	});

	it("B10: the next phase goes to the first command that supplies what is missing", () => {
		const text = guide("next-phase");
		const order = ["discover", "research", "explore", "design"].map((s) =>
			text.indexOf(`/odin:${s}`),
		);
		expect(Math.min(...order)).toBeGreaterThan(-1);
		expect([...order].sort((a, b) => a - b)).toEqual(order);
		const pairs = [...text.matchAll(/^\d\. (.+?) -> `\/odin:(\w+)`$/gm)].map(
			(m) => [m[2], m[1].replaceAll("*", "")],
		);
		expect(pairs.map(([command]) => command)).toEqual([
			"discover",
			"research",
			"explore",
			"design",
		]);
		const conditions = Object.fromEntries(pairs);
		expect(conditions.discover).toBe("The outcome is unclear");
		expect(conditions.research).toBe(
			"The outcome is clear, but how today's code works is not",
		);
		expect(conditions.explore).toBe("A choice with no cheap way back is open");
		expect(conditions.design).toMatch(/^None of these/);
		// Every ready item is handed over, up to the plan's free slots: start_now,
		// limited by free_slots (run.max_features, 2 when left out, less the items
		// under way), never counted by hand.
		const steps = flat(text);
		expect(steps).toContain("Run `odin map plan <effort>`");
		expect(steps).toMatch(
			/reads `run\.max_features` from `\.odin\/config\.json` \(default `2`[^.]*computes `data\.free_slots`/,
		);
		expect(steps).toMatch(/Read `data\.start_now`/);
		expect(steps).toMatch(
			/Pick up to `data\.free_slots` \(at most `run\.max_features` total\) from the ready items in `data\.start_now`/,
		);
		expect(steps).toMatch(/`data\.free_slots` is `0`[^.]*row 14/);
		expect(steps).toMatch(
			/an `epic` with no items of its own included; never `done` items/,
		);
		expect(steps).toMatch(/Do not count an `epic` container/);
		expect(flat(text)).toContain(
			"the command line so it carries the map item's `id` and the phase's outcome",
		);
	});

	it("B11: the guide asks first, never replaces a waiting handover and never saves explore", () => {
		const text = flat(guide("next-phase"));
		expect(text).toContain(
			"ask via `ask_user_question` whether to save the handoff",
		);
		expect(text).toMatch(
			/If \*\*declined\*\*: print the command and save nothing/,
		);
		expect(text).toContain("Never replace a waiting handoff.");
		expect(text).toContain("inspect `data.handoff`");
		for (const status of ["pending", "broken", "none"])
			expect(text).toContain(`\`status: "${status}"\``);
		expect(text).toMatch(
			/The waiting state cannot be read .*?Report the exact diagnostic and save nothing/,
		);
		expect(text).toMatch(
			/`\/odin:explore`\*\*: print the command and save nothing/,
		);
	});

	it(
		"B11: the save command runs in a shell as written, keeps the text and names no artifact",
		() => {
			const fences = parseFences(guide("next-phase")).fences.filter(
				(f) => f.lang === "bash" && f.lines.join("\n").includes("handoff.mjs"),
			);
			expect(fences).toHaveLength(1);
			const next =
				'/odin:design p2: A user\'s board shows "Done" for $HOME via `echo ran`';
			const decision = 'Keep `express-session` or "JWT"? It\'s open';
			const quoted = (value) => value.replaceAll("'", "'\\''");
			const command = fences[0].lines
				.join("\n")
				.replace("${CLAUDE_PLUGIN_ROOT}", () => ROOT.replaceAll("\\", "/"))
				.replace("<next command>", () => quoted(next))
				.replace("<open decision>", () => quoted(decision));
			const dir = tempRepo();
			const run = spawnSync(BASH, ["-c", command], {
				cwd: dir,
				encoding: "utf-8",
			});
			expect(run.status, run.stderr).toBe(0);
			const saved = JSON.parse(
				readFileSync(join(dir, ".git/odin/handoff.json"), "utf-8"),
			);
			expect(saved).toMatchObject({
				next,
				decisions: [decision],
				artifact: null,
			});
			const again = spawnSync(
				BASH,
				["-c", command.replace("/odin:design p2", "/odin:design p3")],
				{ cwd: dir, encoding: "utf-8" },
			);
			expect(again.status).toBe(2);
			expect(again.stderr).toMatch(/already waiting/);
			expect(
				JSON.parse(readFileSync(join(dir, ".git/odin/handoff.json"), "utf-8")),
			).toEqual(saved);
		},
		TEST_TIMEOUT,
	);

	it.each(GUIDES)(
		"B11: %s quotes filled text so the shell never runs it",
		(name) => {
			const text = guide(name);
			expect(text).toContain("`'\\''`");
			expect(text).not.toMatch(/--[a-z-]+ "<[^>]+>"/);
		},
	);

	it.each(["roadmap-create", "roadmap-reorg", "roadmap-review"])(
		"B12: %s checks the branch and asks before its write step",
		(name) => {
			const text = flat(guide(name));
			const branch = text.lastIndexOf(
				"symbolic-ref --short refs/remotes/origin/HEAD",
			);
			const ask = text.lastIndexOf("Edit nothing without a yes.");
			const write = text.lastIndexOf("On approval,");
			expect(branch).toBeGreaterThan(-1);
			expect(ask).toBeGreaterThan(branch);
			expect(write).toBeGreaterThan(ask);
			expect(text.slice(write)).toMatch(/not committed/);
		},
	);

	it("every odin flag a guide names is one its command knows", () => {
		const usages = [
			boardCommand,
			mapCommand,
			statusCommand,
			decideCommand,
			runCommand,
		]
			.map((c) => c.usage)
			.join("\n");
		for (const name of GUIDES)
			for (const [call] of guide(name).matchAll(/`odin [^`]+`/g))
				for (const [flag] of call.matchAll(/--[a-z][a-z-]*/g))
					expect(usages, `${name}: ${call}`).toContain(flag);
	});

	it("no guide uses an em dash", () => {
		for (const name of GUIDES) expect(guide(name), name).not.toContain("—");
	});
});
