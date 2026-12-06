// board-items.ts — the technical drawer lines of one effort-map item on `odin board`'s
// page (its id and kind, status, owner, plan file, dependencies, issue), shared by
// Waiting on you and the effort's progress. The one link the page makes is here: an
// issue's URL from the offline snapshot, only when it is http(s); anything else is text.

import { type Html, h, joined, mono, pair, span } from "./board-html-parts.ts";
import type { MapBoard } from "./board-read.ts";
import type { MapItem } from "./map-file.ts";

export const idPair = (item: MapItem): Html =>
	pair("id", h`${span(item.id)} (${span(item.kind)})`, "mono");

export const statusPair = (item: MapItem): Html =>
	pair("status", span(item.status));

export const ownerPair = (item: MapItem): Html[] =>
	item.owner ? [pair("owner", span(item.owner))] : [];

export const planPair = (ref: string | undefined): Html[] =>
	ref === undefined ? [] : [pair("plan file", mono(ref))];

export const dependsPair = (item: MapItem, items: readonly MapItem[]) => {
	if (item.depends_on.length === 0) return [];
	const deps = item.depends_on.map((id) => {
		const status = items.find((i) => i.id === id)?.status ?? "unknown";
		return h`${span(id)} (${span(status)})`;
	});
	return [pair("depends on", joined(deps), "mono")];
};

const WEB_URL = /^https?:\/\//i;

/** The snapshot's URL of `issue` when it is an http(s) one, else null. */
const urlOf = (board: MapBoard, issue: number): string | null => {
	const { snapshot } = board;
	if (snapshot?.status !== "present") return null;
	const url = snapshot.issues?.find((i) => i.issue === issue)?.url ?? null;
	return url !== null && WEB_URL.test(url) ? url : null;
};

const issueTag = (issue: number, board: MapBoard): Html => {
	const url = urlOf(board, issue);
	return url === null
		? h`<span class="issue-link">#${span(issue)}</span>`
		: h`<a class="issue-link" href="${url}">#${span(issue)}</a>`;
};

/** The item's issue, with the snapshot's time when `synced` and one is present. */
export const issuePair = (
	item: MapItem,
	board: MapBoard,
	synced = false,
): Html[] => {
	if (item.issue === undefined) return [];
	const { snapshot } = board;
	const at =
		synced && snapshot?.status === "present"
			? h` · synced ${span(snapshot.fetched_at)}`
			: h``;
	return [pair("issue", h`${issueTag(item.issue, board)}${at}`, "mono")];
};
