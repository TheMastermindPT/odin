// approve.ts — `odin approve check|record <path> [--slice <id>]... [--build]`: approval.mjs
// in-process, as an action command (no verdict). `data.decision` is keep (exit 0), ask (exit
// 1, with the `changes` to show the developer verbatim and the `question` to ask, which
// `--build` makes ask for the build too), invalid (exit 1, with the validation `errors`) or
// recorded (exit 0, with the approved `copy` and `content_hash`, and the `provenance` the
// sidecar keeps, or null with `provenance_note` outside git). A record without the
// developer's yes to just this file is an ask too: nothing is written. A check
// validates before it says ask, as record would with the same `--slice` options. The
// validator's warnings are `warning: ` diagnostics. A broken
// call (unreadable file, a tampered approved copy, git failing) is exit 2, and so is a
// record while a product choice of the night waits (night-notes.ts). In the night a session
// of `odin run` records only on an answer kept for the file, else it is an `ask` too
// (night-own.mjs).

import { dirname } from "node:path";
import {
	type ApprovalResult,
	approvalFile,
	checkApprovals,
	recordApproval,
} from "../skills/_shared/approval.mjs";
import { nightHome } from "../skills/_shared/night.mjs";
import { parseCall, requirePositionals } from "./args.ts";
import {
	type Command,
	type CommandResult,
	type JsonSchema,
	schema,
	UsageError,
} from "./contract.ts";
import { hasChoices } from "./night-choices.ts";
import { askFor, choiceStop } from "./night-notes.ts";
import { readStatus } from "./status-read.ts";

const USAGE =
	"odin approve check <path>... [--slice <id>]... [--build] | odin approve record <path> [--slice <id>]... [--build]";

const ACTIONS = ["check", "record"] as const;
type Action = (typeof ACTIONS)[number];
const isAction = (value: string | undefined): value is Action =>
	ACTIONS.some((action) => action === value);

const decisionSchema = (
	decision: ApprovalResult["decision"],
	fields: { readonly [name: string]: JsonSchema },
): JsonSchema =>
	schema.object({
		decision: schema.constant(decision),
		artifact: schema.string(),
		...fields,
	});

const COPY = { copy: schema.string(), content_hash: schema.string() };
const LIST = schema.array(schema.string());
const nullable = (item: JsonSchema) => schema.oneOf(item, schema.null());

/** A human answer as a record keeps it (also `odin accept`). */
export const PROVENANCE = schema.object({
	asked_at: schema.string(),
	session_id: nullable(schema.string()),
	questions: schema.array(
		schema.object({
			header: nullable(schema.string()),
			question_sha256: schema.string(),
			answer: nullable(schema.string()),
		}),
	),
});

/** A question for the developer, or null (also `odin accept`). */
export const QUESTION = nullable(
	schema.object({
		header: schema.string(),
		question: schema.string(),
		options: schema.array(
			schema.object({ label: schema.string(), description: schema.string() }),
		),
	}),
);

const DATA_SCHEMA = schema.oneOf(
	decisionSchema("keep", COPY),
	decisionSchema("recorded", {
		...COPY,
		provenance: nullable(PROVENANCE),
		provenance_note: nullable(schema.string()),
	}),
	decisionSchema("ask", {
		reason: schema.string(),
		changes: LIST,
		question: QUESTION,
	}),
	decisionSchema("invalid", { errors: LIST }),
	schema.object({
		decision: schema.oneOfValues(["keep", "ask", "invalid"]),
		files: schema.array(
			schema.object({
				artifact: schema.string(),
				decision: schema.oneOfValues(["keep", "ask", "invalid"]),
				reason: nullable(schema.string()),
				changes: LIST,
				errors: LIST,
			}),
		),
		question: QUESTION,
	}),
);

