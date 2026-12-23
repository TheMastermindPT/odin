// map-github.ts — what the Wayfinder maps' GitHub mode (W3c S4c: `odin map sync`,
// `odin map publish`, `odin import-map`) asks GitHub, through gh.ts (bounded calls,
// bodies by `--input`, paginated listings), and how each answer is read:
//   ok           the value, its shape checked (a malformed answer is broken);
//   missing      HTTP 404: the issue is not there;
//   unavailable  gh cannot be reached or is not signed in (not installed, timed out,
//                offline, no token / `gh auth login`): nothing can be known, the
//                caller writes nothing and says so (uncertain, exit 0);
//   broken       any other refusal, its first line kept.
// The repository is `--repo owner/repo`, else GITHUB_REPOSITORY, else the GitHub
// remote `origin` names; none is a broken call.

import { UsageError } from "./contract.ts";
import {
	type Gh,
	type GhRun,
	gh,
	ghPaginate,
	ghSend,
	isGhUnavailable,
} from "./gh.ts";
import { runGit } from "./git.ts";

export type Answer<T> =
	| { readonly kind: "ok"; readonly value: T }
	| { readonly kind: "missing" }
	| { readonly kind: "unavailable"; readonly reason: string }
	| { readonly kind: "broken"; readonly reason: string };

/** An answer that is not a value: the same for any value type. */
export type NoValue = Exclude<Answer<never>, { kind: "ok" }>;

export type IssueState = {
	readonly state: string;
	readonly title: string;
	readonly url: string;
};

const REPO = /^[\w.-]+\/[\w.-]+$/;
const ORIGIN = /(?:^|[/@])github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/;

/** Where a call looks for its repository: its `--repo`, the worktree (for `origin`),
    and how gh is reached (its environment for GITHUB_REPOSITORY). */
export type RepoQuery = {
	readonly given: string | undefined;
	readonly root: string;
	readonly via: Gh;
};

/** The repository the call names, else the environment's, else origin's. */
export const gitHubOf = ({ given, root, via }: RepoQuery): GitHub => {
	if (given !== undefined) return { repo: givenRepo(given), via };
	const repo = envRepo(via.env) ?? originRepo(root);
	if (repo !== null) return { repo, via };
	throw new UsageError(
		"no GitHub repository: pass --repo owner/repo (or set GITHUB_REPOSITORY)",
	);
};

const givenRepo = (given: string): string => {
	if (!REPO.test(given))
		throw new UsageError(`--repo ${given} must be owner/repo`);
	return given;
};

const envRepo = (env: NodeJS.ProcessEnv): string | null => {
	const repo = env.GITHUB_REPOSITORY ?? "";
	return REPO.test(repo) ? repo : null;
};

/** The `owner/repo` the GitHub remote `origin` names, or null. */
const originRepo = (root: string): string | null => {
	const origin = runGit(root, ["remote", "get-url", "origin"]);
	if (!origin.ok) return null;
	return ORIGIN.exec(origin.stdout.trim())?.[1] ?? null;
};

const NOT_FOUND = /HTTP 404|\bNot Found\b/i;

const firstLine = (text: string): string =>
	text.split(/\r?\n/).find((line) => line.trim() !== "") ?? "gh failed";

/** What a failed gh run means. */
const failureOf = (run: GhRun): NoValue => {
	if (isGhUnavailable(run))
		return { kind: "unavailable", reason: firstLine(run.err) };
	if (NOT_FOUND.test(run.err)) return { kind: "missing" };
	return { kind: "broken", reason: firstLine(run.err) };
};

type Json = { readonly [key: string]: unknown };

const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** The JSON value gh printed, read by `pick`; a malformed answer is broken. */
const readJson = <T>(
	run: GhRun,
	what: string,
	pick: (value: unknown) => T | null,
): Answer<T> => {
	if (!run.ok) return failureOf(run);
	let value: unknown;
	try {
		value = JSON.parse(run.out);
	} catch {
		return { kind: "broken", reason: `${what}: gh printed no JSON` };
	}
	const picked = pick(value);
	return picked === null
		? { kind: "broken", reason: `${what}: unexpected answer from gh` }
		: { kind: "ok", value: picked };
};

const issueStateOf = (value: unknown): IssueState | null =>
	isObject(value) &&
	typeof value.state === "string" &&
	typeof value.title === "string" &&
	typeof value.html_url === "string"
		? { state: value.state, title: value.title, url: value.html_url }
		: null;

/** One repository on GitHub and how gh reaches it. */
export type GitHub = { readonly repo: string; readonly via: Gh };

/** Issue `n`'s state, title and URL. */
export const fetchIssue = (at: GitHub, n: number): Answer<IssueState> =>
	readJson(
		gh(["api", `repos/${at.repo}/issues/${n}`], at.via),
		`issue ${n}`,
		issueStateOf,
	);

