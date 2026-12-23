// slice-passed.ts: whether the fast lane goes on past a built slice before the developer
// accepts it, as far as `odin status` can tell without running preflight's check, and the
// lane its documents say. The scope document's `lane:`, the slice's `lane:` when present
// and its `Lane:` line must all say fast; a missing or unreadable one is not fast. `odin
// next` (next-read.ts) adds the lane of the range itself.
//
// A slice is passed only when the proof record shows it proven: its one Test Contract has
// a passing preflight, and at that commit a proven run for every behavior that owes one.
// Anything else (several contracts, a record that cannot be read) is not passed, so status
// names the built slice, never the next one.
//
// Importable: docAt, laneSaid, isSaidFast, isPassedIn, Doc.

import { readFileSync } from "node:fs";
import { splitFrontmatter } from "../skills/_shared/frontmatter.mjs";
import {
	type ContractBehavior,
	contractHash,
	contractSections,
	parseTestContract,
} from "../skills/_shared/test-contract.mjs";
import type { AbsPath } from "./packet-types.ts";
import { type Run, readProof } from "./proof-read.ts";
import { PROVEN } from "./proof-show.ts";

/** A markdown document read: its frontmatter fields and body; null when unreadable. */
export type Doc = {
	readonly fm: { readonly [field: string]: string };
	readonly body: string;
};

/** The document at `abs`, or null when it cannot be read. */
export const docAt = (abs: string): Doc | null => {
	try {
		return splitFrontmatter(readFileSync(abs, "utf-8").replace(/^\uFEFF/, ""));
	} catch {
		return null;
	}
};

const LANE_LINE = /^[\s>*_-]*Lane[*_]*\s*:[\s*_]*([A-Za-z]+)/m;

/** Each signal of `slice` under the scope document `scope`, as `<signal>: <lane>`. */
export const laneSaid = (scope: Doc | null, slice: Doc | null): string[] => {
	const from = [`intent lane: ${scope?.fm.lane ?? "missing"}`];
	if (slice?.fm.lane !== undefined) from.push(`slice lane: ${slice.fm.lane}`);
	const line = slice === null ? null : LANE_LINE.exec(slice.body);
	from.push(`slice Lane: line: ${line?.[1]?.toLowerCase() ?? "missing"}`);
	return from;
};

/** True when every signal says fast. */
export const isSaidFast = (from: readonly string[]): boolean =>
	from.every((f) => f.endsWith(": fast"));

/** True when `runs` prove `behavior`, or it is a plain pin, which owes no proof. */
const isShown = (behavior: ContractBehavior, runs: readonly Run[]): boolean => {
	const { id, pin, refactorPin } = behavior;
	if (pin && !refactorPin) return true;
	const kind = refactorPin ? "pin" : "red";
	return runs
		.filter((run) => run.behaviour === id && run.kind === kind)
		.some((run) => run.state === PROVEN.text);
};

/** True when the proof record of `root` shows the contract in `text` proven. */
const isProven = (root: AbsPath, feature: string, text: string): boolean => {
	const ids = contractSections(text).map((section) => section.id);
	const proof = readProof(root);
	if (ids.length !== 1 || "broken" in proof) return false;
	const slice = ids.join();
	const hash = contractHash(text, slice);
	const name = { feature, slice, hash, isShared: false };
	const [newest] = proof.preflightsOf(name);
	if (newest === undefined) return false;
	const at = { ...name, commit: newest.commit };
	if (proof.preflightAt(at)?.verdict !== "acceptable") return false;
	const runs = proof.runsAt(at);
	return parseTestContract(text, slice).behaviors.every((b) =>
		isShown(b, runs),
	);
};

/** The slice file and the intent of its feature, both absolute, in the worktree `root`. */
type Built = {
	readonly root: AbsPath;
	readonly feature: string;
	readonly intent: AbsPath;
	readonly file: AbsPath;
};

/** Whether the fast lane goes on past the built slice (see the header). */
export const isPassedIn = ({ root, feature, intent, file }: Built): boolean => {
	if (!isSaidFast(laneSaid(docAt(intent), docAt(file)))) return false;
	try {
		return isProven(root, feature, readFileSync(file, "utf-8"));
	} catch {
		return false;
	}
};
