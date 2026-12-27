// packet.ts — `odin packet --mode build|intent|candidate --slice-file <path> [--slice <id>]
// [--base <rev>] [--candidate <rev>] [--patch <path>] [--evidence <path>]...
// [--graph <json>] [--out <path>]`: the one Markdown document every reviewer of a slice
// receives (docs/design/w1-cli-and-slices.md section 4). An action command (no verdict):
// exit 0 ok, exit 2 broken with data null. `--mode scout [--trigger <reason>]
// [--seam-fit <line>] [--do-not-read <path>]...` builds the mechanism scout's
// problem-only packet instead (packet-scout.ts), and `data.model` and `next` name the model
// `models.mechanism_scout` of .odin/config.json gives the scout (null: the agent's own);
// everything below is the review packet.
//
// `data.rendered` is the packet, byte-identical for the same call on the same
// repository state: no time, and no path outside the repository except the canonical
// repository path itself and paths as the caller gave them. Eight sections, in order:
// identity and bindings; slice contract; intent excerpt; guardrails; known impact;
// already rejected; evidence and deterministic checks; Developer Context (read last). A
// section or part of one that cannot be built says `not available: <why>` and adds a
// diagnostic; section 7 outside candidate mode says `none (pre-build)`.
//
// Decisions (brief "decide" points):
// - The slice id is --slice, else the file name's (`01-s1.md` -> `s1`).
// - Section 2 leaves out `## Developer Context` (section 8) and `## TDD Evidence
//   (implement)`: before the build it is empty, and at the candidate it is the
//   implementer's record, shown in section 7 beside the other evidence.
// - A missing intent.md is not broken: section 3 is `not available` with a diagnostic,
//   since the slice contract alone is still reviewable.
// - A slice file outside `.odin/artifacts/features/<slug>/slices/` is broken (flat
//   briefs are not packeted in W1).
// - In candidate mode a missing or unreadable --patch, an empty one while base..candidate
//   changes files, an unknown revision, a candidate equal to its base, a base that is not
//   an ancestor of the candidate, a missing evidence file or a prior review report as
//   evidence is broken.
// - The repository under review (repository_path; rules, lane thresholds, history) is the
//   cwd's worktree when it shares the feature's repository, though the slice file may
//   live in the main checkout (`.odin/` gitignored in a linked worktree).
// - --candidate, --patch and --evidence in another mode is a usage error.
// - An optional root GLOSSARY.md is shown in section 4 of every mode (packet-glossary.ts);
//   one that is there but is no readable file (a dangling link, a folder) is broken.
// - `--for-cross` (any mode; a no-op in scout mode, already repository-relative) is a
//   packet for a model elsewhere: no absolute path at all. repository_path is `.`,
//   workflow_path is repository-relative or left out, a --patch, --evidence or --graph
//   outside the repository is shown by its file name, and a found file outside it (a
//   slice or approved copy in the main checkout) relative to that checkout.
// - `--for-cross` (every mode, scout included) also runs the rendered packet through
//   the pre-send gate (cross-gate.ts gatePacket: secret rules, personal paths,
//   ODIN_PRIVATE_TERMS) before it is printed or written. A hit is broken (exit 2, data
//   null) with each hit as `gate: {file, line, rule_id}` only, never the matched text;
//   nothing goes to stdout and nothing is written to --out. Without the flag nothing
//   is gated.
// - A candidate packet is put on the review record (review-log.ts), so that the reports on
//   it can be joined to its commit and contract, and an intent packet so that they can be
//   joined to the text they are of; not one built with `--for-cross`. When it
//   cannot be, a `packet not recorded:` diagnostic says why.

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { foundPath } from "../skills/_shared/main-checkout.mjs";
import { AGENT_MODELS } from "../skills/_shared/odin-config.mjs";
import { fillContext, type Need } from "./call-context.ts";
import {
	type Command,
	type CommandResult,
	type JsonSchema,
	schema,
} from "./contract.ts";
import { gatePacket } from "./cross-gate.ts";
import {
	evidenceSection,
	guardrailsSection,
	impactSection,
	rejectedSection,
} from "./packet-checks.ts";
import { readSliceDecisions } from "./packet-decisions.ts";
import { readEvidenceFiles } from "./packet-evidence.ts";
import { GLOSSARY_SCHEMA, readGlossary } from "./packet-glossary.ts";
import {
	absolutePath,
	displayPath,
	locate,
	MODES,
	type PacketCall,
	type PacketOptions,
	type Patch,
	parsePacketArgs,
	type Revisions,
	readPatch,
	runGitHead,
	verifyCommit,
	verifyRevisions,
} from "./packet-input.ts";
import {
	type BuiltSection,
	type PacketModel,
	SECTION_STATUSES,
} from "./packet-model.ts";
import { KINDS } from "./packet-rejected-sources.ts";
import { type ScoutData, scoutPacket } from "./packet-scout.ts";
import {
	contractSection,
	developerContextSection,
	identitySection,
	intentSection,
} from "./packet-sections.ts";
import type { AbsPath, GivenPath, Markdown, Rev } from "./packet-types.ts";
import {
	type ChangedFile,
	changedFiles,
	contractOf,
	declaredWriteSet,
	isConcrete,
	isFeatureOwn,
	normativeOf,
	trackedAt,
} from "./packet-writeset.ts";
import { recordIntent, recordPacket } from "./review-log.ts";

