// compare-evals.test.mjs: the scorecard and the stop rule (evals/harness/
// compare-evals.mjs). Every result here is a hand-made run-result JSON: no model runs.
// It covers the noise rule both ways, the mixed-sha refusal, a missing identity field,
// aborted runs listed apart, the bug list grouped and scrubbed, and each stop reason.

import { spawnSync } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
	buildScorecard,
	renderScorecard,
	shouldStop,
} from "../evals/harness/compare-evals.mjs";

const SCRIPT = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"evals",
	"harness",
	"compare-evals.mjs",
);
const tmp = mkdtempSync(join(tmpdir(), "odin-compare-evals-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** One run result, scored `score`, with `over` merged over the defaults. */
const result = (over = {}) => ({
	case_id: "C1",
	arm: "base",
	trial: 1,
	plugin_name: "plugin-a",
	plugin_sha: "aaa1111",
	model_id: "model-x",
	grade: { checks: { recall: "pass" }, score: 0.5 },
	cost: { input_tokens: 100, output_tokens: 10, usd: 0.25 },
	wall_ms: 1000,
	odin_bugs: [],
	status: "ok",
	...over,
});

/** `k` trials of `arm` on case `id`, scored from `scores` in turn. */
const trials = (arm, scores, over = {}) =>
	scores.map((score, i) =>
		result({
			arm,
			trial: i + 1,
			grade: { checks: {}, score },
			plugin_name: arm === "base" ? "plugin-a" : "plugin-b",
			plugin_sha: arm === "base" ? "aaa1111" : "bbb2222",
			...over,
		}),
	);

/** The results as `{ file, data }`, the way the CLI reads them. */
const asRead = (results) =>
	results.map((data, i) => ({ file: `r${i}.json`, data }));

const card = (results, options = { terms: [] }) =>
	buildScorecard(asRead(results), options);

describe("the arm comparison", () => {
	it("calls separated ranges with k >= 3 on both sides a real difference", () => {
		const out = card([
			...trials("base", [0.1, 0.2, 0.2]),
			...trials("candidate", [0.8, 0.9, 0.9]),
		]);
		expect(out.status).toBe("ok");
		const [cmp] = out.comparisons;
		expect(cmp).toMatchObject({ case_id: "C1", noise: false });
		expect(cmp.verdict).toMatch(/candidate ahead by 0\.70/);
		expect(out.arms.candidate).toMatchObject({ cases: 1, k: "3" });
		expect(out.arms.candidate.per_case.C1.mean).toBeCloseTo(0.8667, 3);
	});

	it("calls overlapping ranges noise", () => {
		const out = card([
			...trials("base", [0.2, 0.5, 0.6]),
			...trials("candidate", [0.5, 0.7, 0.9]),
		]);
		expect(out.comparisons[0]).toMatchObject({
			noise: true,
			verdict: "difference within noise",
		});
	});

	it("calls k < 3 on either side noise, however far apart", () => {
		const out = card([
			...trials("base", [0, 0]),
			...trials("candidate", [1, 1, 1]),
		]);
		expect(out.comparisons[0].verdict).toBe("difference within noise");
	});

	it("states the noise rule in the scorecard's header", () => {
		const md = renderScorecard(
			card([...trials("base", [0.1]), ...trials("candidate", [0.9])]),
		);
		expect(md).toMatch(/Noise rule: .*k < 3.*overlap/);
	});

	it("totals the cost and wall time per arm", () => {
		const out = card(trials("base", [0.1, 0.2, 0.3]));
		expect(out.arms.base.cost).toMatchObject({
			usd: 0.75,
			mean_usd: 0.25,
			input_tokens: 300,
			output_tokens: 30,
		});
		expect(out.arms.base.wall_ms).toMatchObject({ total: 3000, mean: 1000 });
	});
});

describe("results the scorecard refuses", () => {
	it("refuses one arm with two plugin shas, naming both", () => {
		const out = card([
			...trials("base", [0.1, 0.2]),
			result({ trial: 3, plugin_sha: "ccc3333" }),
		]);
		expect(out.status).toBe("broken");
		expect(out.broken).toMatch(/never mix runs from before and after a fix/);
		expect(out.broken).toMatch(/aaa1111/);
		expect(out.broken).toMatch(/ccc3333/);
		expect(renderScorecard(out)).toMatch(/broken/);
	});

	it.each(["plugin_name", "plugin_sha", "model_id"])(
		"rejects a result missing %s as broken, never dropping it",
		(field) => {
			const bad = result();
			delete bad[field];
			const out = card([...trials("base", [0.5]), bad]);
			expect(out.status).toBe("broken");
			expect(out.broken).toContain(field);
			expect(out.broken).toContain("r1.json");
		},
	);
});

describe("duplicate trials", () => {
	it("refuses a repeated (arm, case_id, trial), naming both files", () => {
		const out = card([
			...trials("base", [0.1]),
			...trials("candidate", [0.9]),
			...trials("base", [0.1]),
		]);
		expect(out.status).toBe("broken");
		expect(out.broken).toMatch(/duplicate trial base \/ C1 \/ 1/);
		expect(out.broken).toMatch(/r0\.json.*r2\.json/);
	});

	it("keeps three distinct trials valid", () => {
		expect(card(trials("base", [0.1, 0.2, 0.3])).status).toBe("ok");
	});

	it("counts a file given twice (a folder plus a file in it) once", () => {
		const dir = join(tmp, "dup-paths");
		mkdirSync(dir, { recursive: true });
		const file = join(dir, "r1.json");
		writeFileSync(file, JSON.stringify(result()));
		const res = spawnSync(
			process.execPath,
			[SCRIPT, "--json", dir, file, join(dir, ".", "r1.json")],
			{ encoding: "utf-8", env: { ...process.env, ODIN_PRIVATE_TERMS: "" } },
		);
		expect(res.status, res.stdout).toBe(0);
		expect(JSON.parse(res.stdout).arms.base.per_case.C1.n).toBe(1);
	});

	it("counts a junction or symlink spelling of the same file once", () => {
		const dir = join(tmp, "dup-link");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "r1.json"), JSON.stringify(result()));
		const link = join(tmp, "dup-link-alias");
		symlinkSync(dir, link, "junction");
		const res = spawnSync(
			process.execPath,
			[SCRIPT, "--json", join(dir, "r1.json"), join(link, "r1.json")],
			{ encoding: "utf-8", env: { ...process.env, ODIN_PRIVATE_TERMS: "" } },
		);
		expect(res.status, res.stdout).toBe(0);
		expect(JSON.parse(res.stdout).arms.base.per_case.C1.n).toBe(1);
	});

	it("is broken when two different files hold the same trial", () => {
		const dir = join(tmp, "dup-files");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "a.json"), JSON.stringify(result()));
		writeFileSync(join(dir, "b.json"), JSON.stringify(result()));
		const res = spawnSync(process.execPath, [SCRIPT, "--json", dir], {
			encoding: "utf-8",
			env: { ...process.env, ODIN_PRIVATE_TERMS: "" },
		});
		expect(res.status).toBe(1);
		expect(JSON.parse(res.stdout).broken).toMatch(/duplicate trial/);
	});
});

