// tests/board-plans.test.mjs — the plans `odin board`'s page speaks of are read from every
// worktree, not only from the current feature of one, and where copies of a feature differ
// the one its own branch's worktree reads speaks for it.

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { plansOf } from "../src/board-plans.ts";
import { readStatus } from "../src/status-read.ts";
import { board, item, mapOf, putMap } from "./helpers/maps.mjs";
import {
	passedAt,
	preflightAt,
	redAt,
	S1,
	world,
} from "./helpers/next-fixtures.mjs";
import {
	commonDirOf,
	featureFile,
	git,
	ignoredOdinRepo,
	put,
	temps,
} from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const { temp, clean } = temps("odin-board-plans-");
afterEach(clean);

const feature = (slug, approval) => ({ slug, approval, slices: [] });
const brief = (file, approval) => ({ file, approval });

/** What status reads in one worktree; `owned` is the feature its branch owns. */
const read = (features, { owned, briefs = [] } = {}) => ({
	parts: { features, briefs: { active: briefs, settled: 0 } },
	picked: {
		currentBy: owned ? "branch" : "latest-change",
		current: features.find?.((f) => f.slug === owned) ?? null,
	},
});

const plansIn = (self, others, diagnostics = []) =>
	plansOf({
		self,
		fleet: {
			reads: [self, ...others].map((status) => ({
				status,
				asked: { diagnostics },
			})),
		},
	});

describe("plansOf", () => {
	it("takes every feature once: the owner's copy, else this worktree's, else the first", () => {
		const self = read([feature("a", "self"), feature("b", "self")]);
		const other = read([feature("a", "other"), feature("c", "other")]);
		const owner = read([feature("a", "owner"), feature("b", "owner")], {
			owned: "a",
		});
		expect(
			plansIn(self, [other, owner]).features.map((f) => [f.slug, f.approval]),
		).toEqual([
			["a", "owner"],
			["b", "self"],
			["c", "other"],
		]);
	});

	it("takes every flat brief once, this worktree's first", () => {
		const self = read([], { briefs: [brief("b.md", "self")] });
		const other = read([], {
			briefs: [brief("b.md", "other"), brief("a.md", "other")],
		});
		expect(
			plansIn(self, [other]).briefs.map((b) => `${b.file} ${b.approval}`),
		).toEqual(["a.md other", "b.md self"]);
	});

	it("keeps why something could not be read, each reason once", () => {
		const gone = { status: "unavailable", reason: "cannot list features" };
		const unread = plansIn(read(gone), [read(gone)], ["ask: not JSON"]).unread;
		expect(unread).toEqual(["cannot list features", "ask: not JSON"]);
	});
});

describe("odin board with a plan outside the current feature", () => {
	it(
		"says that the plan waits, with and without a map",
		() => {
			const main = ignoredOdinRepo(temp());
			featureFile(main, "paper-cone", "intent.md", {
				id: "intent",
				branch: "elsewhere",
				status: "ready",
			});
			// The current feature of this branch: its plan is still a draft.
			featureFile(main, "glaze", "intent.md", { id: "intent" });
			git(main, "worktree", "add", "-q", "-b", "other", `${main}-b`);
			const said = "its plan has no approval yet.";
			const html = () => board(main, ["--stdout"]).envelope.data.html;
			expect(html()).toContain(said);
			putMap(main, "m", mapOf("m", [item("x")]));
			expect(html()).toContain(`<bdi>Paper cone</bdi></b>: ${said}`);
			expect(html()).not.toContain("<bdi>Glaze</bdi></b>:");
			expect(html()).not.toContain("No open question, and no plan");
		},
		scaled(60_000),
	);
});

describe("plansOf: a built slice is judged by its proofs, not by its preflight log", () => {
	/** Slice s1 of `world`, built at Y with a kept preflight log, then `record`. */
	const gateAfter = (record) => {
		const w = world(temp());
		put(
			w.dir,
			".odin/evidence/features/alpha/slices/01-s1/preflight.log",
			"ok\n",
		);
		record(w);
		const self = readStatus(w.dir);
		const { gates } = plansOf({ self, fleet: { reads: [] } });
		return { w, gates };
	};
	const on = (w) => ({ base: w.X });

	it.each([
		["nothing is proven", () => {}, "owed"],
		[
			"only the preflight passed",
			(w) => preflightAt(w.dir, w.Y, "acceptable", on(w)),
			"owed",
		],
		["every proof is there", (w) => passedAt(w.dir, w.Y, on(w)), "ready"],
		[
			"a proof names no behaviour of the contract",
			(w) => {
				preflightAt(w.dir, w.Y, "acceptable", on(w));
				redAt(w.dir, w.Y, "unmapped", {
					...on(w),
					test: "tests/a.test.mjs::adds",
				});
			},
			"unknown",
		],
		[
			"a red did not hold",
			(w) => {
				preflightAt(w.dir, w.Y, "acceptable", on(w));
				redAt(w.dir, w.Y, "B1", { ...on(w), bucket: "passed" });
			},
			"failed",
		],
		[
			"the preflight broke",
			(w) => preflightAt(w.dir, w.Y, "broken", on(w)),
			"failed",
		],
		[
			"the preflight found something",
			(w) => preflightAt(w.dir, w.Y, "changes-required", on(w)),
			"fixing",
		],
		[
			"the proof record cannot be read",
			(w) => {
				const folder = join(commonDirOf(w.dir), "odin", "proof");
				rmSync(folder, { recursive: true, force: true });
				mkdirSync(join(commonDirOf(w.dir), "odin"), { recursive: true });
				writeFileSync(folder, "not a folder");
			},
			"unknown",
		],
	])(
		"when %s",
		(_, record, state) => {
			const { gates } = gateAfter(record);
			expect(gates).toEqual([{ file: S1, state, reason: expect.any(String) }]);
		},
		scaled(120_000),
	);
});
