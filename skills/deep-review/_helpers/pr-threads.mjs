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
//   - `gh` absent (ENOENT): exit 0; status "unavailable", reason "gh not installed"
//     (never emits an empty thread list or 0 open threads).
//   - `gh` non-zero exit, auth error, GraphQL or JSON parse failure, output
//     past the read buffer (ENOBUFS), a requested connection without a `nodes`
//     array or boolean `pageInfo.hasNextPage` on any page, a review thread
//     whose nested `comments` connection is malformed, or a review thread with
//     more than 100 comments (nested comments are not paged): exit 1;
//     status "broken" with a reason (never emits an empty or cut-off list).
//   - Success: exit 0; status "ok" with sanitized untrusted items and counts.
//
// Importable: classifyAuthor, sanitizeUntrustedBody, parsePrPayload,
// fetchPrThreads, parseArgs, runCli.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { isMain } from "../../_shared/is-main.mjs";

const CALL_TIMEOUT_MS = 30_000;
// One GraphQL page can carry 100 threads x 100 comments plus review bodies and
// issue comments; Node's 1 MiB spawnSync default is far too small for that.
const MAX_BUFFER_MIB = 128;
const MAX_PAGES = 50;
const PR_NUMBER_RE = /^[1-9]\d*$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SUGGESTION_OMITTED =
	"[suggestion block omitted: untrusted data; verify at HEAD and fix red-first]";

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

