// evidence-policy.test.ts: the Evidence Card's ratchets and migrations gates judge by the
// policy at the range's merge-base (W4 fix 2 A), never the working tree's:
// `.odin/config.json` `ratchets`, `.odin/ratchets.json`, and `maturity` (the stricter of
// the merge-base's and the head's). Every policy change the range makes is listed by a
// gate of its own, `policy`: a baseline raised without a reason or a baseline entry
// removed fails; a reasoned raise, a ratchet removed or redefined, and a lowered maturity
// are uncertain; a raised maturity alone passes. A config or baseline that cannot be
// read at either end is broken, never the defaults. Seams: the gates called in-process
// on fixture repositories.

import { chmodSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.ts";
import {
	migrationsGate,
	policyGate,
	ratchetGate,
} from "../src/evidence-gates.ts";
import { type Range, resolveRange } from "../src/evidence-range.ts";
import { cleanupEvidenceFixtures, evidenceRepo } from "./helpers/evidence.ts";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);

afterEach(cleanupEvidenceFixtures);

type Repo = ReturnType<typeof evidenceRepo>;

/** Commits `files` on main and brings feat/x up to it: the merge-base's policy. */
const atBase = (r: Repo, files: Record<string, string>) => {
	r.git("switch", "-q", "main");
	r.commit("chore: policy\n", files);
	r.git("switch", "-q", "feat/x");
	r.git("merge", "-q", "--ff-only", "main");
};

const rangeOf = (r: Repo) =>
	resolveRange(r.dir, { base: "main", head: "HEAD" });

const TODO = { id: "todo", pattern: "TODO", paths: ["src/**"] };
const ANY = { id: "any-count", pattern: "any", paths: ["src/**"] };

const config = (extra: object) => JSON.stringify({ version: 1, ...extra });
const baseline = (value: object) => `${JSON.stringify(value)}\n`;

/** A repository whose merge-base configures `todo` with baseline 1 and one TODO. */
const ratchetRepo = () => {
	const r = evidenceRepo();
	atBase(r, {
		".odin/config.json": config({ ratchets: [TODO] }),
		".odin/ratchets.json": baseline({ todo: 1 }),
		"src/a.ts": "// TODO\n",
	});
	return r;
};

