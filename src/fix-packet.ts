// fix-packet.ts: `odin fix-packet --mode intent|candidate --full <path> --findings <path>
// (--prior <rev> --candidate <rev> | --prior-packet <path>) [--out <path>]`: the packet
// artifact-code-reviewer reads in round 2 or later of a review stage
// (artifact-review-dispatch.md section 1). An action command (no verdict).
//
// The fix packet has four sections, in order: the fix patch (candidate mode: the code
// `prior..candidate` changes; intent mode: the diff of the prior round's full packet and
// this round's), the lines outside the fix that name a declaration it changed (candidate
// mode only), a pointer to this round's full packet (`--full`), and last the prior
// findings the fix claims to address: the rows of `--findings` whose resolution says
// fixed. The reviewer forms its own view from the first three before it reads them.
//
// `data.packet` is `fix` (written to `--out`) or `full`: send the full blind packet
// instead, `data.why` saying why. It is `full` when no prior finding is marked fixed,
// when the fix touches a file no fixed finding cites (the fix reaches code no reviewer
// pointed at, so the reviewer reads all of it), or when the fix packet would be over 60%
// of the full packet: a fix packet that large saves too little to give up a blind read
// (the same 60% at which the option is reverted). `full_bytes`, `fix_bytes` and `ratio`
// record the sizes either way, `fix_bytes` and `ratio` null when no fix packet was built.
// An intent fix touches every backticked path that could name a repository file, a new
// one included; a decimal, a module or behavior id, a path through `..`, outside the
// repository or under `.odin/` is none. A
// findings table with no resolution or triage column, or one marking no row fixed, adds a
// `warning:` diagnostic, so a fallback to the full packet is never silent.
// A candidate fix packet written to `--out` is put on the review record (review-log.ts)
// with the hash of its full packet, whose review it stands for.
// An input that cannot be read is broken (exit 2), its summary `fix-packet: cannot
// build, send the full packet: <why>`, never a fix packet (degrade-distinguishes-broken).

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { foundPath } from "../skills/_shared/main-checkout.mjs";
import { parseCall, requirePositionals } from "./args.ts";
import {
	type Command,
	type CommandResult,
	schema,
	UsageError,
} from "./contract.ts";
import {
	callerLines,
	changedCode,
	changedNames,
	citedPaths,
	codePatch,
	type Fixed,
	fileDiff,
	fixedFindings,
	fixedWarnings,
	isCited,
	repoAt,
	touchedInText,
} from "./fix-packet-parts.ts";
import { gitTop } from "./git.ts";
import { verifyCommit } from "./packet-input.ts";
import type { AbsPath } from "./packet-types.ts";
import { recordFixPacket } from "./review-log.ts";

const USAGE =
	"odin fix-packet --mode intent|candidate --full <path> --findings <path> (--prior <rev> --candidate <rev> | --prior-packet <path>) [--out <path>]";

const MAX_RATIO = 0.6;

const NUMBER_OR_NULL = schema.oneOf(schema.number(), schema.null());

const DATA_SCHEMA = schema.object(
	{
		packet: schema.oneOfValues(["fix", "full"]),
		why: schema.string(),
		mode: schema.oneOfValues(["intent", "candidate"]),
		full_bytes: schema.integer(),
		fix_bytes: schema.oneOf(schema.integer(), schema.null()),
		ratio: NUMBER_OR_NULL,
		changed: schema.array(schema.string()),
		findings: schema.integer(),
		packet_path: schema.string(),
		packet_sha256: schema.string(),
	},
	[
		"packet",
		"why",
		"mode",
		"full_bytes",
		"fix_bytes",
		"ratio",
		"changed",
		"findings",
	],
);

type Options = {
	readonly mode: "intent" | "candidate";
	readonly full: string;
	readonly findings: string;
	readonly prior?: string;
	readonly candidate?: string;
	readonly priorPacket?: string;
	readonly out?: string;
};

const OPTIONS = {
	mode: { type: "string" },
	full: { type: "string" },
	findings: { type: "string" },
	prior: { type: "string" },
	candidate: { type: "string" },
	"prior-packet": { type: "string" },
	out: { type: "string" },
} as const;

type Values = { readonly [name: string]: string | boolean | undefined };

const required = (values: Values, name: string): string => {
	const value = values[name];
	if (typeof value !== "string" || value === "")
		throw new UsageError(`--${name} is required`);
	return value;
};

