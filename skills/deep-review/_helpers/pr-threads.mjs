// pr-threads.mjs: deterministic GitHub PR thread, review-body, and bot-overflow
// fetcher for `/odin:deep-review --pr <N>` (Phase 1B).
//
// CLI:
//   node pr-threads.mjs --pr <N> [--repo <owner/name>] [--json]
//
// Status contract (degrade-distinguishes-broken):
//   - Bad CLI args: exit 2; stderr `pr-threads: broken: <detail>` (or JSON error
//     when `--json` is passed).
//   - Working directory missing: exit 1; status "broken" (never "gh not installed").
//   - `gh` absent (ENOENT and the configured or PATH-located binary does not
//     exist): exit 0; status "unavailable", reason "gh not installed" (never
//     emits an empty thread list or 0 open threads).
//   - `gh` exists where spawn looks but cannot start (e.g. a missing shebang
//     interpreter or a bad .exe): exit 1; status "broken", reason
//     "gh could not start: <path> (...)". Only a gh.cmd-style script found
//     (Windows): broken, "gh found at <path> but cannot run without a shell".
//     A candidate whose metadata cannot be read (e.g. EACCES) keeps the spawn
//     failure broken: "<spawn error> (could not check <path>: <code>)".
//   - `gh` non-zero exit, auth error, GraphQL or JSON parse failure, output
//     past the read buffer (ENOBUFS), a requested connection without a `nodes`
//     array or boolean `pageInfo.hasNextPage` on any page, a non-object entry
//     in any `nodes` array (an empty array is valid), a review thread whose
//     `isResolved` is not a boolean, an unresolved review
//     thread whose nested `comments` connection is malformed, or an unresolved
//     review thread with more than 100 comments (nested comments are not
//     paged; resolved threads are only counted, so their comments are not
//     checked): exit 1;
//     status "broken" with a reason (never emits an empty or cut-off list).
//   - Success: exit 0; status "ok" with untrusted items and counts. Bodies are
//     kept whole: a suggestion block stays verbatim and sets hasSuggestion.
//
// Importable: classifyAuthor, hasSuggestionFence, parsePrPayload,
// fetchPrThreads, parseArgs, runCli.

import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { delimiter, extname, resolve } from "node:path";
import { isMain } from "../../_shared/is-main.mjs";

const CALL_TIMEOUT_MS = 30_000;
// One GraphQL page can carry 100 threads x 100 comments plus review bodies and
// issue comments; Node's 1 MiB spawnSync default is far too small for that.
const MAX_BUFFER_MIB = 128;
const MAX_PAGES = 50;
const PR_NUMBER_RE = /^[1-9]\d*$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const GRAPHQL_QUERY = `
query(
  $owner: String!
  $name: String!
  $number: Int!
  $includeThreads: Boolean!
  $includeReviews: Boolean!
  $includeComments: Boolean!
  $threadsCursor: String
  $reviewsCursor: String
  $commentsCursor: String
) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $threadsCursor) @include(if: $includeThreads) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          id
          isResolved
          isOutdated
          path
          line
          originalLine
          comments(first: 100) {
            pageInfo {
              hasNextPage
            }
            nodes {
              id
              author {
                login
                __typename
              }
              body
              url
              createdAt
            }
          }
        }
      }
      reviews(first: 100, after: $reviewsCursor) @include(if: $includeReviews) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          id
          state
          author {
            login
            __typename
          }
          body
          url
          submittedAt
        }
      }
      comments(first: 100, after: $commentsCursor) @include(if: $includeComments) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          id
          author {
            login
            __typename
          }
          body
          url
          createdAt
        }
      }
    }
  }
}
`.trim();

const firstLine = (text) =>
	String(text ?? "")
		.split(/\r?\n/)
		.map((l) => l.trim())
		.find(Boolean) || "(no message)";

/** Classify a GitHub author as bot or human and assign its canonical source tag. */
export function classifyAuthor(author) {
	const rawLogin = typeof author?.login === "string" ? author.login.trim() : "";
	const isBot =
		author?.__typename === "Bot" ||
		author?.type === "Bot" ||
		/\[bot\]$/i.test(rawLogin);

	if (isBot) {
		const stripped = rawLogin
			.replace(/\[bot\]$/i, "")
			.toLowerCase()
			.replace(/[^a-z0-9._-]/g, "");
		const slug = /^[a-z0-9]/.test(stripped) ? stripped : "unknown";
		return {
			login: rawLogin || "unknown",
			authorKind: "bot",
			source: `external:${slug}`,
		};
	}

	const slug = rawLogin.toLowerCase().replace(/[^a-z0-9._-]/g, "");
	return {
		login: rawLogin || "unknown",
		authorKind: "human",
		source: `human:${slug || "unknown"}`,
	};
}

