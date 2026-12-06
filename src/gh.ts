// gh.ts — the one way odin reaches GitHub: the `gh` CLI, every call bounded.
//   run       `gh <args>` with the caller's environment, at most `timeoutMs`
//             (GH_TIMEOUT_MS by default); a timeout is its own outcome (`timedOut`),
//             never a hang and never confused with a refusal.
//   input     a request body goes through `--input <temp JSON file>`, never the
//             command line (no argv echo, no length limit); the file is removed after.
//   paginate  `gh api --paginate <endpoint> --jq <filter>`: every page, one output
//             line per value the filter keeps.
//   unavailable  isGhUnavailable, the one reading of "gh cannot be reached or is not
//             signed in" (not installed, timed out, offline, no or a bad token) that
//             every caller shares.
// Used by `odin evidence --post` (evidence-post.ts) and `odin map sync|publish` and
// `odin import-map` (map-github.ts).

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEMP_PREFIX } from "../skills/_shared/odin-temp.mjs";
import { spawnToolSync } from "../skills/_shared/spawn-tool.mjs";

export const GH_TIMEOUT_MS = 30_000;

export type GhRun = {
	readonly ok: boolean;
	readonly timedOut?: true;
	/** gh could not be started at all (not installed, not on PATH). */
	readonly unreachable?: true;
	readonly out: string;
	readonly err: string;
};

/** How one command reaches gh: its environment and how long one gh call may run. */
export type Gh = {
	readonly env: NodeJS.ProcessEnv;
	readonly timeoutMs: number;
};

/** `gh ...args`, bounded by `timeoutMs`. */
export const gh = (args: readonly string[], { env, timeoutMs }: Gh): GhRun => {
	const res = spawnToolSync("gh", args, {
		encoding: "utf-8",
		env,
		windowsHide: true,
		timeout: timeoutMs,
	});
	if ((res.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT")
		return {
			ok: false,
			timedOut: true,
			out: "",
			err: `gh timed out after ${timeoutMs} ms`,
		};
	if ((res.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT")
		return {
			ok: false,
			unreachable: true,
			out: "",
			err: "gh is not installed or not on PATH",
		};
	if (res.error) return { ok: false, out: "", err: res.error.message };
	return {
		ok: res.status === 0,
		out: res.stdout ?? "",
		err: (res.stderr ?? "").trim(),
	};
};

const UNSIGNED =
	/gh auth login|GH_TOKEN|HTTP 401|Bad credentials|authentication required|not logged in/i;
const OFFLINE =
	/error connecting to|could not resolve host|no such host|network is unreachable|connection refused/i;

/** True when a failed run says gh cannot be reached or is not signed in: not
    installed, timed out, offline, no token or a bad one (HTTP 401). Nothing can be
    known from GitHub then. */
export const isGhUnavailable = (run: GhRun): boolean =>
	[
		run.unreachable,
		run.timedOut,
		OFFLINE.test(run.err),
		UNSIGNED.test(run.err),
	].some(Boolean);

/** `gh api --method <method> <endpoint> --input <file>`, `body` written to that file. */
export const ghSend = (
	method: "POST" | "PATCH",
	endpoint: string,
	body: unknown,
	via: Gh,
): GhRun => {
	const dir = mkdtempSync(join(tmpdir(), TEMP_PREFIX.gh));
	try {
		const input = join(dir, "body.json");
		writeFileSync(input, JSON.stringify(body));
		return gh(["api", "--method", method, endpoint, "--input", input], via);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
};

/** Every page of `endpoint` through the jq `filter`: the run and its non-empty lines. */
export const ghPaginate = (
	endpoint: string,
	filter: string,
	via: Gh,
): GhRun & { readonly lines: readonly string[] } => {
	const run = gh(["api", "--paginate", endpoint, "--jq", filter], via);
	const lines = run.out
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line !== "");
	return { ...run, lines };
};
