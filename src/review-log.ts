// review-log.ts: the packet lines of the review record (skills/_shared/review-record.mjs),
// written by `odin packet --mode candidate` and `odin fix-packet --mode candidate`: which
// contract, base and commit a packet is of, so that a report on it can be joined to them.
// The contract is named as the proof record names it: the slice file's one Test Contract
// that is no fix round (or the one `--slice` names), with contractHash of what it promises.
//
// A line that cannot be written is one diagnostic, `packet not recorded: <why>`: the
// packet itself is built, and its reviews then read as not on record.
//
// Importable: recordPacket, recordFixPacket.

import { readFileSync } from "node:fs";
import { reviewShard } from "../skills/_shared/review-record.mjs";
import { packetFacts } from "../skills/_shared/review-report.mjs";
import { appendShardLine } from "../skills/_shared/shard-line.mjs";
import {
	contractHash,
	contractSections,
} from "../skills/_shared/test-contract.mjs";
import { fixRoundsIn } from "./acceptance-fixes.ts";
import { gitProblem, runGit } from "./git.ts";
import type { Revisions } from "./packet-input.ts";
import type { AbsPath, Markdown, Rev, Slug } from "./packet-types.ts";

/** Appends a line of `fields` to the record of the worktree at `root`; null, or why it
    could not. */
const append = (
	root: AbsPath,
	fields: () => { readonly kind: string },
): string | null => {
	try {
		const run = runGit(root, [
			"rev-parse",
			"--path-format=absolute",
			"--show-toplevel",
			"--git-common-dir",
		]);
		if (!run.ok) throw new Error(gitProblem(run));
		const [top = "", common = ""] = run.stdout.trim().split(/\r?\n/);
		appendShardLine(reviewShard(common, top), {
			schema: 1,
			at: new Date().toISOString(),
			mode: "candidate",
			...fields(),
		});
		return null;
	} catch (error) {
		return `packet not recorded: ${error instanceof Error ? error.message : String(error)}`;
	}
};

/** The Test Contract of the slice file `text` that a review of it is of. */
const contractId = (text: Markdown, named: string | undefined): string => {
	const fixes = new Set(fixRoundsIn(text).map(({ id }) => id));
	const ids = contractSections(text).map(({ id }) => id);
	const own = ids.filter((id) => (named ? id === named : !fixes.has(id)));
	// `--slice` may give the file's id (`s1`), which names no contract.
	const [id, ...more] =
		own.length === 0 ? ids.filter((i) => !fixes.has(i)) : own;
	if (id === undefined || more.length > 0)
		throw new Error("the slice file has no one Test Contract");
	return id;
};

type Packet = {
	readonly root: AbsPath;
	readonly rendered: Markdown;
};

/** Records the candidate packet `rendered` of the slice file at `file`: null, or why it
    could not. */
export const recordPacket = (
	{ root, rendered }: Packet,
	slice: {
		readonly feature: Slug;
		readonly file: AbsPath;
		readonly named: string | undefined;
	},
	{ base, candidate }: Revisions,
): string | null =>
	append(root, () => {
		const text = readFileSync(slice.file, "utf-8");
		const id = contractId(text, slice.named);
		return {
			kind: "packet",
			feature: slice.feature,
			slice: id,
			contract: contractHash(text, id),
			base,
			commit: candidate,
			...packetFacts(rendered),
		};
	});

/** Records the fix packet `rendered`, of the full packet `full`, at `candidate`: null, or
    why it could not. */
export const recordFixPacket = (
	{ root, rendered }: Packet,
	full: Markdown,
	candidate: Rev,
): string | null =>
	append(root, () => {
		const run = runGit(root, [
			"rev-parse",
			"--verify",
			`${candidate}^{commit}`,
		]);
		if (!run.ok) throw new Error(gitProblem(run));
		return {
			kind: "fix-packet",
			commit: run.stdout.trim(),
			full_packet_sha256: packetFacts(full).packet_sha256,
			...packetFacts(rendered),
		};
	});
