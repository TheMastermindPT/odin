// review-record.mjs: the review record, beside the proof record and by its append rule
// (shard-line.mjs): one JSON line per packet built for a slice's candidate review and per
// report a reviewer gave, in `<git-common-dir>/odin/proof/reviews/<wt-id>.jsonl`
// (`<wt-id>` is cycleShardId). A folder of its own, because an older odin reads an
// unknown `kind` in `proof/` as a broken line.
//
// A line is schema 1 and holds hashes, fixed words and counts, with the feature's and the
// contract's name; no finding text, no prompt, no path:
//   packet      `odin packet --mode candidate` (src/review-log.ts): `mode, feature, slice,
//               contract, base, commit` as the proof record names them, and `packet_sha256,
//               lines, last_line_sha256` (review-report.mjs packetFacts);
//   fix-packet  `odin fix-packet --mode candidate`: its `commit`, the `prior_commit` the fix
//               stands on, `full_packet_sha256` and the same facts of the fix packet;
//   review      hooks/record-review.mjs: `role, agent_id, via` (`hand-back` or `stop`), the
//               fields of the report's result line, `result` and `doubt` (reviewReport),
//               and `read` (readProof, or `unknown-packet` when no packet has its hash).
//
// A line that is none of these is never skipped in silence: it is a `doubt`, with why, and
// `until`, the latest time it can be of: that of the next good line of its file, else the
// file's last write. A folder or file that cannot be read is a doubt of any time.
//
// Importable: reviewShard, readReviewRecord, readOwnReviews, intentShard, readIntentPackets.

import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { cycleShardId } from "./cycles.mjs";

const SCHEMA = 1;

const reviewsFolder = (commonDir) =>
	join(commonDir, "odin", "proof", "reviews");

/** The shard of the worktree whose top level is `top`. */
export const reviewShard = (commonDir, top) =>
	join(reviewsFolder(commonDir), `${cycleShardId(top)}.jsonl`);

/** The same for the intent packets that `odin packet --mode intent` built there: `mode,
    text_sha256` (src/review-log.ts reviewedText) and the facts of the packet. Not beside
    the other lines, where an older odin would read a kind it does not know as a doubt. */
export const intentShard = (commonDir, top) =>
	join(
		commonDir,
		"odin",
		"proof",
		"intent-packets",
		`${cycleShardId(top)}.jsonl`,
	);

const isText = (v) => typeof v === "string";
const isTextOrNull = (v) => v === null || isText(v);
const isCount = (v) => Number.isInteger(v) && v >= 0;
const all = (test, ...values) => values.every(test);

const isPacket = (r) =>
	all(isText, r.packet_sha256, r.last_line_sha256) && isCount(r.lines);

const hasFacts = (r) => isPacket(r) && isText(r.commit);

const CHECKS = {
	"intent-packet": (r) => isPacket(r) && isText(r.text_sha256),
	packet: (r) =>
		hasFacts(r) && all(isText, r.feature, r.slice, r.contract, r.base),
	"fix-packet": (r) =>
		hasFacts(r) && all(isText, r.full_packet_sha256, r.prior_commit),
	review: (r) =>
		all(isText, r.role, r.via, r.read, r.result, r.inspection) &&
		all(isTextOrNull, r.agent_id, r.packet_sha256, r.mode, r.candidate) &&
		isTextOrNull(r.doubt) &&
		all(isCount, r.blockers, r.concerns, r.suggestions, r.needs_run),
};

const isRecord = (value) =>
	isText(value.at) &&
	!Number.isNaN(Date.parse(value.at)) &&
	Object.hasOwn(CHECKS, value.kind) &&
	CHECKS[value.kind](value);

/** The record in the line `text`, or why it is none. */
const parseLine = (text) => {
	let value;
	try {
		value = JSON.parse(text);
	} catch {
		return { why: "cannot be read" };
	}
	if (value?.schema > SCHEMA) return { why: "is from a newer odin" };
	return value?.schema === SCHEMA && isRecord(value)
		? { record: value }
		: { why: "cannot be read" };
};

/** The good lines and the doubts of the shard `file`. */
const readShard = (file) => {
	const stat = lstatSync(file);
	if (stat.isSymbolicLink()) throw new Error("it is a link");
	const read = readFileSync(file, "utf-8")
		.split("\n")
		.map((text, i) => ({ text, no: i + 1 }))
		.filter(({ text }) => text !== "")
		.map(({ text, no }) => ({ no, ...parseLine(text) }));
	const isGood = (line) => line.record !== undefined;
	const doubts = read.flatMap((line, i) => {
		if (isGood(line)) return [];
		const next = read.slice(i).find(isGood);
		return {
			why: `line ${line.no} of ${basename(file)} ${line.why}`,
			until: next === undefined ? stat.mtimeMs : Date.parse(next.record.at),
		};
	});
	return { records: read.filter(isGood).map((line) => line.record), doubts };
};

const lost = (what, error) => ({
	records: [],
	doubts: [
		{
			why: `cannot read ${what} (${error?.code ?? error?.message ?? error})`,
			until: Infinity,
		},
	],
});

/** The same for the shard of the worktree whose top level is `top` alone: what the reviewers
    of its own sessions reported. */
export const readOwnReviews = (commonDir, top) =>
	readOne(reviewShard(commonDir, top));

/** And its intent packets (intentShard). */
export const readIntentPackets = (commonDir, top) =>
	readOne(intentShard(commonDir, top));

/** The records of the one shard `file`; none when it is not there. */
const readOne = (file) => {
	try {
		return readShard(file);
	} catch (error) {
		return error?.code === "ENOENT"
			? { records: [], doubts: [] }
			: lost(file, error);
	}
};

/** Every shard of the record of the repository at `commonDir` (see the header), the
    records oldest first. No folder yet reads as nothing. */
export const readReviewRecord = (commonDir) => {
	const folder = reviewsFolder(commonDir);
	let names;
	try {
		names = readdirSync(folder).filter((name) => name.endsWith(".jsonl"));
	} catch (error) {
		return error?.code === "ENOENT"
			? { records: [], doubts: [] }
			: lost(folder, error);
	}
	const shards = names.sort().map((name) => {
		try {
			return readShard(join(folder, name));
		} catch (error) {
			return lost(name, error);
		}
	});
	return {
		records: shards
			.flatMap((shard) => shard.records)
			.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)),
		doubts: shards.flatMap((shard) => shard.doubts),
	};
};
