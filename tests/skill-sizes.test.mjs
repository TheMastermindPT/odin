// tests/skill-sizes.test.mjs: the skill-size baselines (W4e B). Each skill's SKILL.md may
// grow at most 5% over its committed baseline (docs/baselines/skill-sizes.json), so growth
// is deliberate and re-baselined on purpose. The 24 KB SKILL.md limit is reported, and
// only a skill not on the known over-limit list fails it.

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
import {
	compareSizes,
	KNOWN_OVER_LIMIT,
	REBASELINE,
	SKILL_MD_LIMIT,
	skillSizes,
} from "../scripts/dev/skill-sizes.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts", "dev", "skill-sizes.mjs");
const BASELINE = join(ROOT, "docs", "baselines", "skill-sizes.json");

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const tempDir = () => {
	const dir = mkdtempSync(join(tmpdir(), "odin-skill-sizes-"));
	dirs.push(dir);
	return dir;
};

const put = (root, rel, bytes) => {
	const file = join(root, ...rel.split("/"));
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, "x".repeat(bytes));
	return file;
};

const row = (skill, skillMd, references = 0) => ({
	skill,
	skill_md_bytes: skillMd,
	references_bytes: references,
	total_bytes: skillMd + references,
	est_tokens: Math.ceil((skillMd + references) / 4),
});

describe("the committed baseline", () => {
	const current = skillSizes(ROOT);
	const baseline = () => JSON.parse(readFileSync(BASELINE, "utf-8"));

	it("exists and has a row for every current skill", () => {
		expect(existsSync(BASELINE)).toBe(true);
		expect(current.length).toBeGreaterThanOrEqual(15);
		const named = new Set(baseline().map((r) => r.skill));
		expect(current.map((r) => r.skill).filter((s) => !named.has(s))).toEqual(
			[],
		);
	});

	it("holds every SKILL.md within 5% of its baseline, and no new skill over 24 KB", () => {
		const { failures, over_limit } = compareSizes(current, baseline());
		expect(failures).toEqual([]);
		// Reported, never failed: the known list today.
		expect(over_limit.every((s) => KNOWN_OVER_LIMIT.includes(s))).toBe(true);
	});
});

// W4-T2 C4: research and discover are held to the 24 KB limit itself, and
// architectural-review to its ratcheted baseline.
describe("the W4-T2 limits", () => {
	const current = skillSizes(ROOT);
	const baseline = () => JSON.parse(readFileSync(BASELINE, "utf-8"));
	const sizeOf = (rows, skill) =>
		rows.find((r) => r.skill === skill).skill_md_bytes;

	it.each(["research", "discover"])(
		"enforces %s at or under 24,576 B",
		(skill) => {
			expect(SKILL_MD_LIMIT).toBe(24576);
			expect(sizeOf(current, skill)).toBeLessThanOrEqual(SKILL_MD_LIMIT);
			expect(KNOWN_OVER_LIMIT).not.toContain(skill);
			// One byte over the limit fails, even with a baseline that allows it.
			const over = row(skill, SKILL_MD_LIMIT + 1);
			const { failures } = compareSizes([over], [over]);
			expect(failures).toHaveLength(1);
			expect(failures[0]).toContain(`${skill}:`);
		},
	);

	it("holds architectural-review to its ratcheted baseline", () => {
		const base = sizeOf(baseline(), "architectural-review");
		// Ratcheted to the size W4-T2 C3 landed, far below the 86,118 B it started at.
		// A later trim may land under it before the next re-baseline.
		expect(sizeOf(current, "architectural-review")).toBeLessThanOrEqual(base);
		expect(base).toBeLessThan(34 * 1024);
		const grown = current.map((r) =>
			r.skill === "architectural-review"
				? row(r.skill, Math.floor(base * 1.05) + 1, r.references_bytes)
				: r,
		);
		const { failures, over_limit } = compareSizes(grown, baseline());
		expect(failures).toHaveLength(1);
		expect(failures[0]).toContain("architectural-review:");
		expect(failures[0]).toContain(REBASELINE);
		expect(over_limit).toEqual(["architectural-review"]);
	});
});