const USAGE =
	"odin packet --mode build|intent|candidate|scout --slice-file <path> [--slice <id>] [--base <rev>] [--candidate <rev>] [--patch <path>] [--evidence <path>]... [--graph <json>] [--trigger <reason>] [--seam-fit <line>] [--do-not-read <path>]... [--for-cross] [--out <path>]";

const LIST = schema.array(schema.string());
const status = (extra: { readonly [name: string]: JsonSchema } = {}) =>
	schema.object({ status: schema.oneOfValues(SECTION_STATUSES), ...extra });

const REJECTED_ENTRY = schema.object({
	path: schema.string(),
	line: schema.oneOf(schema.integer(), schema.null()),
	kind: schema.oneOfValues(KINDS),
	claim: schema.string(),
	reason: schema.string(),
	source: schema.string(),
	freshness: schema.string(),
});

const DATA_SCHEMA = schema.object(
	{
		mode: schema.oneOfValues(MODES),
		feature: schema.string(),
		slice_id: schema.string(),
		packet_bytes: schema.integer(),
		packet_sha256: schema.string(),
		packet_path: schema.string(),
		sections: schema.object({
			identity: status(),
			contract: status({ behaviors: LIST, tdd_exempt: schema.integer() }),
			intent: status({
				bytes: schema.oneOf(schema.integer(), schema.null()),
				excerpt_bytes: schema.oneOf(schema.integer(), schema.null()),
				left_out: schema.oneOf(
					schema.object({
						decisions: LIST,
						sections: schema.oneOf(LIST, schema.null()),
						section_count: schema.integer(),
					}),
					schema.null(),
				),
			}),
			guardrails: status({
				write_set: LIST,
				out_of_scope: LIST,
				glossary: GLOSSARY_SCHEMA,
			}),
			impact: status({ touched: LIST }),
			rejected: status({
				entries: schema.array(REJECTED_ENTRY),
				more: schema.integer(),
			}),
			evidence: status({ paths: LIST }),
			developer_context: status(),
		}),
		rendered: schema.string(),
	},
	[
		"mode",
		"feature",
		"slice_id",
		"packet_bytes",
		"packet_sha256",
		"sections",
		"rendered",
	],
);

const SCOUT_DATA_SCHEMA = schema.object(
	{
		mode: schema.constant("scout"),
		feature: schema.string(),
		slice_id: schema.string(),
		base: schema.oneOf(schema.string(), schema.null()),
		seam: LIST,
		do_not_read: LIST,
		model: schema.oneOf(schema.oneOfValues(AGENT_MODELS), schema.null()),
		packet_bytes: schema.integer(),
		packet_sha256: schema.string(),
		packet_path: schema.string(),
		rendered: schema.string(),
	},
	[
		"mode",
		"feature",
		"slice_id",
		"base",
		"seam",
		"do_not_read",
		"model",
		"packet_bytes",
		"packet_sha256",
		"rendered",
	],
);

/** The commit history is read from outside candidate mode: --base, else HEAD (null in a
    repository with no commit yet). */
const historyRevOf = (options: PacketOptions, root: AbsPath): Rev | null =>
	options.base === undefined
		? runGitHead(root)
		: verifyCommit(root, options.base, "base");

type CandidateInputs = {
	readonly revisions: Revisions | null;
	readonly patch: Patch | null;
	readonly changed: readonly ChangedFile[] | null;
};