const SUGGESTION_OPEN_RE = /^[ \t]*(`{3,}|~{3,})[ \t]*suggestion(?:\b|\s*$)/i;
// A backtick fence's info string may not contain a backtick (GFM). Openers are
// matched at any indentation: inside a list item a fence sits 4+ columns in.
const FENCE_OPEN_RE = /^[ \t]*(`{3,}(?!.*`)|~{3,})/;
// GFM: once the opener's indentation is removed, a closing fence has at most
// three spaces of indentation, at least the opener's length of the same
// character, and nothing after it but blanks.
const FENCE_CLOSE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const TAB_STOP = 4;

/** Leading indentation in columns (a tab advances to the next multiple of 4)
    and the text after it. */
function splitIndent(line) {
	let cols = 0;
	let i = 0;
	for (; i < line.length && (line[i] === " " || line[i] === "\t"); i += 1) {
		cols = line[i] === "\t" ? cols + TAB_STOP - (cols % TAB_STOP) : cols + 1;
	}
	return { cols, rest: line.slice(i) };
}

/** The line with up to `cols` columns of leading indentation removed. */
function dedent(line, cols) {
	const indent = splitIndent(line);
	return " ".repeat(Math.max(0, indent.cols - cols)) + indent.rest;
}

const closesFence = (line, fence) => {
	const close = FENCE_CLOSE_RE.exec(dedent(line, fence.indent));
	return Boolean(
		close && close[1][0] === fence.char && close[1].length >= fence.len,
	);
};

const fenceFrom = (match, line, suggestion) => ({
	char: match[1][0],
	len: match[1].length,
	indent: splitIndent(line).cols,
	suggestion,
});

/** A suggestion opener left of an ordinary fence's indentation sits outside
    the list item that held the fence, so that fence has ended (GFM). */
const leavesOrdinaryFence = (line, fence) =>
	!fence.suggestion &&
	splitIndent(line).cols < fence.indent &&
	SUGGESTION_OPEN_RE.test(line);

/** One line inside an open fence: kept only for an ordinary fence; the fence
    stays open unless this line closes it. */
const stepInsideFence = (line, fence) => ({
	fence: closesFence(line, fence) ? null : fence,
	emit: fence.suggestion ? null : line,
});

/** One line outside any fence: a suggestion opener is replaced by the omitted
    marker, an ordinary opener opens a kept fence, anything else is kept. */
function stepOutsideFence(line) {
	const suggestion = SUGGESTION_OPEN_RE.exec(line);
	if (suggestion) {
		return {
			fence: fenceFrom(suggestion, line, true),
			emit: SUGGESTION_OMITTED,
			suggestion: true,
		};
	}
	const ordinary = FENCE_OPEN_RE.exec(line);
	return {
		fence: ordinary ? fenceFrom(ordinary, line, false) : null,
		emit: line,
	};
}

/** Strip fenced GitHub suggestion blocks from untrusted comment text so agents
    never auto-apply raw suggestion patches. Ordinary fenced blocks are kept
    verbatim, including any suggestion syntax they show as an example. */
export function sanitizeUntrustedBody(body) {
	if (typeof body !== "string" || body.length === 0) {
		return { body: "", hasSuggestion: false };
	}
	const out = [];
	let hasSuggestion = false;
	let fence = null;

	for (const line of body.replaceAll("\r\n", "\n").split("\n")) {
		if (fence && leavesOrdinaryFence(line, fence)) fence = null;
		const step = fence ? stepInsideFence(line, fence) : stepOutsideFence(line);
		fence = step.fence;
		hasSuggestion ||= Boolean(step.suggestion);
		if (step.emit !== null) out.push(step.emit);
	}

	return { body: out.join("\n"), hasSuggestion };
}

const PURE_LGTM_RE =
	/^(?:lgtm|looks good(?: to me)?|ship it|approved|\+1|:shipit:|👍)[.!?\s👍]*$/iu;
const REVIEW_ACTIONABLE_RE =
	/\bActionable comments posted:\s*[1-9]\d*|```suggestion|~~~suggestion|\b(?:major|critical|blocker|potential issue|outside diff range|nitpick(?:s)?|refactor suggestion|security|vulnerability|defect|bug|caution|warning)\b|(?:⚠️|🔴|🟡|🟠|🚨|🛠️|🐛)/iu;
// Template labels bots use for sections that never carry a finding.
const BOILERPLATE_LABEL =
	"(?:walkthrough|summary by [\\w.-]+|review details|review in progress|finishing touches)";
const BOILERPLATE_SUMMARY_RE = new RegExp(
	`^\\s*<details>\\s*<summary>[^<]*?${BOILERPLATE_LABEL}[^<]*</summary>`,
	"i",
);
const BOILERPLATE_LINE_RE = new RegExp(
	`^\\s*(?:#{1,6}\\s*)?[*_]*(?:${BOILERPLATE_LABEL}|actionable comments posted:\\s*0|no actionable comments were generated\\b.*)[*_:\\s]*$`,
	"i",
);
const DETAILS_TAG_RE = /<\/?details>/gi;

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
	let out = "";
	let rest = text;
	for (;;) {
		const at = rest.search(/<details>/i);
		if (at < 0) return out + rest;
		const isBoilerplate = BOILERPLATE_SUMMARY_RE.test(rest.slice(at));
		const end = isBoilerplate
			? endOfDetails(rest, at)
			: at + "<details>".length;
		if (end < 0) return null;
		out += rest.slice(0, at) + (isBoilerplate ? "" : rest.slice(at, end));
		rest = rest.slice(end);
	}
}

/** True when text is left once template sections, template heading lines and
    markup are removed: the review then carries something a bot actually said.
    An unclosed template block counts as substantive. */
function hasTextBeyondBoilerplate(visible) {
	const stripped = stripBoilerplateDetails(visible);
	if (stripped === null) return true;
	return (
		stripped
			.split("\n")
			.filter((line) => !BOILERPLATE_LINE_RE.test(line))
			.join("\n")
			.replace(/<[^>]+>/g, "")
			.replace(/[\s*_#>🎉-]/gu, "").length > 0
	);
}

/** True when a PR review body contains substantive review content rather than
    empty text or pure LGTM/walkthrough boilerplate. A template heading alone
    never discards the review: only text that is boilerplate as a whole does. */
function isSubstantiveReviewBody(body, authorKind, state) {
	if (typeof body !== "string" || body.trim().length === 0) return false;
	const visible = body.replace(/<!--[\s\S]*?-->/g, "").trim();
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
    object) into sanitized untrusted items and summary counts. */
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
			const clean = sanitizeUntrustedBody(comment.body ?? "");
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
		const clean = sanitizeUntrustedBody(review.body ?? "");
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
		const clean = sanitizeUntrustedBody(comment.body ?? "");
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
	// spawn reports a missing cwd as ENOENT too; tell it apart from a missing gh.
	const cwdMissing = res.error?.code === "ENOENT" && !existsSync(cwd);
	return {
		status: res.status,
		stdout: res.stdout ?? "",
		stderr: res.stderr ?? "",
		error: res.error ?? null,
		...(cwdMissing ? { missingCwd: cwd } : {}),
	};
}

/** The broken reason for a failed gh call, read from the spawn error first. */
function ghFailureReason(res) {
	if (res?.error?.code === "ENOBUFS") {
		return `gh output exceeded the ${MAX_BUFFER_MIB} MiB read buffer`;
	}
	if (res?.missingCwd) return `working directory not found: ${res.missingCwd}`;
	if (res?.error) return firstLine(res.error.message);
	return firstLine(res?.stderr || res?.stdout || `gh exited ${res?.status}`);
}

function classifyGhFailure(res, pr, repo) {
	const ghMissing = res?.error?.code === "ENOENT" && !res?.missingCwd;
	return {
		exitCode: ghMissing ? 0 : 1,
		status: ghMissing ? "unavailable" : "broken",
		reason: ghMissing ? "gh not installed" : ghFailureReason(res),
		pr,
		...(repo ? { repo } : {}),
	};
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

/** A thread's nested comments must be a well-formed connection that ends on
    this page: pr-threads does not page nested comments, so a longer thread is
    broken rather than silently cut off. */
function threadCommentsError(thread) {
	const comments = thread.comments;
	if (!isWellFormedConnection(comments)) {
		return `gh api graphql returned a malformed comments connection on review thread ${thread.id}`;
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
		const nodes = connection.nodes.filter(Boolean);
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
			item.hasSuggestion ? "suggestion-omitted" : null,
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
