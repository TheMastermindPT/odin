// map-publish.ts — `odin map publish <effort> [--apply] [--repo owner/repo]` (W3c S4c).
// It refuses a broken map. The plan: every item without an `issue` is an issue to
// create (its title, and a body that starts with the marker
// `<!-- odin-map:<effort>:<item.id> -->` and says why the item depends on others,
// map-issue-text.ts); every item with one may need its title updated, never its body.
// Before ANY gh call, dry run or not, every outgoing title and body, and every reason in
// `needs`, passes the pre-send gate (cross-gate.ts gatePacket): a hit is broken (exit 2)
// and is reported as `{"field","rule_id"}` only, never the value. A new body over GitHub's
// limit is broken there too, its item named.
//   dry run   (the default) reads the linked issues' titles and lists what would be
//             created and which titles would change; it never writes to GitHub.
//   --apply   lists every issue's body (paginated) and reuses an issue that already
//             holds an item's marker (on its own line, never a quoted one), so a run
//             that crashed half way never creates a duplicate; creates the rest, writes each number back into the
//             `odin-map` block only (map-writeback.ts), renamed into place
//             atomically, re-checks the map, and only then updates the titles: a
//             re-check that fails is broken with no title PATCHed (and says so). A
//             failure half way still writes back what was created before it, then is
//             broken.
// gh unreachable or not signed in is `uncertain` (exit 0) with the reason.

import type { CommandResult } from "./contract.ts";
import { gatePacket } from "./cross-gate.ts";
import type { EffortMap, MapItem } from "./map-file.ts";
import {
	createIssue,
	fetchIssue,
	type GitHub,
	listIssueBodies,
	type NoValue,
	retitleIssue,
} from "./map-github.ts";
import { isIssueOf, issueText, oneLine } from "./map-issue-text.ts";

type Create = {
	readonly id: string;
	readonly title: string;
	readonly body: string;
};
type Update = {
	readonly id: string;
	readonly issue: number;
	readonly title: string;
	readonly from: string;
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

/** The title updates: each linked item whose issue's title differs. */
const updatesOf = (
	items: readonly MapItem[],
	at: GitHub,
	notes: string[],
): Update[] | Failure => {
	const updates: Update[] = [];
	for (const item of items) {
		if (item.issue === undefined) continue;
		const answer = fetchIssue(at, item.issue);
		if (answer.kind === "missing") {
			notes.push(`item ${item.id}: issue ${item.issue} not found on GitHub`);
			continue;
		}
		if (answer.kind !== "ok") return answer;
		if (answer.value.title !== item.title)
			updates.push({
				id: item.id,
				issue: item.issue,
				title: item.title,
				from: answer.value.title,
			});
	}
	return updates;
};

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
		const found = listed.value.find((i) =>
			isIssueOf(i.body, plan.effort, create.id),
		);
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
		const answer = retitleIssue(at, u);
		if (answer.kind === "missing")
			return { kind: "broken", reason: `issue ${u.issue} not found` };
		if (answer.kind !== "ok") return answer;
	}
	return null;
};

/** The most characters GitHub takes as an issue's text. */
const MAX_BODY = 65_536;

/** Each planned issue whose text GitHub would refuse, named. */
const tooLong = (creates: readonly Create[]): string[] =>
	creates
		.filter((c) => c.body.length > MAX_BODY)
		.map(
			(c) =>
				`item ${c.id}: its issue text has ${c.body.length} characters, over GitHub's limit of ${MAX_BODY}; shorten its reasons in needs`,
		);

/** The line on the reused issues, whose text stays as it was; none without one. */
const reusedInfo = (created: PublishData["created"]): string[] => {
	const reused = created
		.filter((c) => c.reused)
		.map((c) => `item ${c.id} (issue ${c.issue})`);
	return reused.length === 0
		? []
		: [
				`reused, text left as it was (it may lack the reasons in needs): ${reused.join(", ")}`,
			];
};

/** The issues to create, and the gate's hits over every outgoing field. A reason is
    gated as the map has it and on one line, as its issue shows it: a term may match
    only one of the two. */
const planOf = ({ map, path }: PublishTarget) => {
	const creates = map.items
		.filter((i) => i.issue === undefined)
		.map((i) => ({ id: i.id, title: i.title, body: issueText(map, i, path) }));
	const hits = gateFields([
		...creates.flatMap((c) => [
			[`items.${c.id}.title`, c.title] as const,
			[`items.${c.id}.body`, c.body] as const,
		]),
		...map.items
			.filter((i) => i.issue !== undefined)
			.map((i) => [`items.${i.id}.title`, i.title] as const),
		...map.items.flatMap((i) =>
			Object.values(i.needs ?? {}).map(
				(reason) =>
					[`items.${i.id}.needs`, `${reason}\n${oneLine(reason)}`] as const,
			),
		),
	]);
	return { creates, hits };
};

const okResult = (
	summary: string,
	data: PublishData,
	notes: readonly string[],
	info: readonly string[] = [],
): CommandResult<PublishData> => ({
	status: "ok",
	exitCode: 0,
	verdict: notes.length > 0 ? "uncertain" : "acceptable",
	summary,
	data,
	diagnostics: [...notes, ...info],
});

/** The diagnostic for title updates held back by a failed re-check. */
const notUpdated = (updates: readonly Update[]): string =>
	`no title updated: ${updates.map((u) => u.id).join(", ") || "none was due"}`;

/** Creates, writes back and re-checks, then updates the titles of `plan` (the
    `--apply` half): a re-check that fails stops before any title is PATCHed. */
const applyPlan = (
	target: PublishTarget,
	plan: Omit<PublishData, "applied">,
	notes: readonly string[],
): CommandResult<PublishData> => {
	const { created, failure } = createAll(plan, target.at);
	const numbers = new Map(created.map((c) => [c.id, c.issue]));
	const checked = numbers.size > 0 ? target.writeBack(numbers) : [];
	const data = { ...plan, applied: true, created };
	const info = reusedInfo(created);
	if (failure !== null)
		return failedResult(failure, data, [...notes, ...info, ...checked]);
	if (checked.length > 0)
		return {
			status: "broken",
			summary: "map publish: the written-back map does not check",
			diagnostics: [...checked, notUpdated(plan.update), ...info],
		};
	const failed = updateAll(plan.update, target.at);
	if (failed !== null) return failedResult(failed, data, [...notes, ...info]);
	const reused = created.filter((c) => c.reused).length;
	return okResult(
		`map publish: ${created.length - reused} created, ${reused} reused, ${plan.update.length} title(s) updated`,
		data,
		notes,
		info,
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
	const long = tooLong(creates);
	if (long.length > 0)
		return {
			status: "broken",
			summary: `map publish: ${long.length} issue text(s) over GitHub's limit; nothing was sent`,
			diagnostics: long,
		};
	const base = {
		effort: target.map.effort,
		repo: target.at.repo,
		create: creates,
		created: [],
	};
	const notes: string[] = [];
	const updates = updatesOf(target.map.items, target.at, notes);
	if (!Array.isArray(updates))
		return failedResult(
			updates,
			{ ...base, applied: false, update: [] },
			notes,
		);
	const plan = { ...base, update: updates };
	if (apply) return applyPlan(target, plan, notes);
	return okResult(
		`map publish (dry run): ${creates.length} to create, ${updates.length} title(s) to update; nothing sent`,
		{ ...plan, applied: false },
		notes,
	);
};
