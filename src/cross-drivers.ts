// cross-drivers.ts — the headless CLIs `odin cross run` can ask, as a registry keyed by
// name (DRIVERS). agy is its only entry; another provider is one more entry, and the
// `odin cross` plumbing (cross.ts) does not change. `auto` tries AUTO_ORDER in turn.
//
// Each driver answers four questions:
//   resolve  where its binary is, or null (not found: unavailable, try the next); a PATH
//            folder it may not search is skipped, never an error
//   probe    whether it answers `--version` (no: unavailable, try the next)
//   prompt   the one-line prompt for a role: it names the packet, the review patch when
//            `--base` wrote one, and the schema by paths relative to the worktree
//            (`../in/...`), never an absolute one, says the model has no shell (read the
//            files directly, change nothing), and is put through the pre-send gate before
//            anything spawns
//   run      one call on a packet, as an Outcome:
//              answer       the answer text, to be checked by cross-ingest.ts
//              unavailable  a known sign-in, quota or billing failure: try the next
//              broken       any other failure, a timeout, output that is not the
//                           documented shape: stop, never fall through
//
// agy (1.5.18): found on PATH, else on Windows at %LOCALAPPDATA%\agy\bin\agy.exe. It
// runs in the worktree with `-p <prompt> --output-format json --json-schema <file>
// --mode plan --sandbox --add-dir <in folder> --print-timeout <s>s`, plus `--model` and
// `--effort` when given. The print timeout is always passed (agy's own default, 0, is no
// limit). `--disable-slash-commands` is never passed: it turns plan mode off. stdin is
// "ignore" (spawnToolSync passes it through, on Windows to the shim's tree too), so an
// unauthenticated agy, which waits on stdin for a sign-in code, meets EOF at once
// instead of waiting out the timeout. The flags carry the real paths; the packet body
// never goes on the command line (Windows argument limits; it is never in the worktree
// either).
//
// Its stdout, as captured from agy 1.5.18 on 2026-11-27, is one JSON object that always
// has `conversation_id, status, response, duration_seconds, num_turns, usage`:
//   status "SUCCESS" with a `structured_output` object  the schema-checked answer
//   status "SUCCESS" without one                         no answer (a plan-mode "please
//                                                        approve" reply, a tool it was
//                                                        denied: `denied_actions` lists
//                                                        `{ action, display_name }`)
//   status "ERROR", exit 1                               a failure: `error` holds its
//                                                        text, stderr the same
// `response` is the model's free text: it carries absolute home and temp paths, so it is
// never read as the answer, never put in a reason, never logged. There is no `result`
// and no `is_error`. The wrapper is read before the exit code: an ERROR wrapper is
// classified from `error` plus stderr whatever the exit code; raw stderr decides only
// when stdout is no ERROR wrapper. Error text shown in a reason is its first line, the
// home folder and the worktree redacted (board-redact.ts), at most 200 characters.

import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { findCommand, spawnToolSync } from "../skills/_shared/spawn-tool.mjs";
import { pathRedactor, type Redact } from "./board-redact.ts";
import type { Role } from "./cross-result.ts";

/** Where a run's input folder is, seen from its worktree (`<id>/wt` beside `<id>/in`). */
const IN_FROM_WORKTREE = "../in";

/** The packet file's name in a run's input folder. */
export const PACKET_NAME = "packet.md";

/** The review patch file's name in a run's input folder (`odin cross run --base`). */
export const PATCH_NAME = "diff.patch";

/** The answer schema file's name in a run's input folder. */
export const schemaName = (role: Role): string => `${role}-answer.schema.json`;

/** What a prompt is for: the role, and whether a patch sits beside the packet. */
export type PromptFor = { readonly role: Role; readonly patch: boolean };

/** One call of a driver on a packet. */
export type DriverCall = PromptFor & {
	readonly wt: string;
	readonly inDir: string;
	readonly schemaFile: string;
	readonly model: string | undefined;
	readonly effort: string | undefined;
	readonly timeoutMs: number;
};

export type Outcome =
	| { readonly kind: "answer"; readonly text: string }
	| { readonly kind: "unavailable"; readonly reason: string }
	| { readonly kind: "broken"; readonly reason: string };

export type Driver = {
	readonly name: string;
	/** Who `cross:<provider>/<model>` names for this driver's answers. */
	readonly provider: string;
	readonly resolve: (env: NodeJS.ProcessEnv) => string | null;
	readonly probe: (bin: string, env: NodeJS.ProcessEnv) => boolean;
	readonly prompt: (what: PromptFor) => string;
	readonly run: (
		bin: string,
		call: DriverCall,
		env: NodeJS.ProcessEnv,
	) => Outcome;
};

const MAX_BUFFER = 64 * 1024 * 1024;
const PROBE_MS = 15_000;

/** True when `path` is a file; false when it is not there or cannot be looked at (a
    folder it may not search, EACCES under WSL's /mnt/c): the search goes on. */