describe("ratchets gate: policy at the merge-base", () => {
	it(
		"a range that hand-raises the baseline with no reason fails both gates",
		() => {
			const r = ratchetRepo();
			r.commit("feat: more\n", {
				"src/b.ts": "// TODO\n",
				".odin/ratchets.json": baseline({ todo: 2 }),
			});
			expect(policyGate(rangeOf(r))).toMatchObject({
				state: "failed",
				why: "baseline raised in this range without a reason: todo 1 -> 2",
			});
			expect(ratchetGate(rangeOf(r))).toMatchObject({
				state: "failed",
				why: "todo 1 -> 2",
			});
		},
		TIMEOUT,
	);

	it(
		"a raise with a reason is an uncertain policy item and passes ratchets; an equal historical raise is no change",
		() => {
			const r = ratchetRepo();
			r.commit("feat: more\n", {
				"src/b.ts": "// TODO\n",
				".odin/ratchets.json": baseline({
					todo: { count: 2, raised_by_reason: "vendored parser" },
				}),
			});
			expect(policyGate(rangeOf(r))).toMatchObject({
				state: "uncertain",
				why: "baseline raised in this range: todo 1 -> 2, reason: vendored parser",
			});
			expect(ratchetGate(rangeOf(r))?.state).toBe("passed");
			r.git("switch", "-q", "main");
			r.git("merge", "-q", "--ff-only", "feat/x");
			r.git("switch", "-q", "feat/x");
			r.commit("feat: other\n", { "src/c.ts": "export {};\n" });
			expect(ratchetGate(rangeOf(r))?.state).toBe("passed");
			expect(policyGate(rangeOf(r))).toBeNull();
		},
		TIMEOUT,
	);

	it(
		"ratchets honours a reasoned raise in its count check: under the raise passes, above it fails",
		() => {
			const r = ratchetRepo();
			r.commit("feat: more\n", {
				"src/b.ts": "// TODO\n",
				".odin/ratchets.json": baseline({
					todo: { count: 3, raised_by_reason: "vendored parser" },
				}),
			});
			expect(ratchetGate(rangeOf(r))?.state).toBe("passed");
			expect(policyGate(rangeOf(r))?.state).toBe("uncertain");
			r.commit("feat: more\n", { "src/c.ts": "// TODO\n// TODO\n" });
			expect(ratchetGate(rangeOf(r))).toMatchObject({
				state: "failed",
				why: "todo 3 -> 4",
			});
		},
		TIMEOUT,
	);

	it(
		"a raised count above the merge-base baseline fails ratchets and changes no policy",
		() => {
			const r = ratchetRepo();
			r.commit("feat: more\n", { "src/b.ts": "// TODO\n" });
			expect(ratchetGate(rangeOf(r))).toMatchObject({
				state: "failed",
				why: "todo 1 -> 2",
			});
			expect(policyGate(rangeOf(r))).toBeNull();
		},
		TIMEOUT,
	);

	it(
		"a ratchet removed in the range is an uncertain policy item and its base baseline still applies",
		() => {
			const r = ratchetRepo();
			r.commit("feat: drop it\n", { ".odin/config.json": config({}) });
			expect(policyGate(rangeOf(r))).toMatchObject({
				state: "uncertain",
				why: "ratchet removed in this range: todo",
			});
			expect(ratchetGate(rangeOf(r))?.state).toBe("passed");
			r.commit("feat: more\n", { "src/b.ts": "// TODO\n" });
			expect(ratchetGate(rangeOf(r))?.state).toBe("failed");
		},
		TIMEOUT,
	);

	it(
		"a ratchet removed with its baseline entry is uncertain, never a removed baseline",
		() => {
			const r = ratchetRepo();
			r.commit("feat: drop it\n", {
				".odin/config.json": config({}),
				".odin/ratchets.json": baseline({}),
			});
			expect(policyGate(rangeOf(r))).toMatchObject({
				state: "uncertain",
				why: "ratchet removed in this range: todo",
				detail: "ratchet removed in this range: todo",
			});
			r.commit("feat: more\n", { "src/b.ts": "// TODO\n" });
			expect(ratchetGate(rangeOf(r))).toMatchObject({
				state: "failed",
				why: "todo 1 -> 2",
			});
		},
		TIMEOUT,
	);

	it(
		"a ratchet only the head configures, with no baseline entry, is not run",
		() => {
			const r = ratchetRepo();
			r.commit("feat: new ratchet\n", {
				".odin/config.json": config({
					ratchets: [
						TODO,
						{ id: "fixme", pattern: "FIXME", paths: ["src/**"] },
					],
				}),
			});
			expect(ratchetGate(rangeOf(r))).toMatchObject({
				state: "not run",
				why: "not baselined: fixme",
			});
		},
		TIMEOUT,
	);

	it(
		"a ratchet redefined in the range is an uncertain policy item and counted by the base definition",
		() => {
			const r = ratchetRepo();
			r.commit("feat: narrow\n", {
				".odin/config.json": config({
					ratchets: [{ ...TODO, paths: ["lib/**"] }],
				}),
				"src/b.ts": "// TODO\n",
			});
			expect(ratchetGate(rangeOf(r))).toMatchObject({
				state: "failed",
				why: "todo 1 -> 2",
			});
			const r2 = ratchetRepo();
			r2.commit("feat: rename pattern\n", {
				".odin/config.json": config({
					ratchets: [{ ...TODO, pattern: "FIXME" }],
				}),
			});
			expect(policyGate(rangeOf(r2))).toMatchObject({
				state: "uncertain",
				why: "ratchet config changed in this range: todo",
			});
		},
		TIMEOUT,
	);

	it(
		"a paths-only change with the count unchanged is uncertain and ratchets passes",
		() => {
			const r = ratchetRepo();
			r.commit("feat: widen\n", {
				".odin/config.json": config({
					ratchets: [{ ...TODO, paths: ["src/**", "lib/**"] }],
				}),
			});
			expect(policyGate(rangeOf(r))).toMatchObject({
				state: "uncertain",
				why: "ratchet config changed in this range: todo",
			});
			expect(ratchetGate(rangeOf(r))?.state).toBe("passed");
		},
		TIMEOUT,
	);

	it(
		"a ratchet the range adds is judged against the head baseline and changes no policy",
		() => {
			const r = ratchetRepo();
			r.commit("feat: new ratchet\n", {
				".odin/config.json": config({
					ratchets: [
						TODO,
						{ id: "fixme", pattern: "FIXME", paths: ["src/**"] },
					],
				}),
				".odin/ratchets.json": baseline({ todo: 1, fixme: 0 }),
				"src/b.ts": "// FIXME\n",
			});
			expect(ratchetGate(rangeOf(r))).toMatchObject({
				state: "failed",
				why: "fixme 0 -> 1",
			});
			expect(policyGate(rangeOf(r))).toBeNull();
		},
		TIMEOUT,
	);

	it(
		"the working tree's config and baseline are never read",
		() => {
			const r = ratchetRepo();
			r.commit("feat: more\n", { "src/b.ts": "// TODO\n" });
			r.put(".odin/ratchets.json", baseline({ todo: 5 }));
			r.put(".odin/config.json", config({}));
			expect(ratchetGate(rangeOf(r))?.state).toBe("failed");
			expect(policyGate(rangeOf(r))).toBeNull();
		},
		TIMEOUT,
	);

	it(
		"a config or baseline that cannot be parsed at either end is broken",
		() => {
			const r = evidenceRepo();
			atBase(r, { ".odin/config.json": "{" });
			r.commit("feat: fix it\n", {
				".odin/config.json": config({ ratchets: [TODO] }),
			});
			expect(ratchetGate(rangeOf(r))?.state).toBe("broken");
			expect(policyGate(rangeOf(r))?.state).toBe("broken");
			const r2 = ratchetRepo();
			r2.commit("feat: break it\n", { ".odin/ratchets.json": "{" });
			expect(ratchetGate(rangeOf(r2))?.state).toBe("broken");
			expect(policyGate(rangeOf(r2))?.state).toBe("broken");
		},
		TIMEOUT,
	);

	it(
		"a hand-written raise reason holding a newline is an invalid baseline: broken",
		() => {
			const r = ratchetRepo();
			r.commit("feat: more\n", {
				"src/b.ts": "// TODO\n",
				".odin/ratchets.json": baseline({
					todo: { count: 2, raised_by_reason: "line one\nline two" },
				}),
			});
			const gate = policyGate(rangeOf(r));
			expect(gate?.state).toBe("broken");
			expect(gate?.why).toContain(".odin/ratchets.json");
			expect(gate?.why).not.toContain("\n");
			expect(ratchetGate(rangeOf(r))?.state).toBe("broken");
		},
		TIMEOUT,
	);

	it(
		"with no config at either end there is no ratchets gate and no policy gate",
		() => {
			const r = evidenceRepo();
			r.commit("feat: one\n");
			expect(ratchetGate(rangeOf(r))).toBeNull();
			expect(policyGate(rangeOf(r))).toBeNull();
		},
		TIMEOUT,
	);
});