const NO_CANDIDATE: CandidateInputs = {
	revisions: null,
	patch: null,
	changed: null,
};

/** The verified revisions, the patch and the changed files of a candidate-mode call
    (all null in another mode); throws on a broken one, including an empty --patch while
    base..candidate changes files: every reviewer would read a diff that hides the whole
    change. */
const candidateInputs = (
	options: PacketOptions,
	root: AbsPath,
	cwd: AbsPath,
): CandidateInputs => {
	if (options.mode !== "candidate") return NO_CANDIDATE;
	const revisions = verifyRevisions(
		root,
		options.base ?? "",
		options.candidate ?? "",
	);
	const patch = readPatch(root, options.patch ?? "", cwd, options.forCross);
	const changed = changedFiles(root, revisions.base, revisions.candidate);
	if (patch.bytes === 0 && changed.length > 0)
		throw new Error(
			`--patch ${patch.display} is empty, but base..candidate changes ${changed.length} file(s)`,
		);
	return { revisions, patch, changed };
};

/** Everything the sections are built from; throws on a broken call. */
const buildModel = (
	options: PacketOptions,
	cwd: AbsPath,
	notes: string[],
): PacketModel => {
	const located = locate(options.sliceFile, cwd, options.forCross);
	const { root } = located;
	const sliceId = options.slice ?? located.fileSliceId;
	const normative = normativeOf(located.slice.text);
	const contract = contractOf(located.slice.text, sliceId);
	const { revisions, patch, changed } = candidateInputs(options, root, cwd);
	const historyRev = revisions ? revisions.base : historyRevOf(options, root);
	const writeSetRead = declaredWriteSet(
		normative,
		contract.behaviors,
		trackedAt(root, [historyRev, revisions?.candidate ?? historyRev], notes),
	);
	const writeSet = writeSetRead.paths;
	const graphAbs = options.graph && absolutePath(options.graph, cwd);
	return {
		options,
		located,
		sliceId,
		normative,
		contract,
		revisions,
		historyRev,
		patch,
		evidence: readEvidenceFiles(root, options.evidence, cwd, options.forCross),
		graph: graphAbs
			? {
					abs: graphAbs,
					display: displayPath(
						root,
						options.graph ?? "",
						graphAbs,
						options.forCross,
					),
				}
			: null,
		writeSet,
		writeSetRead,
		changed,
		touched: changed
			? changed
					.map((f) => f.path)
					.filter((p) => !isFeatureOwn(located.feature, p))
			: writeSet.filter(isConcrete),
		glossary: readGlossary(root),
		decisions: readSliceDecisions(located, notes),
	};
};

const SECTION_KEYS = [
	"identity",
	"contract",
	"intent",
	"guardrails",
	"impact",
	"rejected",
	"evidence",
	"developer_context",
] as const;

const BUILDERS = [
	identitySection,
	contractSection,
	intentSection,
	guardrailsSection,
	impactSection,
	rejectedSection,
	evidenceSection,
	developerContextSection,
] as const satisfies readonly ((m: PacketModel, n: string[]) => BuiltSection)[];

/** The packet Markdown of built `sections`. */
const render = (model: PacketModel, sections: readonly BuiltSection[]) => {
	const head = `# Review packet: ${model.located.feature} / ${model.sliceId} (${model.options.mode})`;
	const parts = sections.map((s) => `## ${s.title}\n\n${s.body.trimEnd()}\n`);
	return `${head}\n\n${parts.join("\n")}`;
};

/** Writes the packet to --out; returns its canonical path. */
const writeOut = (
	out: GivenPath,
	cwd: AbsPath,
	rendered: Markdown,
): AbsPath => {
	const path = absolutePath(out, cwd);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, rendered);
	return path;
};

/** Puts a candidate or intent packet on the review record (review-log.ts), but none for a
    model elsewhere: why it could not, or null. */
const recordOf = (
	{ options, located, revisions }: PacketModel,
	rendered: Markdown,
): string | null => {
	if (options.forCross) return null;
	const { root, feature, slice } = located;
	if (options.mode === "intent")
		return recordIntent({ root, rendered }, slice.abs);
	if (revisions === null) return null;
	return recordPacket(
		{ root, rendered },
		{ feature, file: slice.abs, named: options.slice },
		revisions,
	);
};