const isFile = (path: string): boolean => {
	try {
		return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
	} catch {
		return false;
	}
};

/** The value of `name` in `env`, any spelling of it (Windows keeps PATH as `Path`). */
const envValue = (env: NodeJS.ProcessEnv, name: string): string | undefined => {
	const key = Object.keys(env).find((k) => k.toUpperCase() === name);
	return key === undefined ? undefined : env[key];
};

/** Where agy is: on PATH, else on Windows %LOCALAPPDATA%\agy\bin\agy.exe; null: none. */
export const resolveAgy = (
	env: NodeJS.ProcessEnv = process.env,
): string | null => {
	const onPath = findCommand("agy", { env });
	if (onPath) return onPath;
	if (process.platform !== "win32") return null;
	const local = envValue(env, "LOCALAPPDATA");
	const exe = local ? join(local, "agy", "bin", "agy.exe") : "";
	return exe && isFile(exe) ? exe : null;
};

// Known agy sign-in, quota and billing failures. agy 1.5.18's captured sign-in failure
// (`authentication failed or timed out` in `error`, `Authentication required` on stderr)
// matches the first; the quota and billing wordings are common API wordings, not yet
// seen in a capture.
const AGY_UNAVAILABLE = [
	/\bnot (?:signed|logged) in\b|\bagy (?:auth )?login\b|\bauthentication (?:required|failed)\b|\bunauthenticated\b|\b401\b|\bunauthori[sz]ed\b|\binvalid credentials\b/i,
	/\bquota\b|\brate[ -]?limit|\bresource[_ ]exhausted\b|\b429\b|\btoo many requests\b/i,
	/\bbilling\b|\bpayment required\b|\b402\b|\binsufficient (?:credits?|balance|funds)\b|\bout of credits\b/i,
];

/** True when `text` (agy's stderr and stdout) is a known sign-in, quota or billing
    failure: agy is unavailable, not broken. */
export const isAgyUnavailable = (text: string): boolean =>
	AGY_UNAVAILABLE.some((pattern) => pattern.test(text));

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** The most of agy's own text a reason shows. */
const SHOWN_MAX = 200;

/** `text` as a reason may show it: its first line, redacted, at most SHOWN_MAX long. */
const shown = (text: string, redact: Redact): string =>
	redact(text.split(/\r?\n/, 1)[0] ?? "")
		.trim()
		.slice(0, SHOWN_MAX);

/** agy 1.5.18's `--output-format json` wrapper, read (see the header). `response` is
    never read. */
type Wrapper =
	| { readonly kind: "answer"; readonly text: string }
	| { readonly kind: "empty"; readonly value: Record<string, unknown> }
	| { readonly kind: "error"; readonly error: string }
	| { readonly kind: "unknown"; readonly why: string };

const parsed = (stdout: string): { readonly value: unknown } | null => {
	try {
		return { value: JSON.parse(stdout.trim()) };
	} catch {
		return null;
	}
};

const readWrapper = (stdout: string): Wrapper => {
	const json = parsed(stdout);
	if (json === null) return { kind: "unknown", why: "not JSON" };
	const { value } = json;
	if (!isRecord(value)) return { kind: "unknown", why: "not a JSON object" };
	if (value.status === "ERROR")
		return {
			kind: "error",
			error: typeof value.error === "string" ? value.error : "",
		};
	if (value.status !== "SUCCESS")
		return {
			kind: "unknown",
			why: `no SUCCESS or ERROR status; keys: ${Object.keys(value).join(", ")}`,
		};
	return isRecord(value.structured_output)
		? { kind: "answer", text: JSON.stringify(value.structured_output) }
		: { kind: "empty", value };
};

/** The answer text of agy's json output, or null when it holds none. */
export const agyAnswerText = (stdout: string): string | null => {
	const wrapper = readWrapper(stdout);
	return wrapper.kind === "answer" ? wrapper.text : null;
};

/** `<action> (<display_name>)` of each of a wrapper's `denied_actions`. */
const deniedOf = (value: Record<string, unknown>): string[] =>
	(Array.isArray(value.denied_actions) ? value.denied_actions : [])
		.filter(isRecord)
		.map((d) => `${String(d.action)} (${String(d.display_name)})`);

/** Why a SUCCESS wrapper with no structured_output is no answer. */
const emptyReason = (
	value: Record<string, unknown>,
	redact: Redact,
): string => {
	const denied = deniedOf(value);
	const turns =
		typeof value.num_turns === "number" ? String(value.num_turns) : "unknown";
	return [
		"agy gave no structured answer",
		...(denied.length
			? [`denied tools: ${shown(denied.join(", "), redact)}`]
			: []),
		`num_turns: ${turns}`,
	].join("; ");
};

/** The prompt for `role`: the packet, the patch when there is one, and the schema named
    relative to the worktree. The model has no shell, so it reads them directly. */