describe("broken against absent, at both ends", () => {
	const GOOD = {
		".odin/config.json": config({ ratchets: [TODO] }),
		".odin/ratchets.json": baseline({ todo: 1 }),
		"src/a.ts": "// TODO\n",
	};

	/** feat/x replaces a merge-base `.odin` that is no folder with a good one. */
	const odinNotAFolder = (place: (r: Repo) => void) => () => {
		const r = evidenceRepo();
		r.git("switch", "-q", "main");
		place(r);
		r.git("commit", "-q", "-m", "chore: odin");
		r.git("switch", "-q", "feat/x");
		r.git("merge", "-q", "--ff-only", "main");
		r.git("rm", "-q", "--cached", ".odin");
		r.git("clean", "-q", "-f", "--", ".odin");
		r.commit("feat: odin\n", GOOD);
		return r;
	};

	/** feat/x commits a distinct valid blob for `path`, then only the merge-base's
	    blob of `path` is deleted from `.git/objects`: listed at main, unreadable
	    there, while HEAD's blob stays intact. */
	const objectMissing = (path: keyof typeof GOOD) => () => {
		const r = evidenceRepo();
		atBase(r, GOOD);
		r.commit("feat: more\n", {
			"src/b.ts": "export {};\n",
			[path]: `${GOOD[path]}\n`,
		});
		const baseOid = r.git("rev-parse", `main:${path}`).trim();
		const headOid = r.git("rev-parse", `HEAD:${path}`).trim();
		expect(headOid).not.toBe(baseOid);
		const range = rangeOf(r);
		const file = join(
			r.dir,
			".git",
			"objects",
			baseOid.slice(0, 2),
			baseOid.slice(2),
		);
		chmodSync(file, 0o644);
		rmSync(file);
		r.git("cat-file", "-e", `HEAD:${path}`);
		return { r, range };
	};

	type CaseFixture = Repo | { readonly r: Repo; readonly range: Range };

	const cases: (readonly [
		string,
		() => CaseFixture,
		boolean,
		string | undefined,
	])[] = [
		[
			"config object missing at the merge-base",
			objectMissing(".odin/config.json"),
			true,
			"cannot read .odin/config.json",
		],
		[
			"baseline object missing at the merge-base",
			objectMissing(".odin/ratchets.json"),
			false,
			"cannot read .odin/ratchets.json",
		],
		[
			"config invalid at the merge-base",
			() => {
				const r = evidenceRepo();
				atBase(r, { ...GOOD, ".odin/config.json": "{" });
				r.commit("feat: fix\n", GOOD);
				return r;
			},
			true,
			undefined,
		],
		[
			"config invalid at the head",
			() => {
				const r = ratchetRepo();
				r.commit("feat: break\n", { ".odin/config.json": "{" });
				return r;
			},
			true,
			undefined,
		],
		[
			"baseline invalid at the merge-base",
			() => {
				const r = evidenceRepo();
				atBase(r, { ...GOOD, ".odin/ratchets.json": "{" });
				r.commit("feat: fix\n", GOOD);
				return r;
			},
			false,
			undefined,
		],
		[
			"baseline invalid at the head",
			() => {
				const r = ratchetRepo();
				r.commit("feat: break\n", { ".odin/ratchets.json": "{" });
				return r;
			},
			false,
			undefined,
		],
		[
			".odin a file at the merge-base",
			odinNotAFolder((r) => {
				r.put(".odin", "not a folder\n");
				r.git("add", ".odin");
			}),
			true,
			"is not a folder",
		],
		[
			".odin a link at the merge-base",
			odinNotAFolder((r) => {
				const blob = r.git("rev-parse", "HEAD:README.md");
				r.git("update-index", "--add", "--cacheinfo", `120000,${blob},.odin`);
			}),
			true,
			"is not a folder",
		],
	];

	it.each(cases)(
		"%s: broken, never absent",
		(_what, make, configBroken, why) => {
			const built = make();
			const r = "range" in built ? built.r : built;
			const range = "range" in built ? built.range : rangeOf(r);
			const gates = [ratchetGate(range), policyGate(range)];
			if (configBroken) gates.push(migrationsGate(range));
			for (const gate of gates) {
				expect(gate?.state).toBe("broken");
				if (why !== undefined) expect(gate?.why).toContain(why);
			}
			const out = runCli(["migrations", "--base", "main", "--head", "HEAD"], {
				cwd: r.dir,
			});
			expect(out.exitCode).toBe(configBroken ? 2 : 0);
		},
		TIMEOUT,
	);
});

