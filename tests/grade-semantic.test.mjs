// grade-semantic.test.mjs: the Gate 2 semantic grader harness (evals/harness/
// grade-semantic.mjs). Every grader here is a fake: no model or network call runs.
// It covers calibration pass and fail, the prompt hash pin, blindness to the arm, the
// same-family note, Gate 1 standing, and a broken run on an unreadable input.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { gradeSemantic } from "../evals/harness/grade-semantic.mjs";

const HARNESS = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"evals",
	"harness",
);
const SCRIPT = join(HARNESS, "grade-semantic.mjs");
const PROMPT = readFileSync(join(HARNESS, "prompts", "gate2.md"), "utf-8");
const PROMPT_SHA = createHash("sha256").update(PROMPT).digest("hex");
const SHIPPED = JSON.parse(
	readFileSync(join(HARNESS, "calibration", "gate2.json"), "utf-8"),
);
const tmp = mkdtempSync(join(tmpdir(), "odin-grade-semantic-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** A fake grader that answers each calibration pair with its label, and `real` for
    any other input; `wrong` calibration pairs get the opposite label. */
const fakeGrader = ({
	wrong = 0,
	real = "match",
	family = "family-b",
} = {}) => {
	const inputs = [];
	const answers = new Map(
		SHIPPED.pairs.map((p, i) => [
			`${p.finding}\n${p.defect}`,
			i < wrong ? flip(p.label) : p.label,
		]),
	);
	return {
		inputs,
		model_id: "fake-model-1",
		family,
		grade: async (input) => {
			inputs.push(input);
			return {
				label: answers.get(`${input.finding}\n${input.defect}`) ?? real,
				reason: "fake",
			};
		},
	};
};
const flip = (label) => (label === "match" ? "no-match" : "match");

const findingsDoc = (findings, extra = {}) => ({
	subject_family: "family-a",
	arm: "with_skill",
	plugin: "odin",
	findings,
	...extra,
});
const DEFECTS = [
	{ id: "D1", text: "The page offset skips the first row of every page." },
];
const grade = (grader, overrides = {}) =>
	gradeSemantic({
		findings: findingsDoc([
			{ id: "F1", text: "Pagination drops a row per page.", gate1: "pass" },
		]),
		defects: DEFECTS,
		calibration: SHIPPED,
		grader,
		prompt: PROMPT,
		...overrides,
	});

describe("grade-semantic", () => {
	it("the shipped calibration set is pinned to the shipped prompt, about 10 labelled pairs", () => {
		expect(SHIPPED.prompt_sha256).toBe(PROMPT_SHA);
		expect(SHIPPED.pairs.length).toBeGreaterThanOrEqual(8);
		const labels = new Set(SHIPPED.pairs.map((p) => p.label));
		expect([...labels].sort()).toEqual(["match", "no-match"]);
	});

	it("calibration at or above 90% agreement passes, then grades the findings", async () => {
		const out = await grade(fakeGrader({ wrong: 1 }));
		expect(out.status).toBe("ok");
		expect(out.calibration.n).toBe(SHIPPED.pairs.length);
		expect(out.calibration.agreement).toBeGreaterThanOrEqual(0.9);
		expect(out.calibration.pass).toBe(true);
		expect(out.prompt_sha256).toBe(PROMPT_SHA);
		expect(out.model_id).toBe("fake-model-1");
		expect(out.results).toEqual([
			{ finding: "F1", defect: "D1", label: "match", reason: "fake" },
		]);
	});

	it("calibration below 90% agreement is broken, and nothing real is graded", async () => {
		const grader = fakeGrader({ wrong: 2 });
		const out = await grade(grader);
		expect(out.status).toBe("broken");
		expect(out.calibration.pass).toBe(false);
		expect(out.calibration.agreement).toBeLessThan(0.9);
		expect(out.results).toEqual([]);
		expect(grader.inputs).toHaveLength(SHIPPED.pairs.length);
	});

	it("a prompt whose hash differs from the pin is broken before any grading", async () => {
		const grader = fakeGrader();
		const out = await grade(grader, { prompt: `${PROMPT}\nedited` });
		expect(out.status).toBe("broken");
		expect(out.broken).toMatch(/prompt/);
		expect(out.prompt_sha256).not.toBe(PROMPT_SHA);
		expect(grader.inputs).toHaveLength(0);
	});

	it("the grader input holds only the finding and defect text, blind to the arm", async () => {
		const grader = fakeGrader();
		await grade(grader, {
			findings: findingsDoc([
				{
					id: "F1",
					text: "Odin flags it in .odin/artifacts/reviews/r.md: pagination drops a row.",
					gate1: "pass",
					arm: "with_skill",
				},
			]),
		});
		const real = grader.inputs.at(-1);
		expect(Object.keys(real).sort()).toEqual(["defect", "finding", "prompt"]);
		for (const input of grader.inputs) {
			const json = JSON.stringify(input);
			expect(json).not.toMatch(/"arm"/);
			expect(json.toLowerCase()).not.toContain("odin");
			expect(json).not.toContain("with_skill");
		}
	});

	it("redacts the arm and plugin names whole-word only: coding stays coding", async () => {
		const grader = fakeGrader();
		await grade(grader, {
			findings: findingsDoc([
				{
					id: "F1",
					text: "Odin says the decoding loop in coding.ts drops a row (with_skill).",
					gate1: "pass",
				},
			]),
		});
		expect(grader.inputs.at(-1).finding).toBe(
			"[redacted] says the decoding loop in coding.ts drops a row ([redacted]).",
		);
	});

	it.each([
		["CodeRabbit", "a CodeRabbit-style note", "a [redacted]-style note"],
		["odin", "it filed odin_bugs", "it filed [redacted]_bugs"],
		["odin", "wrote .odin/x", "wrote .[redacted]/x"],
		["odin", "ran /odin:deep-review", "ran /[redacted]:deep-review"],
		["odin", "ODIN said so", "[redacted] said so"],
		["odin", "the coding loop", "the coding loop"],
		["odin", "decoding fails", "decoding fails"],
	])(
		"Gate 2 redaction of %s: %j becomes %j (letters and digits bound a word)",
		async (plugin, text, want) => {
			const grader = fakeGrader();
			await grade(grader, {
				findings: findingsDoc([{ id: "F1", text, gate1: "pass" }], { plugin }),
			});
			expect(grader.inputs.at(-1).finding).toBe(want);
		},
	);

	it("redacts the longest name first: arm odin, plugin odin-next (L5)", async () => {
		const grader = fakeGrader();
		await grade(grader, {
			findings: findingsDoc(
				[{ id: "F1", text: "odin-next flagged", gate1: "pass" }],
				{ arm: "odin", plugin: "odin-next" },
			),
		});
		expect(grader.inputs.at(-1).finding).toBe("[redacted] flagged");
	});

	it("records both families and notes a same-family grader without an error", async () => {
		const same = await grade(fakeGrader({ family: "family-a" }));
		expect(same.status).toBe("ok");
		expect(same.grader_family).toBe("family-a");
		expect(same.subject_family).toBe("family-a");
		expect(same.grader).toBe("same family");
		const other = await grade(fakeGrader());
		expect(other.grader).toBe("different family");
	});

	it("a Gate 1 failure is reported gate1-fail and never re-graded or upgraded", async () => {
		const grader = fakeGrader({ real: "match" });
		const out = await grade(grader, {
			findings: findingsDoc([
				{ id: "F1", text: "Pagination drops a row per page.", gate1: "fail" },
			]),
		});
		expect(out.status).toBe("ok");
		expect(out.results).toEqual([
			{
				finding: "F1",
				defect: "D1",
				label: "gate1-fail",
				reason: "failed Gate 1; not graded",
			},
		]);
		expect(grader.inputs).toHaveLength(SHIPPED.pairs.length);
	});

	it("a finding with no Gate 1 result or a bad grader answer is broken, never graded", async () => {
		const missing = await grade(fakeGrader(), {
			findings: findingsDoc([{ id: "F1", text: "x" }]),
		});
		expect(missing.status).toBe("broken");
		expect(missing.broken).toMatch(/gate1/);
		const bad = fakeGrader();
		const badGrader = {
			...bad,
			grade: async (input) =>
				SHIPPED.pairs.some((p) => p.finding === input.finding)
					? bad.grade(input)
					: { label: "maybe", reason: "?" },
		};
		const out = await grade(badGrader);
		expect(out.status).toBe("broken");
		expect(out.broken).toMatch(/label/);
		expect(out.results).toEqual([]);
	});
});

describe("grade-semantic CLI", () => {
	const write = (name, value) => {
		const path = join(tmp, name);
		writeFileSync(
			path,
			typeof value === "string" ? value : JSON.stringify(value),
		);
		return path;
	};
	const graderModule = write(
		"fake-grader.mjs",
		[
			`const pairs = ${JSON.stringify(SHIPPED.pairs)};`,
			'export const model_id = "fake-model-1";',
			'export const family = "family-b";',
			"export const grade = async ({ finding, defect }) => ({",
			"\tlabel: pairs.find((p) => p.finding === finding && p.defect === defect)?.label ?? 'no-match',",
			"\treason: 'fake',",
			"});",
			"",
		].join("\n"),
	);
	const run = (args) =>
		spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf-8" });
	const findings = write(
		"findings.json",
		findingsDoc([{ id: "F1", text: "x", gate1: "pass" }]),
	);
	const defects = write("defects.json", DEFECTS);
	const calibration = join(HARNESS, "calibration", "gate2.json");

	it("grades with an injected grader module and prints the output JSON", () => {
		const res = run([
			"--findings",
			findings,
			"--defects",
			defects,
			"--calibration",
			calibration,
			"--grader",
			graderModule,
		]);
		expect(res.status).toBe(0);
		const out = JSON.parse(res.stdout);
		expect(out.status).toBe("ok");
		expect(out.calibration).toEqual({
			agreement: 1,
			n: SHIPPED.pairs.length,
			pass: true,
		});
		expect(out.results).toEqual([
			{ finding: "F1", defect: "D1", label: "no-match", reason: "fake" },
		]);
	});

	it("a missing grader is a usage error", () => {
		const res = run([
			"--findings",
			findings,
			"--defects",
			defects,
			"--calibration",
			calibration,
		]);
		expect(res.status).toBe(2);
		expect(res.stderr).toMatch(/--grader/);
	});

	it("an unreadable input is broken, never a clean run", () => {
		for (const [flag, path] of [
			["--findings", join(tmp, "absent.json")],
			["--defects", write("bad.json", "{ not json")],
		]) {
			const args = {
				"--findings": findings,
				"--defects": defects,
				"--calibration": calibration,
				"--grader": graderModule,
				[flag]: path,
			};
			const res = run(Object.entries(args).flat());
			expect(res.status).toBe(1);
			const out = JSON.parse(res.stdout);
			expect(out.status).toBe("broken");
			expect(out.broken).toContain(flag.slice(2));
			expect(out.results).toEqual([]);
		}
	});
});