/** The review packet of a build, intent or candidate call, and its data. */
const reviewPacket = (
	options: PacketOptions,
	cwd: AbsPath,
	notes: string[],
) => {
	const model = buildModel(options, cwd, notes);
	const built = BUILDERS.map((builder) => builder(model, notes));
	const sections = Object.fromEntries(
		SECTION_KEYS.map((key, i) => [
			key,
			{ status: built[i]?.status, ...built[i]?.data },
		]),
	);
	const rendered = render(model, built);
	return {
		rendered,
		// Called once the packet is out: a packet that was refused is on no record.
		record: () => recordOf(model, rendered),
		data: {
			mode: options.mode,
			feature: model.located.feature,
			slice_id: model.sliceId,
			sections,
		},
	};
};

/** With --for-cross, the pre-send gate's verdict on `rendered`: a broken result naming
    each hit as `{file, line, rule_id}` only (never the matched text), or null. */
const crossGateResult = (
	options: PacketOptions,
	rendered: Markdown,
): CommandResult | null => {
	if (!options.forCross) return null;
	const hits = gatePacket(options.out ?? "packet", rendered);
	if (hits.length === 0) return null;
	return {
		status: "broken",
		summary: `packet ${options.mode}: the --for-cross packet holds ${hits.length} pre-send gate finding(s); nothing was printed or written`,
		diagnostics: hits.map((hit) => `gate: ${JSON.stringify(hit)}`),
	};
};

const CANDIDATE_NEEDS: readonly Need[] = [
	"slice-file",
	"base",
	"candidate",
	"patch",
];

/** `options` with the slice file, and in candidate mode the base, candidate and patch,
    worked out when not given (call-context.ts); throws when one cannot be. */
const withContext = (options: PacketCall, cwd: AbsPath): PacketOptions => {
	const filled = fillContext(
		cwd,
		{
			"slice-file": options.sliceFile,
			base: options.base,
			candidate: options.candidate,
			patch: options.patch,
		},
		options.mode === "candidate" ? CANDIDATE_NEEDS : ["slice-file"],
	);
	const got = filled.values;
	return {
		...options,
		sliceFile: got["slice-file"] ?? "",
		base: got.base,
		candidate: got.candidate,
		patch: got.patch,
		evidence: options.evidence.map((path) => foundPath(path, cwd)),
		graph: options.graph && foundPath(options.graph, cwd),
		...(filled.context === undefined ? {} : { context: filled.context }),
	};
};

const run = (args: readonly string[], cwd: AbsPath): CommandResult => {
	const options = withContext(parsePacketArgs(args), cwd);
	const notes: string[] = [];
	const { rendered, data, record } =
		options.mode === "scout"
			? { ...scoutPacket(options, cwd, notes), record: () => null }
			: reviewPacket(options, cwd, notes);
	const gated = crossGateResult(options, rendered);
	if (gated) return gated;
	const packetPath = options.out
		? { packet_path: writeOut(options.out, cwd, rendered) }
		: {};
	const unrecorded = record();
	if (unrecorded !== null) notes.push(unrecorded);
	const bytes = Buffer.byteLength(rendered);
	return {
		status: "ok",
		exitCode: 0,
		summary: `packet ${options.mode} for ${data.feature}/${data.slice_id}: ${bytes} bytes, ${notes.length} diagnostic(s)`,
		data: {
			...data,
			packet_bytes: bytes,
			packet_sha256: createHash("sha256").update(rendered).digest("hex"),
			...packetPath,
			rendered,
		},
		diagnostics: notes,
		...(options.context === undefined ? {} : { context: options.context }),
		next: `none (hand ${packetPath.packet_path ?? "data.rendered"} to ${readerOf(data)})`,
	};
};

/** Who reads a packet, which no odin command starts: the reviewers, or the mechanism scout
    with the model the project's config gives it. */
const readerOf = (data: { readonly mode: string } | ScoutData): string => {
	if (!("model" in data)) return "the reviewers";
	return data.model === null
		? "the mechanism scout"
		: `the mechanism scout, started with the Agent tool's model: "${data.model}"`;
};

export const packetCommand: Command = {
	name: "packet",
	summary:
		"Build the one Markdown packet every reviewer of a slice receives (build, intent or candidate mode), or a mechanism scout's problem-only packet (scout mode).",
	usage: USAGE,
	judges: false,
	dataSchema: schema.oneOf(DATA_SCHEMA, SCOUT_DATA_SCHEMA),
	run: (args, { cwd }) => run(args, cwd),
};