describe("policy comes from the merge-base when the base tip moved", () => {
	it(
		"main raising the baseline and lowering maturity after feat/x branched changes nothing for feat/x",
		() => {
			const r = ratchetRepo();
			r.git("switch", "-q", "main");
			r.commit("chore: relax main\n", {
				".odin/ratchets.json": baseline({ todo: 5 }),
				".odin/config.json": config({
					ratchets: [TODO],
					maturity: "prototype",
				}),
			});
			r.git("switch", "-q", "feat/x");
			r.commit("feat: more\n", { "src/b.ts": "// TODO\n" });
			expect(ratchetGate(rangeOf(r))).toMatchObject({
				state: "failed",
				why: "todo 1 -> 2",
			});
			expect(policyGate(rangeOf(r))).toBeNull();
		},
		TIMEOUT,
	);

	it(
		"main lowering production after feat/x branched still fails feat/x's destructive migration",
		() => {
			const r = evidenceRepo();
			atBase(r, { ".odin/config.json": config({ maturity: "production" }) });
			r.git("switch", "-q", "main");
			r.commit("chore: relax main\n", {
				".odin/config.json": config({ maturity: "prototype" }),
			});
			r.git("switch", "-q", "feat/x");
			r.commit("feat: drop\n", {
				"db/migrations/0002_drop.sql": "DROP TABLE t;\n",
				"db/migrations/0002_drop.down.sql": "CREATE TABLE t (x int);\n",
			});
			expect(migrationsGate(rangeOf(r))).toMatchObject({
				state: "failed",
				detail: "1 migration(s), maturity production",
			});
			expect(policyGate(rangeOf(r))).toBeNull();
		},
		TIMEOUT,
	);
});

