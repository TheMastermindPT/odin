// packet.ts — `odin packet --mode build|intent|candidate --slice-file <path> [--slice <id>]
// [--base <rev>] [--candidate <rev>] [--patch <path>] [--evidence <path>]...
// [--graph <json>] [--out <path>]`: the one Markdown document every reviewer of a slice
// receives (docs/design/w1-cli-and-slices.md section 4). An action command (no verdict):
// exit 0 ok, exit 2 broken with data null.
//
// `data.rendered` is the packet, byte-identical for the same call on the same
// repository state: no time, and no path outside the repository except the canonical
// repository path itself and paths as the caller gave them. Seven sections, in order:
// identity and bindings; slice contract; intent excerpt; guardrails; known impact;
// evidence and deterministic checks; Developer Context (read last). A section or part of
// one that cannot be built says `not available: <why>` and adds a diagnostic; section 6
// outside candidate mode says `none (pre-build)`.
//
// Decisions (brief "decide" points):
// - The slice id is --slice, else the file name's (`01-s1.md` -> `s1`).
// - Section 2 leaves out `## Developer Context` (section 7) and `## TDD Evidence
//   (implement)`: before the build it is empty, and at the candidate it is the
//   implementer's record, shown in section 6 beside the other evidence.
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

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { splitFrontmatter } from "../skills/_shared/frontmatter.mjs";
import {
	type Command,
	type CommandResult,
	type JsonSchema,
	schema,
} from "./contract.ts";
import { dropSections } from "./markdown.ts";
import {
	evidenceSection,
	guardrailsSection,
	impactSection,
} from "./packet-checks.ts";
import { readEvidenceFiles } from "./packet-evidence.ts";
import { GLOSSARY_SCHEMA, readGlossary } from "./packet-glossary.ts";
import {
	absolutePath,
	displayPath,
	type Located,
	locate,
	MODES,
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
} from "./packet-writeset.ts";

const USAGE =
	"odin packet --mode build|intent|candidate --slice-file <path> [--slice <id>] [--base <rev>] [--candidate <rev>] [--patch <path>] [--evidence <path>]... [--graph <json>] [--out <path>]";

const LIST = schema.array(schema.string());
const status = (extra: { readonly [name: string]: JsonSchema } = {}) =>
	schema.object({ status: schema.oneOfValues(SECTION_STATUSES), ...extra });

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
			intent: status({ bytes: schema.oneOf(schema.integer(), schema.null()) }),
			guardrails: status({
				write_set: LIST,
				out_of_scope: LIST,
				glossary: GLOSSARY_SCHEMA,
			}),
			impact: status({ touched: LIST }),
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

/** The slice body a reviewer judges: no frontmatter, Developer Context or TDD Evidence. */
const normativeOf = (located: Located): Markdown =>
	dropSections(splitFrontmatter(located.slice.text).body, (t) =>
		/^(?:developer context|tdd evidence)\b/i.test(t),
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
	const patch = readPatch(root, options.patch ?? "", cwd);
	const changed = changedFiles(root, revisions.base, revisions.candidate);
	if (patch.bytes === 0 && changed.length > 0)
		throw new Error(
			`--patch ${patch.display} is empty, but base..candidate changes ${changed.length} file(s)`,
		);
	return { revisions, patch, changed };
};

/** Everything the sections are built from; throws on a broken call. */
const buildModel = (options: PacketOptions, cwd: AbsPath): PacketModel => {
	const located = locate(options.sliceFile, cwd);
	const { root } = located;
	const sliceId = options.slice ?? located.fileSliceId;
	const normative = normativeOf(located);
	const contract = contractOf(located.slice.text, sliceId);
	const writeSet = declaredWriteSet(normative, contract.behaviors);
	const { revisions, patch, changed } = candidateInputs(options, root, cwd);
	const graphAbs = options.graph && absolutePath(options.graph, cwd);
	return {
		options,
		located,
		sliceId,
		normative,
		contract,
		revisions,
		historyRev: revisions ? revisions.base : historyRevOf(options, root),
		patch,
		evidence: readEvidenceFiles(root, options.evidence, cwd),
		graph: graphAbs
			? {
					abs: graphAbs,
					display: displayPath(root, options.graph ?? "", graphAbs),
				}
			: null,
		writeSet,
		changed,
		touched: changed
			? changed
					.map((f) => f.path)
					.filter((p) => !isFeatureOwn(located.feature, p))
			: writeSet.filter(isConcrete),
		glossary: readGlossary(root),
	};
};

const SECTION_KEYS = [
	"identity",
	"contract",
	"intent",
	"guardrails",
	"impact",
	"evidence",
	"developer_context",
] as const;

const BUILDERS = [
	identitySection,
	contractSection,
	intentSection,
	guardrailsSection,
	impactSection,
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

const run = (args: readonly string[], cwd: AbsPath): CommandResult => {
	const options = parsePacketArgs(args);
	const model = buildModel(options, cwd);
	const notes: string[] = [];
	const built = BUILDERS.map((builder) => builder(model, notes));
	const rendered = render(model, built);
	const sections = Object.fromEntries(
		SECTION_KEYS.map((key, i) => [
			key,
			{ status: built[i]?.status, ...built[i]?.data },
		]),
	);
	const packetPath = options.out
		? { packet_path: writeOut(options.out, cwd, rendered) }
		: {};
	const bytes = Buffer.byteLength(rendered);
	return {
		status: "ok",
		exitCode: 0,
		summary: `packet ${options.mode} for ${model.located.feature}/${model.sliceId}: ${bytes} bytes, ${notes.length} diagnostic(s)`,
		data: {
			mode: options.mode,
			feature: model.located.feature,
			slice_id: model.sliceId,
			packet_bytes: bytes,
			packet_sha256: createHash("sha256").update(rendered).digest("hex"),
			...packetPath,
			sections,
			rendered,
		},
		diagnostics: notes,
	};
};

export const packetCommand: Command = {
	name: "packet",
	summary:
		"Build the one Markdown packet every reviewer of a slice receives (build, intent or candidate mode).",
	usage: USAGE,
	judges: false,
	dataSchema: DATA_SCHEMA,
	run: (args, { cwd }) => run(args, cwd),
};
