// drift.ts: `odin drift --slice-file <path> --base <rev> --candidate <rev>`: whether a
// candidate review round must run slice-verifier, read from git and the feature's slice
// files only. A judging command.
//
// The verifier must run when the candidate's patch (the feature's own `.odin/` files
// aside) does any of:
//   - outside-write-set: touches a file no entry of the slice's write-set allows
//     (packet-writeset.ts allows, the same write-set `odin packet` shows);
//   - predecessor-owned: touches a file the write-set of an earlier slice allows (a
//     slice file of the same feature with a lower number; that holds every accepted
//     predecessor, and more on purpose);
//   - export-changed: changes a name a code module exported at the base
//     (drift-exports.ts).
// Then it is `uncertain` (exit 1), `data.verifier: "run"`, one reason each. With none
// it is `acceptable` (exit 0), `data.verifier: "skip"`.
//
// It never skips when it cannot decide (degrade-distinguishes-broken): a slice file
// that cannot be read, a Test Contract that cannot be parsed, a write-set that lists no
// file (this slice's or an earlier one's), files git cannot list, or a revision git
// cannot read make it broken (exit 2), its summary `drift: cannot decide, run
// slice-verifier: <why>`.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseCall, requirePositionals } from "./args.ts";
import {
	type Command,
	type CommandResult,
	schema,
	UsageError,
} from "./contract.ts";
import { exportChanges } from "./drift-exports.ts";
import { locate, SLICE_FILE_NAME, verifyRevisions } from "./packet-input.ts";
import type { AbsPath, RepoPath } from "./packet-types.ts";
import {
	allows,
	changedFiles,
	contractOf,
	declaredWriteSet,
	isFeatureOwn,
	normativeOf,
	outsideWriteSet,
	trackedAt,
} from "./packet-writeset.ts";
import type { IsTracked } from "./packet-writeset-text.ts";

const USAGE = "odin drift --slice-file <path> --base <rev> --candidate <rev>";

const KINDS = [
	"outside-write-set",
	"predecessor-owned",
	"export-changed",
] as const;

type Reason = {
	readonly kind: (typeof KINDS)[number];
	readonly path: RepoPath;
	readonly detail: string;
};

type Slice = { readonly id: string; readonly writeSet: readonly RepoPath[] };

const STRINGS = schema.array(schema.string());

const DATA_SCHEMA = schema.object({
	verifier: schema.oneOfValues(["run", "skip"]),
	feature: schema.string(),
	slice_id: schema.string(),
	base: schema.string(),
	candidate: schema.string(),
	changed: STRINGS,
	reasons: schema.array(
		schema.object({
			kind: schema.oneOfValues(KINDS),
			path: schema.string(),
			detail: schema.string(),
		}),
	),
});

/** The write-set of the slice file `text` (id `id`); throws when it cannot be read. */
const sliceOf = (text: string, id: string, isTracked: IsTracked): Slice => {
	const contract = contractOf(text, id);
	if (contract.problem !== undefined)
		throw new Error(
			`slice ${id}: its Test Contract cannot be read (${contract.problem})`,
		);
	const read = declaredWriteSet(
		normativeOf(text),
		contract.behaviors,
		isTracked,
	);
	if (!read.listsFiles)
		throw new Error(`slice ${id}: its write-set lists no file`);
	return { id, writeSet: read.paths };
};

/** The slices of the feature folder holding `sliceAbs` with a lower number. */
const earlierSlices = (sliceAbs: AbsPath, isTracked: IsTracked): Slice[] => {
	const folder = dirname(sliceAbs);
	const number = (name: string) => Number(SLICE_FILE_NAME.exec(name)?.[1]);
	const own = number(sliceAbs.split("/").at(-1) ?? "");
	return readdirSync(folder)
		.filter((name) => SLICE_FILE_NAME.test(name) && number(name) < own)
		.sort()
		.map((name) => {
			const id = SLICE_FILE_NAME.exec(name)?.[2] ?? name;
			const text = readFileSync(join(folder, name), "utf-8");
			try {
				return sliceOf(text.replace(/\r\n/g, "\n"), id, isTracked);
			} catch (error) {
				const why = error instanceof Error ? error.message : String(error);
				throw new Error(`earlier ${why}`);
			}
		});
};