// Generous on purpose: any backtick or tilde fence run followed by the word
// `suggestion`, at any indentation or position. A false "has suggestion" only
// asks the triage to look closer; a missed one would hide a patch. Exactly
// three fence characters match every longer run too (its last three), and
// keep the scan linear: an open-ended run would be retried from every start.
const SUGGESTION_FENCE_RE = /(?:`{3}|~{3})[ \t]*suggestion/i;

/** True when untrusted comment text carries a GitHub suggestion fence opener.
    The body itself is never edited: suggestion blocks stay in it verbatim as
    untrusted reviewer text, and the triage never applies or runs them. */
export function hasSuggestionFence(body) {
	return typeof body === "string" && SUGGESTION_FENCE_RE.test(body);
}

/** The untrusted body kept whole, with its suggestion flag. */
const untrustedText = (body) => ({
	body: typeof body === "string" ? body : "",
	hasSuggestion: hasSuggestionFence(body),
});

const PURE_LGTM_RE =
	/^(?:lgtm|looks good(?: to me)?|ship it|approved|\+1|:shipit:|👍)[.!?\s👍]*$/iu;
const REVIEW_ACTIONABLE_RE =
	/\bActionable comments posted:\s*[1-9]\d*|```suggestion|~~~suggestion|\b(?:major|critical|blocker|potential issue|outside diff range|nitpick(?:s)?|refactor suggestion|security|vulnerability|defect|bug|caution|warning)\b|(?:⚠️|🔴|🟡|🟠|🚨|🛠️|🐛)/iu;
// Template labels bots use for sections that never carry a finding.
const BOILERPLATE_LABEL =
	"(?:walkthrough|summary by [\\w.-]+|review details|review in progress|finishing touches)";
// A details summary is a template label only when it IS one once normalised,
// never when it merely contains one ("Retry walkthroughs: ..." is a finding).
const TEMPLATE_LABEL_RE = new RegExp(`^${BOILERPLATE_LABEL}$`);
const BOILERPLATE_LINE_RE = new RegExp(
	`^\\s*(?:#{1,6}\\s*)?[*_]*(?:${BOILERPLATE_LABEL}|actionable comments posted:\\s*0|no actionable comments were generated\\b.*)[*_:\\s]*$`,
	"i",
);
const DETAILS_OPEN_RE = /<details>/gi;
const DETAILS_TAG_RE = /<\/?details>/gi;
const SUMMARY_HEAD_RE = /<details>\s*<summary>/iy;
const SUMMARY_CLOSE_RE = /<\/summary>/gi;
// A template label is a few words; a longer summary is never one.
const MAX_LABEL_CHARS = 200;

/** Remove every span opening with `open` and ending with `close`, in one pass.
    An unterminated span is text: no later `close` exists, so the rest is kept
    as it stands rather than rescanned from each later `open`. */
function stripSpans(text, open, close) {
	let out = "";
	let pos = 0;
	for (;;) {
		const at = text.indexOf(open, pos);
		if (at < 0) return out + text.slice(pos);
		const end = text.indexOf(close, at + open.length);
		if (end < 0) return out + text.slice(pos);
		out += text.slice(pos, at);
		pos = end + close.length;
	}
}

const stripComments = (text) => stripSpans(text, "<!--", "-->");
const stripTags = (text) => stripSpans(text, "<", ">");

/** The summary text reduced to compare with a label: markup removed, trimmed,
    lowercased, spaces collapsed, leading and trailing punctuation or emoji cut. */
const normaliseLabel = (text) =>
	stripTags(text)
		.trim()
		.toLowerCase()
		.replace(/\s+/g, " ")
		.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");

/** A finder for the first match of global `re` at or after an offset that
    only grows, so the text is searched once however many times it is asked. */
function forwardFinder(text, re) {
	let found = -2;
	return (from) => {
		if (found === -1 || found >= from) return found;
		re.lastIndex = from;
		found = re.exec(text)?.index ?? -1;
		return found;
	};
}

/** True when the `<details>` at `at` opens with a summary that is a template
    label once normalised. */
function opensTemplateSummary(text, at, summaryCloseAfter) {
	SUMMARY_HEAD_RE.lastIndex = at;
	if (!SUMMARY_HEAD_RE.test(text)) return false;
	const from = SUMMARY_HEAD_RE.lastIndex;
	const close = summaryCloseAfter(from);
	if (close < 0 || close - from > MAX_LABEL_CHARS) return false;
	return TEMPLATE_LABEL_RE.test(normaliseLabel(text.slice(from, close)));
}

/** Index just past the `</details>` that closes the block opening at `start`,
    or -1 when it never closes. */
function endOfDetails(text, start) {
	DETAILS_TAG_RE.lastIndex = start;
	let depth = 0;
	for (
		let tag = DETAILS_TAG_RE.exec(text);
		tag;
		tag = DETAILS_TAG_RE.exec(text)
	) {
		depth += tag[0][1] === "/" ? -1 : 1;
		if (depth === 0) return DETAILS_TAG_RE.lastIndex;
	}
	return -1;
}

/** Remove collapsed `<details>` blocks whose summary is a template label, or
    return null when a template block never closes: its extent is unknown, so
    nothing after it may be discarded as boilerplate. */
function stripBoilerplateDetails(text) {
	const summaryCloseAfter = forwardFinder(text, SUMMARY_CLOSE_RE);
	let out = "";
	let pos = 0;
	DETAILS_OPEN_RE.lastIndex = 0;
	for (
		let open = DETAILS_OPEN_RE.exec(text);
		open;
		open = DETAILS_OPEN_RE.exec(text)
	) {
		if (!opensTemplateSummary(text, open.index, summaryCloseAfter)) continue;
		const end = endOfDetails(text, open.index);
		if (end < 0) return null;
		out += text.slice(pos, open.index);
		pos = end;
		DETAILS_OPEN_RE.lastIndex = end;
	}
	return out + text.slice(pos);
}

/** True when text is left once template sections, template heading lines and
    markup are removed: the review then carries something a bot actually said.
    An unclosed template block counts as substantive. */
function hasTextBeyondBoilerplate(visible) {
	const stripped = stripBoilerplateDetails(visible);
	if (stripped === null) return true;
	const lines = stripped
		.split("\n")
		.filter((line) => !BOILERPLATE_LINE_RE.test(line))
		.join("\n");
	return stripTags(lines).replace(/[\s*_#>🎉-]/gu, "").length > 0;
}

/** True when a PR review body contains substantive review content rather than
    empty text or pure LGTM/walkthrough boilerplate. A template heading alone
    never discards the review: only text that is boilerplate as a whole does. */
function isSubstantiveReviewBody(body, authorKind, state) {
	if (typeof body !== "string" || body.trim().length === 0) return false;
	const visible = stripComments(body).trim();
	if (visible.length === 0) return false;
	if (PURE_LGTM_RE.test(visible)) return false;
	if (authorKind === "human") return true;
	if (state === "CHANGES_REQUESTED") return true;
	if (REVIEW_ACTIONABLE_RE.test(body)) return true;
	return hasTextBeyondBoilerplate(visible);
}

const OVERFLOW_MARKER_RE =
	/<!--\s*(?:coderabbit-collapsed-overflow:v1:|cr-comment:v1:)/i;
const OVERFLOW_STRUCTURED_RE =
	/\bActionable comments posted:\s*[1-9]\d*|```suggestion|~~~suggestion|\*\*\[?(?:critical|major|blocker|high|medium|warning|caution|potential issue|bug|security|nitpick)\]?\*\*|_(?:⚠️\s*Potential issue|🛠️\s*Refactor suggestion|🧹\s*Nitpick|🔴\s*Critical|🟠\s*Major|🟡\s*Minor)|^#{1,4}\s*(?:Critical|Major|Findings|Issues Found|Security Findings|Review Comments|Actionable Comments)\b/imu;

/** True when a PR issue comment is a bot overflow or structured review comment. */
function isActionableOverflowComment(body, authorKind) {
	if (authorKind !== "bot") return false;
	if (typeof body !== "string" || body.trim().length === 0) return false;
	return OVERFLOW_MARKER_RE.test(body) || OVERFLOW_STRUCTURED_RE.test(body);
}

const nodesOf = (connection) => {
	if (Array.isArray(connection)) return connection.filter(Boolean);
	if (Array.isArray(connection?.nodes)) return connection.nodes.filter(Boolean);
	return [];
};

/** Parse a GitHub GraphQL PR payload (or direct { reviewThreads, reviews, comments }
    object) into untrusted items and summary counts. */
export function parsePrPayload(payload) {
	if (!payload || typeof payload !== "object") {
		throw new Error("empty or non-object PR payload");
	}
	if (Array.isArray(payload.errors) && payload.errors.length > 0) {
		throw new Error(firstLine(payload.errors[0]?.message ?? "GraphQL error"));
	}

	let prNode;
	if ("data" in payload) {
		prNode = payload.data?.repository?.pullRequest ?? null;
		if (!prNode) {
			throw new Error("pull request not found in GraphQL response");
		}
	} else if ("pullRequest" in payload) {
		prNode = payload.pullRequest;
		if (!prNode) {
			throw new Error("pull request not found in payload");
		}
	} else {
		prNode = payload;
	}

	const items = [];
	const counts = {
		total: 0,
		open: 0,
		resolved: 0,
		outdated: 0,
		bot: 0,
		human: 0,
		review_bodies: 0,
		overflow_comments: 0,
	};

	for (const thread of nodesOf(prNode.reviewThreads)) {
		if (thread.isResolved) {
			counts.resolved += 1;
			continue;
		}
		const rawComments = nodesOf(thread.comments);
		const comments = rawComments.map((comment) => {
			const who = classifyAuthor(comment.author);
			const clean = untrustedText(comment.body);
			return {
				id: comment.id ?? null,
				author: who.login,
				authorKind: who.authorKind,
				source: who.source,
				url: comment.url ?? null,
				createdAt: comment.createdAt ?? null,
				untrusted: true,
				hasSuggestion: clean.hasSuggestion,
				body: clean.body,
			};
		});
		const primary = comments[0] ?? null;
		const who = primary
			? {
					login: primary.author,
					authorKind: primary.authorKind,
					source: primary.source,
				}
			: classifyAuthor(null);
		const outdated = Boolean(thread.isOutdated);
		const hasSuggestion = comments.some((c) => c.hasSuggestion);

		items.push({
			id: thread.id ?? null,
			surface: "review-thread",
			path: thread.path ?? null,
			line: thread.line ?? thread.originalLine ?? null,
			originalLine: thread.originalLine ?? null,
			outdated,
			recheck_at_head: outdated,
			author: who.login,
			authorKind: who.authorKind,
			source: who.source,
			url: primary?.url ?? null,
			createdAt: primary?.createdAt ?? null,
			untrusted: true,
			hasSuggestion,
			body: primary?.body ?? "",
			comments,
		});

		counts.open += 1;
		if (outdated) counts.outdated += 1;
		if (who.authorKind === "bot") counts.bot += 1;
		else counts.human += 1;
	}

	for (const review of nodesOf(prNode.reviews)) {
		const who = classifyAuthor(review.author);
		if (!isSubstantiveReviewBody(review.body, who.authorKind, review.state)) {
			continue;
		}
		const clean = untrustedText(review.body);
		items.push({
			id: review.id ?? null,
			surface: "review-body",
			state: review.state ?? null,
			path: null,
			line: null,
			originalLine: null,
			outdated: false,
			recheck_at_head: false,
			author: who.login,
			authorKind: who.authorKind,
			source: who.source,
			url: review.url ?? null,
			createdAt: review.submittedAt ?? null,
			untrusted: true,
			hasSuggestion: clean.hasSuggestion,
			body: clean.body,
		});

		counts.review_bodies += 1;
		if (who.authorKind === "bot") counts.bot += 1;
		else counts.human += 1;
	}

	for (const comment of nodesOf(prNode.comments)) {
		const who = classifyAuthor(comment.author);
		if (!isActionableOverflowComment(comment.body, who.authorKind)) {
			continue;
		}
		const clean = untrustedText(comment.body);
		items.push({
			id: comment.id ?? null,
			surface: "overflow-comment",
			path: null,
			line: null,
			originalLine: null,
			outdated: false,
			recheck_at_head: false,
			author: who.login,
			authorKind: who.authorKind,
			source: who.source,
			url: comment.url ?? null,
			createdAt: comment.createdAt ?? null,
			untrusted: true,
			hasSuggestion: clean.hasSuggestion,
			body: clean.body,
		});

		counts.overflow_comments += 1;
		if (who.authorKind === "bot") counts.bot += 1;
		else counts.human += 1;
	}

	counts.total = items.length;
	return { items, counts };
}

const IS_WINDOWS = process.platform === "win32";
// The only extensions spawn (libuv) appends on Windows, in its order.
const SPAWN_EXTS = [".com", ".exe"];
// Spawn errors that say nothing about whether gh could start.
const NON_LAUNCH_ERRORS = new Set(["ENOBUFS", "ETIMEDOUT"]);

/** "file", "absent", or `{ path, code }` when the metadata cannot be read
    (e.g. EACCES in a folder without search permission): an unreadable
    candidate is never proof that gh is absent. */
function fileState(path) {
	try {
		return statSync(path, { throwIfNoEntry: false })?.isFile()
			? "file"
			: "absent";
	} catch (err) {
		if (err?.code === "ENOTDIR") return "absent";
		return { path, code: err?.code ?? "unknown error" };
	}
}

/** The first path that is a file, else the first one that could not be
    checked, else nothing. */
function firstFile(paths) {
	let unchecked = null;
	for (const path of paths) {
		const state = fileState(path);
		if (state === "file") return { found: path };
		if (state !== "absent") unchecked ??= state;
	}
	return unchecked ? { unchecked } : {};
}

// libuv's search path when PATH is unset on POSIX (_PATH_DEFPATH).
const POSIX_DEFAULT_PATH = "/usr/bin:/bin";

/** The folders spawn searches for a bare name, in order. Windows looks in
    the cwd first and skips empty entries. POSIX reads an empty entry
    (leading, trailing or doubled `:`, or an empty PATH) as the cwd, and an
    unset PATH as libuv's default path. */
function searchDirs(cwd) {
	const path = process.env.PATH;
	if (IS_WINDOWS) {
		return [cwd, ...(path || "").split(delimiter).filter(Boolean)];
	}
	return (path ?? POSIX_DEFAULT_PATH).split(delimiter).map((d) => d || cwd);
}

/** Every path gh may live at before extensions: a path-like name resolved
    against the spawn cwd, or a bare name in each folder spawn searches. */
function ghBases(bin, cwd) {
	if (/[\\/]/.test(bin)) return [resolve(cwd, bin)];
	return searchDirs(cwd).map((dir) => resolve(cwd, dir, bin));
}

/** The files spawn itself tries for one base: on Windows the literal name
    only when it has an extension, then .com, then .exe. */
const spawnCandidates = (base) =>
	IS_WINDOWS
		? [...(extname(base) ? [base] : []), ...SPAWN_EXTS.map((e) => base + e)]
		: [base];

/** Files Windows runs only through a shell (gh.cmd, gh.bat, gh.js, ...). */
const shellOnlyCandidates = (base) =>
	IS_WINDOWS
		? (process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD")
				.split(";")
				.map((ext) => ext.toLowerCase())
				.filter((ext) => ext && !SPAWN_EXTS.includes(ext))
				.map((ext) => base + ext)
		: [];

/** What a failed launch found: a file spawn tried but could not start, a
    file only a shell could run, a candidate that could not be checked, or
    nothing (gh is not installed). */
function locateGh(bin, cwd) {
	const bases = ghBases(bin, cwd);
	const runnable = firstFile(bases.flatMap(spawnCandidates));
	if (runnable.found) return { launchFailed: runnable.found };
	const script = firstFile(bases.flatMap(shellOnlyCandidates));
	if (script.found) return { shellOnly: script.found };
	const unchecked = runnable.unchecked ?? script.unchecked;
	return unchecked ? { uncheckedCandidate: unchecked } : {};
}

/** Why a spawn failed: a missing working directory, an existing gh that
    could not start (e.g. its shebang interpreter is missing), a gh only a
    shell can run, or else no gh at all (left unflagged). */
function spawnCause(res, bin, cwd) {
	const code = res.error?.code;
	if (!code || NON_LAUNCH_ERRORS.has(code)) return {};
	if (code === "ENOENT" && !existsSync(cwd)) return { missingCwd: cwd };
	return locateGh(bin, cwd);
}

/** Default gh runner honoring ODIN_GH_SCRIPT (tests) and ODIN_GH_BIN. */
function defaultRunGh(args, cwd) {
	const script = process.env.ODIN_GH_SCRIPT;
	const bin = script ? process.execPath : process.env.ODIN_GH_BIN || "gh";
	const finalArgs = script ? [script, ...args] : args;
	const res = spawnSync(bin, finalArgs, {
		cwd,
		encoding: "utf-8",
		env: {
			...process.env,
			LC_ALL: "C",
			GIT_TERMINAL_PROMPT: "0",
			GH_PROMPT_DISABLED: "1",
		},
		windowsHide: true,
		timeout: CALL_TIMEOUT_MS,
		maxBuffer: MAX_BUFFER_MIB * 1024 * 1024,
	});
	// spawn reports a missing cwd, and an existing gh that cannot start, as
	// ENOENT too; tell both apart from a missing gh.
	return {
		status: res.status,
		stdout: res.stdout ?? "",
		stderr: res.stderr ?? "",
		error: res.error ?? null,
		...spawnCause(res, bin, cwd),
	};
}

/** The broken reason for a gh call whose spawn itself failed. */
function spawnErrorReason(res) {
	if (res.error.code === "ENOBUFS") {
		return `gh output exceeded the ${MAX_BUFFER_MIB} MiB read buffer`;
	}
	if (res.missingCwd) return `working directory not found: ${res.missingCwd}`;
	if (res.shellOnly) {
		return `gh found at ${res.shellOnly} but cannot run without a shell`;
	}
	const message = firstLine(res.error.message);
	if (res.launchFailed) {
		return `gh could not start: ${res.launchFailed} (${message})`;
	}
	const unchecked = res.uncheckedCandidate;
	return unchecked
		? `${message} (could not check ${unchecked.path}: ${unchecked.code})`
		: message;
}

/** The broken reason for a failed gh call, read from the spawn error first. */
const ghFailureReason = (res) =>
	res.error
		? spawnErrorReason(res)
		: firstLine(res.stderr || res.stdout || `gh exited ${res.status}`);

/** Only an ENOENT with no other cause means gh is not installed. */
const isGhMissing = (res) =>
	res.error?.code === "ENOENT" &&
	!res.missingCwd &&
	!res.launchFailed &&
	!res.shellOnly &&
	!res.uncheckedCandidate;

function classifyGhFailure(ghRes, pr, repo) {
	const res = ghRes ?? {};
	const failure = isGhMissing(res)
		? { exitCode: 0, status: "unavailable", reason: "gh not installed" }
		: { exitCode: 1, status: "broken", reason: ghFailureReason(res) };
	return { ...failure, pr, ...(repo ? { repo } : {}) };
}

function parseJsonOrBroken(text, label, pr, repo) {
	try {
		return { value: JSON.parse(text) };
	} catch (err) {
		return {
			failure: {
				exitCode: 1,
				status: "broken",
				reason: `${label} returned invalid JSON (${firstLine(err?.message)})`,
				pr,
				...(repo ? { repo } : {}),
			},
		};
	}
}

/** A requested connection must carry a `nodes` array and a boolean
    `pageInfo.hasNextPage`; anything else is a broken read, never an empty one. */
const isWellFormedConnection = (connection) =>
	Array.isArray(connection?.nodes) &&
	typeof connection?.pageInfo?.hasNextPage === "boolean";

/** A node must be a plain object; `false`, `null`, a string, a number or an
    array in `nodes` is a broken read, never a skipped entry. */
const isNodeObject = (node) =>
	typeof node === "object" && node !== null && !Array.isArray(node);

function nextCursorOf(connection, seen, surfaceName) {
	const info = connection.pageInfo;
	if (!info.hasNextPage) return { cursor: null };
	if (!info.endCursor || seen.has(info.endCursor)) {
		return {
			error: `pagination cursor stalled on ${surfaceName}`,
		};
	}
	seen.add(info.endCursor);
	return { cursor: info.endCursor };
}

const THREAD_COMMENTS_LIMIT = 100;

/** An open thread's nested comments must be a well-formed connection of
    objects that ends on this page: pr-threads does not page nested comments,
    so a longer thread is broken rather than silently cut off. A resolved
    thread is only counted and its comments are never read, so none of these
    checks apply to it; an isResolved that is not a boolean is itself broken,
    since it cannot tell which threads are open. */
function threadCommentsError(thread) {
	if (typeof thread.isResolved !== "boolean") {
		return `gh api graphql returned a non-boolean isResolved on review thread ${thread.id}`;
	}
	if (thread.isResolved) return null;
	const comments = thread.comments;
	if (!isWellFormedConnection(comments)) {
		return `gh api graphql returned a malformed comments connection on review thread ${thread.id}`;
	}
	if (!comments.nodes.every(isNodeObject)) {
		return `gh api graphql returned a non-object entry in the comments nodes of review thread ${thread.id}`;
	}
	if (comments.pageInfo.hasNextPage) {
		return `review thread ${thread.id} has more than ${THREAD_COMMENTS_LIMIT} comments; pr-threads reads at most ${THREAD_COMMENTS_LIMIT} per thread`;
	}
	return null;
}

/** The three paged PR connections, in item order, with their query variables;
    `nodeError` vets each node of a surface whose nodes carry a nested connection. */
const PAGED_SURFACES = [
	{
		field: "reviewThreads",
		includeVar: "includeThreads",
		cursorVar: "threadsCursor",
		nodeError: threadCommentsError,
	},
	{
		field: "reviews",
		includeVar: "includeReviews",
		cursorVar: "reviewsCursor",
	},
	{
		field: "comments",
		includeVar: "includeComments",
		cursorVar: "commentsCursor",
	},
];

function buildGraphqlArgs(owner, name, pr, surfaces) {
	const args = [
		"api",
		"graphql",
		"-f",
		`query=${GRAPHQL_QUERY}`,
		"-f",
		`owner=${owner}`,
		"-f",
		`name=${name}`,
		"-F",
		`number=${pr}`,
	];
	for (const surface of surfaces) {
		args.push("-F", `${surface.includeVar}=${surface.need}`);
	}
	for (const surface of surfaces) {
		if (surface.cursor)
			args.push("-f", `${surface.cursorVar}=${surface.cursor}`);
	}
	return args;
}

/** Accumulate one page of every still-needed surface; return a broken reason
    when a requested connection is malformed or its cursor stalls. */
function takePage(prNode, surfaces) {
	for (const surface of surfaces) {
		if (!surface.need) continue;
		const connection = prNode[surface.field];
		if (!isWellFormedConnection(connection)) {
			return `gh api graphql returned a malformed ${surface.field} connection`;
		}
		const nodes = connection.nodes;
		if (!nodes.every(isNodeObject)) {
			return `gh api graphql returned a non-object entry in the ${surface.field} nodes`;
		}
		const nodeError = nodes.map((n) => surface.nodeError?.(n)).find(Boolean);
		if (nodeError) return nodeError;
		surface.nodes.push(...nodes);
		const next = nextCursorOf(connection, surface.seen, surface.field);
		if (next.error) return next.error;
		surface.cursor = next.cursor;
		surface.need = Boolean(next.cursor);
	}
	return null;
}

/** Fetch and parse all three PR review surfaces across GraphQL pages. */
export function fetchPrThreads({
	pr,
	repo = null,
	cwd = process.cwd(),
	runGh = (args) => defaultRunGh(args, cwd),
}) {
	if (!Number.isInteger(pr) || pr < 1) {
		return {
			exitCode: 2,
			status: "broken",
			reason: "--pr must be a positive integer",
			pr: null,
		};
	}

	let resolvedRepo = repo;
	if (!resolvedRepo) {
		const repoRes = runGh(["repo", "view", "--json", "nameWithOwner"]);
		if (repoRes?.error || repoRes?.status !== 0) {
			return classifyGhFailure(repoRes, pr, null);
		}
		const parsedRepo = parseJsonOrBroken(
			repoRes.stdout,
			"gh repo view",
			pr,
			null,
		);
		if (parsedRepo.failure) return parsedRepo.failure;
		const slug = parsedRepo.value?.nameWithOwner;
		if (typeof slug !== "string" || !REPO_RE.test(slug)) {
			return {
				exitCode: 1,
				status: "broken",
				reason: "gh repo view did not return a valid owner/name repository",
				pr,
			};
		}
		resolvedRepo = slug;
	}

	const [owner, name] = resolvedRepo.split("/");
	const broken = (reason) => ({
		exitCode: 1,
		status: "broken",
		reason,
		pr,
		repo: resolvedRepo,
	});
	const surfaces = PAGED_SURFACES.map((spec) => ({
		...spec,
		need: true,
		cursor: null,
		seen: new Set(),
		nodes: [],
	}));

	for (let page = 0; surfaces.some((surface) => surface.need); page += 1) {
		if (page >= MAX_PAGES) {
			return broken(
				`exceeded maximum GraphQL pagination limit (${MAX_PAGES} pages)`,
			);
		}

		const res = runGh(buildGraphqlArgs(owner, name, pr, surfaces));
		if (res?.error || res?.status !== 0) {
			return classifyGhFailure(res, pr, resolvedRepo);
		}

		const parsed = parseJsonOrBroken(
			res.stdout,
			"gh api graphql",
			pr,
			resolvedRepo,
		);
		if (parsed.failure) return parsed.failure;
		const doc = parsed.value;
		if (Array.isArray(doc?.errors) && doc.errors.length > 0) {
			return broken(firstLine(doc.errors[0]?.message ?? "GraphQL error"));
		}

		const prNode = doc?.data?.repository?.pullRequest;
		if (!prNode) {
			return broken(`pull request #${pr} not found in ${resolvedRepo}`);
		}

		const pageError = takePage(prNode, surfaces);
		if (pageError) return broken(pageError);
	}

	const [threads, reviews, comments] = surfaces.map((surface) => surface.nodes);

	const { items, counts } = parsePrPayload({
		reviewThreads: threads,
		reviews,
		comments,
	});
	return {
		exitCode: 0,
		status: "ok",
		pr,
		repo: resolvedRepo,
		items,
		counts,
	};
}

