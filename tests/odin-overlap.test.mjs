// tests/odin-overlap.test.mjs: the pair check of two features in their own worktrees
// (src/overlap*.ts, src/run-overlap*.ts). Each pair gets one result: depends (the map says
// one needs the other, refused), shared-source (both change a source or data file: the
// developer decides), shared-guides (only guides, manifests and lock files: allowed),
// clear, or unknown (a feature with no designed slice yet, or files that cannot all be
// told, never clear). A trial merge of the two branch tips says whether they still fit,
// and touches no file.

import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { recordApproval } from "../skills/_shared/approval.mjs";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { runCli } from "../src/cli.ts";
import { toEnvelope } from "../src/contract.ts";
import { validate } from "../src/json-schema-check.ts";
import { overlapCommand } from "../src/overlap.ts";
import { mergeOf } from "../src/overlap-merge.ts";
import { runCommand, runFeature } from "../src/run.ts";
import { mergeNews, recheckNews } from "../src/run-overlap-watch.ts";
import { fakeClaude } from "./helpers/fake-claude.mjs";
import {
	DAMAGED_MAPS,
	item,
	mapOf,
	PLAIN_PAGES,
	putMap,
} from "./helpers/maps.mjs";
import {
	commonDirOf,
	featureFile,
	git,
	ignoredOdinRepo,
	put,
	temps,
} from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-overlap-");
afterEach(clean);

const HOOK = fileURLToPath(
	new URL("../hooks/record-cycle-event.mjs", import.meta.url),
);
const TEN_LINES = Array.from({ length: 10 }, (_, i) => `line ${i}`);

/** Writes slice `id` of `slug` on `branch`, declaring `writes`, and records the
    developer's approval of it. */
const approvedSlice = (main, { slug, id, branch, writes = [] }) => {
	const file = featureFile(main, slug, `slices/01-${id}.md`, {
		id,
		branch,
		writes,
	});
	const { decision, errors } = recordApproval(file, [id], main);
	if (decision !== "recorded") throw new Error(`fixture: ${errors}`);
};

/** A main checkout with a gitignored `.odin/` and features alpha (feat/a, worktree a)
    and beta (feat/b, worktree b), each with one approved slice (beta's is a draft with
    `betaSlice: "draft"`, and missing with `false`); `src/base.ts`, a ten-line
    `AGENTS.md` and `docs/notes.md` are on main. */
const fleet = ({ betaSlice = "approved" } = {}) => {
	const dir = temp();
	const main = ignoredOdinRepo(dir);
	put(main, "src/base.ts", "export const base = 1;\n");
	put(main, "AGENTS.md", `${TEN_LINES.join("\n")}\n`);
	put(main, "docs/notes.md", `${TEN_LINES.join("\n")}\n`);
	git(main, "add", "-A");
	git(main, "commit", "-q", "-m", "base");
	featureFile(main, "alpha", "intent.md", { id: "intent", branch: "feat/a" });
	approvedSlice(main, { slug: "alpha", id: "s1", branch: "feat/a" });
	featureFile(main, "beta", "intent.md", { id: "intent", branch: "feat/b" });
	if (betaSlice === "approved")
		approvedSlice(main, { slug: "beta", id: "s1", branch: "feat/b" });
	if (betaSlice === "draft")
		featureFile(main, "beta", "slices/01-s1.md", {
			id: "s1",
			branch: "feat/b",
		});
	const a = `${dir}/a`;
	const b = `${dir}/b`;
	git(main, "worktree", "add", "-q", "-b", "feat/a", a);
	git(main, "worktree", "add", "-q", "-b", "feat/b", b);
	return { dir, main, a, b };
};

const change = (dir, files) => {
	for (const [rel, text] of Object.entries(files)) put(dir, rel, text);
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", "work");
};

/** The ten lines with line `at` changed. */
const tenWith = (at) =>
	`${TEN_LINES.map((line, i) => (i === at ? `${line} changed` : line)).join("\n")}\n`;

const overlap = (cwd, args = []) => {
	const { text, exitCode } = runCli(["overlap", ...args], { cwd });
	return { exitCode, text };
};

const envelopeOf = (cwd, args = []) => {
	const { text, exitCode } = runCli(["overlap", ...args, "--get", "data"], {
		cwd,
	});
	return { exitCode, data: exitCode === 2 ? null : JSON.parse(text), text };
};

const pairOf = (cwd, args = []) => {
	const { exitCode, data } = envelopeOf(cwd, args);
	return { exitCode, pair: data?.pairs[0] };
};

const NOTE =
	"no shared file; two features can still break each other through a changed function; the final combined check finds that";