const optional = (values: Values, name: string): string | undefined => {
	const value = values[name];
	return typeof value === "string" ? value : undefined;
};

const parseOptions = (args: readonly string[]): Options => {
	const { values, positionals } = parseCall(args, OPTIONS);
	requirePositionals(positionals, 0, "nothing");
	const mode = required(values, "mode");
	if (mode !== "intent" && mode !== "candidate")
		throw new UsageError(`--mode must be intent or candidate, not ${mode}`);
	if (mode === "candidate") {
		required(values, "prior");
		required(values, "candidate");
	} else required(values, "prior-packet");
	return {
		mode,
		full: required(values, "full"),
		findings: required(values, "findings"),
		prior: optional(values, "prior"),
		candidate: optional(values, "candidate"),
		priorPacket: optional(values, "prior-packet"),
		out: optional(values, "out"),
	};
};

/** `options` with the files it reads found (main-checkout.mjs foundPath). */
const withFiles = (options: Options, cwd: AbsPath): Options => ({
	...options,
	full: foundPath(options.full, cwd),
	findings: foundPath(options.findings, cwd),
	priorPacket: options.priorPacket && foundPath(options.priorPacket, cwd),
});

/** The fix patch, what it touches, and its caller lines. */
type Fix = {
	readonly patch: string;
	readonly changed: readonly string[];
	readonly callers: readonly string[] | null;
	/** The full ids of the commits the fix is between; null for an intent fix. */
	readonly revs: { readonly prior: string; readonly candidate: string } | null;
};

const candidateFix = (options: Options, cwd: AbsPath): Fix => {
	const root = gitTop(cwd);
	const prior = verifyCommit(root, options.prior ?? "", "prior");
	const candidate = verifyCommit(root, options.candidate ?? "", "candidate");
	const changed = changedCode(root, prior, candidate);
	const revs = { prior, candidate };
	const names = changedNames(codePatch(root, revs, changed, 0));
	return {
		revs,
		patch: codePatch(root, revs, changed),
		changed,
		callers: callerLines(root, candidate, names, changed),
	};
};

const intentFix = (options: Options, cwd: AbsPath): Fix => {
	const patch = fileDiff(cwd, options.priorPacket ?? "", options.full);
	const repo = repoAt(gitTop(cwd));
	const changed = touchedInText(patch, repo);
	return { patch, changed, callers: null, revs: null };
};

