// evidence-rule-ratchets.test.ts: the Evidence Card with rule ratchets (Graduate-to-Rule
// S1, R1). A merge-base ratchet's rule file is read at the merge-base, so a range that
// weakens it is still counted by the merge-base rule; a rule ratchet the range adds is
// read at the head. The policy gate names a rule file the range changed, by its committed
// blob, as `ratchet rule changed in this range: <id>`, uncertain. Seams: the gates called
// in-process on fixture repositories, with a fake ast-grep on a test PATH.

import { afterEach, describe, expect, it, vi } from "vitest";
import { policyGate, ratchetGate } from "../src/evidence-gates.ts";
import { resolveRange } from "../src/evidence-range.ts";
import { rangeRatchets } from "../src/evidence-ratchets.ts";
import { cleanupEvidenceFixtures, evidenceRepo } from "./helpers/evidence.ts";
import { useFakeAstGrep, useNoAstGrep } from "./helpers/fake-ast-grep.ts";
import { SLOW_NOTE, slowClock } from "./helpers/rule-ratchet.ts";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);

afterEach(() => {
	vi.unstubAllEnvs();
	cleanupEvidenceFixtures();
});

type Repo = ReturnType<typeof evidenceRepo>;

const RULE = { id: "no-evil", rule: ".odin/rules/no-evil.yml" };
const ruleText = (pattern: string) =>
	`${JSON.stringify({
		id: "no-evil",
		language: "TypeScript",
		rule: { pattern },
		metadata: {
			odin: { why: "evil runs text", source: "4f2a9c1", created: "2026-12-06" },
		},
	})}\n`;
const config = (ratchets: readonly object[]) =>
	JSON.stringify({ version: 1, ratchets });

/** Commits `files` on main and brings feat/x up to it: the merge-base's policy. */
const atBase = (r: Repo, files: Record<string, string>) => {
	r.git("switch", "-q", "main");
	r.commit("chore: policy\n", files);
	r.git("switch", "-q", "feat/x");
	r.git("merge", "-q", "--ff-only", "main");
};

const rangeOf = (r: Repo) =>
	resolveRange(r.dir, { base: "main", head: "HEAD" });

/** A repository whose merge-base holds the rule ratchet, baseline 1, one hit. */
const ruleRepo = () => {
	const r = evidenceRepo();
	atBase(r, {
		".odin/config.json": config([RULE]),
		".odin/rules/no-evil.yml": ruleText("evil($A)"),
		".odin/ratchets.json": `${JSON.stringify({ "no-evil": 1 })}\n`,
		"src/a.ts": "evil(1)\n",
	});
	return r;
};

describe("Evidence Card rule ratchets: R1, the rule read at its policy revision", () => {
	it(
		"a range that weakens a merge-base rule is still counted by the merge-base rule, and the policy gate names the change",
		() => {
			useFakeAstGrep();
			const r = ruleRepo();
			r.commit("feat: more\n", {
				"src/b.ts": "evil(2)\n",
				".odin/rules/no-evil.yml": ruleText("nothing($A)"),
			});
			expect(ratchetGate(rangeOf(r))).toMatchObject({
				state: "failed",
				why: "no-evil 1 -> 2",
			});
			expect(policyGate(rangeOf(r))).toMatchObject({
				state: "uncertain",
				why: "ratchet rule changed in this range: no-evil",
			});
		},
		TIMEOUT,
	);

	it(
		"F11: a range that only adds an allow to a merge-base rule still fails, counted by the merge-base rule, and the policy gate names the change",
		() => {
			useFakeAstGrep();
			const r = ruleRepo();
			const allowed = JSON.parse(ruleText("evil($A)"));
			allowed.metadata.odin.allow = [{ path: "src/**", reason: "later" }];
			r.commit("feat: more\n", {
				"src/b.ts": "evil(2)\n",
				".odin/rules/no-evil.yml": `${JSON.stringify(allowed)}\n`,
			});
			expect(ratchetGate(rangeOf(r))).toMatchObject({
				state: "failed",
				why: "no-evil 1 -> 2",
			});
			expect(policyGate(rangeOf(r))).toMatchObject({
				state: "uncertain",
				why: "ratchet rule changed in this range: no-evil",
			});
		},
		TIMEOUT,
	);

	it(
		"a rule ratchet the range adds is read at the head",
		() => {
			useFakeAstGrep();
			const r = evidenceRepo();
			atBase(r, { "src/a.ts": "evil(1)\n" });
			r.commit("feat: rule\n", {
				".odin/config.json": config([RULE]),
				".odin/rules/no-evil.yml": ruleText("evil($A)"),
				".odin/ratchets.json": `${JSON.stringify({ "no-evil": 1 })}\n`,
			});
			expect(ratchetGate(rangeOf(r))).toMatchObject({ state: "passed" });
		},
		TIMEOUT,
	);

	it(
		"an unchanged rule file is no policy change",
		() => {
			useFakeAstGrep();
			const r = ruleRepo();
			r.commit("feat: code\n", { "src/c.ts": "ok()\n" });
			expect(policyGate(rangeOf(r))).toBeNull();
			expect(ratchetGate(rangeOf(r))?.state).toBe("passed");
		},
		TIMEOUT,
	);

	it(
		"a rule ratchet pointed at another file is a config change",
		() => {
			useFakeAstGrep();
			const r = ruleRepo();
			r.commit("feat: move\n", {
				".odin/config.json": config([
					{ ...RULE, rule: ".odin/rules/other.yml" },
				]),
				".odin/rules/other.yml": ruleText("evil($A)"),
			});
			expect(policyGate(rangeOf(r))).toMatchObject({
				state: "uncertain",
				why: "ratchet config changed in this range: no-evil",
			});
		},
		TIMEOUT,
	);

	it(
		"a pattern ratchet turned into a rule ratchet is a config change",
		() => {
			useFakeAstGrep();
			const r = evidenceRepo();
			atBase(r, {
				".odin/config.json": config([
					{ id: "no-evil", pattern: "evil(", paths: ["src/**"] },
				]),
				".odin/ratchets.json": `${JSON.stringify({ "no-evil": 1 })}\n`,
				"src/a.ts": "evil(1)\n",
			});
			r.commit("feat: graduate\n", {
				".odin/config.json": config([RULE]),
				".odin/rules/no-evil.yml": ruleText("evil($A)"),
			});
			expect(policyGate(rangeOf(r))).toMatchObject({
				state: "uncertain",
				why: "ratchet config changed in this range: no-evil",
			});
		},
		TIMEOUT,
	);

	it(
		"F12: a slow ast-grep run is named in the ratchets gate's detail on the card",
		() => {
			useFakeAstGrep();
			const r = ruleRepo();
			r.commit("feat: code\n", { "src/c.ts": "ok()\n" });
			expect(ratchetGate(rangeOf(r), slowClock())).toMatchObject({
				state: "passed",
				detail: `1 ratchet(s); ${SLOW_NOTE}`,
			});
		},
		TIMEOUT,
	);

	it(
		"with ast-grep missing a rule ratchet is uncertain on the card, naming why",
		() => {
			const r = ruleRepo();
			r.commit("feat: code\n", { "src/c.ts": "ok()\n" });
			useNoAstGrep();
			expect(ratchetGate(rangeOf(r))).toMatchObject({
				state: "uncertain",
				why: "not counted: no-evil: unavailable: ast-grep",
			});
			expect(rangeRatchets(rangeOf(r))?.rows).toEqual([
				expect.objectContaining({
					id: "no-evil",
					count: null,
					uncounted: "unavailable: ast-grep",
				}),
			]);
		},
		TIMEOUT,
	);
});