const promptOf = ({ role, patch }: PromptFor): string =>
	[
		`Read the ${role} packet file ${IN_FROM_WORKTREE}/${PACKET_NAME} and do what it asks.`,
		...(patch
			? [
					`The change under review is the patch file ${IN_FROM_WORKTREE}/${PATCH_NAME}.`,
				]
			: []),
		"You have no shell: read these files and the repository files directly, and run no command.",
		`Answer with one JSON object that matches the JSON Schema in ${IN_FROM_WORKTREE}/${schemaName(role)}, and nothing else.`,
		"Your working directory is the repository at the revision under review: read it, change nothing.",
	].join(" ");

const agyArgs = (prompt: string, call: DriverCall): string[] => [
	"-p",
	prompt,
	"--output-format",
	"json",
	"--json-schema",
	call.schemaFile,
	"--mode",
	"plan",
	"--sandbox",
	"--add-dir",
	call.inDir,
	"--print-timeout",
	`${Math.max(1, Math.ceil(call.timeoutMs / 1000))}s`,
	...(call.model ? ["--model", call.model] : []),
	...(call.effort ? ["--effort", call.effort] : []),
];

type Spawned = ReturnType<typeof spawnToolSync>;

/** A failed agy call: `text` (agy's error text and stderr) to classify, its exit
    status, and the error text a broken reason may show ("" for none). */
type Failure = {
	readonly text: string;
	readonly status: number | null;
	readonly detail: string;
};

/** The Outcome of a failed agy call: its text decides unavailable or broken. */
const failureOf = ({ text, status, detail }: Failure): Outcome => {
	const exit = `exit ${String(status)}`;
	if (isAgyUnavailable(text))
		return {
			kind: "unavailable",
			reason: `agy: sign-in, quota or billing failure (${exit})`,
		};
	return {
		kind: "broken",
		reason: detail ? `agy failed (${exit}): ${detail}` : `agy failed (${exit})`,
	};
};

/** Why agy could not run to the end (a timeout, a failed launch), or null. */
const launchProblem = (res: Spawned, call: DriverCall): Outcome | null => {
	const code = (res.error as NodeJS.ErrnoException | undefined)?.code;
	if (code === "ETIMEDOUT")
		return {
			kind: "broken",
			reason: `agy timed out after ${call.timeoutMs} ms`,
		};
	if (res.error)
		return {
			kind: "broken",
			reason: `agy could not be launched (${code ?? res.error.message})`,
		};
	return null;
};

/** The Outcome of a wrapper of an agy call that exited 0, an ERROR one aside. */
const successOf = (
	wrapper: Exclude<Wrapper, { readonly kind: "error" }>,
	redact: Redact,
): Outcome => {
	switch (wrapper.kind) {
		case "answer":
			return { kind: "answer", text: wrapper.text };
		case "empty":
			return { kind: "broken", reason: emptyReason(wrapper.value, redact) };
		case "unknown":
			return {
				kind: "broken",
				reason: `agy output is not the documented JSON wrapper (${shown(wrapper.why, redact)})`,
			};
	}
};

/** The Outcome of one finished agy call: the wrapper is read before the exit code. */
const outcomeOf = (res: Spawned, call: DriverCall): Outcome => {
	const launch = launchProblem(res, call);
	if (launch) return launch;
	const redact = pathRedactor({ root: call.wt, home: homedir() });
	const wrapper = readWrapper(res.stdout);
	if (wrapper.kind === "error")
		return failureOf({
			text: `${wrapper.error}\n${res.stderr}`,
			status: res.status,
			detail:
				shown(wrapper.error, redact) || "an ERROR wrapper with no error text",
		});
	if (res.status !== 0)
		return failureOf({ text: res.stderr, status: res.status, detail: "" });
	return successOf(wrapper, redact);
};

const AGY: Driver = {
	name: "agy",
	provider: "agy",
	resolve: resolveAgy,
	probe: (bin, env) =>
		spawnToolSync(bin, ["--version"], {
			encoding: "utf-8",
			env,
			timeout: PROBE_MS,
		}).status === 0,
	prompt: promptOf,
	// The prompt is read from the registry entry, so the one gated is the one sent.
	run: (bin, call, env) =>
		outcomeOf(
			spawnToolSync(bin, agyArgs(AGY.prompt(call), call), {
				cwd: call.wt,
				// No stdin: an unauthenticated agy waits for a sign-in code there.
				stdio: ["ignore", "pipe", "pipe"],
				encoding: "utf-8",
				env,
				timeout: call.timeoutMs,
				maxBuffer: MAX_BUFFER,
				windowsHide: true,
			}),
			call,
		),
};

export const DRIVERS: { readonly [name: string]: Driver } = { agy: AGY };

/** The drivers `auto` tries, in order. */
export const AUTO_ORDER: readonly string[] = ["agy"];
