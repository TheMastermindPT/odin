// evidence-post.ts — `odin evidence --post`: one PR comment, upserted, after the card
// passed the pre-send gate (cross-gate.ts; the caller runs it before anything here).
//   target    `--repo` / `--pr`, else GITHUB_REPOSITORY and the GITHUB_EVENT_PATH
//             event's `pull_request.number`.
//   author    the signed-in login, `gh api user --jq .login`; in GitHub Actions
//             (GITHUB_ACTIONS=true) a 403 there is the installation token, read as
//             `github-actions[bot]`. Any other failure there writes nothing.
//   upsert    `gh api --paginate` lists the PR's comments as `{id, login}` for each
//             whose body holds MARKER (a null body read as empty); the first written
//             by the signed-in login is edited (PATCH), else one is created (POST). A
//             marked comment by anyone else is ignored. The login is matched in odin,
//             never written into the jq filter. The body goes through `--input` (a
//             JSON file), never the command line. Every gh call is bounded
//             (GH_TIMEOUT_MS).
//   fallback  no token (GH_TOKEN / GITHUB_TOKEN), a read-only refusal (HTTP 403 or
//             "Resource not accessible by integration": a fork's token), a gh call
//             that timed out, or gh unavailable as map-github reads it (gh.ts
//             isGhUnavailable: not installed, offline, HTTP 401 / bad credentials)
//             writes the card to $GITHUB_STEP_SUMMARY when it is set.
// Posting never changes the exit code: every failure is a diagnostic.

import { appendFileSync, readFileSync } from "node:fs";
import { messageOf } from "./evidence-types.ts";
import {
	GH_TIMEOUT_MS,
	type Gh,
	type GhRun,
	gh,
	ghPaginate,
	ghSend,
	isGhUnavailable,
} from "./gh.ts";

const MARKER = "<!-- odin-evidence-card -->";

export type PostTarget = { readonly repo?: string; readonly pr?: string };

type Env = NodeJS.ProcessEnv;

const REPO = /^[\w.-]+\/[\w.-]+$/;

/** The PR number GITHUB_EVENT_PATH's event names, or undefined. */
const eventPr = (env: Env): string | undefined => {
	if (!env.GITHUB_EVENT_PATH) return undefined;
	try {
		const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf-8"));
		const n = event?.pull_request?.number;
		return Number.isInteger(n) ? String(n) : undefined;
	} catch {
		return undefined;
	}
};

type Target = { readonly repo: string; readonly pr: string };

const matches = (value: string | undefined, re: RegExp): value is string =>
	value !== undefined && re.test(value);

const resolveTarget = (given: PostTarget, env: Env): Target | null => {
	const repo = given.repo ?? env.GITHUB_REPOSITORY;
	const pr = given.pr ?? eventPr(env);
	if (!matches(repo, REPO)) return null;
	return matches(pr, /^\d+$/) ? { repo, pr } : null;
};

const READ_ONLY = /HTTP 403\b|Resource not accessible by integration/i;

const firstLine = (text: string): string => text.split("\n")[0] ?? "";

/** What happened, and why the card should go to the step summary instead, if so. */
type Upserted = { readonly fallback: string | null; readonly note: string };

const fallbackOf = (run: GhRun): string | null => {
	if (run.timedOut) return "gh timed out";
	if (READ_ONLY.test(run.err)) return "HTTP 403";
	return isGhUnavailable(run) ? "gh unavailable" : null;
};

const failed = (run: GhRun, what: string): Upserted => ({
	fallback: fallbackOf(run),
	note: `post: ${what} failed: ${firstLine(run.err)}`,
});

const ACTIONS_BOT = "github-actions[bot]";

/** The login the card's comment must be written by: `gh api user`'s, or, in GitHub
    Actions where the installation token may not read the user (HTTP 403),
    github-actions[bot]. Any other failure is the failed run. */
const signedInLogin = (env: Env, via: Gh): { login: string } | GhRun => {
	const run = gh(["api", "user", "--jq", ".login"], via);
	const login = run.out.trim();
	if (run.ok && login !== "") return { login };
	if (run.ok) return { ...run, ok: false, err: "gh api user printed no login" };
	const actionsToken = env.GITHUB_ACTIONS === "true" && READ_ONLY.test(run.err);
	return actionsToken ? { login: ACTIONS_BOT } : run;
};

