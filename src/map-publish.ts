// map-publish.ts — `odin map publish <effort> [--apply] [--repo owner/repo]` (W3c S4c).
// It refuses a broken map. The plan: every item without an `issue` is an issue to
// create (its title, and a body that starts with the marker
// `<!-- odin-map:<effort>:<item.id> -->`, map-issue-text.ts); every item with one may
// need its title updated, and the dependency part of its body when the issue holds the
// item's marker (a body without it is not the map's: left alone, and said when the item
// has dependencies). Before ANY gh call, dry run or not, every outgoing title, body and
// dependency reason passes the pre-send gate (cross-gate.ts gatePacket): a hit is broken
// (exit 2) and is reported as `{"field","rule_id"}` only, never the value.
//   dry run   (the default) reads the linked issues and lists what would be created and
//             which titles and bodies would change, each with the exact text `--apply`
//             would send; it never writes to GitHub.
//   --apply   lists every issue's body (paginated) and reuses an issue that already
//             holds an item's marker, so a run that crashed half way never creates a
//             duplicate; creates the rest, writes each number back into the
//             `odin-map` block only (map-writeback.ts), renamed into place
//             atomically, re-checks the map, and only then updates the issues: a
//             re-check that fails is broken with nothing PATCHed (and says so). A
//             failure half way still writes back what was created before it, then is
//             broken.
// gh unreachable or not signed in is `uncertain` (exit 0) with the reason.

import type { CommandResult } from "./contract.ts";
import { gatePacket } from "./cross-gate.ts";
import type { EffortMap, MapItem } from "./map-file.ts";
import {
	createIssue,
	editIssue,
	fetchIssueText,
	type GitHub,
	type IssueText,
	listIssueBodies,
	type NoValue,
} from "./map-github.ts";
import { issueText, markerOf, needsText, withNeeds } from "./map-issue-text.ts";

type Create = {
	readonly id: string;
	readonly title: string;
	readonly body: string;
};
/** A linked issue to change: its title when `title` is not `from`, its whole new body
    when `body` is there. */
type Update = {
	readonly id: string;
	readonly issue: number;
	readonly title: string;
	readonly from: string;
	readonly body?: string;
};

export type PublishData = {
	readonly effort: string;
	readonly repo: string;
	readonly applied: boolean;
	readonly create: readonly Create[];
	readonly update: readonly Update[];
	readonly created: readonly {
		readonly id: string;
		readonly issue: number;
		readonly reused: boolean;
	}[];
};

/** What publishing needs from the command: the map, where it lives, and how to
    write the numbers back and re-check it. */
export type PublishTarget = {
	readonly map: EffortMap;
	readonly path: string;
	readonly at: GitHub;
	readonly writeBack: (
		issues: ReadonlyMap<string, number>,
	) => readonly string[];
};

/** Every gate hit of the outgoing fields, as `{"field","rule_id"}` lines. */
export const gateFields = (
	fields: readonly (readonly [string, string])[],
): string[] => [
	...new Set(
		fields.flatMap(([field, text]) =>
			gatePacket(field, text).map((hit) =>
				JSON.stringify({ field: hit.file, rule_id: hit.rule_id }),
			),
		),
	),
];

type Failure = Exclude<NoValue, { kind: "missing" }>;

const failedResult = (
	failure: Failure,
	data: PublishData,
	notes: readonly string[] = [],
): CommandResult<PublishData> =>
	failure.kind === "broken"
		? {
				status: "broken",
				summary: `map publish: gh failed for ${data.repo}`,
				diagnostics: [...notes, failure.reason],
			}
		: {
				status: "ok",
				exitCode: 0,
				verdict: "uncertain",
				summary: "map publish: GitHub unavailable",
				data,
				diagnostics: [...notes, `unavailable: ${failure.reason}`],
			};

/** What a run has to say: `notes` make it uncertain, `info` does not. */
type Said = { readonly notes: string[]; readonly info: string[] };