describe("scrubbing every printed case_id and path", () => {
	const acme = (over) =>
		result({ case_id: "acmecorp-7", plugin_name: "p", ...over });

	it("scrubs case_id in the arms, comparisons and aborted list, and the aborted file", () => {
		const out = buildScorecard(
			[
				...[0.1, 0.2, 0.3].map((score, i) => ({
					file: `runs/acmecorp/b${i}.json`,
					data: acme({ trial: i + 1, grade: { checks: {}, score } }),
				})),
				...[0.7, 0.8, 0.9].map((score, i) => ({
					file: `runs/c${i}.json`,
					data: acme({
						arm: "candidate",
						plugin_sha: "bbb2222",
						trial: i + 1,
						grade: { checks: {}, score },
					}),
				})),
				{
					file: "runs/AcmeCorp/aborted.json",
					data: acme({ trial: 9, status: "aborted" }),
				},
			],
			{ terms: ["AcmeCorp"] },
		);
		expect(out.status).toBe("ok");
		const json = JSON.stringify(out);
		expect(json).not.toMatch(/acmecorp/i);
		expect(Object.keys(out.arms.base.per_case)).toEqual(["<private>-7"]);
		expect(out.comparisons[0].case_id).toBe("<private>-7");
		expect(out.aborted[0]).toMatchObject({
			case_id: "<private>-7",
			file: "runs/<private>/aborted.json",
		});
		expect(renderScorecard(out)).not.toMatch(/acmecorp/i);
	});

	it("groups by the raw case_id: two ids that scrub alike stay two cases", () => {
		const login = (case_id) =>
			[0.1, 0.2, 0.3].map((score, i) =>
				result({ case_id, trial: i + 1, grade: { checks: {}, score } }),
			);
		const out = card([...login("acme-login"), ...login("globex-login")], {
			terms: ["acme", "globex"],
		});
		expect(out.status).toBe("ok");
		expect(out.arms.base.cases).toBe(2);
		const labels = Object.keys(out.arms.base.per_case);
		expect(labels).toHaveLength(2);
		expect(new Set(labels).size).toBe(2);
		for (const label of labels) {
			expect(label).toMatch(/^<private>-login#[0-9a-f]{8}$/);
			expect(out.arms.base.per_case[label].n).toBe(3);
		}
		expect(JSON.stringify(out)).not.toMatch(/acme|globex/i);
	});

	it("a collision label is keyed: never the raw id's plain sha256 (L4)", () => {
		const login = (case_id) => [result({ case_id })];
		const labelsWith = (terms) =>
			Object.keys(
				card([...login("acme-login"), ...login("globex-login")], { terms }).arms
					.base.per_case,
			).sort();
		const plain = (id) => createHash("sha256").update(id).digest("hex");
		const labels = labelsWith(["acme", "globex"]);
		for (const id of ["acme-login", "globex-login"])
			expect(labels).not.toContain(`<private>-login#${plain(id).slice(0, 8)}`);
		expect(labelsWith(["acme", "globex"])).toEqual(labels);
		expect(labelsWith(["globex", "acme", "other"])).not.toEqual(labels);
	});

	it("keeps one label per raw id across arms, so comparisons pair the same case", () => {
		const runs = (arm, case_id, scores, sha) =>
			scores.map((score, i) =>
				result({
					arm,
					case_id,
					plugin_sha: sha,
					trial: i + 1,
					grade: { checks: {}, score },
				}),
			);
		const out = card(
			[
				...runs("base", "acme-login", [0.1, 0.1, 0.1], "aaa1111"),
				...runs("base", "globex-login", [0.9, 0.9, 0.9], "aaa1111"),
				...runs("candidate", "acme-login", [0.9, 0.9, 0.9], "bbb2222"),
			],
			{ terms: ["acme", "globex"] },
		);
		expect(out.comparisons).toHaveLength(1);
		expect(out.comparisons[0].verdict).toMatch(/candidate ahead by 0\.80/);
	});

	it("disambiguated collision labels never collide with a singleton label and are order-independent", () => {
		const terms = ["acme", "globex"];
		const acmeHash8 = createHmac("sha256", "acme\nglobex")
			.update("acme-login")
			.digest("hex")
			.slice(0, 8);
		const globexHash8 = createHmac("sha256", "acme\nglobex")
			.update("globex-login")
			.digest("hex")
			.slice(0, 8);
		const singletonId = `<private>-login#${acmeHash8}`;
		const rows = [
			result({ case_id: "acme-login", grade: { checks: {}, score: 0.1 } }),
			result({ case_id: "globex-login", grade: { checks: {}, score: 0.5 } }),
			result({ case_id: singletonId, grade: { checks: {}, score: 0.9 } }),
		];
		const forward = card(rows, { terms });
		const reversed = card([...rows].reverse(), { terms });
		expect(forward.status).toBe("ok");
		expect(reversed.status).toBe("ok");
		expect(forward.arms.base.cases).toBe(3);
		expect(Object.keys(forward.arms.base.per_case)).toHaveLength(3);
		expect(forward.arms.base.per_case[singletonId]?.mean).toBe(0.9);
		expect(
			forward.arms.base.per_case[`<private>-login#${globexHash8}`]?.mean,
		).toBe(0.5);
		const acmeEntry = Object.entries(forward.arms.base.per_case).find(
			([, stats]) => stats.mean === 0.1,
		);
		expect(acmeEntry?.[0]).toMatch(/^<private>-login#[0-9a-f]{9,}$/);
		expect(acmeEntry?.[0]).not.toBe(singletonId);
		expect(reversed.arms.base.per_case).toEqual(forward.arms.base.per_case);
		expect(JSON.stringify(forward)).not.toMatch(/acme|globex/i);
		expect(JSON.stringify(reversed)).not.toMatch(/acme|globex/i);
	});

	it("scrubs the file and case_id named in a broken reason", () => {
		const out = buildScorecard(
			[
				{ file: "runs/acmecorp/x.json", data: acme() },
				{ file: "runs/acmecorp/y.json", data: acme() },
			],
			{ terms: ["AcmeCorp"] },
		);
		expect(out.status).toBe("broken");
		expect(out.broken).not.toMatch(/acmecorp/i);
		expect(renderScorecard(out)).not.toMatch(/acmecorp/i);
	});
});

describe("every printed error is scrubbed", () => {
	const termsFile = join(tmp, "sweep-terms.txt");
	writeFileSync(termsFile, "AcmeCorp\n");
	const cli = (...args) =>
		spawnSync(process.execPath, [SCRIPT, ...args], {
			encoding: "utf-8",
			env: { ...process.env, ODIN_PRIVATE_TERMS: termsFile },
		});
	const leaks = (res) => `${res.stdout}\n${res.stderr}`.match(/acmecorp/i);

	/** A folder `<name>/AcmeCorp/` holding `files` ({ name: text }). */
	const privateDir = (name, files) => {
		const dir = join(tmp, name, "AcmeCorp");
		mkdirSync(dir, { recursive: true });
		for (const [file, text] of Object.entries(files))
			writeFileSync(join(dir, file), text);
		return dir;
	};

	it.each([[[]], [["--json"]]])(
		"names no term when a result file is unreadable (flags %j)",
		(flags) => {
			const dir = privateDir(`bad-json-${flags.length}`, { "bad.json": "{" });
			const res = cli(...flags, dir);
			expect(res.status).toBe(1);
			expect(res.stdout).toMatch(/broken/);
			expect(res.stdout).not.toMatch(/acmecorp/i);
		},
	);

	it("names the terms file, never the error, when the terms file is unreadable", () => {
		const dir = privateDir("terms-gone", { "bad.json": "{" });
		const res = spawnSync(process.execPath, [SCRIPT, "--json", dir], {
			encoding: "utf-8",
			env: { ...process.env, ODIN_PRIVATE_TERMS: join(tmp, "no-terms.txt") },
		});
		expect(res.status).toBe(1);
		const out = JSON.parse(res.stdout);
		expect(out.broken).toMatch(/^cannot read ODIN_PRIVATE_TERMS file /);
		expect(out.broken).not.toMatch(/acmecorp/i);
	});

	it("says broken: cannot read the terms file in the Markdown card, never broken runner", () => {
		const dir = privateDir("terms-gone-md", { "bad.json": "{" });
		const res = spawnSync(process.execPath, [SCRIPT, dir], {
			encoding: "utf-8",
			env: { ...process.env, ODIN_PRIVATE_TERMS: join(tmp, "no-terms-md.txt") },
		});
		expect(res.status).toBe(1);
		expect(res.stdout).toMatch(
			/^status: broken: cannot read ODIN_PRIVATE_TERMS file /m,
		);
		expect(res.stdout).not.toMatch(/broken runner/);
	});

	const acmeRun = (over = {}) =>
		JSON.stringify(
			result({
				case_id: "acmecorp-1",
				odin_bugs: [{ kind: "bad-citation", detail: "AcmeCorp line" }],
				...over,
			}),
		);

	it.each([
		[
			"card JSON",
			() => cli("--json", privateDir("sw-json", { "r.json": acmeRun() })),
		],
		["card Markdown", () => cli(privateDir("sw-md", { "r.json": acmeRun() }))],
		[
			"a broken card",
			() =>
				cli(
					privateDir("sw-broken", {
						"r.json": acmeRun(),
						"z.json": "{ AcmeCorp",
					}),
				),
		],
		[
			"--should-stop alone",
			() => {
				const dir = privateDir("sw-stop", {
					"r.json": acmeRun({
						odin_bugs: [{ kind: "crash", detail: "AcmeCorp crash" }],
					}),
				});
				return cli("--should-stop", join(dir, "r.json"));
			},
		],
		[
			"--should-stop with --batch",
			() => {
				const dir = privateDir("sw-batch", {
					"r.json": acmeRun(),
					"t0.json": "{ AcmeCorp",
				});
				return cli("--should-stop", join(dir, "r.json"), "--batch", dir);
			},
		],
		[
			"--should-stop on an unreadable result",
			() => cli("--should-stop", join(privateDir("sw-gone", {}), "x.json")),
		],
	])("prints no private term in %s", (_, run) => {
		const res = run();
		expect(res.stdout.length).toBeGreaterThan(0);
		expect(leaks(res)).toBeNull();
	});
});

describe("aborted runs", () => {
	it("lists an aborted run apart and never scores it", () => {
		const out = card([
			...trials("base", [0.4, 0.4, 0.4]),
			result({ trial: 4, status: "aborted", grade: { score: 0 } }),
		]);
		expect(out.status).toBe("ok");
		expect(out.aborted).toEqual([
			{ case_id: "C1", arm: "base", trial: 4, file: "r3.json" },
		]);
		expect(out.arms.base.per_case.C1).toMatchObject({ n: 3, mean: 0.4 });
		expect(renderScorecard(out)).toMatch(/## Aborted[\s\S]*C1 .*base.*4/);
	});
});

describe("## Odin bugs spotted", () => {
	it("groups every bug by kind with its case, arm and trial, scrubbed", () => {
		const out = card(
			[
				result({
					odin_bugs: [
						{ kind: "hook-error", detail: "hook failed in AcmeCorp repo" },
						{ kind: "bad-citation", detail: "cites missing line" },
					],
				}),
				result({
					arm: "candidate",
					plugin_name: "plugin-b",
					plugin_sha: "bbb2222",
					trial: 2,
					odin_bugs: [{ kind: "hook-error", detail: "second" }],
				}),
			],
			{ terms: ["acmecorp"] },
		);
		expect(Object.keys(out.bugs).sort()).toEqual([
			"bad-citation",
			"hook-error",
		]);
		expect(out.bugs["hook-error"]).toEqual([
			{
				case_id: "C1",
				arm: "base",
				trial: 1,
				detail: "hook failed in <private> repo",
			},
			{ case_id: "C1", arm: "candidate", trial: 2, detail: "second" },
		]);
		const md = renderScorecard(out);
		expect(md).toMatch(/## Odin bugs spotted\s*$/m);
		expect(md.indexOf("## Odin bugs spotted")).toBeGreaterThan(
			md.indexOf("## Per arm"),
		);
		expect(md).not.toMatch(/acmecorp/i);
	});

	it("scrubs with the ODIN_PRIVATE_TERMS file on the command line", () => {
		const dir = join(tmp, "cli-bugs");
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, "r1.json"),
			JSON.stringify(
				result({
					odin_bugs: [{ kind: "crash", detail: "crashed on AcmeCorp data" }],
				}),
			),
		);
		const terms = join(tmp, "terms.txt");
		writeFileSync(terms, "# private\nAcmeCorp\n");
		const res = spawnSync(process.execPath, [SCRIPT, dir], {
			encoding: "utf-8",
			env: { ...process.env, ODIN_PRIVATE_TERMS: terms },
		});
		expect(res.status).toBe(0);
		expect(res.stdout).toContain("crashed on <private> data");
		expect(res.stdout).not.toMatch(/acmecorp/i);
	});

	it("is broken when the ODIN_PRIVATE_TERMS file cannot be read", () => {
		const dir = join(tmp, "cli-terms-missing");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "r1.json"), JSON.stringify(result()));
		const res = spawnSync(process.execPath, [SCRIPT, "--json", dir], {
			encoding: "utf-8",
			env: { ...process.env, ODIN_PRIVATE_TERMS: join(tmp, "no-such.txt") },
		});
		expect(res.status).toBe(1);
		expect(JSON.parse(res.stdout)).toMatchObject({ status: "broken" });
	});
});