/** The jq filter that keeps `{id, login}` of the comments holding MARKER (a null body
    is read as empty, never a jq error). The login is matched here, in odin, never
    written into the filter. */
const MARKED_COMMENTS = `.[] | select((.body // "") | contains("${MARKER}")) | {id, login: (.user.login // "")}`;

type Marked = { readonly id: string; readonly login: string };

/** One listing line as `{id, login}`, or null when it is not one. */
const markedOf = (line: string): Marked | null => {
	try {
		const { id, login } = JSON.parse(line);
		return Number.isInteger(id) && typeof login === "string"
			? { id: String(id), login }
			: null;
	} catch {
		return null;
	}
};

/** The id of the PR's evidence comment written by `login`, or undefined; a failed run
    when gh refused or printed a line that is no `{id, login}`. A marked comment by
    anyone else is ignored. */
const findComment = (
	target: Target,
	login: string,
	via: Gh,
): GhRun & { id?: string } => {
	const list = ghPaginate(
		`repos/${target.repo}/issues/${target.pr}/comments`,
		MARKED_COMMENTS,
		via,
	);
	if (!list.ok) return list;
	const marked = list.lines.map(markedOf);
	if (marked.some((m) => m === null))
		return {
			...list,
			ok: false,
			err: "gh printed a line that is no {id, login}",
		};
	const mine = marked.find((m) => m?.login === login);
	return mine ? { ...list, id: mine.id } : list;
};

/** POST a new comment, or PATCH comment `id`, with `body` sent as a JSON file. */
const writeComment = (
	target: Target,
	id: string | undefined,
	body: string,
	via: Gh,
): GhRun =>
	id === undefined
		? ghSend(
				"POST",
				`repos/${target.repo}/issues/${target.pr}/comments`,
				{ body },
				via,
			)
		: ghSend(
				"PATCH",
				`repos/${target.repo}/issues/comments/${id}`,
				{ body },
				via,
			);

/** Upserts the comment: what happened, and whether the step summary should hold it. */
const upsert = (target: Target, body: string, env: Env, via: Gh): Upserted => {
	const me = signedInLogin(env, via);
	if (!("login" in me)) return failed(me, "reading the signed-in login");
	const found = findComment(target, me.login, via);
	if (!found.ok) return failed(found, "listing comments");
	const write = writeComment(target, found.id, body, via);
	if (!write.ok) return failed(write, "writing the comment");
	return {
		fallback: null,
		note:
			found.id === undefined
				? "post: comment created"
				: `post: comment ${found.id} edited`,
	};
};

const summarise = (markdown: string, env: Env, why: string): string[] => {
	if (!env.GITHUB_STEP_SUMMARY)
		return [`post: ${why}; GITHUB_STEP_SUMMARY is not set`];
	try {
		appendFileSync(env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
		return [`post: ${why}; the card was written to the step summary`];
	} catch (error) {
		return [
			`post: ${why}; cannot write the step summary (${messageOf(error)})`,
		];
	}
};

/** Posts `markdown` (already gated) and returns the diagnostics; never throws. Each gh
    call runs at most `timeoutMs` (default GH_TIMEOUT_MS). */
export const postCard = (
	markdown: string,
	given: PostTarget,
	env: Env,
	{ timeoutMs = GH_TIMEOUT_MS }: { readonly timeoutMs?: number } = {},
): string[] => {
	const target = resolveTarget(given, env);
	if (target === null)
		return summarise(
			markdown,
			env,
			"no pull request target (--repo and --pr, or GITHUB_REPOSITORY and GITHUB_EVENT_PATH)",
		);
	if (!env.GH_TOKEN && !env.GITHUB_TOKEN)
		return summarise(markdown, env, "no token (GH_TOKEN or GITHUB_TOKEN)");
	const result = upsert(target, `${MARKER}\n${markdown}`, env, {
		env,
		timeoutMs,
	});
	if (result.fallback !== null)
		return [result.note, ...summarise(markdown, env, result.fallback)];
	return [result.note];
};
