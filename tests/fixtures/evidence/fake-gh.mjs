// fake-gh.mjs — the only `gh` the `odin evidence --post` and `odin map sync|publish` /
// `odin import-map` tests reach (a shim on a test PATH runs it; the real GitHub CLI
// never runs). It keeps its world in the JSON file FAKE_GH_STATE
// (`{ login?, comments: [{ id, body, user?: { login } }], next, issues: [{ number,
// title, body, state, url?, milestone?, labels? }], nextIssue }`; a comment body may be
// null, as GitHub returns it) and appends each call's argv to FAKE_GH_LOG, one JSON line
// per call. Supported calls, the ones odin makes:
//   api user --jq .login
//       the signed-in login: state.login, else DEFAULT_LOGIN. FAKE_GH_USER_MODE answers
//       this call alone with a refusal (`403` is the Actions token's integration 403);
//   api --paginate repos/<o>/<r>/issues/<n>/comments --jq <filter>
//       prints one `{"id","login"}` JSON line per comment whose body holds the evidence
//       marker (login "" for a comment with no user). jq is not run: the filter is read
//       the way jq would. `(.body // "")` reads a null body as ""; a bare `.body |
//       contains(...)` on a null body fails as jq does (exit 5);
//   api --method POST repos/<o>/<r>/issues/<n>/comments --input <file>   creates one,
//       its user the signed-in login;
//   api --method PATCH repos/<o>/<r>/issues/comments/<id> --input <file> edits one;
//   api repos/<o>/<r>/issues/<n>      one issue as JSON, or gh's HTTP 404 (exit 1);
//   api --paginate repos/<o>/<r>/issues?state=all&per_page=100 --jq <filter>
//       one `{"number","body"}` JSON line per issue (the filter odin sends);
//   api --method POST repos/<o>/<r>/issues --input <file>     creates an issue;
//   api --method PATCH repos/<o>/<r>/issues/<n> --input <file> edits the
//       fields sent (title, body) and notes their names in the issue's `patched`;
//   issue list --repo <o>/<r> --state all --limit <n> --json number,title,state
//       [--milestone <name> | --label <name>]   the matching issues, state upper case,
//       at most `--limit` of them (gh's default 30 without it), as gh cuts them.
// With neither GH_TOKEN nor GITHUB_TOKEN set, every call fails as an unauthenticated
// gh does (exit 4). FAKE_GH_MODE: `403` answers every call with gh's integration HTTP
// 403 message, `http-403` with the bare `HTTP 403: Forbidden` one, `integration` with
// the `Resource not accessible by integration` one that names no status, `server` with
// an HTTP 500, `401` with gh's bad-credentials HTTP 401, `offline` with gh's
// connection error (all exit 1); `sleep` waits FAKE_GH_SLEEP_MS (default 20000) before
// answering.

import {
	appendFileSync,
	existsSync,
	readFileSync,
	writeFileSync,
} from "node:fs";

const MARKER = "<!-- odin-evidence-card -->";
const argv = process.argv.slice(2);
const {
	FAKE_GH_STATE: statePath,
	FAKE_GH_LOG: logPath,
	FAKE_GH_MODE: mode,
	FAKE_GH_SLEEP_MS: sleepMs,
} = process.env;

if (logPath) appendFileSync(logPath, `${JSON.stringify(argv)}\n`);

const fail = (message, code = 1) => {
	process.stderr.write(`${message}\n`);
	process.exit(code);
};

if (!process.env.GH_TOKEN && !process.env.GITHUB_TOKEN)
	fail(
		"To get started with GitHub CLI, please run:  gh auth login\nAlternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token.",
		4,
	);

const REFUSALS = {
	403: "gh: Resource not accessible by integration (HTTP 403)",
	"http-403":
		"HTTP 403: Forbidden (https://api.github.com/repos/acme/app/issues/7/comments)",
	integration: "GraphQL: Resource not accessible by integration (addComment)",
	server: "HTTP 500: Server Error (https://api.github.com/repos/acme/app)",
	401: "HTTP 401: Bad credentials (https://api.github.com/user)",
	offline:
		"error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com",
};
if (mode in REFUSALS) fail(REFUSALS[mode]);
const userMode = process.env.FAKE_GH_USER_MODE;
if (argv[0] === "api" && argv[1] === "user" && userMode in REFUSALS)
	fail(REFUSALS[userMode]);
if (mode === "sleep")
	Atomics.wait(
		new Int32Array(new SharedArrayBuffer(4)),
		0,
		0,
		Number(sleepMs ?? 20_000),
	);

const state = {
	comments: [],
	next: 1001,
	issues: [],
	nextIssue: 1,
	...(existsSync(statePath)
		? JSON.parse(readFileSync(statePath, "utf-8"))
		: {}),
};
const save = () => writeFileSync(statePath, JSON.stringify(state));
const after = (flag) => argv[argv.indexOf(flag) + 1];
const input = () => JSON.parse(readFileSync(after("--input"), "utf-8"));
const print = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);