describe("a raise lowered in part keeps its reason", () => {
	it(
		"base 10, raised to 15 with a reason, lowered to 12: the reason is kept, uncertain, never failed",
		() => {
			const todos = (n: number) => ({ "src/a.ts": "// TODO\n".repeat(n) });
			const r = evidenceRepo();
			atBase(r, {
				".odin/config.json": config({ ratchets: [TODO] }),
				".odin/ratchets.json": baseline({ todo: 10 }),
				...todos(10),
			});
			const update = (args: readonly string[]) => {
				expect(
					runCli(["ratchet", "--update", ...args], { cwd: r.dir }).exitCode,
				).toBe(0);
				r.git("add", "-A");
				r.git("commit", "-q", "-m", "chore: baseline");
			};
			r.commit("feat: vendor\n", todos(15));
			update(["--allow-increase", "todo", "--reason", "vendored parser"]);
			r.commit("feat: tidy\n", todos(12));
			update([]);
			expect(policyGate(rangeOf(r))).toMatchObject({
				state: "uncertain",
				why: "baseline raised in this range: todo 10 -> 12, reason: vendored parser",
			});
			expect(ratchetGate(rangeOf(r))?.state).toBe("passed");
		},
		TIMEOUT,
	);
});

describe("policy gate: every policy change in the range", () => {
	it(
		"a raise with a reason and a removed ratchet are both listed",
		() => {
			const r = evidenceRepo();
			atBase(r, {
				".odin/config.json": config({ ratchets: [TODO, ANY] }),
				".odin/ratchets.json": baseline({ todo: 1, "any-count": 0 }),
				"src/a.ts": "// TODO\n",
			});
			r.commit("feat: relax\n", {
				".odin/config.json": config({ ratchets: [TODO] }),
				".odin/ratchets.json": baseline({
					todo: { count: 2, raised_by_reason: "vendored parser" },
				}),
			});
			expect(policyGate(rangeOf(r))).toMatchObject({
				state: "uncertain",
				detail:
					"baseline raised in this range: todo 1 -> 2, reason: vendored parser; ratchet removed in this range: any-count",
			});
		},
		TIMEOUT,
	);

	it(
		"a baseline pre-raised with no new TODO fails as raised without a reason",
		() => {
			const r = ratchetRepo();
			r.commit("feat: room\n", {
				".odin/ratchets.json": baseline({ todo: 5 }),
			});
			expect(policyGate(rangeOf(r))).toMatchObject({
				state: "failed",
				why: "baseline raised in this range without a reason: todo 1 -> 5",
			});
			expect(ratchetGate(rangeOf(r))?.state).toBe("passed");
		},
		TIMEOUT,
	);

	it(
		"a baseline entry removed, or the baseline file deleted, for a configured ratchet fails",
		() => {
			const r = ratchetRepo();
			r.commit("feat: forget\n", { ".odin/ratchets.json": baseline({}) });
			expect(policyGate(rangeOf(r))).toMatchObject({
				state: "failed",
				why: "baseline removed in this range: todo",
			});
			const r2 = ratchetRepo();
			r2.git("rm", "-q", ".odin/ratchets.json");
			r2.git("commit", "-q", "-m", "feat: forget");
			expect(policyGate(rangeOf(r2))).toMatchObject({
				state: "failed",
				why: "baseline removed in this range: todo",
			});
			expect(ratchetGate(rangeOf(r2))?.state).toBe("passed");
		},
		TIMEOUT,
	);

	it(
		"a raise whose reason is the merge-base's own says the reason was carried",
		() => {
			const r = evidenceRepo();
			atBase(r, {
				".odin/config.json": config({ ratchets: [TODO] }),
				".odin/ratchets.json": baseline({
					todo: { count: 2, raised_by_reason: "vendored parser" },
				}),
				"src/a.ts": "// TODO\n// TODO\n",
			});
			r.commit("feat: more\n", {
				".odin/ratchets.json": baseline({
					todo: { count: 3, raised_by_reason: "vendored parser" },
				}),
			});
			expect(policyGate(rangeOf(r))).toMatchObject({
				state: "uncertain",
				why: "baseline raised in this range: todo 2 -> 3, reason: vendored parser (reason carried from the merge-base)",
			});
		},
		TIMEOUT,
	);

	it(
		"a raised maturity and an unreasoned raise fold to failed, both listed in order",
		() => {
			const r = evidenceRepo();
			atBase(r, {
				".odin/config.json": config({ ratchets: [TODO], maturity: "standard" }),
				".odin/ratchets.json": baseline({ todo: 1 }),
				"src/a.ts": "// TODO\n",
			});
			r.commit("feat: stricter, more room\n", {
				".odin/config.json": config({
					ratchets: [TODO],
					maturity: "production",
				}),
				".odin/ratchets.json": baseline({ todo: 5 }),
			});
			expect(policyGate(rangeOf(r))).toMatchObject({
				state: "failed",
				why: "baseline raised in this range without a reason: todo 1 -> 5",
				detail:
					"maturity raised in this range: standard -> production; baseline raised in this range without a reason: todo 1 -> 5",
			});
		},
		TIMEOUT,
	);

	it(
		"a maturity raised with no other change passes, saying so",
		() => {
			const r = evidenceRepo();
			atBase(r, { ".odin/config.json": config({ maturity: "standard" }) });
			r.commit("feat: stricter\n", {
				".odin/config.json": config({ maturity: "production" }),
			});
			expect(policyGate(rangeOf(r))).toMatchObject({
				state: "passed",
				why: null,
				detail: "maturity raised in this range: standard -> production",
			});
		},
		TIMEOUT,
	);

	it(
		"maturity lowered with an edited marked migration: policy uncertain, migrations its own state",
		() => {
			const r = evidenceRepo();
			atBase(r, {
				".odin/config.json": config({ maturity: "production" }),
				"db/migrations/0001_a.sql": "CREATE TABLE a (x int);\n",
				"db/migrations/0001_a.down.sql": "DROP TABLE a;\n",
			});
			r.commit("feat: relax\n", {
				".odin/config.json": config({ maturity: "standard" }),
				"db/migrations/0001_a.sql":
					"-- odin: contract-step: expand shipped\nCREATE TABLE a (x int);\nALTER TABLE a DROP COLUMN x;\n",
			});
			expect(policyGate(rangeOf(r))).toMatchObject({
				state: "uncertain",
				why: "maturity lowered in this range: production -> standard",
			});
			expect(migrationsGate(rangeOf(r))).toMatchObject({
				state: "uncertain",
				why: "1 to check by hand",
			});
		},
		TIMEOUT,
	);

	it(
		"production lowered to standard with a passing migration: policy uncertain, migrations passed",
		() => {
			const r = evidenceRepo();
			atBase(r, { ".odin/config.json": config({ maturity: "production" }) });
			r.commit("feat: relax\n", {
				".odin/config.json": config({ maturity: "standard" }),
				"db/migrations/0002_drop.sql":
					"-- odin: contract-step: expand shipped\nDROP TABLE t;\n",
				"db/migrations/0002_drop.down.sql": "CREATE TABLE t (x int);\n",
			});
			expect(policyGate(rangeOf(r))).toMatchObject({
				state: "uncertain",
				why: "maturity lowered in this range: production -> standard",
			});
			expect(migrationsGate(rangeOf(r))?.state).toBe("passed");
		},
		TIMEOUT,
	);
});