/** A code fence longer than any run of backticks in `text`. */
const fenceFor = (text: string): string => {
	const longest = Math.max(
		2,
		...(text.match(/`+/g) ?? []).map((run) => run.length),
	);
	return "`".repeat(longest + 1);
};

const callersBody = (callers: readonly string[] | null): string => {
	if (callers === null)
		return "not applicable: an intent fix changes a brief, not code";
	if (callers.length === 0) return "none found";
	return [
		"Lines outside the fix that name a declaration it changed (word match):",
		"",
		...callers.map((c) => `- ${c}`),
	].join("\n");
};

type Full = { readonly given: string; readonly text: string };

const sha256 = (text: string): string =>
	createHash("sha256").update(text).digest("hex");

const render = (options: Options, fix: Fix, full: Full, fixed: Fixed) => {
	const fence = fenceFor(fix.patch);
	const bytes = Buffer.byteLength(full.text);
	const { revs } = fix;
	const identity =
		revs === null
			? ""
			: `candidate_revision: \`${revs.candidate}\`; the fix is what changed since \`${revs.prior}\`.\n\n`;
	return `# Fix review packet (${options.mode})

${identity}Read sections 1 to 3 and write down your own view of what the fix breaks before you read section 4. Then check each prior finding, and report any other defect the fix brings.

## 1. Fix patch

Touches: ${fix.changed.map((p) => `\`${p}\``).join(", ") || "no file"}.

${fence}diff
${fix.patch.trimEnd()}
${fence}

## 2. Direct callers

${callersBody(fix.callers)}

## 3. The full packet

This round's full packet is \`${full.given}\` (${bytes} bytes, sha256 \`${sha256(full.text)}\`). Open it only for what the fix raises: the contract a hunk changes, or the Developer Context.

## 4. Prior findings the fix claims to address (read last)

Read these only after you formed your own view. A finding here is a claim to check, not a result. In your report name each by its row number, without its level.

${fixed.table}
`;
};

type Decision = {
	readonly packet: "fix" | "full";
	readonly why: string;
	readonly rendered: string | null;
};

const decideOn = (
	options: Options,
	fix: Fix,
	full: Full,
	findingsText: string,
): { decision: Decision; fixed: Fixed } => {
	const fixed = fixedFindings(findingsText);
	const full_ = (why: string): Decision => ({
		packet: "full",
		why,
		rendered: null,
	});
	if (fixed.rows === 0)
		return { fixed, decision: full_("no prior finding is marked fixed") };
	const cited = citedPaths(fixed.table);
	const uncited = fix.changed.filter((p) => !isCited(p, cited));
	if (uncited.length)
		return {
			fixed,
			decision: full_(
				`the fix touches files no fixed prior finding cites: ${uncited.join(", ")}`,
			),
		};
	const rendered = render(options, fix, full, fixed);
	const ratio = Buffer.byteLength(rendered) / Buffer.byteLength(full.text);
	if (ratio > MAX_RATIO)
		return {
			fixed,
			decision: {
				packet: "full",
				why: `the fix packet would be ${Math.round(ratio * 100)}% of the full packet, over 60%`,
				rendered,
			},
		};
	return {
		fixed,
		decision: {
			packet: "fix",
			why: "the fix touches only files the fixed prior findings cite",
			rendered,
		},
	};
};

const build = (options: Options, cwd: AbsPath) => {
	const at = (given: string) => resolve(cwd, given);
	const full = {
		given: options.full,
		text: readFileSync(at(options.full), "utf-8"),
	};
	const findingsText = readFileSync(at(options.findings), "utf-8");
	const fix =
		options.mode === "candidate"
			? candidateFix(options, cwd)
			: intentFix(options, cwd);
	const { decision, fixed } = decideOn(options, fix, full, findingsText);
	const fullBytes = Buffer.byteLength(full.text);
	const fixBytes =
		decision.rendered === null ? null : Buffer.byteLength(decision.rendered);
	return {
		decision,
		full,
		revs: fix.revs,
		warnings: fixedWarnings(fixed),
		data: {
			packet: decision.packet,
			why: decision.why,
			mode: options.mode,
			full_bytes: fullBytes,
			fix_bytes: fixBytes,
			ratio:
				fixBytes === null
					? null
					: Math.round((fixBytes / fullBytes) * 100) / 100,
			changed: [...fix.changed],
			findings: fixed.rows,
		},
	};
};

/** Writes a fix packet to --out; returns its path and SHA-256. */
const written = (options: Options, cwd: AbsPath, rendered: string) => {
	if (!options.out) return {};
	const path = resolve(cwd, options.out);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, rendered);
	return {
		packet_path: path.replaceAll("\\", "/"),
		packet_sha256: sha256(rendered),
	};
};

/** Puts a candidate fix packet on the review record: the diagnostic when it could not.
    Without --out nobody gets the packet, so there is nothing to record. */
const recorded = (
	{ out }: Options,
	cwd: AbsPath,
	rendered: string,
	{ full, revs }: ReturnType<typeof build>,
): string[] => {
	if (revs === null || !out) return [];
	const packet = { root: gitTop(cwd), rendered };
	const problem = recordFixPacket(packet, full.text, revs);
	return problem === null ? [] : [problem];
};

const run = (args: readonly string[], cwd: AbsPath): CommandResult => {
	const options = withFiles(parseOptions(args), cwd);
	let built: ReturnType<typeof build>;
	try {
		built = build(options, cwd);
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		return {
			status: "broken",
			summary: `fix-packet: cannot build, send the full packet: ${why}`,
		};
	}
	const { decision, data, warnings } = built;
	const isSent = decision.packet === "fix" && decision.rendered !== null;
	const rendered = isSent ? (decision.rendered ?? "") : "";
	const out = isSent ? written(options, cwd, rendered) : {};
	const unrecorded = isSent ? recorded(options, cwd, rendered, built) : [];
	return {
		status: "ok",
		exitCode: 0,
		summary: `fix-packet ${options.mode}: ${decision.packet} (${decision.why})`,
		data: { ...data, ...out },
		diagnostics: [...warnings, ...unrecorded],
	};
};

export const fixPacketCommand: Command = {
	name: "fix-packet",
	summary:
		"Build artifact-code-reviewer's packet for round 2 or later of a review stage: the fix patch, its callers, the full packet's path and the fixed prior findings last; or say to send the full blind packet.",
	usage: USAGE,
	judges: false,
	dataSchema: DATA_SCHEMA,
	run: (args, { cwd }) => run(args, cwd),
};