/** A comment's body as the `--jq` filter reads it; throws as jq does on a null body
    the filter does not default. */
const filteredBody = (filter, comment) => {
	if (typeof comment.body === "string") return comment.body;
	if (filter.includes('(.body // "")')) return "";
	throw new Error(
		`jq: error (at <stdin>:0): ${comment.body} (${comment.body}) and string ("${MARKER}") cannot have their containment checked`,
	);
};

const DEFAULT_LOGIN = "odin-dev";
const login = () => state.login ?? DEFAULT_LOGIN;

const commentsCall = (method) => {
	if (method === "GET") {
		const filter = after("--jq") ?? "";
		try {
			const lines = state.comments
				.filter((c) => filteredBody(filter, c).includes(MARKER))
				.map(
					(c) =>
						`${JSON.stringify({ id: c.id, login: c.user?.login ?? "" })}\n`,
				);
			process.stdout.write(lines.join(""));
		} catch (error) {
			fail(error.message, 5);
		}
	} else if (method === "POST") {
		state.comments.push({
			id: state.next++,
			body: input().body,
			user: { login: login() },
		});
		save();
		print({});
	} else if (method === "PATCH") {
		const id = Number(
			argv
				.find((a) => /\/issues\/comments\/\d+$/.test(a))
				.split("/")
				.pop(),
		);
		const comment = state.comments.find((c) => c.id === id);
		if (!comment) fail("gh: Not Found (HTTP 404)");
		comment.body = input().body;
		save();
		print({});
	} else fail(`fake gh: unsupported method ${method}`);
};

const urlOf = (repo, issue) =>
	issue.url ?? `https://github.com/${repo}/issues/${issue.number}`;

const issueJson = (repo, issue) => ({
	number: issue.number,
	title: issue.title,
	body: issue.body ?? null,
	state: issue.state ?? "open",
	html_url: urlOf(repo, issue),
});

/** `GET repos/<o>/<r>/issues/<n>`, `PATCH` the same: one issue, or gh's 404. */
const oneIssueCall = (method, repo, num, endpoint) => {
	const one = state.issues.find((i) => i.number === Number(num));
	if (one === undefined)
		fail(`gh: Not Found (HTTP 404) (https://api.github.com/${endpoint})`);
	if (method === "PATCH") {
		const change = input();
		if (change.title !== undefined) one.title = change.title;
		if (change.body !== undefined) one.body = change.body;
		one.patched = [...(one.patched ?? []), Object.keys(change).sort()];
		save();
	}
	print(issueJson(repo, one));
};

/** `GET repos/<o>/<r>/issues?...` (the listing) or `POST` (a new issue). */
const allIssuesCall = (method, repo) => {
	if (method === "GET") {
		for (const i of state.issues)
			print({ number: i.number, body: i.body ?? "" });
		return;
	}
	const body = input();
	const issue = {
		number: state.nextIssue++,
		title: body.title,
		body: body.body,
		state: "open",
	};
	state.issues.push(issue);
	save();
	print(issueJson(repo, issue));
};

const issuesCall = (method, endpoint) => {
	const [, owner, name, , num] = endpoint.split(/[/?]/);
	const repo = `${owner}/${name}`;
	if (!["GET", "POST", "PATCH"].includes(method))
		fail(`fake gh: unsupported method ${method}`);
	if (/\/issues\/\d+$/.test(endpoint))
		return oneIssueCall(method, repo, num, endpoint);
	allIssuesCall(method, repo);
};

const issueList = () => {
	const milestone = argv.includes("--milestone") ? after("--milestone") : null;
	const label = argv.includes("--label") ? after("--label") : null;
	const limit = argv.includes("--limit") ? Number(after("--limit")) : 30;
	const picked = state.issues.filter(
		(i) =>
			(milestone === null || i.milestone === milestone) &&
			(label === null || (i.labels ?? []).includes(label)),
	);
	print(
		picked.slice(0, limit).map((i) => ({
			number: i.number,
			title: i.title,
			state: (i.state ?? "open").toUpperCase(),
		})),
	);
};

if (argv[0] === "issue" && argv[1] === "list") issueList();
else if (argv[0] !== "api") fail(`fake gh: unsupported call ${argv.join(" ")}`);
else if (argv[1] === "user") process.stdout.write(`${login()}\n`);
else {
	const method = argv.includes("--method") ? after("--method") : "GET";
	const endpoint = argv.find((a) => a.startsWith("repos/")) ?? "";
	if (endpoint.includes("/comments")) commentsCall(method);
	else issuesCall(method, endpoint);
}
