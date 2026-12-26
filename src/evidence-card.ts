// evidence-card.ts — the Evidence Card's verdict and its markdown, every line machine
// made (no agent-written field):
//   verdict   ✅ acceptable when every gate passed; ⚠️ uncertain when none failed or
//             broke but one is not run, stale or uncertain; ❌ changes-required when
//             one failed or broke. An `unknown` door, or any door whose public
//             surface went unseen, turns acceptable into uncertain and never lowers
//             changes-required.
//   line 1    `<icon> <n> gates <state> · <n> <state>... · <door> door · <f> files in
//             <a> areas`, each state present counted once.
//   body      a compact table, one row per gate, then a line for each slice accepted
//             without a proof (accepted-gaps.ts; its reason is the one text the acceptance
//             record keeps, and it changes no gate), then a collapsed `<details>` with the
//             range, the per-slice proofs, the danger paths and the blast radius.
//   footer    the credit line, last, with no newline after it.

import { type Blast, type Danger, unseenWhy } from "./evidence-danger.ts";
import type { SliceProof } from "./evidence-gates.ts";
import type { Range } from "./evidence-range.ts";
import {
	GATE_STATES,
	type Gate,
	type GateState,
	labelOf,
} from "./evidence-types.ts";

export const FOOTER =
	"_Generated deterministically by `odin evidence`. Smallest-visual PR layout inspired by Matt Pocock and Dex Horthy._";

export type CardVerdict = "acceptable" | "uncertain" | "changes-required";

const ICONS: { readonly [verdict in CardVerdict]: string } = {
	acceptable: "✅",
	uncertain: "⚠️",
	"changes-required": "❌",
};

export type Card = {
	readonly verdict: CardVerdict;
	readonly line: string;
	readonly base: string;
	readonly head: string;
	readonly merge_base: string;
	readonly feature: string | null;
	readonly gates: readonly (Gate & { readonly label: string })[];
	readonly counts: { readonly [state: string]: number };
	readonly slices: readonly SliceProof[];
	/** What each accepted slice stands without, a line each (accepted-gaps.ts). */
	readonly accepted: readonly string[];
	readonly danger: Danger;
	readonly blast: Blast;
};

export const verdictOf = (
	gates: readonly Gate[],
	danger: Danger,
): CardVerdict => {
	const has = (...states: GateState[]) =>
		gates.some((g) => states.includes(g.state));
	if (has("failed", "broken")) return "changes-required";
	if (has("not run", "stale", "uncertain")) return "uncertain";
	return danger.door === "unknown" || unseenWhy(danger) !== null
		? "uncertain"
		: "acceptable";
};

const countsOf = (gates: readonly Gate[]): { [state: string]: number } =>
	Object.fromEntries(
		GATE_STATES.map((s) => [s, gates.filter((g) => g.state === s).length]),
	);

const plural = (n: number, word: string): string =>
	`${n} ${word}${n === 1 ? "" : "s"}`;

const firstLine = (
	verdict: CardVerdict,
	counts: { readonly [state: string]: number },
	danger: Danger,
	blast: Blast,
): string => {
	const states = GATE_STATES.filter((s) => (counts[s] ?? 0) > 0).map((s, i) => {
		const n = counts[s] ?? 0;
		return `${i === 0 ? plural(n, "gate") : n} ${s}`;
	});
	return [
		`${ICONS[verdict]} ${states.join(" · ")}`,
		`${danger.door} door`,
		`${plural(blast.files.length, "file")} in ${plural(blast.areas.length, "area")}`,
	].join(" · ");
};

export const buildCard = (parts: {
	readonly range: Range;
	readonly feature: string | null;
	readonly gates: readonly Gate[];
	readonly slices: readonly SliceProof[];
	readonly accepted?: readonly string[];
	readonly danger: Danger;
	readonly blast: Blast;
}): Card => {
	const verdict = verdictOf(parts.gates, parts.danger);
	const counts = countsOf(parts.gates);
	return {
		verdict,
		line: firstLine(verdict, counts, parts.danger, parts.blast),
		base: parts.range.base,
		head: parts.range.head,
		merge_base: parts.range.mergeBase,
		feature: parts.feature,
		gates: parts.gates.map((g) => ({ ...g, label: labelOf(g) })),
		counts,
		slices: parts.slices,
		accepted: parts.accepted ?? [],
		danger: parts.danger,
		blast: parts.blast,
	};
};

/** `text` fit for one table cell: each line break or other control character a space,
    so no row ever splits, and each `|` escaped. */
const cell = (text: string | null): string =>
	(text ?? "").replace(/\r?\n|\p{Cc}/gu, " ").replaceAll("|", "\\|");
const short = (sha: string | null): string => (sha ?? "").slice(0, 12);
const code = (text: string): string => `\`${text}\``;

const sliceLine = (p: SliceProof): string => {
	const at =
		p.base === null
			? ""
			: ` at ${code(`${short(p.base)}..${short(p.candidate)}`)}`;
	const commits =
		p.commits.length > 0 ? ` (commits ${p.commits.join(", ")})` : "";
	return `- slice ${code(p.file)} (${p.id ?? "no id"}): ${p.preflight}${at}${commits}`;
};

const dangerLines = (danger: Danger): string[] => {
	const why = unseenWhy(danger);
	return [
		danger.door === "unknown"
			? `- danger: unknown door: ${cell(danger.why)}`
			: `- danger: ${danger.door} door${danger.paths.length > 0 ? ":" : ""}`,
		...danger.paths.map((d) => `  - ${code(d.path)}: ${d.kinds.join(", ")}`),
		...(danger.door === "one-way" && why !== null
			? [`- surface unseen: ${cell(why)}`]
			: []),
	];
};

const rippleLine = (blast: Blast): string => {
	if (blast.ripple.status === "unknown")
		return `- likely also affected: unknown (${blast.ripple.why})`;
	const files = blast.ripple.misses.map((m) => code(m.file));
	return `- likely also affected: ${files.length > 0 ? files.join(", ") : "none"}`;
};

const list = (values: readonly string[]): string =>
	values.length > 0 ? values.map(code).join(", ") : "none";

export const renderCard = (card: Card): string =>
	[
		card.line,
		"",
		"| gate | status | detail |",
		"| --- | --- | --- |",
		...card.gates.map(
			(g) => `| ${g.name} | ${cell(g.label)} | ${cell(g.detail)} |`,
		),
		"",
		...card.accepted.flatMap((line) => [cell(line), ""]),
		"<details>",
		"<summary>Proofs and danger</summary>",
		"",
		`- range: ${code(`${short(card.merge_base)}..${short(card.head)}`)} (merge-base with ${code(short(card.base))})`,
		`- feature: ${card.feature === null ? "none" : code(card.feature)}`,
		...card.slices.map(sliceLine),
		...dangerLines(card.danger),
		`- blast radius: ${plural(card.blast.files.length, "file")}; modules: ${list(card.blast.modules)}; areas: ${list(card.blast.areas)}`,
		rippleLine(card.blast),
		"",
		"</details>",
		"",
		FOOTER,
	].join("\n");