/** The new body of `item`'s issue, or undefined when it stays as it is. */
const newBodyOf = (
	map: EffortMap,
	item: MapItem,
	body: string,
	said: Said,
): string | undefined => {
	const needs = needsText(map, item);
	const edit = withNeeds(body, markerOf(map.effort, item.id), needs);
	if (edit.kind === "text") return edit.body === body ? undefined : edit.body;
	const issue = `item ${item.id}: issue ${item.issue}`;
	if (edit.kind === "damaged")
		said.notes.push(
			`${issue} does not hold exactly one odin-map-needs part (start and end marker); its text was left alone`,
		);
	else if (needs !== "")
		said.info.push(
			`${issue} was not written by this map (no marker); its text was left alone and does not show the item's dependencies`,
		);
	return undefined;
};

/** The change `item`'s issue needs, given its text now, or null. */
const updateOf = (
	map: EffortMap,
	item: MapItem & { readonly issue: number },
	now: IssueText,
	said: Said,
): Update | null => {
	const body = newBodyOf(map, item, now.body, said);
	if (now.title === item.title && body === undefined) return null;
	const { id, issue, title } = item;
	const update = { id, issue, title, from: now.title };
	return body === undefined ? update : { ...update, body };
};

const isLinked = (
	item: MapItem,
): item is MapItem & { readonly issue: number } => item.issue !== undefined;

/** The updates: each linked item whose issue's title or dependency part differs. */
const updatesOf = (
	map: EffortMap,
	at: GitHub,
	said: Said,
): Update[] | Failure => {
	const updates: Update[] = [];
	for (const item of map.items.filter(isLinked)) {
		const answer = fetchIssueText(at, item.issue);
		if (answer.kind === "missing") {
			said.notes.push(
				`item ${item.id}: issue ${item.issue} not found on GitHub`,
			);
			continue;
		}
		if (answer.kind !== "ok") return answer;
		const update = updateOf(map, item, answer.value, said);
		if (update !== null) updates.push(update);
	}
	return updates;
};

const retitled = (updates: readonly Update[]): Update[] =>
	updates.filter((u) => u.title !== u.from);

const rewritten = (updates: readonly Update[]): Update[] =>
	updates.filter((u) => u.body !== undefined);

/** `2 title(s) and 1 text(s)`: what `updates` change. */
const countsOf = (updates: readonly Update[]): string =>
	`${retitled(updates).length} title(s) and ${rewritten(updates).length} text(s)`;

type Applied = {
	readonly created: PublishData["created"];
	readonly failure: Failure | null;
};

/** A 404 on the repository's issues: the repository itself is not there. */
const noRepo = (answer: NoValue, at: GitHub): Failure =>
	answer.kind === "missing"
		? { kind: "broken", reason: `repository ${at.repo} not found` }
		: answer;

/** Creates each planned issue of `plan`, or reuses the one that already holds its
    marker. */
const createAll = (plan: Omit<PublishData, "applied">, at: GitHub): Applied => {
	// Nothing to create: no need to page through every issue looking for markers.
	if (plan.create.length === 0) return { created: [], failure: null };
	const listed = listIssueBodies(at);
	if (listed.kind !== "ok") return { created: [], failure: noRepo(listed, at) };
	const created: { id: string; issue: number; reused: boolean }[] = [];
	for (const create of plan.create) {
		const marker = markerOf(plan.effort, create.id);
		const found = listed.value.find((i) => i.body.includes(marker));
		if (found !== undefined) {
			created.push({ id: create.id, issue: found.number, reused: true });
			continue;
		}
		const answer = createIssue(at, { title: create.title, body: create.body });
		if (answer.kind !== "ok") return { created, failure: noRepo(answer, at) };
		created.push({ id: create.id, issue: answer.value, reused: false });
	}
	return { created, failure: null };
};

const updateAll = (updates: readonly Update[], at: GitHub): Failure | null => {
	for (const u of updates) {
		const answer = editIssue(at, u.issue, {
			...(u.title === u.from ? {} : { title: u.title }),
			...(u.body === undefined ? {} : { body: u.body }),
		});
		if (answer.kind === "missing")
			return { kind: "broken", reason: `issue ${u.issue} not found` };
		if (answer.kind !== "ok") return answer;
	}
	return null;
};