/** Parse CLI arguments: `--pr <N> [--repo <owner/name>] [--json]`. */
export function parseArgs(argv) {
	const json = argv.includes("--json");
	let prRaw = null;
	let repo = null;

	for (let i = 0; i < argv.length; i += 1) {
		const token = argv[i];
		if (token === "--json") {
			continue;
		}
		if (token === "--pr" || token === "--repo") {
			const val = argv[i + 1];
			if (val === undefined || val.startsWith("--")) {
				return { error: `${token} needs a value`, json };
			}
			if (token === "--pr") prRaw = val;
			else repo = val;
			i += 1;
			continue;
		}
		return { error: `unknown option ${token}`, json };
	}

	if (prRaw === null) {
		return { error: "--pr <N> is required", json };
	}
	if (!PR_NUMBER_RE.test(prRaw)) {
		return { error: `--pr must be a positive integer (got: ${prRaw})`, json };
	}
	if (repo !== null && !REPO_RE.test(repo)) {
		return { error: `--repo must be <owner>/<name> (got: ${repo})`, json };
	}

	return { pr: Number.parseInt(prRaw, 10), repo, json };
}

function formatText(result) {
	if (result.status === "unavailable") {
		return `status: unavailable\nreason: ${result.reason}\n`;
	}
	const c = result.counts;
	const lines = [
		`status: ok`,
		`pr: ${result.pr}`,
		`repo: ${result.repo}`,
		`counts: total=${c.total} open=${c.open} resolved=${c.resolved} outdated=${c.outdated} bot=${c.bot} human=${c.human} review_bodies=${c.review_bodies} overflow_comments=${c.overflow_comments}`,
	];
	for (const item of result.items) {
		const loc = item.path
			? `${item.path}${item.line ? `:${item.line}` : ""}`
			: item.surface;
		const flags = [
			item.surface,
			item.source,
			item.outdated ? "outdated" : null,
			item.hasSuggestion ? "has-suggestion" : null,
		]
			.filter(Boolean)
			.join(" ");
		lines.push(`- [${item.id}] ${loc} (${flags}): ${firstLine(item.body)}`);
	}
	return `${lines.join("\n")}\n`;
}

