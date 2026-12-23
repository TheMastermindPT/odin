// run-asked.ts: what a decision of `odin run` is about, beyond the step that `odin next`
// names: the text of the contracts that an approval covers, and the commits that an
// acceptance is given for. It is part of the decision's id (run-decision.ts), so a contract
// or a commit that changes makes another question, and it is kept with the answer, so what
// is recorded later can tell that it changed since (skills/_shared/answer-scope.mjs).
//   contracts  intent.md and every slice file of the feature, since one approval covers
//              all of them that changed; without a feature, the file of the step;
//   commits    where HEAD and the build branches of those slices stand.
//
// Importable: askedAbout, Scope.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { KeptDecision } from "../skills/_shared/approval.mjs";
import { askedHashOf } from "../skills/_shared/approval-match.mjs";
import { parseFrontmatter } from "../skills/_shared/frontmatter.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import type { AbsPath } from "./packet-types.ts";
import { headOf } from "./run-uncommitted.ts";
import { readGit, readRepo } from "./status-git.ts";
import { homeOf } from "./status-home.ts";

/** What an answer is about, as it is kept with it; empty when it proves nothing. */
export type Scope = Pick<KeptDecision, "contracts" | "commits">;

type Doc = { readonly path: string; readonly text: string };

const markdownIn = (folder: string): readonly string[] =>
	existsSync(folder)
		? readdirSync(folder)
				.filter((name) => name.endsWith(".md"))
				.sort()
				.map((name) => join(folder, name))
		: [];

/** The contract files of `feature`, or with none the `file` of the step. */
const docsOf = (
	root: AbsPath,
	{ feature, file }: Pick<KeptDecision, "feature" | "file">,
): readonly Doc[] => {
	const home = homeOf(readRepo(root)).root;
	const own = join(home, ".odin", "artifacts", "features", feature ?? "");
	const paths =
		feature === null
			? [file ?? ""]
			: [join(own, "intent.md"), ...markdownIn(join(own, "slices"))];
	return paths
		.filter((path) => existsSync(path))
		.map((path) => ({
			path: realPosix(path),
			text: readFileSync(path, "utf-8"),
		}));
};

/** The commit of the local branch that `text` names as its `build_branch`; none without
    one. */
const tipOf = (root: AbsPath, { text }: Doc): readonly string[] => {
	const { build_branch: branch } = parseFrontmatter(text);
	if (!branch) return [];
	const ref = `refs/heads/${branch}^{commit}`;
	const run = readGit(root, ["rev-parse", "--verify", "--quiet", ref]);
	return run.ok ? [run.stdout.trim()] : [];
};

/** What the decision about `of` in the worktree at `root` is about when its answer may
    prove `of.grants`. */
export const askedAbout = (
	root: AbsPath,
	of: Pick<KeptDecision, "feature" | "file" | "grants">,
): Scope => {
	if (of.grants === null) return {};
	const docs = docsOf(root, of);
	if (of.grants === "approve")
		return {
			contracts: Object.fromEntries(
				docs.map(({ path, text }) => [path, askedHashOf(text)]),
			),
		};
	const head = headOf(root);
	const tips = docs.flatMap((doc) => tipOf(root, doc));
	return { commits: [...new Set([...(head === null ? [] : [head]), ...tips])] };
};