const predecessorReasons = (
	changed: readonly RepoPath[],
	earlier: readonly Slice[],
): Reason[] =>
	changed.flatMap((path) => {
		const owners = earlier
			.filter((s) => s.writeSet.some((entry) => allows(entry, path)))
			.map((s) => s.id);
		if (owners.length === 0) return [];
		const detail =
			owners.length === 1
				? `earlier slice ${owners[0]} owns it`
				: `earlier slices ${owners.join(", ")} own it`;
		return [{ kind: "predecessor-owned" as const, path, detail }];
	});

type Options = {
	readonly sliceFile: string;
	readonly base: string;
	readonly candidate: string;
};

/** The value of the required option `name`; throws a UsageError when it is missing. */
const required = (
	values: { readonly [name: string]: string | boolean | undefined },
	name: string,
): string => {
	const value = values[name];
	if (typeof value !== "string" || value === "")
		throw new UsageError(`--${name} is required`);
	return value;
};

const parseOptions = (args: readonly string[]): Options => {
	const { values, positionals } = parseCall(args, {
		"slice-file": { type: "string" },
		base: { type: "string" },
		candidate: { type: "string" },
	});
	requirePositionals(positionals, 0, "nothing");
	return {
		sliceFile: required(values, "slice-file"),
		base: required(values, "base"),
		candidate: required(values, "candidate"),
	};
};

/** The reasons to run the verifier, and what they were read from; throws when it
    cannot decide. */
const decide = (options: Options, cwd: AbsPath) => {
	const located = locate(options.sliceFile, cwd);
	const { root, feature } = located;
	const revisions = verifyRevisions(root, options.base, options.candidate);
	const notes: string[] = [];
	const isTracked = trackedAt(
		root,
		[revisions.base, revisions.candidate],
		notes,
	);
	const id = located.fileSliceId;
	const own = sliceOf(located.slice.text, id, isTracked);
	const earlier = earlierSlices(located.slice.abs, isTracked);
	if (notes.length) throw new Error(notes.join("; "));
	const changed = changedFiles(root, revisions.base, revisions.candidate)
		.map((f) => f.path)
		.filter((path) => !isFeatureOwn(feature, path));
	const reasons: Reason[] = [
		...outsideWriteSet(own.writeSet, changed).map((path) => ({
			kind: "outside-write-set" as const,
			path,
			detail: `no write-set entry of ${id} allows it`,
		})),
		...predecessorReasons(changed, earlier),
		...exportChanges(root, revisions, changed).map((c) => ({
			kind: "export-changed" as const,
			...c,
		})),
	];
	return { feature, id, revisions, changed, reasons };
};

type Found = ReturnType<typeof decide>;

/** The ok result of a decision: skip with no reason, else run. */
const resultOf = (found: Found): CommandResult => {
	const { reasons } = found;
	const data = {
		feature: found.feature,
		slice_id: found.id,
		base: found.revisions.base,
		candidate: found.revisions.candidate,
		changed: found.changed,
		reasons,
	};
	if (reasons.length === 0)
		return {
			status: "ok",
			exitCode: 0,
			verdict: "acceptable",
			summary: "drift: none, slice-verifier may be skipped this round",
			data: { verifier: "skip", ...data },
		};
	const listed = reasons.map((r) => `${r.path} (${r.kind})`).join(", ");
	return {
		status: "ok",
		exitCode: 1,
		verdict: "uncertain",
		summary: `drift: ${reasons.length} reason(s), run slice-verifier: ${listed}`,
		data: { verifier: "run", ...data },
	};
};

const run = (args: readonly string[], cwd: AbsPath): CommandResult => {
	const options = parseOptions(args);
	try {
		return resultOf(decide(options, cwd));
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		return {
			status: "broken",
			summary: `drift: cannot decide, run slice-verifier: ${why}`,
		};
	}
};

export const driftCommand: Command = {
	name: "drift",
	summary:
		"Say whether a candidate review round must run slice-verifier: the patch leaves the slice's write-set, touches an earlier slice's files, or changes an exported name. Broken (run it) when it cannot decide.",
	usage: USAGE,
	judges: true,
	dataSchema: DATA_SCHEMA,
	run: (args, { cwd }) => run(args, cwd),
};