describe("the stop rule", () => {
	it.each([
		["hook-error", /hook/],
		["cli-error", /CLI/],
		["crash", /crash/],
	])("stops on a %s", (kind, why) => {
		const verdict = shouldStop(
			result({ odin_bugs: [{ kind, detail: "x" }] }),
			[],
		);
		expect(verdict.stop).toBe(true);
		expect(verdict.reason).toMatch(why);
	});

	it("stops when two trials of the batch so far are broken", () => {
		const broken = (trial) =>
			result({ trial, odin_bugs: [{ kind: "broken", detail: "x" }] });
		expect(shouldStop(broken(1), []).stop).toBe(false);
		const verdict = shouldStop(broken(2), [broken(1), result({ trial: 3 })]);
		expect(verdict).toMatchObject({ stop: true });
		expect(verdict.reason).toMatch(/broken.*2 trials/);
	});

	it("stops when Gate 2 calibration is below 90%", () => {
		const verdict = shouldStop(
			result({ grade: { score: 0.5, calibration: { agreement: 0.8 } } }),
			[],
		);
		expect(verdict.stop).toBe(true);
		expect(verdict.reason).toMatch(/calibration/);
	});

	it.each(["runner", "worktree"])("stops on a broken %s", (kind) => {
		const verdict = shouldStop(
			result({ harness_errors: [{ kind, detail: "x" }] }),
			[],
		);
		expect(verdict).toEqual({ stop: true, reason: `broken ${kind}: x` });
	});

	it("keeps an aborted result with valid harness_errors in an ok scorecard", () => {
		const out = card([
			...trials("base", [0.4, 0.4, 0.4]),
			result({
				trial: 4,
				status: "aborted",
				harness_errors: [{ kind: "worktree", detail: "x" }],
			}),
		]);
		expect(out.status).toBe("ok");
		expect(out.aborted).toHaveLength(1);
	});

	it("continues when the only broken trial is the result itself, named inside --batch", () => {
		const batch = join(tmp, "batch-self");
		mkdirSync(batch, { recursive: true });
		const t1 = join(batch, "t1.json");
		writeFileSync(
			t1,
			JSON.stringify(result({ odin_bugs: [{ kind: "broken", detail: "x" }] })),
		);
		writeFileSync(join(batch, "t2.json"), JSON.stringify(result({ trial: 2 })));
		const res = spawnSync(
			process.execPath,
			[SCRIPT, "--should-stop", t1, "--batch", batch],
			{ encoding: "utf-8", env: { ...process.env, ODIN_PRIVATE_TERMS: "" } },
		);
		expect(res.status, res.stdout).toBe(0);
		expect(res.stdout.trim()).toBe("continue");
	});

	it("continues when --batch names the result's folder through a junction (K12)", () => {
		const batch = join(tmp, "batch-self-junction");
		mkdirSync(batch, { recursive: true });
		const t1 = join(batch, "t1.json");
		writeFileSync(
			t1,
			JSON.stringify(result({ odin_bugs: [{ kind: "broken", detail: "x" }] })),
		);
		writeFileSync(join(batch, "t2.json"), JSON.stringify(result({ trial: 2 })));
		const alias = join(tmp, "batch-self-junction-alias");
		symlinkSync(batch, alias, "junction");
		const res = spawnSync(
			process.execPath,
			[SCRIPT, "--should-stop", t1, "--batch", alias],
			{ encoding: "utf-8", env: { ...process.env, ODIN_PRIVATE_TERMS: "" } },
		);
		expect(res.status, res.stdout).toBe(0);
		expect(res.stdout.trim()).toBe("continue");
	});

	it("never stops on an ordinary miss", () => {
		const miss = result({
			grade: {
				checks: { recall: "fail" },
				score: 0,
				calibration: { agreement: 1 },
			},
			odin_bugs: [{ kind: "bad-citation", detail: "x" }],
		});
		expect(shouldStop(miss, [{ ...miss, trial: 2 }])).toEqual({
			stop: false,
			reason: null,
		});
	});

	it("exits 1 with the reason on the command line, 0 otherwise", () => {
		const batch = join(tmp, "batch");
		mkdirSync(batch, { recursive: true });
		const bad = join(batch, "t2.json");
		writeFileSync(
			join(batch, "t1.json"),
			JSON.stringify(result({ odin_bugs: [{ kind: "broken", detail: "x" }] })),
		);
		writeFileSync(
			bad,
			JSON.stringify(
				result({ trial: 2, odin_bugs: [{ kind: "broken", detail: "y" }] }),
			),
		);
		const run = (...args) =>
			spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf-8" });
		const stopped = run("--should-stop", bad, "--batch", batch);
		expect(stopped.status).toBe(1);
		expect(stopped.stdout).toMatch(/stop: .*broken/);
		const fine = join(tmp, "fine.json");
		writeFileSync(fine, JSON.stringify(result()));
		const going = run("--should-stop", fine);
		expect(going.status).toBe(0);
		expect(going.stdout).toMatch(/continue/);
	});

	it.each([
		["an empty object", {}, /no plugin_name/],
		["a missing trial", result({ trial: undefined }), /no trial number/],
		[
			"a harness error of an unknown kind",
			result({ harness_errors: [{ kind: "network", detail: "x" }] }),
			/harness_errors/,
		],
		[
			"harness errors that are not a list",
			result({ harness_errors: "runner died" }),
			/harness_errors/,
		],
	])("stops on %s, with the scorecard's reason", (_, bad, why) => {
		const verdict = shouldStop(bad, []);
		expect(verdict.stop).toBe(true);
		expect(verdict.reason).toMatch(/broken result/);
		expect(verdict.reason).toMatch(why);
	});

	it("stops on a broken batch entry, naming it", () => {
		const verdict = shouldStop(result(), [result({ trial: 2 }), { arm: "x" }]);
		expect(verdict.stop).toBe(true);
		expect(verdict.reason).toMatch(/batch result 2: no plugin_name/);
	});

	it.each(["constructor", "toString", "__proto__", "crsh"])(
		"stops on bug kind %s as an unknown kind, with a clear reason",
		(kind) => {
			const verdict = shouldStop(
				result({ odin_bugs: [{ kind, detail: "x" }] }),
				[],
			);
			expect(verdict.stop).toBe(true);
			expect(verdict.reason).toContain(`unknown bug kind ${kind}`);
			expect(verdict.reason).not.toMatch(/native code|function/);
		},
	);

	it("scrubs the printed stop reason with the ODIN_PRIVATE_TERMS file", () => {
		const file = join(tmp, "acme-crash.json");
		writeFileSync(
			file,
			JSON.stringify(
				result({ odin_bugs: [{ kind: "crash", detail: "AcmeCorp data" }] }),
			),
		);
		const terms = join(tmp, "stop-terms.txt");
		writeFileSync(terms, "AcmeCorp\n");
		const res = spawnSync(process.execPath, [SCRIPT, "--should-stop", file], {
			encoding: "utf-8",
			env: { ...process.env, ODIN_PRIVATE_TERMS: terms },
		});
		expect(res.status).toBe(1);
		expect(res.stdout).toMatch(/stop: a crash: <private> data/);
	});

	it("prints `stop:` for an empty result on the command line", () => {
		const empty = join(tmp, "empty.json");
		writeFileSync(empty, "{}");
		const res = spawnSync(process.execPath, [SCRIPT, "--should-stop", empty], {
			encoding: "utf-8",
		});
		expect(res.status).toBe(1);
		expect(res.stdout).toMatch(/stop: broken result: no plugin_name/);
	});

	it("stops on a result it cannot read", () => {
		const res = spawnSync(
			process.execPath,
			[SCRIPT, "--should-stop", join(tmp, "missing.json")],
			{ encoding: "utf-8" },
		);
		expect(res.status).toBe(1);
		expect(res.stdout).toMatch(/stop: .*unreadable/);
	});

	it("stops when result and batch mix plugin_sha within one arm", () => {
		const verdict = shouldStop(result({ trial: 2, plugin_sha: "ccc3333" }), [
			result({ trial: 1, plugin_sha: "aaa1111" }),
		]);
		expect(verdict.stop).toBe(true);
		expect(verdict.reason).toMatch(/^broken result: mixed plugin_sha/);
		expect(verdict.reason).toContain("aaa1111");
		expect(verdict.reason).toContain("ccc3333");
	});

	it("stops on the command line when --should-stop and --batch mix plugin_sha", () => {
		const batch = join(tmp, "stop-mixed-sha");
		mkdirSync(batch, { recursive: true });
		const t1 = join(batch, "t1.json");
		const t2 = join(batch, "t2.json");
		writeFileSync(
			t1,
			JSON.stringify(result({ trial: 1, plugin_sha: "aaa1111" })),
		);
		writeFileSync(
			t2,
			JSON.stringify(result({ trial: 2, plugin_sha: "ccc3333" })),
		);
		const res = spawnSync(
			process.execPath,
			[SCRIPT, "--should-stop", t2, "--batch", batch],
			{ encoding: "utf-8", env: { ...process.env, ODIN_PRIVATE_TERMS: "" } },
		);
		expect(res.status).toBe(1);
		expect(res.stdout).toMatch(/^stop: broken result: mixed plugin_sha/);
		expect(res.stdout).toContain("aaa1111");
		expect(res.stdout).toContain("ccc3333");
	});

	it("stops on a duplicate (arm, case_id, trial) across result and batch", () => {
		const verdict = shouldStop(result({ trial: 1 }), [result({ trial: 1 })]);
		expect(verdict.stop).toBe(true);
		expect(verdict.reason).toMatch(
			/^broken result: duplicate trial base \/ C1 \/ 1/,
		);
	});

	it("stops on a duplicate trial in two distinct files on the command line and scrubs private terms", () => {
		const batch = join(tmp, "stop-dup-trial", "AcmeCorp");
		mkdirSync(batch, { recursive: true });
		const t1 = join(batch, "acmecorp-a.json");
		const t2 = join(batch, "acmecorp-b.json");
		const dup = result({ case_id: "acmecorp-7", trial: 1 });
		writeFileSync(t1, JSON.stringify(dup));
		writeFileSync(t2, JSON.stringify(dup));
		const terms = join(tmp, "stop-dup-terms.txt");
		writeFileSync(terms, "AcmeCorp\n");
		const res = spawnSync(
			process.execPath,
			[SCRIPT, "--should-stop", t1, "--batch", batch],
			{ encoding: "utf-8", env: { ...process.env, ODIN_PRIVATE_TERMS: terms } },
		);
		expect(res.status).toBe(1);
		expect(res.stdout).toMatch(
			/^stop: broken result: duplicate trial base \/ <private>-7 \/ 1/,
		);
		expect(res.stdout).toContain("<private>-a.json");
		expect(res.stdout).toContain("<private>-b.json");
		expect(res.stdout).not.toMatch(/acmecorp/i);
	});

	it("continues on the command line when --batch contains the same result file and another distinct trial", () => {
		const batch = join(tmp, "stop-self-distinct");
		mkdirSync(batch, { recursive: true });
		const t1 = join(batch, "t1.json");
		writeFileSync(t1, JSON.stringify(result({ trial: 1 })));
		writeFileSync(join(batch, "t2.json"), JSON.stringify(result({ trial: 2 })));
		const res = spawnSync(
			process.execPath,
			[SCRIPT, "--should-stop", t1, "--batch", batch],
			{ encoding: "utf-8", env: { ...process.env, ODIN_PRIVATE_TERMS: "" } },
		);
		expect(res.status, res.stdout).toBe(0);
		expect(res.stdout.trim()).toBe("continue");
	});

	it("continues on the command line when --batch holds a file symlink alias to another trial", (ctx) => {
		const batch = join(tmp, "stop-batch-symlink");
		mkdirSync(batch, { recursive: true });
		const t1 = join(batch, "t1.json");
		const t2 = join(batch, "t2.json");
		const alias = join(batch, "t1-alias.json");
		writeFileSync(t1, JSON.stringify(result({ trial: 1 })));
		writeFileSync(t2, JSON.stringify(result({ trial: 2 })));
		try {
			symlinkSync(t1, alias, "file");
		} catch (error) {
			if (
				process.platform === "win32" &&
				(error?.code === "EPERM" || error?.code === "EACCES")
			)
				return ctx.skip();
			throw error;
		}
		const res = spawnSync(
			process.execPath,
			[SCRIPT, "--should-stop", t2, "--batch", batch],
			{ encoding: "utf-8", env: { ...process.env, ODIN_PRIVATE_TERMS: "" } },
		);
		expect(res.status, res.stdout).toBe(0);
		expect(res.stdout.trim()).toBe("continue");
	});
});