/** Run the CLI and return `{ exitCode, stdout, stderr }`. */
export function runCli(argv, opts = {}) {
	const parsed = parseArgs(argv);
	if (parsed.error) {
		if (parsed.json) {
			return {
				exitCode: 2,
				stdout: `${JSON.stringify({ status: "broken", reason: parsed.error }, null, "\t")}\n`,
				stderr: "",
			};
		}
		return {
			exitCode: 2,
			stdout: "",
			stderr: `pr-threads: broken: ${parsed.error}\n`,
		};
	}

	const { exitCode, ...payload } = fetchPrThreads({
		pr: parsed.pr,
		repo: parsed.repo,
		cwd: opts.cwd ?? process.cwd(),
		runGh: opts.runGh,
	});

	if (parsed.json) {
		return {
			exitCode,
			stdout: `${JSON.stringify(payload, null, "\t")}\n`,
			stderr: "",
		};
	}

	if (payload.status === "broken") {
		return {
			exitCode,
			stdout: "",
			stderr: `pr-threads: broken: ${payload.reason}\n`,
		};
	}

	return {
		exitCode,
		stdout: formatText(payload),
		stderr: "",
	};
}

if (isMain(import.meta.url)) {
	const { exitCode, stdout, stderr } = runCli(process.argv.slice(2));
	if (stdout) process.stdout.write(stdout);
	if (stderr) process.stderr.write(stderr);
	process.exitCode = exitCode;
}