describe("skillSizes", () => {
	it("counts SKILL.md, references/ and templates/ but never _helpers/ code", () => {
		const root = tempDir();
		put(root, "skills/alpha/SKILL.md", 100);
		put(root, "skills/alpha/references/a.md", 30);
		put(root, "skills/alpha/templates/deep/b.md", 7);
		put(root, "skills/alpha/_helpers/c.mjs", 5000);
		put(root, "skills/beta/SKILL.md", 9);
		put(root, "skills/_shared/d.mjs", 5000);
		expect(skillSizes(root)).toEqual([row("alpha", 100, 37), row("beta", 9)]);
	});
});

describe("compareSizes", () => {
	const limit = SKILL_MD_LIMIT;

	it("lets a SKILL.md grow up to 5% and fails it beyond, naming the re-baseline command", () => {
		expect(compareSizes([row("a", 1050)], [row("a", 1000)]).failures).toEqual(
			[],
		);
		const { failures } = compareSizes([row("a", 1051)], [row("a", 1000)]);
		expect(failures).toHaveLength(1);
		expect(failures[0]).toContain("a:");
		expect(failures[0]).toContain(REBASELINE);
	});

	it("fails a skill with no baseline row", () => {
		const { failures } = compareSizes([row("new", 10)], []);
		expect(failures).toHaveLength(1);
		expect(failures[0]).toContain("new:");
		expect(failures[0]).toContain(REBASELINE);
	});

	it("reports a known skill over 24 KB, and fails a new one", () => {
		const known = KNOWN_OVER_LIMIT[0];
		const big = limit + 1;
		const report = compareSizes(
			[row(known, big), row("fresh", big)],
			[row(known, big), row("fresh", big)],
		);
		expect(report.over_limit).toEqual([known, "fresh"]);
		expect(report.failures).toHaveLength(1);
		expect(report.failures[0]).toContain("fresh:");
		expect(compareSizes([row("fresh", limit)], [row("fresh", limit)])).toEqual({
			failures: [],
			over_limit: [],
		});
	});

	it("knows the one over-limit skill of today", () => {
		expect(SKILL_MD_LIMIT).toBe(24 * 1024);
		// W4-T1 A: deep-review was split under the limit and left the list.
		// W4-T2: research and discover left the list too. architectural-review's
		// final cut below 24 KB follows data-driven lens pruning informed by the
		// AR-1 yield data.
		expect([...KNOWN_OVER_LIMIT]).toEqual(["architectural-review"]);
	});
});

describe("the command line", () => {
	const run = (...args) =>
		spawnSync(process.execPath, [SCRIPT, ...args], {
			cwd: ROOT,
			encoding: "utf-8",
		});

	it("prints one JSON row per skill", () => {
		const res = run();
		expect(res.status).toBe(0);
		expect(JSON.parse(res.stdout)).toEqual(skillSizes(ROOT));
	});

	it("--check passes on the baseline and fails on a shrunk one with the command", () => {
		const ok = run("--check", BASELINE);
		expect(ok.stderr).toBe("");
		expect(ok.status).toBe(0);
		expect(JSON.parse(ok.stdout)).toMatchObject({ status: "ok", failures: [] });

		const shrunk = JSON.parse(readFileSync(BASELINE, "utf-8")).map((r) => ({
			...r,
			skill_md_bytes: Math.floor(r.skill_md_bytes / 2),
		}));
		const file = join(tempDir(), "baseline.json");
		writeFileSync(file, JSON.stringify(shrunk));
		const bad = run("--check", file);
		expect(bad.status).toBe(1);
		const out = JSON.parse(bad.stdout);
		expect(out.status).toBe("fail");
		expect(out.failures.join("\n")).toContain(REBASELINE);
	});

	it("--check on an unreadable baseline is a broken call, never a pass", () => {
		const res = run("--check", join(tempDir(), "missing.json"));
		expect(res.status).toBe(2);
		expect(res.stderr).toMatch(/skill-sizes: broken: /);
	});
});