describe("odin overlap: the result of each pair", () => {
	it(
		"both change one source file: shared-source, the trial merge names the conflict, exit 1",
		() => {
			const w = fleet();
			change(w.a, { "src/base.ts": "export const base = 2;\n" });
			change(w.b, { "src/base.ts": "export const base = 3;\n" });
			const { exitCode, data } = envelopeOf(w.main);
			expect(exitCode).toBe(1);
			expect(data.pairs).toHaveLength(1);
			expect(data.pairs[0]).toMatchObject({
				worktrees: [w.a, w.b],
				features: ["alpha", "beta"],
				result: "shared-source",
				shared: { source: ["src/base.ts"], guides: [] },
				merge: { status: "conflict", files: ["src/base.ts"] },
			});
			const { text } = overlap(w.main);
			expect(text).toContain("one after the other");
			expect(text).not.toContain(NOTE);
			// Nothing touched: both worktrees still have their own text.
			expect(readFileSync(`${w.a}/src/base.ts`, "utf-8")).toContain("2");
			expect(git(w.a, "status", "--porcelain")).toBe("");
		},
		TIMEOUT,
	);

	it(
		"both change only a guide, in lines apart: shared-guides, named, a clean trial merge, exit 0",
		() => {
			const w = fleet();
			change(w.a, { "AGENTS.md": tenWith(0), "src/a.ts": "a\n" });
			change(w.b, { "AGENTS.md": tenWith(9), "src/b.ts": "b\n" });
			const { exitCode, pair } = pairOf(w.main);
			expect(exitCode).toBe(0);
			expect(pair).toMatchObject({
				result: "shared-guides",
				shared: { source: [], guides: ["AGENTS.md"] },
				merge: { status: "clean", files: [] },
			});
			expect(overlap(w.main).text).toContain("AGENTS.md");
		},
		TIMEOUT,
	);

	it(
		"a guide both change in the same line: the conflicting trial merge makes it exit 1",
		() => {
			const w = fleet();
			change(w.a, { "AGENTS.md": tenWith(3) });
			change(w.b, { "AGENTS.md": tenWith(3).replace("changed", "other") });
			const { exitCode, pair } = pairOf(w.main);
			expect(pair).toMatchObject({
				result: "shared-guides",
				merge: { status: "conflict", files: ["AGENTS.md"] },
			});
			expect(exitCode).toBe(1);
		},
		TIMEOUT,
	);

	it(
		"any other Markdown document is source, not a guide",
		() => {
			const w = fleet();
			change(w.a, { "docs/notes.md": tenWith(0) });
			change(w.b, { "docs/notes.md": tenWith(9) });
			expect(pairOf(w.main).pair).toMatchObject({
				result: "shared-source",
				shared: { source: ["docs/notes.md"], guides: [] },
			});
		},
		TIMEOUT,
	);

	it(
		"no shared file: clear, and the text says once what a clear cannot see",
		() => {
			const w = fleet();
			change(w.a, { "src/a.ts": "a\n" });
			change(w.b, { "src/b.ts": "b\n" });
			const { exitCode, pair } = pairOf(w.main);
			expect(exitCode).toBe(0);
			expect(pair).toMatchObject({
				result: "clear",
				merge: { status: "clean" },
			});
			expect(overlap(w.main).text.split(NOTE)).toHaveLength(2);
		},
		TIMEOUT,
	);

	it(
		"changes not committed yet, and new files git does not track, count",
		() => {
			const w = fleet();
			put(w.a, "src/base.ts", "export const base = 2;\n");
			put(w.a, "src/new.ts", "new\n");
			change(w.b, { "src/base.ts": "3\n", "src/new.ts": "other\n" });
			expect(pairOf(w.main).pair.shared.source).toEqual([
				"src/base.ts",
				"src/new.ts",
			]);
		},
		TIMEOUT,
	);

	it.runIf(process.platform === "win32")(
		"on Windows, one file name in two cases is one file",
		() => {
			const w = fleet();
			change(w.a, { "src/New.ts": "a\n" });
			change(w.b, { "src/new.ts": "b\n" });
			expect(pairOf(w.main).pair.result).toBe("shared-source");
		},
		TIMEOUT,
	);

	it(
		"a file an approved slice declares and has not built yet counts as changed",
		() => {
			const w = fleet();
			approvedSlice(w.main, {
				slug: "alpha",
				id: "s2",
				branch: "feat/a",
				writes: ["src/base.ts"],
			});
			change(w.b, { "src/base.ts": "export const base = 3;\n" });
			const { exitCode, pair } = pairOf(w.main);
			expect(exitCode).toBe(1);
			expect(pair).toMatchObject({
				result: "shared-source",
				shared: { source: ["src/base.ts"] },
				merge: { status: "clean" },
			});
		},
		TIMEOUT,
	);

	it(
		"a slice that declares a folder or a pattern: unknown, its files cannot all be told",
		() => {
			const w = fleet();
			approvedSlice(w.main, {
				slug: "alpha",
				id: "s2",
				branch: "feat/a",
				writes: ["src/"],
			});
			change(w.b, { "src/b.ts": "b\n" });
			const { pair } = pairOf(w.main);
			expect(pair.result).toBe("unknown");
			expect(pair.reason).toMatch(/alpha: .*src\//);
		},
		TIMEOUT,
	);

	it.each([
		["a pattern in braces", "src/{b,c}"],
		["a bare name", "runner"],
		["code", "load()"],
	])(
		"%s that a slice names beside its file: unknown, since it was not read as a file",
		(_name, token) => {
			const w = fleet();
			approvedSlice(w.main, {
				slug: "alpha",
				id: "s2",
				branch: "feat/a",
				// Written inside one item: `src/new.ts`: also `<token>`.
				writes: [`src/new.ts\`: also \`${token}`],
			});
			change(w.b, { "src/b.ts": "b\n" });
			const { pair } = pairOf(w.main);
			expect(pair.result).toBe("unknown");
			expect(pair.reason).toContain(`\`${token}\``);
		},
		TIMEOUT,
	);

	for (const betaSlice of [false, "draft"])
		it(
			`a feature with ${betaSlice ? "only a draft slice" : "no slice"}: unknown, never clear, exit 0`,
			() => {
				const w = fleet({ betaSlice });
				change(w.a, { "src/a.ts": "a\n" });
				change(w.b, { "src/b.ts": "b\n" });
				const { exitCode, pair } = pairOf(w.main);
				expect(exitCode).toBe(0);
				expect(pair.result).toBe("unknown");
				expect(pair.reason).toMatch(
					/cannot tell yet: beta has no designed slice/,
				);
				expect(overlap(w.main).text).not.toContain(NOTE);
			},
			TIMEOUT,
		);

	it(
		"the map says one needs the other, through an item between: depends, refused, exit 1 with the pairs",
		() => {
			const w = fleet();
			putMap(
				w.main,
				"road",
				mapOf("road", [
					item("alpha", { depends_on: ["middle"] }),
					item("middle", { depends_on: ["b-1"] }),
					item("b-1", { ref: ".odin/artifacts/features/beta/intent.md" }),
				]),
			);
			const { exitCode, data } = envelopeOf(w.main);
			expect(exitCode).toBe(1);
			expect(data.pairs[0]).toMatchObject({
				result: "depends",
				map: "docs/maps/road.md",
				reason: "alpha needs beta (docs/maps/road.md: alpha -> middle -> b-1)",
			});
			expect(overlap(w.main).text).toContain("refused");
		},
		TIMEOUT,
	);

	it(
		"a map item is the feature whose branch ends in its id",
		() => {
			const w = fleet();
			putMap(
				w.main,
				"road",
				mapOf("road", [item("A", { depends_on: ["B"] }), item("B")]),
			);
			expect(pairOf(w.main).pair.reason).toBe(
				"alpha needs beta (docs/maps/road.md: A -> B)",
			);
		},
		TIMEOUT,
	);

	it(
		"a feature in no map is noted; a map that cannot be read leaves no pair clear",
		() => {
			const w = fleet();
			change(w.a, { "src/a.ts": "a\n" });
			change(w.b, { "src/b.ts": "b\n" });
			putMap(w.main, "road", mapOf("road", [item("alpha")]));
			const { pair } = pairOf(w.main);
			expect(pair.result).toBe("clear");
			expect(pair.notes).toEqual(["beta: not in any map, dependency unknown"]);
			put(w.main, "docs/maps/broken.md", "```odin-map\n{ nope }\n");
			const broken = pairOf(w.main).pair;
			expect(broken.result).toBe("unknown");
			expect(broken.reason).toMatch(/docs\/maps\/broken\.md cannot be read/);
		},
		TIMEOUT,
	);

	it(
		"a file with no map block is named and blocks nothing; one that may be a damaged map leaves no pair clear",
		() => {
			const w = fleet();
			change(w.a, { "src/a.ts": "a\n" });
			change(w.b, { "src/b.ts": "b\n" });
			for (const [what, text] of PLAIN_PAGES) {
				put(w.main, "docs/maps/broken.md", text);
				expect(pairOf(w.main).pair.result, what).toBe("clear");
			}
			expect(overlap(w.main, ["--get", "diagnostics"]).text).toContain(
				"docs/maps/broken.md: not read as a map (no odin-map block)",
			);
			for (const [what, text] of DAMAGED_MAPS) {
				put(w.main, "docs/maps/broken.md", text);
				const { pair } = pairOf(w.main);
				expect(pair.result, what).toBe("unknown");
				expect(pair.reason, what).toContain("docs/maps/broken.md");
			}
		},
		TIMEOUT,
	);

	it("a git too old for --write-tree: trial merge not available, never clean", () => {
		expect(
			mergeOf({
				ok: false,
				status: 129,
				stdout: "",
				stderr: "error: unknown option `write-tree'",
			}),
		).toEqual({
			status: "not-available",
			files: [],
			why: "trial merge not available: error: unknown option `write-tree'",
		});
		expect(
			mergeOf({
				ok: false,
				status: 1,
				stdout: "abc\nsrc/x.ts\n\n",
				stderr: "",
			}),
		).toEqual({ status: "conflict", files: ["src/x.ts"], why: null });
	});
});

describe("odin overlap --worktree", () => {
	it(
		"a path with other case, a trailing slash or a relative form is the same worktree",
		() => {
			const w = fleet();
			change(w.a, { "src/a.ts": "a\n" });
			change(w.b, { "src/b.ts": "b\n" });
			const forms = [
				`${w.a}/`,
				relative(w.main, w.a),
				process.platform === "win32" ? w.a.toUpperCase() : w.a,
			];
			for (const form of forms) {
				const { exitCode, data } = envelopeOf(w.main, [`--worktree=${form}`]);
				expect(exitCode, form).toBe(0);
				expect(data.pairs.map((p) => p.worktrees)).toEqual([[w.a, w.b]]);
			}
			const twice = overlap(w.main, [
				`--worktree=${w.a}`,
				`--worktree=${w.a}/`,
			]);
			expect(twice.exitCode).toBe(2);
			expect(JSON.parse(twice.text).summary).toMatch(/twice/);
		},
		TIMEOUT,
	);

	it(
		"its envelope fits its schema",
		() => {
			const w = fleet();
			const { text } = runCli(["overlap", "--get", "data"], { cwd: w.main });
			expect(validate(JSON.parse(text), overlapCommand.dataSchema)).toEqual([]);
		},
		TIMEOUT,
	);
});

const runFolder = (w, dir) =>
	`${commonDirOf(w.main)}/odin/run/${cycleShardId(dir)}`;

/** Says that an odin run works in `dir` now. */
const followed = (w, dir) =>
	put(
		runFolder(w, dir),
		"lock/owner.json",
		JSON.stringify({
			pid: process.pid,
			host: hostname(),
			started_at: new Date(),
		}),
	);

/** What the cycle hook keeps when the developer picks `label` in the window at `cwd`. */
const answerInWindow = (cwd, asked, label) => {
	const { questions } = JSON.parse(asked);
	const event = {
		hook_event_name: "PostToolUse",
		tool_name: "AskUserQuestion",
		tool_use_id: "toolu_window",
		session_id: "window",
		cwd,
		tool_input: { questions },
		tool_response: { answers: { [questions[0].question]: label } },
	};
	const { status, stdout } = spawnSync(process.execPath, [HOOK], {
		input: JSON.stringify(event),
		encoding: "utf-8",
	});
	expect(status).toBe(0);
	return stdout;
};

const run = (w, args) => {
	const said = [];
	const claude = fakeClaude(`${w.dir}/bin`);
	const outcome = runFeature(args, {
		cwd: w.main,
		env: claude.env,
		say: (line) => said.push(line),
		now: Date.now,
		sleep: () => {
			throw new Error("the test: the run waits");
		},
	});
	const { exitCode, envelope } = toEnvelope(runCommand, outcome);
	return { exitCode, envelope, said, text: outcome.text ?? "", claude };
};

/** Whether the run went past the pair check to its first plan, which in these
    worktrees is a reconcile: the slice is approved, its intent not. */
const pastGate = (envelope) => /^odin next: reconcile/.test(envelope.summary);

/** Both branches change src/base.ts; beta runs. */
const sharing = () => {
	const w = fleet();
	change(w.a, { "src/base.ts": "export const base = 2;\n" });
	change(w.b, { "src/base.ts": "export const base = 3;\n" });
	followed(w, w.b);
	return w;
};

describe("odin run --worktree, while another feature runs", () => {
	it(
		"stops before the start when the map says one needs the other",
		() => {
			const w = fleet();
			putMap(
				w.main,
				"road",
				mapOf("road", [
					item("a-1", {
						ref: ".odin/artifacts/features/beta/intent.md",
						depends_on: ["a-2"],
					}),
					item("a-2", { ref: ".odin/artifacts/features/alpha/intent.md" }),
				]),
			);
			followed(w, w.b);
			const { exitCode, envelope, claude } = run(w, [`--worktree=${w.a}`]);
			expect(exitCode, JSON.stringify(envelope)).toBe(1);
			expect(envelope.data.stopped).toBe("depends");
			expect(envelope.summary).toMatch(/^beta needs alpha/);
			expect(envelope.data.next).toMatch(/^none \(/);
			expect(claude.calls()).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"shared source files: the question has an id, and only the developer's answer to it starts the run",
		() => {
			const w = sharing();
			const { exitCode, envelope, text, claude } = run(w, [
				`--worktree=${w.a}`,
			]);
			expect(exitCode, JSON.stringify(envelope)).toBe(1);
			expect(envelope.data.stopped).toBe("overlap");
			expect(text).toContain("src/base.ts");
			expect(envelope.data.next).toMatch(/^none \(/);
			const { id, asked } = envelope.data;
			expect(id).toMatch(/^[0-9a-f]{8}\.o$/);
			const [question] = JSON.parse(asked).questions;
			expect(question.header).toBe(id);
			expect(question.question).toContain("src/base.ts");
			expect(claude.calls()).toEqual([]);
			// The plain text holds all of it, as every other question does (odin#104).
			const lines = text.split("\n");
			const marked = lines.filter((line) => line.includes("ODIN-QUESTION {"));
			expect(marked).toHaveLength(1);
			expect(JSON.parse(marked[0].slice(marked[0].indexOf("{")))).toEqual(
				JSON.parse(asked),
			);
			expect(text).toContain("1. One after the other");
			expect(text).toContain("2. Start anyway");
			expect(text).toContain(`the header ${id}`);
			expect(text).toContain(`odin run --worktree="${w.a}" starts it`);
			expect(text).not.toContain("--answer-to");

			// No flag starts it: only the answer the window's hook kept.
			expect(run(w, [`--worktree=${w.a}`, "--start-anyway"]).exitCode).toBe(2);
			answerInWindow(w.main, asked, "One after the other");
			expect(run(w, [`--worktree=${w.a}`]).envelope.data.stopped).toBe(
				"overlap",
			);
			answerInWindow(w.main, asked, "Start anyway");
			const started = run(w, [`--worktree=${w.a}`, "--max-steps=1"]);
			expect(pastGate(started.envelope)).toBe(true);
			// It started: no question again, not even for more shared files.
			change(w.a, { "src/more.ts": "a\n" });
			change(w.b, { "src/more.ts": "b\n" });
			const third = run(w, [`--worktree=${w.a}`, "--max-steps=1"]);
			expect(pastGate(third.envelope)).toBe(true);
		},
		TIMEOUT,
	);

	it(
		"with many shared files the question fits the dialog, and says how many more there are and where (odin#124)",
		() => {
			const w = sharing();
			const files = Array.from(
				{ length: 40 },
				(_, i) => `src/${"storefront/".repeat(5)}part-${i + 10}.ts`,
			);
			const all = (text) => Object.fromEntries(files.map((f) => [f, text]));
			change(w.a, all("a\n"));
			change(w.b, all("b\n"));
			const { envelope, text } = run(w, [`--worktree=${w.a}`]);
			expect(envelope.data.stopped).toBe("overlap");
			const [{ question }] = JSON.parse(envelope.data.asked).questions;
			expect(question.length).toBeLessThanOrEqual(1600);
			const shown = files.filter((file) => question.includes(file)).length;
			expect(shown).toBeGreaterThan(5);
			// src/base.ts, which both change as well, is the first one.
			expect(question).toContain(`and ${40 - shown} more files too`);
			expect(question).toContain("odin overlap lists every file");
			// Whole in what the stop prints, and where the question says.
			const printed = overlap(w.main).text;
			for (const file of files) {
				expect(text).toContain(file);
				expect(printed).toContain(file);
			}
		},
		TIMEOUT,
	);

	it(
		"odin run --questions names the question of a stopped start, not that it can go on (odin#104)",
		() => {
			const w = sharing();
			// With its intent approved too, odin next has a step for alpha.
			const intent = featureFile(w.main, "alpha", "intent.md", {
				id: "intent",
				branch: "feat/a",
			});
			expect(recordApproval(intent, [], w.main).decision).toBe("recorded");
			const { id, asked } = run(w, [`--worktree=${w.a}`]).envelope.data;
			const listed = run(w, ["--questions"]);
			expect(listed.exitCode, JSON.stringify(listed.envelope)).toBe(1);
			const [question, ...more] = listed.envelope.data.questions;
			expect(more).toEqual([]);
			expect(question).toMatchObject({ kind: "overlap", id, worktree: w.a });
			expect(question.how).toContain(`the header ${id}`);
			const wrong = run(w, [`--answer-to=${id}`, "--answer=Start anyway"]);
			expect(wrong.exitCode).toBe(2);
			expect(wrong.envelope.summary).toContain("the window's own panel");
			expect(JSON.parse(question.asked).questions[0].options).toEqual(
				JSON.parse(asked).questions[0].options,
			);
			expect(listed.envelope.data.ready).toEqual([]);
			expect(listed.text).toContain("ODIN-QUESTION {");
			expect(listed.text).not.toContain("--answer-to");
			// Asked from the list, the answer starts it as well.
			answerInWindow(w.main, question.asked, "Start anyway");
			const after = run(w, ["--questions"]).envelope.data;
			expect(after.questions).toEqual([]);
			expect(after.ready.map(({ worktree }) => worktree)).toEqual([w.a]);
		},
		TIMEOUT,
	);

	it(
		"odin run --questions lists what odin run asks at a start in its order, and counts no answered one",
		() => {
			const w = sharing();
			const intent = featureFile(w.main, "alpha", "intent.md", {
				id: "intent",
				branch: "feat/a",
			});
			expect(recordApproval(intent, [], w.main).decision).toBe("recorded");
			put(w.a, "src/by-hand.ts", "export const mine = 1;\n");
			const stop = run(w, [`--worktree=${w.a}`]).envelope.data;
			expect(stop.stopped).toBe("overlap");
			const both = run(w, ["--questions"]);
			const { questions } = both.envelope.data;
			expect(questions.map(({ kind, stage }) => [kind, stage])).toEqual([
				["overlap", "overlap"],
				["decision", "uncommitted"],
			]);
			expect(both.envelope.summary).toBe("2 questions wait for you");

			const [, { id, asked }] = questions;
			const label = "1. Go on over this work";
			answerInWindow(w.main, asked, label);
			const kept = run(w, [`--answer-to=${id}`, `--answer=${label}`]);
			expect(kept.exitCode, JSON.stringify(kept.envelope)).toBe(0);
			const one = run(w, ["--questions"]);
			expect(one.envelope.summary).toBe("1 question waits for you");
			expect(one.envelope.data.questions[0].kind).toBe("overlap");

			answerInWindow(w.main, stop.asked, "Start anyway");
			const none = run(w, ["--questions"]);
			expect(none.envelope.summary).toBe(
				"no open question; 1 answer is not carried out yet",
			);
			expect(none.exitCode).toBe(1);
		},
		TIMEOUT,
	);

	it(
		"odin run --questions says that a feature is held before the question that follows",
		() => {
			const w = fleet();
			const intent = featureFile(w.main, "alpha", "intent.md", {
				id: "intent",
				branch: "feat/a",
			});
			expect(recordApproval(intent, [], w.main).decision).toBe("recorded");
			putMap(
				w.main,
				"road",
				mapOf("road", [item("alpha", { depends_on: ["beta"] }), item("beta")]),
			);
			followed(w, w.b);
			put(w.a, "src/by-hand.ts", "export const mine = 1;\n");
			const stop = run(w, [`--worktree=${w.a}`]).envelope.data;
			expect(stop.stopped, JSON.stringify(stop)).toBe("depends");
			const { envelope, text } = run(w, ["--questions"]);
			expect(envelope.data.held).toHaveLength(1);
			expect(envelope.data.questions.map(({ stage }) => stage)).toEqual([
				"uncommitted",
			]);
			expect(text.indexOf("Stopped: ")).toBeGreaterThan(0);
			expect(text.indexOf("Stopped: ")).toBeLessThan(text.indexOf(" 1. "));
		},
		TIMEOUT,
	);

	/** Both branches change src/base.ts, beta runs, and odin next has a step for alpha. */
	const sharingWithStep = () => {
		const w = sharing();
		const intent = featureFile(w.main, "alpha", "intent.md", {
			id: "intent",
			branch: "feat/a",
		});
		expect(recordApproval(intent, [], w.main).decision).toBe("recorded");
		return w;
	};

	it(
		"odin run --questions tells a pair check that fails, and still lists the decision that is owed there",
		() => {
			const w = sharingWithStep();
			put(w.a, "src/by-hand.ts", "export const mine = 1;\n");
			put(runFolder(w, w.a), "overlap-started.json", "{");
			const { exitCode, envelope } = run(w, ["--questions"]);
			expect(exitCode).toBe(2);
			const told = envelope.diagnostics.join("\n");
			expect(told).toMatch(/^a: cannot read .*overlap-started\.json/m);
			expect(told).toMatch(/^1 question waits for you$/m);
			expect(told).toMatch(
				/^ 1\. alpha s1 uncommitted, .* id [0-9a-f]{8}\.d,/m,
			);
		},
		TIMEOUT,
	);

	const LATER = "One after the other";
	const OTHER = JSON.stringify({
		questions: [
			{
				question: "Which games?",
				header: "Games",
				options: [{ label: "Old" }, { label: "New" }],
			},
		],
	});

	it(
		"One after the other stays answered in the list after the window's next answer, and starts nothing",
		() => {
			const w = sharingWithStep();
			const { id, asked } = run(w, [`--worktree=${w.a}`]).envelope.data;
			answerInWindow(w.main, asked, LATER);
			answerInWindow(w.main, OTHER, "Old");
			const listed = run(w, ["--questions"]);
			expect(listed.envelope.summary).toBe(
				"no open question; 1 answer is not carried out yet",
			);
			const { questions, ready } = listed.envelope.data;
			expect(questions).toMatchObject([
				{ kind: "overlap", id, answered: LATER },
			]);
			expect(questions[0].how).toMatch(/^Answered: do not ask it again/);
			expect(validate(listed.envelope.data, runCommand.dataSchema)).toEqual([]);
			expect(listed.text).toContain(`answered already: ${LATER}`);
			expect(listed.text).not.toContain("Carry it out");
			expect(ready).toEqual([]);
			const again = run(w, [`--worktree=${w.a}`, "--max-steps=1"]);
			expect(again.envelope.data.stopped).toBe("overlap");
			expect(again.claude.calls()).toEqual([]);

			answerInWindow(w.main, asked, "Start anyway");
			expect(run(w, ["--questions"]).envelope.data.ready).toHaveLength(1);
			// The newest answer counts, also once another one took its place.
			answerInWindow(w.main, OTHER, "Old");
			expect(run(w, ["--questions"]).envelope.data.questions).toMatchObject([
				{ id, answered: null },
			]);
			answerInWindow(w.main, asked, "Start anyway");
			const started = run(w, [`--worktree=${w.a}`, "--dry-run"]);
			expect(started.envelope.data.stopped).toBe("dry-run");
		},
		TIMEOUT,
	);

	it.each([
		[
			"the files changed",
			(w) => {
				change(w.a, { "src/more.ts": "a\n" });
				change(w.b, { "src/more.ts": "b\n" });
			},
		],
		[
			"another feature is at work in that worktree",
			(w) => {
				featureFile(w.main, "gamma", "intent.md", {
					id: "intent",
					branch: "feat/c",
				});
				approvedSlice(w.main, { slug: "gamma", id: "s1", branch: "feat/c" });
				git(w.b, "switch", "-q", "-c", "feat/c");
			},
		],
	])(
		"One after the other is asked anew once %s",
		(_what, happens) => {
			const w = sharingWithStep();
			const { id, asked } = run(w, [`--worktree=${w.a}`]).envelope.data;
			answerInWindow(w.main, asked, LATER);
			happens(w);
			const { questions } = run(w, ["--questions"]).envelope.data;
			expect(questions).toMatchObject([{ kind: "overlap", answered: null }]);
			expect(questions[0].id).not.toBe(id);
		},
		TIMEOUT,
	);

	it(
		"a kept overlap answer that cannot be read is told, never read as no answer",
		() => {
			const w = sharingWithStep();
			const { id, asked } = run(w, [`--worktree=${w.a}`]).envelope.data;
			answerInWindow(w.main, asked, LATER);
			put(commonDirOf(w.main), `odin/overlap-answers/${id}.json`, "{");
			const { exitCode, envelope } = run(w, ["--questions"]);
			expect(exitCode).toBe(2);
			expect(envelope.diagnostics.join("\n")).toMatch(
				/^a: cannot read .*overlap-answers/m,
			);
		},
		TIMEOUT,
	);

	it(
		"the hook says when it cannot keep an overlap answer, and the window's last answer still counts",
		() => {
			const w = sharingWithStep();
			const { asked } = run(w, [`--worktree=${w.a}`]).envelope.data;
			put(commonDirOf(w.main), "odin/overlap-answers", "a file");
			expect(answerInWindow(w.main, asked, "Start anyway")).toContain(
				"cannot keep the answer to an overlap question",
			);
			expect(run(w, ["--questions"]).envelope.data.ready).toHaveLength(1);
			expect(answerInWindow(w.main, OTHER, "Old")).toBe("");
		},
		TIMEOUT,
	);

	it(
		"an answer whose label is not exactly the option starts nothing",
		() => {
			const w = sharing();
			const { asked } = run(w, [`--worktree=${w.a}`]).envelope.data;
			answerInWindow(w.main, asked, "1. Start anyway");
			expect(run(w, [`--worktree=${w.a}`]).envelope.data.stopped).toBe(
				"overlap",
			);
		},
		TIMEOUT,
	);

	it(
		"a feature that started alone is not asked once another starts beside it",
		() => {
			const w = fleet();
			const alone = run(w, [`--worktree=${w.a}`, "--max-steps=1"]);
			expect(pastGate(alone.envelope)).toBe(true);
			change(w.a, { "src/base.ts": "export const base = 2;\n" });
			change(w.b, { "src/base.ts": "export const base = 3;\n" });
			followed(w, w.b);
			const again = run(w, [`--worktree=${w.a}`, "--max-steps=1"]);
			expect(pastGate(again.envelope)).toBe(true);
		},
		TIMEOUT,
	);

	it(
		"a worktree reused for another feature is checked again",
		() => {
			const w = fleet();
			expect(
				pastGate(run(w, [`--worktree=${w.a}`, "--max-steps=1"]).envelope),
			).toBe(true);
			featureFile(w.main, "gamma", "intent.md", {
				id: "intent",
				branch: "feat/c",
			});
			approvedSlice(w.main, { slug: "gamma", id: "s1", branch: "feat/c" });
			git(w.a, "switch", "-q", "-c", "feat/c", "main");
			change(w.a, { "src/base.ts": "export const base = 2;\n" });
			change(w.b, { "src/base.ts": "export const base = 3;\n" });
			followed(w, w.b);
			expect(run(w, [`--worktree=${w.a}`]).envelope.data.stopped).toBe(
				"overlap",
			);
		},
		TIMEOUT,
	);

	it(
		"a conflicting trial merge of guides only stops too",
		() => {
			const w = fleet();
			change(w.a, { "AGENTS.md": tenWith(3) });
			change(w.b, { "AGENTS.md": tenWith(3).replace("changed", "other") });
			followed(w, w.b);
			const { envelope } = run(w, [`--worktree=${w.a}`]);
			expect(envelope.data.stopped).toBe("overlap");
			expect(JSON.parse(envelope.data.asked).questions[0].question).toContain(
				"AGENTS.md",
			);
		},
		TIMEOUT,
	);

	it(
		"starts and names the shared guides in one line",
		() => {
			const w = fleet();
			change(w.a, { "AGENTS.md": tenWith(0) });
			change(w.b, { "AGENTS.md": tenWith(9) });
			followed(w, w.b);
			const { said, envelope } = run(w, [`--worktree=${w.a}`, "--max-steps=1"]);
			expect(pastGate(envelope)).toBe(true);
			const lines = said.filter((line) => line.includes("AGENTS.md"));
			expect(lines).toHaveLength(1);
			expect(lines[0]).toMatch(/beta/);
		},
		TIMEOUT,
	);

	it(
		"a call that brings an answer is not checked",
		() => {
			const w = sharing();
			const answered = run(w, [`--worktree=${w.a}`, "--answer=yes"]);
			expect(answered.envelope.summary).toMatch(/no session to answer/);
		},
		TIMEOUT,
	);
});

/** Lets the run of the feature in `dir` go once: it stops for a person at its first step,
    so afterwards no odin run works there. */
const startedAt = (w, dir) => {
	const { envelope } = run(w, [`--worktree=${dir}`, "--max-steps=1"]);
	expect(pastGate(envelope), JSON.stringify(envelope)).toBe(true);
};

/** The map says that `needs` needs `given`. */
const needing = (w, needs, given) =>
	putMap(
		w.main,
		"road",
		mapOf("road", [item(needs, { depends_on: [given] }), item(given)]),
	);

/** Marks the one slice of beta as done, with `later` planned after it. */
const finishBeta = (w, later = "[]") => {
	const doc = { id: "s1", branch: "feat/b", status: "done" };
	featureFile(w.main, "beta", "slices/01-s1.md", doc);
	const intent = `${w.main}/.odin/artifacts/features/beta/intent.md`;
	const text = readFileSync(intent, "utf-8");
	put(
		w.main,
		".odin/artifacts/features/beta/intent.md",
		text.replace(/^status:/m, `later_slices: ${later}\nstatus:`),
	);
};

const startOfA = (w) => run(w, [`--worktree=${w.a}`, "--max-steps=1"]);

describe("odin run --worktree, beside a feature that is under way but waits", () => {
	it(
		"a map dependency holds while the needed feature waits, until its slices are finished",
		() => {
			const w = fleet();
			needing(w, "alpha", "beta");
			startedAt(w, w.b);
			const held = startOfA(w).envelope;
			expect(held.data?.stopped, JSON.stringify(held)).toBe("depends");
			expect(held.summary).toMatch(/^alpha needs beta/);
			expect(held.data.next).toMatch(/given up/);
			// Another slice is planned, so the feature is not done yet.
			finishBeta(w, "[s2]");
			expect(startOfA(w).envelope.data?.stopped).toBe("depends");
			finishBeta(w);
			expect(pastGate(startOfA(w).envelope)).toBe(true);
		},
		TIMEOUT,
	);

	it.each([
		["its worktree is removed", (w) => git(w.main, "worktree", "remove", w.b)],
		[
			"its worktree is on another branch",
			(w) => git(w.b, "switch", "-q", "-c", "feat/none"),
		],
	])(
		"a feature given up holds nothing once %s",
		(_what, happens) => {
			const w = fleet();
			needing(w, "alpha", "beta");
			startedAt(w, w.b);
			happens(w);
			expect(pastGate(startOfA(w).envelope)).toBe(true);
		},
		TIMEOUT,
	);

	it(
		"a needed item that the map calls done holds nothing, as the advice line says",
		() => {
			const w = fleet();
			startedAt(w, w.b);
			putMap(
				w.main,
				"road",
				mapOf("road", [
					item("alpha", { depends_on: ["beta"] }),
					item("beta", { status: "done" }),
				]),
			);
			const { envelope, said } = startOfA(w);
			expect(pastGate(envelope), JSON.stringify(envelope)).toBe(true);
			expect(said.join("\n")).toMatch(/1 can run now: alpha/);
		},
		TIMEOUT,
	);

	it(
		"two features whose items take turns: the one whose needed item is done may start",
		() => {
			const w = fleet();
			startedAt(w, w.b);
			const ref = ".odin/artifacts/features/beta/slices/01-s1.md";
			putMap(
				w.main,
				"road",
				mapOf("road", [
					item("B-01", { status: "done", ref }),
					item("alpha", { depends_on: ["B-01"] }),
					item("B-02", { depends_on: ["alpha"], ref }),
				]),
			);
			const { envelope, said } = startOfA(w);
			expect(pastGate(envelope), JSON.stringify(envelope)).toBe(true);
			expect(said.join("\n")).toMatch(/beside beta: beta needs alpha/);
		},
		TIMEOUT,
	);

	it(
		"a done item needs nothing any more, and an open one behind a done one is not reached",
		() => {
			const w = fleet();
			startedAt(w, w.b);
			putMap(
				w.main,
				"road",
				mapOf("road", [
					item("alpha", { depends_on: ["middle"] }),
					item("middle", { status: "done", depends_on: ["beta"] }),
					item("beta"),
				]),
			);
			expect(pastGate(startOfA(w).envelope)).toBe(true);
		},
		TIMEOUT,
	);

	it(
		"a feature whose worktree is on no branch holds nothing, and one line says so until it is finished",
		() => {
			const w = fleet();
			needing(w, "alpha", "beta");
			startedAt(w, w.b);
			git(w.b, "checkout", "-q", "--detach");
			const { envelope, said } = startOfA(w);
			expect(pastGate(envelope), JSON.stringify(envelope)).toBe(true);
			const lines = said.filter((line) => line.includes("on no branch"));
			expect(lines).toHaveLength(1);
			expect(lines[0]).toContain("beside beta: ");
			expect(lines[0]).toContain(w.b);
			finishBeta(w);
			rmSync(`${runFolder(w, w.a)}/overlap-started.json`);
			expect(startOfA(w).said.join("\n")).not.toContain("on no branch");
		},
		TIMEOUT,
	);

	it(
		"a feature that no run was let go for holds nothing",
		() => {
			const w = fleet();
			needing(w, "alpha", "beta");
			expect(pastGate(startOfA(w).envelope)).toBe(true);
		},
		TIMEOUT,
	);

	it(
		"the needed feature may start beside the waiting one that needs it, and says so",
		() => {
			const w = fleet();
			startedAt(w, w.b);
			needing(w, "beta", "alpha");
			const { envelope, said } = startOfA(w);
			expect(pastGate(envelope), JSON.stringify(envelope)).toBe(true);
			expect(said.join("\n")).toMatch(/beside beta: beta needs alpha/);
		},
		TIMEOUT,
	);

	it.each([
		[
			"a source file",
			{ "src/base.ts": "export const base = 2;\n" },
			{ "src/base.ts": "export const base = 3;\n" },
			"src/base.ts",
		],
		[
			"a guide whose trial merge conflicts",
			{ "AGENTS.md": tenWith(3) },
			{ "AGENTS.md": tenWith(3).replace("changed", "other") },
			"AGENTS.md",
		],
	])(
		"the needed feature is still asked about %s that the waiting one changes too",
		(_what, inA, inB, file) => {
			const w = fleet();
			startedAt(w, w.b);
			needing(w, "beta", "alpha");
			change(w.a, inA);
			change(w.b, inB);
			const { envelope } = startOfA(w);
			expect(envelope.data?.stopped, JSON.stringify(envelope)).toBe("overlap");
			const { asked } = envelope.data;
			const [{ question }] = JSON.parse(asked).questions;
			expect(question).toContain(file);
			// Beta cannot be finished first, so that order is not recommended.
			expect(question).toContain("beta waits for this one");
			expect(question).not.toContain("recommended");
			answerInWindow(w.main, asked, "Start anyway");
			const started = startOfA(w);
			expect(pastGate(started.envelope)).toBe(true);
			expect(started.said.join("\n")).toMatch(/beside beta: beta needs alpha/);
		},
		TIMEOUT,
	);

	it.each(["", "{", "[]"])(
		"a damaged start marker (%j) of a worktree on no branch is said with its file, and stops nothing",
		(text) => {
			const w = fleet();
			put(runFolder(w, w.b), "overlap-started.json", text);
			git(w.b, "checkout", "-q", "--detach");
			const { envelope, said } = startOfA(w);
			expect(pastGate(envelope), JSON.stringify(envelope)).toBe(true);
			const lines = said.filter((line) => line.includes("on no branch"));
			expect(lines).toHaveLength(1);
			expect(lines[0]).toContain(w.b);
			expect(lines[0]).toMatch(/overlap-started\.json cannot be read/);
		},
		TIMEOUT,
	);

	it(
		"two worktrees of one feature: an open map dependency between its slices is said, and holds nothing",
		() => {
			const w = fleet();
			startedAt(w, w.b);
			// A second slice of beta, built in a worktree of its own.
			const c = `${w.dir}/c`;
			const file = featureFile(w.main, "beta", "slices/02-s2.md", {
				id: "s2",
				branch: "feat/b",
				buildBranch: "feat/s2",
			});
			expect(recordApproval(file, ["s2"], w.main).decision).toBe("recorded");
			git(w.main, "worktree", "add", "-q", "-b", "feat/s2", c);
			const startOfC = () => {
				rmSync(`${runFolder(w, c)}/overlap-started.json`, { force: true });
				return run(w, [`--worktree=${c}`, "--max-steps=1"]);
			};
			expect(startOfC().said.join("\n")).not.toContain("one feature");
			const ref = (name) => `.odin/artifacts/features/beta/slices/${name}.md`;
			const slices = (status) =>
				mapOf("road", [
					item("s1", { ref: ref("01-s1"), status }),
					item("s2", { ref: ref("02-s2"), depends_on: ["s1"] }),
				]);
			putMap(w.main, "road", slices("doing"));
			const { envelope, said } = startOfC();
			expect(envelope.data?.stopped, JSON.stringify(envelope)).not.toBe(
				"depends",
			);
			const lines = said.filter((line) => line.includes("one feature"));
			expect(lines).toHaveLength(1);
			expect(lines[0]).toContain("s2 -> s1");
			expect(lines[0]).toContain(w.b);
			putMap(w.main, "road", slices("done"));
			expect(startOfC().said.join("\n")).not.toContain("one feature");
		},
		TIMEOUT,
	);

	it(
		"One after the other holds while the other feature waits, until it is finished",
		() => {
			const w = fleet();
			startedAt(w, w.b);
			change(w.a, { "src/base.ts": "export const base = 2;\n" });
			change(w.b, { "src/base.ts": "export const base = 3;\n" });
			const intent = featureFile(w.main, "alpha", "intent.md", {
				id: "intent",
				branch: "feat/a",
			});
			expect(recordApproval(intent, [], w.main).decision).toBe("recorded");
			const first = startOfA(w);
			expect(first.envelope.data?.stopped).toBe("overlap");
			const { id, asked } = first.envelope.data;
			answerInWindow(w.main, asked, "One after the other");
			const listed = run(w, ["--questions"]).envelope.data;
			expect(listed.questions).toMatchObject([
				{ kind: "overlap", id, answered: "One after the other" },
			]);
			expect(listed.ready).toEqual([]);
			// Moving or waiting, it is the same question.
			followed(w, w.b);
			expect(run(w, [`--worktree=${w.a}`]).envelope.data.id).toBe(id);
			rmSync(`${runFolder(w, w.b)}/lock`, { recursive: true });
			finishBeta(w);
			const { ready, questions } = run(w, ["--questions"]).envelope.data;
			expect(questions).toEqual([]);
			expect(ready.map(({ worktree }) => worktree)).toEqual([w.a]);
		},
		TIMEOUT,
	);

	it(
		"one that waits for the usage limit holds too, and still takes no place of run.max_features",
		() => {
			const w = fleet();
			put(
				w.main,
				".odin/config.json",
				JSON.stringify({ version: 1, run: { max_features: 1 } }),
			);
			startedAt(w, w.b);
			followed(w, w.b);
			const until = new Date(Date.now() + 3_600_000).toISOString();
			const paused = { event: "paused", id: "x", turn: 1, until };
			put(
				runFolder(w, w.b),
				"steps.jsonl",
				`${JSON.stringify({ schema: 2, ...paused })}\n`,
			);
			needing(w, "alpha", "beta");
			// Not "1 feature runs already": the check stops it, not the places.
			expect(startOfA(w).envelope.data?.stopped).toBe("depends");
			rmSync(`${w.main}/docs/maps/road.md`);
			expect(pastGate(startOfA(w).envelope)).toBe(true);
		},
		TIMEOUT,
	);

	it(
		"a start marker that cannot be read counts as a run that was let go",
		() => {
			const w = fleet();
			needing(w, "alpha", "beta");
			put(runFolder(w, w.b), "overlap-started.json", "");
			expect(startOfA(w).envelope.data?.stopped).toBe("depends");
		},
		TIMEOUT,
	);
});

const clean_ = { status: "clean", files: [], why: null };
const conflict = { status: "conflict", files: ["src/x.ts"], why: null };

describe("while a feature runs", () => {
	it("a trial merge that turned to conflicting after an accepted slice is said once", () => {
		const first = mergeNews(null, { accepted: 1, merges: { b: clean_ } });
		expect(first.lines).toEqual([]);
		const turned = mergeNews(first.state, {
			accepted: 2,
			merges: { b: conflict },
		});
		expect(turned.lines).toEqual([
			"the trial merge with b now conflicts in src/x.ts",
		]);
		const same = mergeNews(turned.state, {
			accepted: 3,
			merges: { b: conflict },
		});
		expect(same.lines).toEqual([]);
		const noAccept = mergeNews(first.state, {
			accepted: 1,
			merges: { b: conflict },
		});
		expect(noAccept.lines).toEqual([]);
	});

	it("a new contract approval reports the pairs that are not clear, and stops nothing", () => {
		const pair = {
			worktrees: ["/w/a", "/w/b"],
			features: ["alpha", "beta"],
			result: "shared-source",
			reason:
				"both change src/x.ts; recommendation: one after the other, you decide",
			map: null,
			notes: [],
			shared: { source: ["src/x.ts"], guides: [] },
			merge: conflict,
		};
		const clear = {
			...pair,
			result: "clear",
			reason: "no shared file",
			merge: clean_,
		};
		expect(recheckNews(1, 1, [pair])).toEqual([]);
		expect(recheckNews(null, 1, [pair])).toEqual([]);
		expect(recheckNews(1, 2, [pair, clear])).toEqual([
			"after the new approval: alpha (/w/a) and beta (/w/b): shared-source: both change src/x.ts; recommendation: one after the other, you decide",
		]);
	});
});
