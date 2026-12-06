// board-catalog.ts — the bottom section of `odin board`'s page when there is no single
// map to show (copy spec sections 6.2 and 6.3): the features of this repo with their
// approved slices, or the effort maps to pick from.

import { sliceCounts } from "./board-brief.ts";
import {
	dot,
	drawer,
	type Html,
	h,
	itemRow,
	label,
	mono,
	NOTHING,
	pair,
	plural,
	RING,
	section,
	span,
	strong,
} from "./board-html-parts.ts";
import { barOf } from "./board-progress.ts";
import type { FeaturesBoard, ListBoard } from "./board-read.ts";
import {
	type DocStatus,
	type FeatureView,
	isApproved,
} from "./status-artifacts.ts";

// ---- features --------------------------------------------------------------------------

const docStatus = (status: DocStatus): string =>
	typeof status === "string" ? status : status.status;

const approvedOf = (f: FeatureView): number =>
	f.slices.filter((s) => isApproved(s.approval)).length;

const featureDrawer = (f: FeatureView): Html =>
	drawer([
		pair("feature", mono(f.slug)),
		pair("path", mono(f.path)),
		pair("branch", mono(f.branch ?? "none")),
		pair("last changed", span(f.last_changed ?? "none")),
		...(f.intent === null
			? []
			: [pair("intent", h`approval ${span(f.intent.approval)}`)]),
		...f.slices.map((s) =>
			pair(
				s.id,
				h`${span(docStatus(s.status))} · approval ${span(s.approval)}`,
			),
		),
	]);

const allSlicesApproved = (f: FeatureView): boolean =>
	f.slices.length > 0 && approvedOf(f) === f.slices.length;

const ringOf = (f: FeatureView): Html => {
	if (allSlicesApproved(f)) return RING.done;
	return f.current ? RING.doing : RING.todo;
};

const rightOf = (f: FeatureView): Html => {
	const intentOk = f.intent !== null && isApproved(f.intent.approval);
	if (allSlicesApproved(f) && intentOk) return label("ok", "Approved");
	return f.current
		? label("warn", "In progress")
		: label("muted", h`${span(docStatus(f.status))}`);
};

const featureRow = (f: FeatureView): Html => {
	const n = f.slices.length;
	const sub =
		n === 0
			? h` · no steps written yet`
			: h` · <span>${approvedOf(f)}</span> of <span>${n}</span> approved`;
	return itemRow(
		ringOf(f),
		h`${strong(f.intent?.title ?? f.slug)}<span class="sub">${sub}</span>`,
		rightOf(f),
		featureDrawer(f),
	);
};

const featuresProgress = (features: readonly FeatureView[]): Html => {
	if (features.length === 0)
		return h`<p class="calm-line">No features tracked yet. Start with /odin:discover or /odin:wayfinder.</p>`;
	const { total, approved } = sliceCounts(features);
	const count =
		total === 0
			? h`No steps written yet`
			: h`<span>${approved}</span> of ${plural(total, "step")} approved`;
	const bar =
		total === 0 ? NOTHING : barOf([[approved, "var(--odin-done)"]], total);
	return h`<div class="progress-wrap"><div class="progress-copy"><strong>${count}</strong>
<span class="sub">No effort map yet · run /odin:wayfinder to create one</span></div>${bar}</div>`;
};

export const featuresSection = (board: FeaturesBoard): Html => {
	const { features } = board;
	if ("status" in features)
		return section(
			"Features in this repo",
			h`Unavailable`,
			h`<p class="calm-line">Feature plans could not be read.</p>`,
		);
	return section(
		"Features in this repo",
		plural(features.length, "feature"),
		h`${featuresProgress(features)}
${features.map(featureRow)}`,
	);
};

// ---- map list --------------------------------------------------------------------------

type ListMap = ListBoard["maps"][number];

const MAP_STATE = {
	acceptable: { dot: "done", tone: "ok", words: "Ready" },
	uncertain: { dot: "doing", tone: "warn", words: "Has notes" },
	broken: { dot: "blocked", tone: "err", words: "Needs repair" },
} as const;

const mapRow = (m: ListMap): Html => {
	const state = MAP_STATE[m.state];
	const sub =
		m.title === null
			? NOTHING
			: h`<span class="sub"> · ${span(m.effort)}</span>`;
	return itemRow(
		dot(state.dot),
		h`${strong(m.title ?? m.effort)}${sub}`,
		label(state.tone, state.words),
		drawer([
			pair("effort", mono(m.effort)),
			pair("path", mono(m.path)),
			pair("command", h`odin board --map ${span(m.effort)}`, "mono"),
		]),
	);
};

export const listSection = (board: ListBoard): Html =>
	section(
		"Effort maps",
		plural(board.maps.length, "map"),
		h`<p class="calm-line">Pick a map to see progress: run odin board --map &lt;name&gt;.</p>
${board.maps.map(mapRow)}`,
	);
