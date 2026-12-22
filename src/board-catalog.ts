// board-catalog.ts — `odin board`'s page when there is no single map to show: the
// features of this project with their steps, or the maps to pick from. A step here is a
// slice; it is finished when the developer accepted it, or when it says `done` and no
// acceptance says otherwise (status-artifacts.ts isSliceFinished).

import { pieceOfFeature } from "./board-copy.ts";
import {
	type Gate,
	type GateState,
	gateOf,
	isAwaiting,
} from "./board-gates.ts";
import {
	dot,
	type Html,
	h,
	idOf,
	moon,
	NOTHING,
	named,
	plural,
	section,
	span,
} from "./board-html-parts.ts";
import type { ListBoard } from "./board-read.ts";
import type { Facts } from "./board-steps.ts";
import type { FeaturesView } from "./board-view.ts";
import { shortOf } from "./board-waiting.ts";
import { warningsFor } from "./board-warnings.ts";
import {
	approvalState,
	type FeatureView,
	isSliceFinished,
	type SliceView,
} from "./status-artifacts.ts";

// ---- features --------------------------------------------------------------------------

/** The features' steps and how many are finished. */
export const stepCounts = (features: readonly FeatureView[]) => {
	const steps = features.flatMap((f) => f.slices);
	return {
		total: steps.length,
		finished: steps.filter(isSliceFinished).length,
	};
};

const isFinished = (f: FeatureView): boolean =>
	f.slices.length > 0 && f.slices.every(isSliceFinished);

const PLAN: { readonly [state: string]: string } = {
	matches: "Plan approved",
	"append-only": "Plan approved",
	reopens: "Plan changed after it was approved",
	none: "Plan not approved yet",
};

const ACCEPTANCE: { readonly [state: string]: string } = {
	accepted: "Finished",
	void: "Changed after you accepted it, waiting for you to accept it again",
	broken: "Odin could not tell if it is accepted",
};

const planWords = (approval: SliceView["approval"]): string =>
	PLAN[approvalState(approval)] ??
	"Odin could not tell if its plan is approved";

const GATE: { readonly [S in GateState]: string } = {
	ready: "Built, the record shows every proof",
	failed: "Built, but a check of it failed or could not finish",
	fixing: "Built, but a check found something to fix",
	owed: "Built, checks still missing",
	unknown: "Built, but Odin could not check if its proofs are all there",
};

const settledWords = (s: SliceView): string =>
	ACCEPTANCE[s.acceptance?.state ?? ""] ??
	(isSliceFinished(s) ? "Finished" : planWords(s.approval));

/** A step's title and id; only once when they are the same or it has no title. */
const sliceName = ({ id, title }: SliceView): Html =>
	title === null || title.toLowerCase() === id.toLowerCase()
		? named(title ?? id)
		: h`${named(title)} ${idOf(id)}`;

const sliceWords = (s: SliceView, gates: readonly Gate[]): string =>
	isAwaiting(s) ? GATE[gateOf(gates, s.file).state] : settledWords(s);

const sliceRow = (s: SliceView, gates: readonly Gate[]): Html =>
	h`<li>${dot(isSliceFinished(s))}<div>${sliceName(s)}<p>${sliceWords(s, gates)}</p></div></li>
`;

const featureCard = (
	view: FeaturesView,
	f: FeatureView,
	facts: Facts,
): Html => {
	const { key, name } = pieceOfFeature(view, { slug: f.slug });
	const { total, finished } = stepCounts([f]);
	const mine = facts.waiting.find((w) => w.piece.key === key);
	const asks =
		mine === undefined ? NOTHING : h`<p class="ask">${shortOf(mine)}</p>`;
	const steps =
		total === 0
			? h`No steps written yet.`
			: h`<span>${finished}</span> of ${plural(total, "step")} finished.`;
	const plan =
		f.intent === null ? "No plan written yet" : planWords(f.intent.approval);
	const wrong = warningsFor(facts.tellings, key);
	return h`<li class="paper">${moon(total === 0 ? 0 : finished / total)}<div><h3>${named(name)}</h3>
${asks}<p>${steps} ${plan}.</p>
${wrong.map((w) => h`<p class="note">${w}</p>`)}${total === 0 ? NOTHING : h`<ul class="steps">\n${f.slices.map((s) => sliceRow(s, view.plans.gates))}</ul>`}</div></li>
`;
};

const BEGIN = h`<section><h2>How to begin</h2>
<ul class="now"><li class="paper"><div><h3>One feature</h3><p>Ask for /odin:discover and say what you want to build.</p></div></li>
<li class="paper"><div><h3>A whole project</h3><p>Ask for /odin:wayfinder to draw a map of all its steps.</p></div></li></ul></section>
`;

export const featureSections = (view: FeaturesView, facts: Facts): Html => {
	const { features } = view.plans;
	if ("status" in view.board.features) return NOTHING;
	if (features.length === 0) return BEGIN;
	const part = (title: string, some: readonly FeatureView[]): Html =>
		some.length === 0
			? NOTHING
			: section(
					title,
					plural(some.length, "feature"),
					h`<ul class="now">
${some.map((f) => featureCard(view, f, facts))}</ul>`,
				);
	return h`${part(
		"Features",
		features.filter((f) => !isFinished(f)),
	)}${part("Finished", features.filter(isFinished))}`;
};

// ---- map list --------------------------------------------------------------------------

type ListMap = ListBoard["maps"][number];

/** What is wrong with a map. Notes have more than one cause (a step finished early, a
    dependency without its reason), so the check names them. */
const MAP_STATE: {
	readonly [S in ListMap["state"]]: (effort: string) => Html;
} = {
	acceptable: () => NOTHING,
	uncertain: (effort) =>
		h`<p class="note">The map check has notes on it: <code>odin map check ${span(effort)}</code></p>\n`,
	broken: () =>
		h`<p class="note">This map is broken and cannot be shown.</p>\n`,
};

const howTo = ({ state, effort }: ListMap): Html =>
	state === "broken"
		? h`<p>To see why: <code>odin map check ${span(effort)}</code></p>`
		: h`<p>To see it: <code>odin board --map ${span(effort)}</code></p>`;

const mapCard = (m: ListMap): Html =>
	h`<li class="paper"><div>${idOf(m.effort)}<h3>${named(m.title ?? m.effort)}</h3>
${MAP_STATE[m.state](m.effort)}${howTo(m)}</div></li>
`;

export const listSection = (board: ListBoard): Html =>
	section(
		"Maps",
		plural(board.maps.length, "map"),
		h`<ul class="now">
${board.maps.map(mapCard)}</ul>`,
	);
