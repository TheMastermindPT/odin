// tests/odin-overlap.test.mjs: the pair check of two features in their own worktrees
// (src/overlap*.ts, src/run-overlap.ts). Each pair gets one result: depends (the map says
// one needs the other, refused), shared-source (both change a source or data file: the
// developer decides), shared-guides (only guides, manifests and lock files: allowed),
// clear, or unknown (a feature with no designed slice yet, never clear). A trial merge
// of the two branch tips says whether they still fit, and touches no file.

import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recordApproval } from "../skills/_shared/approval.mjs";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { runCli } from "../src/cli.ts";
import { toEnvelope } from "../src/contract.ts";
import { validate } from "../src/json-schema-check.ts";
import { overlapCommand } from "../src/overlap.ts";
import { mergeOf } from "../src/overlap-merge.ts";
import { runCommand, runFeature } from "../src/run.ts";
import { mergeNews } from "../src/run-overlap.ts";
import { fakeClaude } from "./helpers/fake-claude.mjs";
import { item, mapOf, putMap } from "./helpers/maps.mjs";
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

const TEN_LINES = Array.from({ length: 10 }, (_, i) => `line ${i}`);

/** A main checkout with a gitignored `.odin/` and features alpha (feat/a, worktree a)
    and beta (feat/b, worktree b), each with one slice; `src/base.ts` and a ten-line
    `AGENTS.md` are on main. */
