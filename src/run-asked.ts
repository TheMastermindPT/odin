// run-asked.ts: what a decision of `odin run` is about, beyond the step that `odin next`
// names: the text of the contracts that an approval covers, and the commits that an
// acceptance is given for. It is part of the decision's id (run-decision.ts), so a contract
// or a commit that changes makes another question, and it is kept with the answer, so what
// is recorded later can tell that it changed since (skills/_shared/answer-scope.mjs). Work
// on another slice of the feature changes neither:
//   contracts  the files that `odin next` names for the approval, and no other. The question
//              names every one (coversText). Their text is kept in the run's folder when it
//              is asked (rememberAsked), and stays the text of the question for as long as a
//              yes to it would stand: edits that keep an approval keep the question, and an
//              edit of any other line, made before the answer, makes another one. Once it
//              was answered, the next time it is asked about the text of then;
//   commits    where HEAD and the slice's own build branch stand; for the whole feature,
//              the build branch of every slice.
//
// Importable: askedAbout, coversText, rememberAsked, scopeNow, tipOf, Scope.

import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { stillStands } from "../skills/_shared/append-only.mjs";
import type { KeptDecision } from "../skills/_shared/approval.mjs";
import { parseFrontmatter } from "../skills/_shared/frontmatter.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { replaceFile } from "./odin-dir.ts";
import type { AbsPath } from "./packet-types.ts";
import { logAt } from "./run-fleet.ts";
import { readJson } from "./run-overlap-file.ts";
import { Stopped } from "./run-step.ts";
import { headOf } from "./run-uncommitted.ts";
import { readGit, readRepo } from "./status-git.ts";
import { homeOf } from "./status-home.ts";

/** What an answer is about, as it is kept with it; empty when it proves nothing. */
export type Scope = Pick<KeptDecision, "contracts" | "commits">;

type About = Pick<KeptDecision, "feature" | "file"> & {
	/** What a yes proves. */
	readonly asks: KeptDecision["grants"];
	/** The files whose approval is asked, from the home of `.odin/` (run-step.ts). */
	readonly toApprove?: readonly string[] | undefined;
};

const FEATURES = ".odin/artifacts/features";

/** In the run's folder: the text of each contract, by its real path, when it was asked
    about last. */
const ASKED_FILE = "asked-contracts.json";

const folderOf = (root: AbsPath): string => logAt(readRepo(root), root).root;

const askedIn = (folder: string): { readonly [path: string]: unknown } => {
	try {
		return Object(readJson(join(folder, ASKED_FILE)));
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		throw new Stopped(
			`${why}; delete that file: nothing is lost but the text of an open question, which is then asked again`,
		);
	}
};

/** Keeps the text of the contracts that the developer is asked about now. */
export const rememberAsked = (
	root: AbsPath,
	{ contracts = {} }: Scope,
): void => {
	const folder = folderOf(root);
	const before = askedIn(folder);
	const isNew = Object.entries(contracts).some(
		([path, text]) => before[path] !== text,
	);
	if (!isNew) return;
	mkdirSync(folder, { recursive: true });
	const text = `${JSON.stringify({ ...before, ...contracts })}\n`;
	replaceFile(join(folder, ASKED_FILE), text);
};

/** `scope` with the text that its contracts have now. */
export const scopeNow = ({ contracts = {} }: Scope): Scope => ({
	contracts: Object.fromEntries(
		Object.keys(contracts).map((path) => [path, readFileSync(path, "utf-8")]),
	),
});

const contractsOf = (root: AbsPath, { toApprove = [] }: About): Scope => {
	const home = homeOf(readRepo(root)).root;
	const asked = askedIn(folderOf(root));
	const textOf = (path: string): string => {
		const before = asked[path];
		return typeof before === "string" && stillStands(before, path)
			? before
			: readFileSync(path, "utf-8");
	};
	const paths = toApprove
		.map((path) => resolve(home, path))
		.filter((path) => existsSync(path))
		.map(realPosix);
	return {
		contracts: Object.fromEntries(paths.map((path) => [path, textOf(path)])),
	};
};

/** The folder that all of `names` are in, with its last slash; "" for none. */
const folderAbove = (names: readonly string[]): string => {
	const [first = ""] = names;
	let end = first.lastIndexOf("/") + 1;
	while (
		end > 0 &&
		!names.every((name) => name.startsWith(first.slice(0, end)))
	)
		end = first.lastIndexOf("/", end - 2) + 1;
	return first.slice(0, end);
};

/** What the question adds so that nobody approves a file they were not told about, and a
    shorter way to say it, with the folder once. Both name every file whole. */
export const coversText = ({ contracts = {} }: Scope): readonly string[] => {
	const names = Object.keys(contracts).map((path) =>
		path.slice(path.lastIndexOf("/.odin/") + 1),
	);
	if (names.length === 0) return [""];
	const folder = folderAbove(names);
	const own = names.map((name) => name.slice(folder.length));
	return [
		`. A yes covers ${names.join(" and ")}`,
		...(names.length > 1 && folder !== ""
			? [`. A yes covers ${names.length} files in ${folder}: ${own.join(", ")}`]
			: []),
	];
};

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
export const tipOf = (root: AbsPath, path: string): readonly string[] => {
	const { build_branch: branch } = parseFrontmatter(
		readFileSync(path, "utf-8"),
	);
	if (!branch) return [];
	const ref = `refs/heads/${branch}^{commit}`;
	const run = readGit(root, ["rev-parse", "--verify", "--quiet", ref]);
	return run.ok ? [run.stdout.trim()] : [];
};

/** What the decision `about` in the worktree at `root` is about when its answer may prove
    `about.asks`. */
export const askedAbout = (root: AbsPath, about: About): Scope => {
	if (about.asks === null) return {};
	if (about.asks === "approve") return contractsOf(root, about);
	const head = headOf(root);
	const tips = slicesOf(root, about).flatMap((path) => tipOf(root, path));
	return { commits: [...new Set([...(head === null ? [] : [head]), ...tips])] };
};