describe("migrations gate: maturity at the stricter end", () => {
	it(
		"a range that lowers production still fails a destructive migration",
		() => {
			const r = evidenceRepo();
			atBase(r, { ".odin/config.json": config({ maturity: "production" }) });
			r.commit("feat: drop\n", {
				".odin/config.json": config({ maturity: "standard" }),
				"db/migrations/0002_drop.sql": "DROP TABLE t;\n",
				"db/migrations/0002_drop.down.sql": "CREATE TABLE t (x int);\n",
			});
			expect(migrationsGate(rangeOf(r))).toMatchObject({
				state: "failed",
				why: "1 destructive without a contract step",
			});
		},
		TIMEOUT,
	);

	it(
		"a range raising maturity is judged at the stricter head level",
		() => {
			const r = evidenceRepo();
			atBase(r, { ".odin/config.json": config({ maturity: "standard" }) });
			r.commit("feat: drop\n", {
				".odin/config.json": config({ maturity: "production" }),
				"db/migrations/0002_drop.sql": "DROP TABLE t;\n",
				"db/migrations/0002_drop.down.sql": "CREATE TABLE t (x int);\n",
			});
			expect(migrationsGate(rangeOf(r))).toMatchObject({
				state: "failed",
				why: "1 destructive without a contract step",
				detail: "1 migration(s), maturity production",
			});
		},
		TIMEOUT,
	);

	it(
		"a lowered maturity with no migration leaves no migrations gate; policy says it",
		() => {
			const r = evidenceRepo();
			atBase(r, { ".odin/config.json": config({ maturity: "standard" }) });
			r.commit("feat: relax\n", {
				".odin/config.json": config({ maturity: "prototype" }),
			});
			expect(migrationsGate(rangeOf(r))).toBeNull();
			expect(policyGate(rangeOf(r))).toMatchObject({
				state: "uncertain",
				why: "maturity lowered in this range: standard -> prototype",
			});
		},
		TIMEOUT,
	);

	it(
		"the working tree's maturity is never read",
		() => {
			const r = evidenceRepo();
			atBase(r, { ".odin/config.json": config({ maturity: "production" }) });
			r.commit("feat: drop\n", {
				"db/migrations/0002_drop.sql": "DROP TABLE t;\n",
				"db/migrations/0002_drop.down.sql": "CREATE TABLE t (x int);\n",
			});
			r.put(".odin/config.json", config({ maturity: "prototype" }));
			expect(migrationsGate(rangeOf(r))?.state).toBe("failed");
		},
		TIMEOUT,
	);

	it(
		"below production a passed gate carries what it found, never a bare pass",
		() => {
			const r = evidenceRepo();
			atBase(r, { ".odin/config.json": config({ maturity: "standard" }) });
			r.commit("feat: drop\n", {
				"db/migrations/0002_drop.sql":
					"DROP TABLE customer_secrets_ledger;\nDROP TABLE b;\n",
				"db/migrations/0003_add.sql": "CREATE TABLE a (x int);\n",
			});
			const gate = migrationsGate(rangeOf(r));
			expect(gate?.state).toBe("passed");
			expect(gate?.detail).toBe(
				"2 migration(s), maturity standard; information only: 2 destructive statements (drop table) in db/migrations/0002_drop.sql; 2 to check by hand",
			);
			const one = evidenceRepo();
			atBase(one, { ".odin/config.json": config({ maturity: "prototype" }) });
			one.commit("feat: drop\n", {
				"m/002.sql": "-- +goose Up\nDROP TABLE t;\n-- +goose Down\n",
			});
			expect(migrationsGate(rangeOf(one))?.detail).toBe(
				"1 migration(s), maturity prototype; information only: 1 destructive statement (drop table) in m/002.sql",
			);
		},
		TIMEOUT,
	);

	it(
		"a config at the merge-base that is a link, not a file, is broken",
		() => {
			const r = evidenceRepo();
			r.git("switch", "-q", "main");
			const blob = r.git("rev-parse", "HEAD:README.md");
			r.git(
				"update-index",
				"--add",
				"--cacheinfo",
				`120000,${blob},.odin/config.json`,
			);
			r.git("commit", "-q", "-m", "chore: link");
			r.git("switch", "-q", "feat/x");
			r.git("merge", "-q", "--ff-only", "main");
			r.git("commit", "-q", "--allow-empty", "-m", "feat: x");
			const gate = migrationsGate(rangeOf(r));
			expect(gate?.state).toBe("broken");
			expect(gate?.why).toContain("not a file");
			expect(ratchetGate(rangeOf(r))?.state).toBe("broken");
			expect(policyGate(rangeOf(r))?.state).toBe("broken");
		},
		TIMEOUT,
	);
});