const fleet = ({ betaSlice = true } = {}) => {
	const dir = temp();
	const main = ignoredOdinRepo(dir);
	put(main, "src/base.ts", "export const base = 1;\n");
	put(main, "AGENTS.md", `${TEN_LINES.join("\n")}\n`);
	git(main, "add", "-A");
	git(main, "commit", "-q", "-m", "base");
	featureFile(main, "alpha", "intent.md", { id: "intent", branch: "feat/a" });
	featureFile(main, "alpha", "slices/01-s1.md", { id: "s1", branch: "feat/a" });
	featureFile(main, "beta", "intent.md", { id: "intent", branch: "feat/b" });
	if (betaSlice)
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

/** AGENTS.md with line `at` changed. */
const agentsWith = (at) =>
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
			expect(text).toContain("src/base.ts");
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
			change(w.a, { "AGENTS.md": agentsWith(0), "src/a.ts": "a\n" });
			change(w.b, { "AGENTS.md": agentsWith(9), "src/b.ts": "b\n" });
			const { exitCode, data } = envelopeOf(w.main);
			expect(exitCode).toBe(0);
			expect(data.pairs[0]).toMatchObject({
				result: "shared-guides",
				shared: { source: [], guides: ["AGENTS.md"] },
				merge: { status: "clean", files: [] },
			});
			expect(overlap(w.main).text).toContain("AGENTS.md");
		},
		TIMEOUT,
	);

	it(
		"no shared file: clear, and the text says once what a clear cannot see",
		() => {
			const w = fleet();
			change(w.a, { "src/a.ts": "a\n" });
			change(w.b, { "src/b.ts": "b\n" });
			const { exitCode, data } = envelopeOf(w.main);
			expect(exitCode).toBe(0);
			expect(data.pairs[0]).toMatchObject({
				result: "clear",
				merge: { status: "clean" },
			});
			const { text } = overlap(w.main);
			expect(text.split(NOTE)).toHaveLength(2);
		},
		TIMEOUT,
	);

	it(
		"a file an approved slice declares and has not built yet counts as changed",
		() => {
			const w = fleet();
			const slice = featureFile(w.main, "alpha", "slices/02-s2.md", {
				id: "s2",
				branch: "feat/a",
				writes: ["src/base.ts"],
			});
			expect(recordApproval(slice, ["s2"], w.main).decision).toBe("recorded");
			change(w.b, { "src/base.ts": "export const base = 3;\n" });
			const { exitCode, data } = envelopeOf(w.main);
			expect(exitCode).toBe(1);
			expect(data.pairs[0]).toMatchObject({
				result: "shared-source",
				shared: { source: ["src/base.ts"] },
				merge: { status: "clean" },
			});
		},
		TIMEOUT,
	);

	it(
		"a feature with no designed slice yet: unknown, never clear, exit 0",
		() => {
			const w = fleet({ betaSlice: false });
			change(w.a, { "src/a.ts": "a\n" });
			change(w.b, { "src/b.ts": "b\n" });
			const { exitCode, data } = envelopeOf(w.main);
			expect(exitCode).toBe(0);
			expect(data.pairs[0].result).toBe("unknown");
			expect(data.pairs[0].reason).toMatch(
				/cannot tell yet: beta has no designed slice/,
			);
			expect(overlap(w.main).text).not.toContain(NOTE);
		},
		TIMEOUT,
	);

	it(
		"the map says one needs the other, through an item between: depends, refused, exit 2",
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
			const { exitCode, text } = overlap(w.main);
			expect(exitCode).toBe(2);
			const envelope = JSON.parse(text);
			expect(envelope.summary).toContain(
				"alpha needs beta (docs/maps/road.md: alpha -> middle -> b-1)",
			);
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

/** Says that an odin run works in `dir` now. */
const followed = (main, dir) =>
	put(
		`${commonDirOf(main)}/odin/run/${cycleShardId(dir)}`,
		"lock/owner.json",
		JSON.stringify({
			pid: process.pid,
			host: hostname(),
			started_at: new Date(),
		}),
	);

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

describe("odin run --worktree, while another feature runs", () => {
	it(
		"refuses to start when the map says one needs the other",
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
			followed(w.main, w.b);
			const { exitCode, envelope, claude } = run(w, [`--worktree=${w.a}`]);
			expect(exitCode, JSON.stringify(envelope)).toBe(2);
			expect(envelope.summary).toMatch(/^beta needs alpha/);
			expect(envelope.summary).toContain("nothing was started");
			expect(claude.calls()).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"stops with the question and the files when both change a source file",
		() => {
			const w = fleet();
			change(w.a, { "src/base.ts": "export const base = 2;\n" });
			change(w.b, { "src/base.ts": "export const base = 3;\n" });
			followed(w.main, w.b);
			const { exitCode, envelope, text, claude } = run(w, [
				`--worktree=${w.a}`,
			]);
			expect(exitCode, JSON.stringify(envelope)).toBe(1);
			expect(envelope.data.stopped).toBe("overlap");
			expect(text).toContain("src/base.ts");
			expect(text).toContain("--start-anyway");
			const { questions } = JSON.parse(envelope.data.asked);
			expect(questions[0].question).toContain("src/base.ts");
			expect(claude.calls()).toEqual([]);
			const again = run(w, [
				`--worktree=${w.a}`,
				"--start-anyway",
				"--max-steps=1",
			]);
			expect(again.envelope.data.stopped).toBe("person");
			// The answer is kept: the same files do not ask again.
			const third = run(w, [`--worktree=${w.a}`, "--max-steps=1"]);
			expect(third.envelope.data.stopped).toBe("person");
		},
		TIMEOUT,
	);

	it(
		"starts and names the shared guides in one line",
		() => {
			const w = fleet();
			change(w.a, { "AGENTS.md": agentsWith(0) });
			change(w.b, { "AGENTS.md": agentsWith(9) });
			followed(w.main, w.b);
			const { said, envelope } = run(w, [`--worktree=${w.a}`, "--max-steps=1"]);
			expect(envelope.data.stopped).toBe("person");
			const lines = said.filter((line) => line.includes("AGENTS.md"));
			expect(lines).toHaveLength(1);
			expect(lines[0]).toMatch(/beta/);
		},
		TIMEOUT,
	);
});

describe("the trial merge after an accepted slice", () => {
	it("is said once, when it turned to conflicting", () => {
		const conflict = { status: "conflict", files: ["src/x.ts"], why: null };
		const clean = { status: "clean", files: [], why: null };
		const first = mergeNews(null, { accepted: 1, merges: { b: clean } });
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
});
