// import-map.ts — `odin import-map --effort <slug> (--milestone <name> | --label <name> |
// --issues <n,n,...>) [--repo owner/repo] [--title "<text>"]` (W3c S4c): a new
// Wayfinder map `docs/maps/<slug>.md` bootstrapped from GitHub issues, one item each:
//   { id: "i<n>", title, kind: "task", status: open -> todo, closed -> done,
//     depends_on: [], issue: n }, by issue number.
// It NEVER overwrites a map: one already there is a broken call (exit 2), and the file
// is linked into place (odin-dir.ts createFile), so one that appears meanwhile is not
// overwritten either. Every issue title and the map title pass the pre-send gate
// (cross-gate.ts) before anything is written (a hit is broken, `{"field","rule_id"}`
// only), and the generated text is checked like `odin map check` before it is written.
// gh unreachable or not signed in is `uncertain` (exit 0) and writes nothing; an issue
// `--issues` names that GitHub does not have is broken.

import { lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { parseCall, requirePositionals } from "./args.ts";
import { type Command, type CommandResult, UsageError } from "./contract.ts";
import { GH_TIMEOUT_MS, type Gh } from "./gh.ts";
import { requireEffort, rootsOf } from "./map.ts";
import { type MapItem, parseMap } from "./map-file.ts";
import {
	type Answer,
	fetchIssue,
	type GitHub,
	gitHubOf,
	type IssueFilter,
	type ListedIssue,
	listIssues,
} from "./map-github.ts";
import { gateFields } from "./map-publish.ts";
import { IMPORT_MAP_DATA_SCHEMA } from "./map-schema.ts";
import { createFile, strictlyInside } from "./odin-dir.ts";

const USAGE =
	'odin import-map --effort <slug> (--milestone <name> | --label <name> | --issues <n,n,...>) [--repo owner/repo] [--title "<text>"]';

type Source = IssueFilter | { readonly issues: readonly number[] };

const ISSUES = /^[1-9]\d*(?:,[1-9]\d*)*$/;

/** The one source the call names; a UsageError for none or more than one. */
const sourceOf = (values: {
	readonly milestone?: string;
	readonly label?: string;
	readonly issues?: string;
}): Source => {
	const given = (["milestone", "label", "issues"] as const).filter(
		(key) => values[key] !== undefined,
	);
	if (given.length !== 1)
		throw new UsageError(
			"name exactly one of --milestone, --label or --issues",
		);
	if (values.milestone !== undefined) return { milestone: values.milestone };
	if (values.label !== undefined) return { label: values.label };
	const list = values.issues ?? "";
	if (!ISSUES.test(list))
		throw new UsageError(`--issues ${list} must be issue numbers, n,n,...`);
	return { issues: [...new Set(list.split(",").map(Number))] };
};

/** The issues of `source`, or the first answer that is not one. */
const issuesOf = (
	at: GitHub,
	source: Source,
): Answer<readonly ListedIssue[]> => {
	if (!("issues" in source)) return listIssues(at, source);
	const found: ListedIssue[] = [];
	for (const n of source.issues) {
		const answer = fetchIssue(at, n);
		if (answer.kind === "missing")
			return { kind: "broken", reason: `issue ${n} not found in ${at.repo}` };
		if (answer.kind !== "ok") return answer;
		found.push({
			number: n,
			title: answer.value.title,
			state: answer.value.state === "closed" ? "closed" : "open",
		});
	}
	return { kind: "ok", value: found };
};

const itemOf = (issue: ListedIssue): MapItem => ({
	id: `i${issue.number}`,
	title: issue.title,
	kind: "task",
	status: issue.state === "closed" ? "done" : "todo",
	depends_on: [],
	issue: issue.number,
});

const describe = (source: Source): string => {
	if ("issues" in source) return `issues ${source.issues.join(", ")}`;
	return "milestone" in source
		? `milestone ${source.milestone}`
		: `label ${source.label}`;
};

const textOf = (job: Job, items: readonly MapItem[]): string => {
	const map = {
		schema_version: 1,
		effort: job.effort,
		title: job.title,
		updated: new Date().toISOString(),
		items,
	};
	const note = `Imported from GitHub (${job.repo}, ${describe(job.source)}) by odin import-map.`;
	return `# ${job.title}\n\n${note}\n\n\`\`\`odin-map\n${JSON.stringify(map, null, 2)}\n\`\`\`\n`;
};

/** `docs/maps/` under `root`, made if absent; throws when it leads out of `root`. */
const mapsDir = (root: string): string => {
	const dir = join(root, "docs", "maps");
	mkdirSync(dir, { recursive: true });
	if (!strictlyInside(realPosix(root), realPosix(dir)))
		throw new Error(
			`import-map: ${dir} leads outside the repository through a link: refusing to write`,
		);
	return dir;
};

type Values = {
	readonly effort?: string;
	readonly repo?: string;
	readonly title?: string;
	readonly milestone?: string;
	readonly label?: string;
	readonly issues?: string;
};

/** One import: the map to make, where, from what. */
type Job = {
	readonly effort: string;
	readonly repo: string;
	readonly at: GitHub;
	readonly source: Source;
	readonly root: string;
	readonly rel: string;
	readonly title: string;
};

/** Nothing written, and why: uncertain (exit 0). */
const nothing = (job: Job, summary: string, why: string): CommandResult => ({
	status: "ok",
	exitCode: 0,
	verdict: "uncertain",
	summary: `import-map: ${summary}; nothing written`,
	data: { effort: job.effort, repo: job.repo, path: null, items: [] },
	diagnostics: [why],
});

/** Gates, builds, checks and writes the map of `issues`. */
const writeImported = (
	job: Job,
	issues: readonly ListedIssue[],
): CommandResult => {
	const hits = gateFields([
		["title", job.title],
		...issues.map((i) => [`issues.${i.number}.title`, i.title] as const),
	]);
	if (hits.length > 0)
		return {
			status: "broken",
			summary: `import-map: the pre-send gate blocked ${hits.length} field finding(s); nothing was written`,
			diagnostics: hits,
		};
	const from = describe(job.source);
	if (issues.length === 0)
		return nothing(job, `no issue matched ${from}`, `no issue matched ${from}`);
	const items = issues.map(itemOf);
	const text = textOf(job, items);
	const parsed = parseMap(text, job.effort);
	if (parsed.problems.length > 0)
		return {
			status: "broken",
			summary: "import-map: the generated map does not check; nothing written",
			diagnostics: parsed.problems.map((p) => `${job.rel}: ${p}`),
		};
	createFile(join(mapsDir(job.root), `${job.effort}.md`), text);
	return {
		status: "ok",
		exitCode: 0,
		verdict: "acceptable",
		summary: `import-map: wrote ${job.rel} with ${items.length} item(s) from ${job.repo}`,
		data: { effort: job.effort, repo: job.repo, path: job.rel, items },
	};
};

/** The import the call asks for; a UsageError for a malformed one. */
const jobOf = (values: Values, cwd: string, via: Gh): Job => {
	if (values.effort === undefined) throw new UsageError("missing --effort");
	const effort = requireEffort(values.effort);
	const source = sourceOf(values);
	const { root } = rootsOf(cwd);
	const at = gitHubOf({ given: values.repo, root, via });
	const { repo } = at;
	return {
		effort,
		repo,
		at,
		source,
		root,
		rel: `docs/maps/${effort}.md`,
		title: values.title ?? `Imported from ${repo}`,
	};
};

const run = (values: Values, cwd: string, via: Gh): CommandResult => {
	const job = jobOf(values, cwd, via);
	if (
		lstatSync(join(job.root, ...job.rel.split("/")), { throwIfNoEntry: false })
	)
		return {
			status: "broken",
			summary: `import-map: ${job.rel} exists; never overwritten`,
			diagnostics: [`${job.rel} exists: import-map never overwrites a map`],
		};
	const answer = issuesOf(job.at, job.source);
	if (answer.kind === "unavailable")
		return nothing(job, "GitHub unavailable", `unavailable: ${answer.reason}`);
	if (answer.kind !== "ok")
		return {
			status: "broken",
			summary: `import-map: gh failed for ${job.repo}`,
			diagnostics: [answer.kind === "broken" ? answer.reason : "not found"],
		};
	return writeImported(
		job,
		[...answer.value].sort((a, b) => a.number - b.number),
	);
};

export const IMPORT_MAP_OPTIONS = {
	effort: { type: "string" },
	milestone: { type: "string" },
	label: { type: "string" },
	issues: { type: "string" },
	repo: { type: "string" },
	title: { type: "string" },
} as const;

export const importMapCommand: Command = {
	name: "import-map",
	summary:
		"Bootstrap a new Wayfinder map docs/maps/<slug>.md from GitHub issues (a milestone, a label or a list), checked before it is written; never overwrites a map.",
	usage: USAGE,
	judges: true,
	dataSchema: IMPORT_MAP_DATA_SCHEMA,
	run: (args, { cwd }): CommandResult => {
		const { values, positionals } = parseCall(args, IMPORT_MAP_OPTIONS);
		requirePositionals(positionals, 0, "nothing");
		return run(values, cwd, { env: process.env, timeoutMs: GH_TIMEOUT_MS });
	},
};
