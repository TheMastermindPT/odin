// tests/board-plans.test.mjs — the plans `odin board`'s page speaks of are read from every
// worktree, not only from the current feature of one, and where copies of a feature differ
// the one its own branch's worktree reads speaks for it.

import { afterEach, describe, expect, it } from "vitest";
import { plansOf } from "../src/board-plans.ts";
import { board, item, mapOf, putMap } from "./helpers/maps.mjs";
import { featureFile, git, ignoredOdinRepo, temps } from "./helpers/status.mjs";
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
