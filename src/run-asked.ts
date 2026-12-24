// run-asked.ts: what a decision of `odin run` is about, beyond the step that `odin next`
// names: the text of the contracts that an approval covers, and the commits that an
// acceptance is given for. It is part of the decision's id (run-decision.ts), so a contract
// or a commit that changes makes another question, and it is kept with the answer, so what
// is recorded later can tell that it changed since (skills/_shared/answer-scope.mjs). Work
// on another slice of the feature changes neither:
//   contracts  the files that `odin next` names for the approval, and the feature's
//              intent.md, under which a slice stands. The question names every one
//              (coversText). Edits that keep an approval keep the question too (keyOf);
//   commits    where HEAD and the slice's own build branch stand; for the whole feature,
//              the build branch of every slice.
//
// Importable: askedAbout, coversText, keyOf, Scope.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { contractLines } from "../skills/_shared/append-only.mjs";
import type { KeptDecision } from "../skills/_shared/approval.mjs";
import { parseFrontmatter } from "../skills/_shared/frontmatter.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import type { AbsPath } from "./packet-types.ts";
import { headOf } from "./run-uncommitted.ts";
import { readGit, readRepo } from "./status-git.ts";
import { homeOf } from "./status-home.ts";

/** What an answer is about, as it is kept with it; empty when it proves nothing. */
export type Scope = Pick<KeptDecision, "contracts" | "commits">;

type About = Pick<KeptDecision, "feature" | "file" | "grants"> & {
	/** The files whose approval is asked, from the home of `.odin/` (run-step.ts). */
	readonly toApprove?: readonly string[] | undefined;
};

const FEATURES = ".odin/artifacts/features";

const contractsOf = (
	root: AbsPath,
	{ feature, file, toApprove }: About,
): Scope => {
	const home = homeOf(readRepo(root)).root;
	const intent = feature === null ? null : `${FEATURES}/${feature}/intent.md`;
	const paths = [...(toApprove ?? [file]), intent]
		.filter((path) => path !== null)
		.map((path) => resolve(home, path))
		.filter((path) => existsSync(path));
	return {
		contracts: Object.fromEntries(
			paths.map((path) => [realPosix(path), readFileSync(path, "utf-8")]),
		),
	};
};

/** What the question adds so that nobody approves a file they were not told about. */
export const coversText = ({ contracts = {} }: Scope): string => {
	const names = Object.keys(contracts).map((path) =>
		path.slice(path.lastIndexOf("/.odin/") + 1),
	);
	return names.length === 0 ? "" : `. A yes covers ${names.join(" and ")}`;
};

/** What of `scope` makes another question when it changes: of a contract, only what
    reopens its approval (append-only.mjs). */
export const keyOf = ({ contracts = {}, commits }: Scope): unknown => [
	Object.entries(contracts).map(([path, text]) => [path, contractLines(text)]),
	commits,
];

/** The slice files that an acceptance is about. */
const slicesOf = (
	root: AbsPath,
	{ feature, file }: About,
): readonly string[] => {
	if (file !== null) return [file];
	if (feature === null) return [];
	const own = join(homeOf(readRepo(root)).root, FEATURES, feature, "slices");
	return existsSync(own)
		? readdirSync(own)
				.filter((name) => name.endsWith(".md"))
				.sort()
				.map((name) => join(own, name))
		: [];
};

/** The commit of the local branch that the slice file `path` names as its `build_branch`;
    none without one. */
const tipOf = (root: AbsPath, path: string): readonly string[] => {
	const { build_branch: branch } = parseFrontmatter(
		readFileSync(path, "utf-8"),
	);
	if (!branch) return [];
	const ref = `refs/heads/${branch}^{commit}`;
	const run = readGit(root, ["rev-parse", "--verify", "--quiet", ref]);
	return run.ok ? [run.stdout.trim()] : [];
};

/** What the decision `about` in the worktree at `root` is about when its answer may prove
    `about.grants`. */
export const askedAbout = (root: AbsPath, about: About): Scope => {
	if (about.grants === null) return {};
	if (about.grants === "approve") return contractsOf(root, about);
	const head = headOf(root);
	const tips = slicesOf(root, about).flatMap((path) => tipOf(root, path));
	return { commits: [...new Set([...(head === null ? [] : [head]), ...tips])] };
};
