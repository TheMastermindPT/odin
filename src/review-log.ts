// review-log.ts: the packet lines of the review record (skills/_shared/review-record.mjs),
// written by `odin packet --mode candidate` and `odin fix-packet --mode candidate`: which
// contract, base and commit a packet is of, so that a report on it can be joined to them.
// The contract is named as the proof record names it: the slice file's one Test Contract
// that is no fix round (or the one `--slice` names), with contractHash of what it promises.
//
// A line that cannot be written is one diagnostic, `packet not recorded: <why>`: the
// packet itself is built, and its reviews then read as not on record.
//
// An intent packet has a line of its own, in a folder of its own, with the hash of the text
// it shows: a night builds an unapproved contract only when the reviewers read the very
// text that stands there (run-contract-read.ts).
//
// Importable: recordPacket, recordFixPacket, recordIntent, reviewedText.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { intentShard, reviewShard } from "../skills/_shared/review-record.mjs";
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
import { normativeOf } from "./packet-writeset.ts";

/** Appends a line of `fields` to the shard of the worktree at `root`; null, or why it could
    not. */
const append = (
	root: AbsPath,
	shard: typeof reviewShard,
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
		appendShardLine(shard(common, top), {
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

/** The hash of what an intent packet shows of the slice file `text`: all that a reviewer
    judges, so any later change of it makes another one. */
export const reviewedText = (text: Markdown): string =>
	createHash("sha256").update(normativeOf(text)).digest("hex");

/** Records the intent packet `rendered` of the slice file at `file`: null, or why it could
    not. */
export const recordIntent = (
	{ root, rendered }: Packet,
	file: AbsPath,
): string | null =>
	append(root, intentShard, () => ({
		kind: "intent-packet",
		mode: "intent",
		text_sha256: reviewedText(readFileSync(file, "utf-8")),
		...packetFacts(rendered),
	}));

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
	append(root, reviewShard, () => {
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

/** Records the fix packet `rendered`, of the full packet `full`, for the fix from `prior`
    to `candidate` (full ids): null, or why it could not. */
export const recordFixPacket = (
	{ root, rendered }: Packet,
	full: Markdown,
	{ prior, candidate }: { readonly prior: Rev; readonly candidate: Rev },
): string | null =>
	append(root, reviewShard, () => ({
		kind: "fix-packet",
		commit: candidate,
		prior_commit: prior,
		full_packet_sha256: packetFacts(full).packet_sha256,
		...packetFacts(rendered),
	}));
