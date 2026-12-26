// tests/odin-build-branch.test.mjs: a slice built on a branch of its own records it as
// `build_branch` in its frontmatter. The approval holds (append-only.mjs reads the key as
// bookkeeping), and every reader that picks a feature from the checked-out branch finds
// the feature by it: `odin status --resolve`, plain status, the fleet view and the
// feature `odin evidence` names. Real repositories with linked worktrees.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkApproval, inspectApproval } from "../skills/_shared/approval.mjs";
import { readArtifacts } from "../src/status-artifacts.ts";
import { pickFeature } from "../src/status-read.ts";
import { recordApproval } from "./helpers/said-yes.mjs";
import {
	featureFile,
	git,
	ignoredOdinRepo,
	status,
	temps,
} from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);
const { temp, clean } = temps("odin-build-branch-");
afterEach(clean);

const BUILD = "feat/x";

/** A main checkout on `main` (its `.odin/` gitignored) with a linked worktree on
    feat/x. */
const linked = () => {
	const root = temp();
	const main = ignoredOdinRepo(root);
	const worktree = `${root}/wt`;
	git(main, "worktree", "add", "-q", "-b", BUILD, worktree);
	return { main, worktree };
};

const resolve = (cwd, args = []) =>
	status(cwd, ["--resolve", ...args]).envelope.data;

describe("a slice's build branch finds its feature", () => {
	it(
		"status --resolve works in a linked worktree whose branch only the slice records",
		() => {
			const { main, worktree } = linked();
			featureFile(main, "alpha", "intent.md", { id: "alpha" });
			const doc = { id: "s1" };
			const slice = featureFile(main, "alpha", "slices/01-s1.md", doc);
			expect(resolve(worktree)).toMatchObject({
				resolved: null,
				why: "no feature names branch feat/x",
			});
			featureFile(main, "alpha", "slices/01-s1.md", {
				...doc,
				buildBranch: BUILD,
			});
			expect(resolve(worktree, ["s1"]).resolved).toMatchObject({
				feature: "alpha",
				slice: "s1",
				slice_file: slice.replaceAll("\\", "/"),
			});
			// The branch intent.md names still resolves it from the main checkout.
			expect(resolve(main).resolved).toMatchObject({ feature: "alpha" });
		},
		TIMEOUT,
	);

	it(
		"two features on the branch stay unresolved, one by intent and one by build branch",
		() => {
			const { main, worktree } = linked();
			featureFile(main, "alpha", "intent.md", { id: "alpha", branch: BUILD });
			featureFile(main, "beta", "intent.md", { id: "beta" });
			featureFile(main, "beta", "slices/01-s1.md", {
				id: "s1",
				buildBranch: BUILD,
			});
			expect(resolve(worktree)).toEqual({
				mode: "resolve",
				resolved: null,
				why: "2 features name branch feat/x: alpha, beta",
			});
			const { envelope } = status(worktree);
			expect(envelope.data.lines.find((l) => l.startsWith("feature:"))).toMatch(
				/; 2 features name it\)$/,
			);
		},
		TIMEOUT,
	);

	it(
		"plain status says the slice's build branch picked the feature, over a newer one",
		() => {
			const { main, worktree } = linked();
			featureFile(main, "alpha", "intent.md", { id: "alpha" });
			featureFile(main, "alpha", "slices/01-s1.md", {
				id: "s1",
				buildBranch: BUILD,
			});
			featureFile(main, "beta", "intent.md", { id: "beta" });
			const { data } = status(worktree).envelope;
			expect(data.current_by).toBe("branch");
			expect(data.features[0]).toMatchObject({
				slug: "alpha",
				branch: "main",
				slices: [{ id: "s1", build_branch: BUILD }],
			});
			expect(data.lines).toContain(
				"feature: alpha (one of its slices is built on this branch)",
			);
		},
		TIMEOUT,
	);

	it(
		"the pick odin evidence shares finds the feature by the build branch",
		() => {
			const { main } = linked();
			featureFile(main, "alpha", "intent.md", { id: "alpha" });
			featureFile(main, "alpha", "slices/01-s1.md", {
				id: "s1",
				buildBranch: BUILD,
			});
			const picked = pickFeature(readArtifacts(main).features, BUILD);
			expect(picked).toMatchObject({
				currentBy: "branch",
				current: { slug: "alpha" },
			});
		},
		TIMEOUT,
	);
});

describe("status --all with slices built on branches of their own", () => {
	const fleet = (cwd) => status(cwd, ["--all"]).envelope.data.fleet;

	it(
		"one slice built in a worktree never overlaps itself in the main checkout",
		() => {
			const { main } = linked();
			featureFile(main, "alpha", "intent.md", { id: "alpha" });
			featureFile(main, "alpha", "slices/01-s1.md", {
				id: "s1",
				buildBranch: BUILD,
				writes: ["src/a.ts"],
			});
			expect(fleet(main).overlaps).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"two slices built in two worktrees are compared each by its own write-set",
		() => {
			const { main, worktree } = linked();
			git(main, "worktree", "add", "-q", "-b", "feat/y", `${worktree}2`);
			featureFile(main, "alpha", "intent.md", { id: "alpha" });
			const slice = (name, buildBranch, writes) =>
				featureFile(main, "alpha", `slices/${name}.md`, {
					id: name.slice(3),
					buildBranch,
					writes,
				});
			slice("01-s1", BUILD, ["src/a.ts"]);
			slice("02-s2", "feat/y", ["src/b.ts"]);
			expect(fleet(main).overlaps).toEqual([]);
			slice("02-s2", "feat/y", ["src/a.ts", "src/b.ts"]);
			expect(fleet(main).overlaps).toEqual([
				expect.objectContaining({
					slices: [
						".odin/artifacts/features/alpha/slices/01-s1.md",
						".odin/artifacts/features/alpha/slices/02-s2.md",
					],
					paths: ["src/a.ts"],
				}),
			]);
		},
		TIMEOUT,
	);
});

describe("recording the build branch keeps the approval", () => {
	it(
		"adding, then changing build_branch is bookkeeping; the branch field still reopens",
		() => {
			const { main } = linked();
			const slice = featureFile(main, "alpha", "slices/01-s1.md", { id: "s1" });
			expect(recordApproval(slice, ["s1"], main).decision).toBe("recorded");
			const write = (from, to) =>
				writeFileSync(slice, readFileSync(slice, "utf-8").replace(from, to));
			write("repository: r\n", `repository: r\nbuild_branch: ${BUILD}\n`);
			expect(inspectApproval(slice).state).toBe("matches");
			expect(checkApproval(slice, main).decision).toBe("keep");
			write(`build_branch: ${BUILD}`, "build_branch: feat/y");
			expect(checkApproval(slice, main).decision).toBe("keep");
			write("\nbranch: main", "\nbranch: other");
			expect(inspectApproval(join(slice)).state).toBe("reopens");
		},
		TIMEOUT,
	);
});