export type IssueText = { readonly title: string; readonly body: string };

/** An issue's title and body; GitHub gives an empty body as null. */
const issueTextOf = (value: unknown): IssueText | null => {
	const title = fieldOf(value, "title");
	const body = fieldOf(value, "body");
	if (typeof title !== "string") return null;
	if (body === null) return { title, body: "" };
	return typeof body === "string" ? { title, body } : null;
};

/** Issue `n`'s title and body (kept apart from fetchIssue: a body never reaches the
    offline snapshot). */
export const fetchIssueText = (at: GitHub, n: number): Answer<IssueText> =>
	readJson(
		gh(["api", `repos/${at.repo}/issues/${n}`], at.via),
		`issue ${n}`,
		issueTextOf,
	);

const numberOf = (value: unknown): number | null =>
	isObject(value) && Number.isInteger(value.number) && Number(value.number) > 0
		? Number(value.number)
		: null;

/** Every issue's number and body, all pages (pull requests left out). */
export const listIssueBodies = (at: GitHub): Answer<readonly BodyRow[]> => {
	const run = ghPaginate(
		`repos/${at.repo}/issues?state=all&per_page=100`,
		'.[] | select(.pull_request == null) | {number, body: (.body // "")}',
		at.via,
	);
	if (!run.ok) return failureOf(run);
	const rows = run.lines.map((line) => bodyRowOf(parsed(line)));
	return rows.every((row) => row !== null)
		? { kind: "ok", value: rows as BodyRow[] }
		: { kind: "broken", reason: "issue listing: unexpected answer from gh" };
};

type BodyRow = { readonly number: number; readonly body: string };

/** The JSON value of `line`, or undefined when it is not JSON. */
const parsed = (line: string): unknown => {
	try {
		return JSON.parse(line);
	} catch {
		return undefined;
	}
};

const fieldOf = (value: unknown, key: string): unknown =>
	isObject(value) ? value[key] : undefined;

const bodyRowOf = (value: unknown): BodyRow | null => {
	const number = numberOf(value);
	const body = fieldOf(value, "body");
	if (typeof body !== "string") return null;
	return number === null ? null : { number, body };
};

/** Creates an issue; its number. */
export const createIssue = (
	at: GitHub,
	issue: { readonly title: string; readonly body: string },
): Answer<number> =>
	readJson(
		ghSend("POST", `repos/${at.repo}/issues`, issue, at.via),
		"create issue",
		numberOf,
	);

/** Sets the given fields of issue `n`, and no other. */
export const editIssue = (
	at: GitHub,
	n: number,
	fields: Partial<IssueText>,
): Answer<number> =>
	readJson(
		ghSend("PATCH", `repos/${at.repo}/issues/${n}`, fields, at.via),
		`update issue ${n}`,
		numberOf,
	);

export type IssueFilter =
	| { readonly milestone: string }
	| { readonly label: string };

export type ListedIssue = {
	readonly number: number;
	readonly title: string;
	readonly state: "open" | "closed";
};

const STATES: { readonly [state: string]: ListedIssue["state"] } = {
	open: "open",
	closed: "closed",
};

const listedOf = (value: unknown): ListedIssue | null => {
	const number = numberOf(value);
	const title = fieldOf(value, "title");
	const state = STATES[String(fieldOf(value, "state")).toLowerCase()];
	if (number === null) return null;
	if (typeof title !== "string") return null;
	return state === undefined ? null : { number, title, state };
};

/** The most issues a listing takes. gh asks for one more: getting it back means the
    selection was cut, which is broken, never a silently shorter list. */
const LIST_LIMIT = 1000;

/** The issues of a milestone or a label, open and closed; broken when more than
    LIST_LIMIT match. (`gh api --paginate` cannot filter by a milestone's title.) */
export const listIssues = (
	at: GitHub,
	filter: IssueFilter,
): Answer<readonly ListedIssue[]> => {
	const by =
		"milestone" in filter
			? ["--milestone", filter.milestone]
			: ["--label", filter.label];
	const run = gh(
		[
			"issue",
			"list",
			"--repo",
			at.repo,
			"--state",
			"all",
			"--limit",
			String(LIST_LIMIT + 1),
			"--json",
			"number,title,state",
			...by,
		],
		at.via,
	);
	const listed = readJson(run, "issue list", (value) => {
		if (!Array.isArray(value)) return null;
		const issues = value.map(listedOf);
		return issues.every((i) => i !== null) ? issues : null;
	});
	return listed.kind === "ok" && listed.value.length > LIST_LIMIT
		? {
				kind: "broken",
				reason: `issue list: more than ${LIST_LIMIT} issues match; the listing would be cut short`,
			}
		: listed;
};
