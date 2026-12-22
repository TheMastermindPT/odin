// board-details.ts — the last, folded part of `odin board`'s page: every technical fact
// the board holds. The problems (board-warnings.ts), counted in the fold's title; each
// working copy with its branch, commit, feature, files, base, next step and last
// commits; each map step or feature with its file, dependencies, approval and issue;
// and what the page was made from. The one link the page makes is here: an issue's URL
// from the offline snapshot, only when it is http(s); anything else is text.

import { norm, pieceOfRow, piecesOfFile } from "./board-copy.ts";
import { type Gate, gateOf, isAwaiting } from "./board-gates.ts";
import {
	type Html,
	h,
	idOf,
	joined,
	mono,
	NOTHING,
	named,
	pair,
	plural,
	span,
} from "./board-html-parts.ts";
import { type BoardRow, type MapBoard, nameIn } from "./board-read.ts";
import type { BoardView, FeaturesView, MapView } from "./board-view.ts";
import { gatesIn } from "./board-waiting.ts";
import type { Warning } from "./board-warnings.ts";
import type { MapItem } from "./map-file.ts";
import type { DocStatus, FeatureView, SliceView } from "./status-artifacts.ts";

const block = (title: Html, pairs: readonly Html[], rest = NOTHING): Html => {
	const list = pairs.length === 0 ? NOTHING : h`<dl>${pairs}</dl>`;
	return h`<li><p>${title}</p>${list}${rest}</li>
`;
};

const group = (
	title: string,
	blocks: readonly Html[],
	cls: "" | "narrow" = "",
): Html =>
	blocks.length === 0
		? NOTHING
		: h`<h3>${title}</h3>
<ul class="${cls}">
${blocks}</ul>
`;

// ---- working copies --------------------------------------------------------------------

const BY = {
	branch: "named by its branch",
	"latest-change": "the one changed last",
} as const;

const featurePair = (row: BoardRow): Html => {
	if (row.feature === null) return pair("feature", h`none`);
	const by = row.current_by === null ? NOTHING : h`, ${BY[row.current_by]}`;
	return pair("feature", h`${mono(row.feature)}${by}`);
};

const filesPair = ({ dirty }: BoardRow): Html[] => {
	if (dirty === null) return [];
	const { changed, untracked } = dirty;
	const words =
		changed + untracked === 0
			? h`no open changes`
			: h`<span>${changed}</span> edited, <span>${untracked}</span> new`;
	return [pair("files", words)];
};

const basePair = ({ behind_base: base }: BoardRow): Html[] => {
	if (base === null) return [];
	if (base.status === "unknown")
		return [pair("base", h`unknown: ${span(base.reason)}`)];
	const words =
		base.behind === 0
			? h`up to date with ${mono(base.ref)}`
			: h`${plural(base.behind, "commit")} behind ${mono(base.ref)}`;
	return [pair("base", words)];
};

const rebasePair = ({ rebase }: BoardRow): Html[] => {
	if (rebase === null) return [];
	if (rebase.status === "unknown")
		return [pair("rebase", h`unknown: ${span(rebase.reason)}`)];
	const files = rebase.status === "blocked" ? rebase.files : [];
	const on = files.length === 0 ? NOTHING : h`: ${joined(files.map(mono))}`;
	return [pair("rebase", h`${span(rebase.status)}${on}`)];
};

const waitingPair = ({ waiting_on: waiting }: BoardRow): Html[] => {
	if (waiting === null) return [];
	const why = waiting.who === "human" ? waiting.asked_at : waiting.reason;
	return [pair("waiting on", h`${span(waiting.who)}: ${span(why)}`)];
};

const nextPair = ({ next }: BoardRow): Html[] => {
	if (next === null) return [];
	const on =
		next.target === null || next.reason.includes(next.target)
			? NOTHING
			: h` (${mono(next.target)})`;
	return [
		pair("next step", h`${span(next.action)}: ${span(next.reason)}${on}`),
	];
};

const commitsPair = ({ commits }: BoardRow): Html[] => {
	if (commits === null) return [pair("own commits", h`unknown`)];
	if (commits.length === 0) return [pair("own commits", h`none`)];
	const list = commits.map(
		(c) => h`<li>${mono(c.sha.slice(0, 7))} <bdi>${c.subject}</bdi></li>`,
	);
	return [pair("last commits", h`<ul>${list}</ul>`)];
};

const copyBlock = (view: BoardView, row: BoardRow): Html => {
	const piece = pieceOfRow(view, row);
	const on = piece === null ? NOTHING : h`, on ${named(piece.name)}`;
	const head = pair("commit", mono(row.head ?? "none yet"));
	const title = h`<b>${mono(row.name)}</b>${on}`;
	if (row.state !== "ok")
		return block(title, [pair("state", span(row.state)), head]);
	return block(title, [
		head,
		featurePair(row),
		...(row.last_stage ? [pair("last stage", mono(row.last_stage))] : []),
		...filesPair(row),
		...basePair(row),
		...rebasePair(row),
		...waitingPair(row),
		...nextPair(row),
		...commitsPair(row),
	]);
};

// ---- steps -----------------------------------------------------------------------------

const WEB_URL = /^https?:\/\//i;

const savedIssues = ({ snapshot }: MapBoard) =>
	snapshot?.status === "present" ? (snapshot.issues ?? []) : [];

