// accepted-gaps.ts: the proofs that an accepted slice stands without, for `odin status`,
// `odin next` once the slices are done and the Evidence Card: how many and which.
//   - `odin accept` lets no slice through without its proofs, or without the developer's
//     yes to the gap. So its record says it itself: `unproven` names the proofs and the
//     reason, and `proofs_checked` alone means that nothing is missing.
//   - A record with neither is from before that, or of a slice accepted again after a fix
//     round, of which alone the proofs were asked. The gate of `odin accept` (next-state.ts
//     missingOf) then judges the slice's own contracts at the accepted commit, so the two
//     never disagree. That takes seconds, so its answer is kept (gap-cache.ts). The fix
//     rounds are not asked for: the reviews tell of those.
// A contract with no line at all in the proof record is from before there was one, and tells
// nothing. It is told and never asked again: the developer accepted the slice. So the
// record is read apart from the caller's own reads, whose notes and questions stay as they
// are. The reason and what a run said are written text, which the card, being public, leaves
// out: it has the names of the proofs alone.
//
// Importable: unprovenText, acceptedGaps, acceptedLine, cardLine.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { acceptancesOf, type Unproven } from "../skills/_shared/acceptance.mjs";
import { loadOdinConfig } from "../skills/_shared/odin-config.mjs";
import { contractSections } from "../skills/_shared/test-contract.mjs";
import { isSettled } from "./acceptance-state.ts";
import { gapCache, orNull, proofLines } from "./gap-cache.ts";
import { readNext } from "./next-read.ts";
import { type Missing, missingOf } from "./next-state.ts";
import { SliceGate } from "./slice-gate.ts";
import type { FeatureView } from "./status-artifacts.ts";
import type { StatusRead } from "./status-read.ts";

/** The proofs a slice was accepted without, and the whole of it in words. */
type Missed = { readonly proofs: readonly string[]; readonly text: string };

type Gap = Missed & { readonly id: string };

const counted = (n: number): string => `${n} proof${n === 1 ? "" : "s"}`;

/** What the acceptance record itself says is missing. */
export const unprovenText = ({ proofs, reason }: Unproven): string =>
	`without proof of ${proofs.join(", ")}: ${reason} (${counted(proofs.length)})`;

/** `parse-v1 B1: no red at abc1234`, and that a test renamed since reads the same. */
const saidOf = ({ what }: Missing): string =>
	/: no (?:red|pin) at [0-9a-f]+$/.test(what)
		? `${what} (no run on record names it under this name)`
		: what;

/** The proofs of the own contracts of slice `i`, accepted at `commit`, that the gate
    misses. */
const missingAt = (gate: SliceGate, i: number, commit: string): Missing[] => {
	const { r, feature } = gate;
	return gate
		.judged(i, commit)
		.filter(({ isFix }) => isFix !== true)
		.filter((built) => {
			const { abs, contract } = built;
			const name = { feature: feature.slug, contract, abs };
			return (
				r.preflightsOf(name).length > 0 || r.sliceLook.rows(built).length > 0
			);
		})
		.flatMap((built) => missingOf(r.sliceLook, built, true));
};

/** What the gate misses, in words; null when nothing. */
const judgedGap = (
	gate: SliceGate,
	i: number,
	commit: string,
): Missed | null => {
	const missing = missingAt(gate, i, commit);
	return missing.length === 0
		? null
		: {
				proofs: missing.map(({ name }) => name),
				text: `with ${counted(missing.length)} not on record: ${missing.map(saidOf).join("; ")}`,
			};
};

/** What the gate reads of the whole feature: the contracts of each slice, where each was
    accepted, the config that names the runners, and the proof lines. */
const stateOf = ({ home, repo }: StatusRead, { slug, slices }: FeatureView) => {
	const contracts = slices.map(({ file }) =>
		contractSections(readFileSync(join(home, file), "utf-8")).map((c) => c.id),
	);
	const { commonDir, root } = repo;
	return {
		contracts,
		accepted: slices.map(({ acceptance }) => acceptance?.commit),
		config: orNull(() => loadOdinConfig(root)),
		lines: orNull(() => proofLines(commonDir, slug, contracts.flat())),
	};
};

/** The gate, and the state read before it, each once and only when a slice needs it. */
type Judge = {
	readonly gate: () => SliceGate;
	readonly state: () => ReturnType<typeof stateOf>;
};

const once = <T>(read: () => T): (() => T) => {
	let known: { readonly value: T } | undefined;
	return () => {
		known ??= { value: read() };
		return known.value;
	};
};

/** A slice whose record does not say that its proofs were checked, judged once. */
const olderGap = (
	{ home, repo }: StatusRead,
	{ slug, slices }: FeatureView,
	i: number,
	judge: Judge,
): Missed | null => {
	const { file = "", id = "" } = slices[i] ?? {};
	const abs = join(home, file);
	const { latest } = acceptancesOf(abs);
	if (latest === null || latest.proofs_checked === true) return null;
	const { commit, contract_hash } = latest;
	const { lines, ...rest } = judge.state();
	return gapCache(
		{
			commonDir: repo.commonDir,
			feature: slug,
			id,
			contracts: rest.contracts[i] ?? [],
			about: [commit, contract_hash, readFileSync(abs, "utf-8"), rest],
			lines,
		},
		() => judgedGap(judge.gate(), i, commit),
	);
};

const gapOf = (
	read: StatusRead,
	feature: FeatureView,
	i: number,
	judge: Judge,
): Missed | null => {
	const { acceptance } = feature.slices[i] ?? {};
	if (acceptance === undefined) return null;
	if ("unproven" in acceptance && acceptance.unproven !== undefined) {
		const { unproven } = acceptance;
		return { proofs: unproven.proofs, text: unprovenText(unproven) };
	}
	// Of a settled one the history that the gate reads may be gone.
	const isOver = acceptance.state !== "accepted" || isSettled(acceptance);
	return isOver ? null : olderGap(read, feature, i, judge);
};

/** What each accepted slice of `feature`, as `read` shows it, stands without (see the
    header), and in `untold` why that cannot be told of one: it stops no step and no
    report. */
export const acceptedGaps = (
	read: StatusRead,
	feature: FeatureView | null | undefined,
): { readonly gaps: readonly Gap[]; readonly untold: readonly string[] } => {
	const gaps: Gap[] = [];
	const untold: string[] = [];
	if (!feature) return { gaps, untold };
	const { root } = read.repo;
	const judge: Judge = {
		gate: once(() => new SliceGate(readNext(root, root, read), feature)),
		state: once(() => stateOf(read, feature)),
	};
	for (const [i, { id }] of feature.slices.entries()) {
		try {
			const gap = gapOf(read, feature, i, judge);
			if (gap !== null) gaps.push({ id, ...gap });
		} catch (error) {
			const why = error instanceof Error ? error.message : String(error);
			untold.push(
				`cannot tell which proofs the accepted slice ${id} stands without: ${why}`,
			);
		}
	}
	return { gaps, untold };
};

/** A gap as `odin next` shows it. */
export const acceptedLine = ({ id, text }: Gap): string =>
	`accepted: ${id} ${text}`;

/** A gap as the public card shows it. A name is code there, so that nothing in it is
    markup or a mention. */
export const cardLine = ({ id, proofs }: Gap): string =>
	`accepted: ${id} without ${counted(proofs.length)}: ${proofs.map((name) => `\`${name.replaceAll("`", "'")}\``).join(", ")}`;