/** The envelope fields of one approval result. */
const resultFor = (artifact: string, result: ApprovalResult): CommandResult => {
	const ok = (exitCode: 0 | 1, summary: string, data: object) =>
		({
			status: "ok",
			exitCode,
			summary,
			data: { decision: result.decision, artifact, ...data },
			diagnostics: result.warnings.map((warning) => `warning: ${warning}`),
		}) as const;
	switch (result.decision) {
		case "keep":
			return ok(0, `approval kept: ${result.copy}`, {
				copy: result.copy,
				content_hash: result.contentHash,
			});
		case "recorded":
			return ok(0, `approval recorded: ${result.copy}`, {
				copy: result.copy,
				content_hash: result.contentHash,
				provenance: result.provenance,
				provenance_note: result.provenanceNote,
			});
		case "ask":
			return ok(1, `ask the developer: ${result.reason}`, {
				reason: result.reason,
				changes: [...result.changes],
				question: result.question,
			});
		case "invalid":
			return ok(1, `invalid: ${result.errors.length} validation error(s)`, {
				errors: [...result.errors],
			});
	}
};

/** The check of several files at once: what each needs, and the one question for all that
    wait for the developer. */
const checkedAll = (
	files: readonly string[],
	{ results, question }: ReturnType<typeof checkApprovals>,
): CommandResult => {
	const worst = ["invalid", "ask", "keep"].find((decision) =>
		results.some((one) => one.decision === decision),
	);
	const rows = results.map((result, i) => ({
		artifact: files[i],
		decision: result.decision,
		reason: result.decision === "ask" ? result.reason : null,
		changes: result.decision === "ask" ? result.changes : [],
		errors: result.decision === "invalid" ? result.errors : [],
	}));
	const count = (decision: string): number =>
		results.filter((one) => one.decision === decision).length;
	return {
		status: "ok",
		exitCode: worst === "keep" ? 0 : 1,
		summary: `${results.length} files: ${count("ask")} to ask the developer about, ${count("keep")} kept, ${count("invalid")} invalid`,
		data: { decision: worst, files: rows, question },
		diagnostics: results.flatMap(({ warnings }) =>
			warnings.map((warning) => `warning: ${warning}`),
		),
	};
};

/** The action, files and slices of a call; throws a UsageError for a wrong one. */
const parse = (args: readonly string[]) => {
	const { values, positionals } = parseCall(args, {
		slice: { type: "string", multiple: true },
		build: { type: "boolean" },
	});
	const [action, file, ...others] = positionals;
	if (action !== "check" || file === undefined)
		requirePositionals(positionals, 2, "check|record and <path>");
	if (!isAction(action) || file === undefined)
		throw new UsageError(
			`unknown action: ${action} (expected check or record)`,
		);
	const options = { isBuild: values.build === true };
	return { action, file, others, slices: values.slice ?? [], options };
};

/** Why the slice file `artifact` may not be approved yet: a product choice that the night
    took for it waits for the developer's word (night-notes.ts). The repository of the file
    says it, not the folder of the call. Null for any other file. */
const choiceRefusal = (artifact: string): string | null => {
	if (!/\/slices\/[^/]+$/.test(artifact.replaceAll("\\", "/"))) return null;
	const home = dirname(artifact);
	const { common } = nightHome(home);
	if (common === undefined || !hasChoices(common)) return null;
	const ask = askFor(readStatus(home), artifact);
	const why = ask === null ? null : choiceStop(ask);
	return why === null ? null : `nothing was recorded: ${why}`;
};

export const approveCommand: Command = {
	name: "approve",
	summary:
		"Check whether an artifact keeps its approval, or record the developer's approval.",
	usage: USAGE,
	judges: false,
	dataSchema: DATA_SCHEMA,
	run: (args, { cwd }) => {
		const { action, file, others, slices, options } = parse(args);
		const artifact = approvalFile(file, cwd);
		if (action === "check") {
			const all = [file, ...others].map((one) => approvalFile(one, cwd));
			const files = [...new Set(all)];
			const checked = checkApprovals(files, cwd, slices, options);
			const [only] = checked.results;
			if (files.length > 1 || only === undefined)
				return checkedAll(files, checked);
			const { question } = checked;
			return resultFor(artifact, { ...only, question } as ApprovalResult);
		}
		const refusal = choiceRefusal(artifact);
		if (refusal !== null) throw new Error(refusal);
		return resultFor(artifact, recordApproval(artifact, slices, cwd, options));
	},
};