const issuePair = (item: MapItem, board: MapBoard): Html[] => {
	if (item.issue === undefined) return [];
	const saved = savedIssues(board).find((i) => i.issue === item.issue);
	const number = h`#${span(item.issue)}`;
	const link =
		saved?.url && WEB_URL.test(saved.url)
			? h`<a href="${saved.url}">${number}</a>`
			: number;
	const state = saved === undefined ? NOTHING : h`, ${span(saved.state)}`;
	return [pair("issue", h`${link}${state}`)];
};

const dependsPair = (item: MapItem, items: readonly MapItem[]): Html[] => {
	if (item.depends_on.length === 0) return [];
	const deps = item.depends_on.map((id) => {
		const status = items.find((i) => i.id === id)?.status ?? "not in the map";
		return h`${span(id)} (${span(status)})`;
	});
	return [pair("after", joined(deps))];
};

/** Where the map and the work disagree on `item` (board-drift.ts). */
const driftPairs = (item: MapItem, board: MapBoard): Html[] =>
	board.drift
		.filter((d) => d.item === item.id)
		.map((d) =>
			"ref" in d
				? pair("approval", h`${span(d.approval)} for ${mono(d.ref)}`)
				: pair(
						"work found",
						h`${mono(nameIn(board.worktrees, d.worktree))} (feature ${mono(d.feature)})`,
					),
		);

/** What the proofs say of the built slices of `item`. */
const checksPairs = (item: MapItem, view: MapView): Html[] =>
	gatesIn(view)
		.filter(({ file }) =>
			piecesOfFile(view, file).some((p) => p.item?.id === item.id),
		)
		.map((g) => pair("checks", checksText(g)));

const stepBlock = (item: MapItem, view: MapView): Html => {
	const { board } = view;
	return block(h`${idOf(item.id)} ${named(item.title)}`, [
		pair("status", h`${span(item.status)} (${span(item.kind)})`),
		...(item.owner ? [pair("owner", span(item.owner))] : []),
		...(item.ref === undefined ? [] : [pair("file", mono(norm(item.ref)))]),
		...dependsPair(item, board.items),
		...issuePair(item, board),
		...driftPairs(item, board),
		...checksPairs(item, view),
	]);
};

const docStatus = (status: DocStatus): Html =>
	typeof status === "string"
		? span(status)
		: h`${span(status.status)}: ${span(status.reason)}`;

const checksText = ({ state, reason }: Gate): Html =>
	h`${span(state)}: ${span(reason)}`;

const gateWords = (s: SliceView, gates: readonly Gate[]): Html =>
	isAwaiting(s) ? h`, checks ${checksText(gateOf(gates, s.file))}` : NOTHING;

const featureBlock = (f: FeatureView, gates: readonly Gate[]): Html =>
	block(mono(f.slug), [
		pair("path", mono(f.path)),
		pair("status", docStatus(f.status)),
		pair("branch", f.branch === null ? h`none` : mono(f.branch)),
		pair("last changed", f.last_changed ? span(f.last_changed) : h`unknown`),
		...(f.intent === null
			? []
			: [pair("intent", h`approval ${span(f.intent.approval)}`)]),
		...f.slices.map((s) =>
			pair(
				s.id,
				h`${docStatus(s.status)}, approval ${span(s.approval)}${
					s.acceptance === undefined
						? NOTHING
						: h`, ${span(s.acceptance.state)}${s.acceptance.reason ? h`: ${span(s.acceptance.reason)}` : NOTHING}${gateWords(s, gates)}`
				}`,
			),
		),
	]);

const featureBlocks = ({ board: { features }, plans }: FeaturesView): Html[] =>
	"status" in features ? [] : features.map((f) => featureBlock(f, plans.gates));

const workOf = (view: BoardView): Html => {
	switch (view.mode) {
		case "map":
			return group(
				"Steps",
				view.board.items.map((i) => stepBlock(i, view)),
				"narrow",
			);
		case "features":
			return group("Features", featureBlocks(view));
		case "map-list":
			return group(
				"Map files",
				view.board.maps.map((m) =>
					block(mono(m.effort), [
						pair("path", mono(m.path)),
						pair("state", span(m.state)),
					]),
				),
			);
	}
};

// ---- the sources -----------------------------------------------------------------------

const snapshotText = ({ snapshot, map }: MapBoard): Html => {
	switch (snapshot?.status) {
		case "present":
			return h` The GitHub issues are as saved at ${span(snapshot.fetched_at)}.`;
		case "missing":
			return h` The GitHub issues are not saved here yet. Run odin map sync ${span(map.effort)}.`;
		default:
			return NOTHING;
	}
};

const sourcesOf = (view: BoardView): Html => {
	const map =
		view.mode === "map"
			? h` and docs/maps/${span(view.board.map.effort)}.md (updated ${span(view.board.map.updated)}).${snapshotText(view.board)}`
			: h`.`;
	return h`<p>Made from local git${map} Run git fetch first to see newer commits of others. Times are those of the computer that made this page.</p>
`;
};

/** The folded part, closed; its title counts the copies and the problems. */
export const detailsOf = (
	view: BoardView,
	warnings: readonly Warning[],
): Html => {
	const rows = view.board.worktrees;
	const copies = plural(rows.length, "copy", "copies");
	const count =
		warnings.length === 0
			? h`no warnings`
			: h`<strong>${plural(warnings.length, "warning")}</strong>`;
	const problems = warnings.map((w) =>
		block(h`<b>${w.title}</b>: ${w.text}`, w.pairs),
	);
	return h`<details><summary>Working copies and warnings <span class="count">(${copies}, ${count})</span></summary>
${group("Warnings", problems)}${group(
	"Working copies",
	rows.map((r) => copyBlock(view, r)),
)}${workOf(view)}${sourcesOf(view)}</details>
`;
};