/** The issues to create, and the gate's hits over every outgoing field. A reason is
    gated as the map has it too: its issue shows it on one line, `<` escaped, which must
    not hide a term from the gate. */
const planOf = ({ map, path }: PublishTarget) => {
	const creates = map.items
		.filter((i) => !isLinked(i))
		.map((i) => ({ id: i.id, title: i.title, body: issueText(map, i, path) }));
	const bodies = new Map(creates.map((c) => [c.id, c.body]));
	const hits = gateFields(
		map.items.flatMap((i) => [
			[`items.${i.id}.title`, i.title] as const,
			[`items.${i.id}.body`, bodies.get(i.id) ?? needsText(map, i)] as const,
			...Object.values(i.needs ?? {}).map(
				(reason) => [`items.${i.id}.needs`, reason] as const,
			),
		]),
	);
	return { creates, hits };
};

const okResult = (
	summary: string,
	data: PublishData,
	{ notes, info }: Said,
): CommandResult<PublishData> => ({
	status: "ok",
	exitCode: 0,
	verdict: notes.length > 0 ? "uncertain" : "acceptable",
	summary,
	data,
	diagnostics: [...notes, ...info],
});

const idsOf = (updates: readonly Update[]): string =>
	updates.map((u) => u.id).join(", ") || "none was due";

/** The diagnostics for updates held back by a failed re-check. */
const notUpdated = (updates: readonly Update[]): string[] => [
	`no title updated: ${idsOf(retitled(updates))}`,
	`no issue text updated: ${idsOf(rewritten(updates))}`,
];

/** Creates, writes back and re-checks, then sends the updates of `plan` (the
    `--apply` half): a re-check that fails stops before any issue is PATCHed. */
const applyPlan = (
	target: PublishTarget,
	plan: Omit<PublishData, "applied">,
	said: Said,
): CommandResult<PublishData> => {
	const notes = [...said.notes, ...said.info];
	const { created, failure } = createAll(plan, target.at);
	const numbers = new Map(created.map((c) => [c.id, c.issue]));
	const checked = numbers.size > 0 ? target.writeBack(numbers) : [];
	const data = { ...plan, applied: true, created };
	if (failure !== null)
		return failedResult(failure, data, [...notes, ...checked]);
	if (checked.length > 0)
		return {
			status: "broken",
			summary: "map publish: the written-back map does not check",
			diagnostics: [...checked, ...notUpdated(plan.update)],
		};
	const failed = updateAll(plan.update, target.at);
	if (failed !== null) return failedResult(failed, data, notes);
	const reused = created.filter((c) => c.reused).length;
	return okResult(
		`map publish: ${created.length - reused} created, ${reused} reused, ${countsOf(plan.update)} updated`,
		data,
		said,
	);
};

/** Publishes `target.map` to `target.repo` (a dry run unless `apply`). */
export const publishMap = (
	target: PublishTarget,
	apply: boolean,
): CommandResult<PublishData> => {
	const { creates, hits } = planOf(target);
	if (hits.length > 0)
		return {
			status: "broken",
			summary: `map publish: the pre-send gate blocked ${hits.length} field finding(s); nothing was sent`,
			diagnostics: hits,
		};
	const base = {
		effort: target.map.effort,
		repo: target.at.repo,
		create: creates,
		created: [],
	};
	const said: Said = { notes: [], info: [] };
	const updates = updatesOf(target.map, target.at, said);
	if (!Array.isArray(updates))
		return failedResult(updates, { ...base, applied: false, update: [] }, [
			...said.notes,
			...said.info,
		]);
	const plan = { ...base, update: updates };
	if (apply) return applyPlan(target, plan, said);
	return okResult(
		`map publish (dry run): ${creates.length} to create, ${countsOf(updates)} to update; nothing sent`,
		{ ...plan, applied: false },
		said,
	);
};
