// cross-packet.ts — the portable packet `odin cross packet --role verify|sweep` builds
// for a model elsewhere: Markdown, byte-identical for the same input, with repository-
// relative paths only (cross-input.ts has refused any that escapes). It carries what the
// role's Claude agent is handed, and that agent's rules:
//
//   verify  each claim's id, `file:line`, quoted lines, claim text (its `claim`, else
//           each of `title`, `what` and `why` it has, labelled) and `resolved-by:`
//           when given, plus claim-verifier's five tags
//   sweep   the findings, the layers and the co-change pairs, plus interaction-
//           sweeper's compound rules (the kinds, >=2 distinct constituents, evidence
//           from >=2 distinct files)
//
// The answer itself is JSON to the role's answer schema (cross-result.ts), named in
// the packet, never restated field by field.

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { realArg } from "../skills/_shared/real-path.mjs";
import type { CommandResult } from "./contract.ts";
import { blockedResult, gatePacket } from "./cross-gate.ts";
import type {
	ArchInput,
	ArchItem,
	ArchLayer,
	CoChange,
} from "./cross-input.ts";
import { COMPOUND_KINDS, type Evidence } from "./cross-result.ts";
import type { AbsPath } from "./packet-types.ts";

/** A code fence longer than any backtick run in `lines`, so no quote can close it. */
const fenceFor = (lines: readonly string[]): string => {
	const longest = Math.max(
		0,
		...lines.flatMap((line) => (line.match(/`+/g) ?? []).map((m) => m.length)),
	);
	return "`".repeat(Math.max(3, longest + 1));
};

const spanOf = (ev: Evidence): string =>
	ev.endLine === ev.startLine
		? `${ev.path}:${ev.startLine}`
		: `${ev.path}:${ev.startLine}-${ev.endLine}`;

/** One evidence entry: its `file:line` and its quoted lines, fenced. */
const evidenceLines = (ev: Evidence): string[] => {
	const fence = fenceFor(ev.quoted);
	return [`- \`${spanOf(ev)}\``, "", fence, ...ev.quoted, fence, ""];
};

const evidenceBlock = (evidence: readonly Evidence[]): string[] =>
	evidence.length
		? ["Evidence:", "", ...evidence.flatMap(evidenceLines)]
		: ["Evidence: none given", ""];

/** `- **Label:** value` for each value given, in order. */
const fieldLines = (
	fields: readonly (readonly [string, string | undefined])[],
): string[] =>
	fields.flatMap(([label, value]) =>
		value === undefined ? [] : [`- **${label}:** ${value}`],
	);

const targetLines = (input: ArchInput): string[] =>
	input.target === undefined ? [] : [`Target: \`${input.target}\``, ""];

const answerLines = (role: string, unit: string): string[] => [
	"## Answer",
	"",
	`Answer with one JSON object that matches the \`${role}\` answer JSON Schema you were given, and nothing else. Cite repository-relative paths only, and quote every cited line verbatim as it is at the revision under review. ${unit}`,
	"",
];

const VERIFY_RULES = [
	"## How to verify",
	"",
	"You are an adversarial claim verifier. The writer of a claim is not your witness; the code is. For each claim below, re-find the quoted lines in the cited file, read the code the claim depends on (consumers, registrations, peers, guards), and tag the claim by what the code shows. You verify claims; you do not improve, rank or fix them, and you add no new ones. For `resolved-by: <hash>`, confirm the fix is present at the revision.",
	"",
	"Tags (exactly one per claim):",
	"",
	"- **Verified**: the quote matches, the trace reproduces, and nothing contradicts it (also when the claim is broader or worse than stated).",
	"- **Weakened**: same direction, narrower scope (for example, an upstream guard rejects the bad input).",
	"- **Falsified**: the direction is wrong: the quote is absent, the code does the opposite, or another cited line contradicts it.",
	"- **Resolved**: the defect was real, but its fix is already present at the revision.",
	"- **Unverifiable**: reading cannot settle it (runtime timing, load, environment) after a trace was attempted; the justification names the run that would settle it.",
	"",
];

/** The claim's own text: its `claim`, else every one of `title`, `what` and `why` it
    has, each labelled, so none is dropped. */
const claimFields = (item: ArchItem): [string, string | undefined][] =>
	item.claim !== undefined
		? [["Claim", item.claim]]
		: [
				["Title", item.title],
				["What", item.what],
				["Why", item.why],
			];

const claimLines = (item: ArchItem): string[] => [
	`### ${item.id}`,
	"",
	...fieldLines([
		["Lens", item.lens],
		["Severity", item.severity],
		...claimFields(item),
	]),
	...(item.resolved_by === undefined
		? []
		: [`- resolved-by: ${item.resolved_by}`]),
	"",
	...evidenceBlock(item.evidence),
];

const verifyPacket = (input: ArchInput): string[] => [
	"# Cross-model claim verification packet",
	"",
	...targetLines(input),
	...VERIFY_RULES,
	...answerLines(
		"verify",
		"One row per claim, its `id` exactly as given: never skip, merge, split or add rows. The justification is one sentence that cites at least one `file:line` and names the concrete mechanism. `Verified` and `Weakened` rows must carry evidence; the other tags may.",
	),
	"## Claims",
	"",
	...input.items.flatMap(claimLines),
];

const SWEEP_RULES = [
	"## How to sweep",
	"",
	"You are a cross-finding interaction analyst. Group the findings below by shared module, concept, boundary, data flow or co-change pair, not by lens. For each group, re-read the cited code and report only the compound defects that emerge from findings together and that no single finding shows alone, naming the one architectural decision (the root cause) behind each. No new single findings, no remediation.",
	"",
	"Compound rules:",
	"",
	`- \`kind\` is one of: ${COMPOUND_KINDS.map((k) => `\`${k}\``).join(", ")}.`,
	"- `constituents` names at least 2 distinct finding ids from the list below, and nothing else.",
	"- `evidence` quotes lines from at least 2 distinct files, each verbatim as it is at the revision.",
	"- `headline`, `root_cause` and `why_it_compounds` are never blank; `severity` is `Low`, `Med` or `High`, promoted above the constituents when the interaction itself is the defect.",
	"- When no interaction survives grounding, answer `compounds: []`.",
	"",
];

const layerLine = (layer: ArchLayer): string => {
	const files = (layer.files ?? []).map((f) => `\`${f}\``).join(", ");
	return `- L${layer.n} ${layer.name}${files ? `: ${files}` : ""}`;
};

const coChangeLine = (pair: CoChange): string => {
	const stats = [
		pair.support === undefined ? null : `support ${pair.support}`,
		pair.conf === undefined ? null : `conf ${pair.conf}`,
	].filter((s): s is string => s !== null);
	return `- \`${pair.a}\` <-> \`${pair.b}\`${stats.length ? ` (${stats.join(", ")})` : ""}`;
};

/** A titled list section, `none` when it is empty. */
const listSection = (title: string, lines: readonly string[]): string[] => [
	`## ${title}`,
	"",
	...(lines.length ? lines : ["none"]),
	"",
];

const findingLines = (item: ArchItem): string[] => [
	`### ${item.id}${item.title === undefined ? "" : ` — ${item.title}`}`,
	"",
	...fieldLines([
		["Lens", item.lens],
		["Severity", item.severity],
		["What", item.what],
		["Why", item.why],
	]),
	"",
	...evidenceBlock(item.evidence),
];

const sweepPacket = (input: ArchInput): string[] => [
	"# Cross-model interaction sweep packet",
	"",
	...targetLines(input),
	...SWEEP_RULES,
	...answerLines("sweep", "One object per compound in `compounds`."),
	...listSection("Layers", (input.layers ?? []).map(layerLine)),
	...listSection("Co-change pairs", (input.co_change ?? []).map(coChangeLine)),
	"## Findings",
	"",
	...input.items.flatMap(findingLines),
];

/** The packet for `input`, ending in exactly one newline. */
const renderArchPacket = (input: ArchInput): string => {
	const lines =
		input.role === "verify" ? verifyPacket(input) : sweepPacket(input);
	return `${lines.join("\n").replace(/\n+$/, "")}\n`;
};

/** `odin cross packet`: the packet for `input`, put through the pre-send gate first; a
    hit is changes-required and nothing is written, else it is written to `out`. */
export const archPacketResult = (
	input: ArchInput,
	out: string,
	cwd: AbsPath,
): CommandResult => {
	const rendered = renderArchPacket(input);
	const blocked = gatePacket(out, rendered);
	if (blocked.length) return blockedResult(input.role, "packet", blocked);
	const path = realArg(out, cwd);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, rendered);
	const bytes = Buffer.byteLength(rendered);
	const ids = input.items.map((item) => item.id);
	return {
		status: "ok",
		exitCode: 0,
		verdict: "acceptable",
		summary: `cross ${input.role} packet: ${ids.length} item(s), ${bytes} bytes`,
		data: {
			role: input.role,
			packet_path: out,
			packet_bytes: bytes,
			packet_sha256: createHash("sha256").update(rendered).digest("hex"),
			ids,
		},
	};
};
