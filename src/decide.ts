// decide.ts — `odin decide --target <artifact path> --choice "<text>" [--rejected
// "<text>"]... --owner human|lead --source "<text>" [--cites <path:line>]...`: records one
// feature or slice decision in the decision log (decision-log.ts). A judging command:
//
//   acceptable (exit 0)        the decision is written
//   changes-required (exit 1)  nothing written: `--owner human` without a fresh human
//                              answer of this worktree, or a secret in a field
//   broken (exit 2)            bad input (a blank text, a bad owner, a target that is
//                              missing, a folder, a dangling link or outside
//                              `.odin/artifacts/**`, `docs/spec/**`, `docs/adr/**`,
//                              `docs/maps/**`, a malformed or escaping cite) or git
//                              failing
//
// The human-answer rule is the approvals' (approval.mjs): the answer of the worktree the
// call is made from (approvalPlaceOf, so a linked worktree whose `.odin/` lives in the
// main checkout uses its own answer), at most 15 min old and 5 s ahead, with at least
// one question answered. Its `{ asked_at, session_id, questions }` is kept as
// `provenance`. `--owner lead` keeps `provenance: null` and `session_id: null`.
//
// The secret gate runs lineRuleIds over every field before anything is written, with
// the ODIN_PRIVATE_TERMS terms as cross-gate passes them (an unreadable terms file
// throws: broken, never a pass), and reports `{ field, rule_id }` only, never the value. The log lives in the home
// decisionLogHome names (decision-home.ts): the main checkout when the log is gitignored
// in a linked worktree, else the worktree.
// regen-decisions-index.mjs is never run: the log is not a standing decision.
//
// Importable: makeDecideCommand (the clock injected), decideCommand.

import { lstatSync, statSync } from "node:fs";
import type { Provenance } from "../skills/_shared/approval.mjs";
import {
	privateTermPattern,
	privateTerms,
} from "../skills/_shared/odin-issue.mjs";
import { realArg, realPosix } from "../skills/_shared/real-path.mjs";
import { lineRuleIds } from "../skills/_shared/secret-rules.mjs";
import { parseCall, requirePositionals } from "./args.ts";
import {
	type Command,
	type CommandResult,
	schema,
	UsageError,
} from "./contract.ts";
import { cleanPath, requireInside } from "./cross-ground.ts";
import { decisionLogHome } from "./decision-home.ts";
import {
	type Cite,
	OWNERS,
	type Owner,
	writeDecision,
} from "./decision-log.ts";
import { gitTop } from "./git.ts";
import { humanAnswerAt, NO_ANSWER_REASON } from "./human-answer.ts";
import { insidePath } from "./packet-input.ts";
import type { AbsPath, RepoPath } from "./packet-types.ts";

const USAGE =
	'odin decide --target <artifact path> --choice "<text>" [--rejected "<text>"]... --owner human|lead --source "<text>" [--cites <path:line>]...';

const ALLOWED = [".odin/artifacts/", "docs/spec/", "docs/adr/", "docs/maps/"];
const CITE = /^(.+):([1-9]\d*)$/;
const ASK_FIRST = "ask the developer first, or record it as --owner lead";
const NO_ANSWER = `odin: ${NO_ANSWER_REASON}; ${ASK_FIRST}`;

const OPTIONS = {
	target: { type: "string" },
	choice: { type: "string" },
	rejected: { type: "string", multiple: true },
	owner: { type: "string" },
	source: { type: "string" },
	cites: { type: "string", multiple: true },
} as const;

type Call = {
	readonly target: string;
	readonly choice: string;
	readonly rejected: readonly string[];
	readonly owner: Owner;
	readonly source: string;
	readonly cites: readonly string[];
};

const isOwner = (value: string | undefined): value is Owner =>
	OWNERS.some((owner) => owner === value);

/** `value` of the option `name`; throws a UsageError when it is missing or blank. */
const required = (name: string, value: string | undefined): string => {
	if (value === undefined) throw new UsageError(`--${name} is required`);
	if (value.trim() === "") throw new UsageError(`--${name} is blank`);
	return value;
};

/** The call's options; throws a UsageError for a wrong one. */
const parse = (args: readonly string[]): Call => {
	const { values, positionals } = parseCall(args, OPTIONS);
	requirePositionals(positionals, 0, "nothing");
	const owner = required("owner", values.owner);
	if (!isOwner(owner))
		throw new UsageError(`--owner must be human or lead, not ${owner}`);
	const rejected = values.rejected ?? [];
	rejected.forEach((r, i) => {
		required(`rejected (#${i + 1})`, r);
	});
	return {
		target: required("target", values.target),
		choice: required("choice", values.choice),
		rejected,
		owner,
		source: required("source", values.source),
		cites: values.cites ?? [],
	};
};

// ---- where: the repository, the home of the log and the target ----------------------

type Where = { readonly root: AbsPath; readonly home: AbsPath };

/** The worktree of `cwd` and the home of its log (decision-home.ts). Throws outside a
    repository or when git fails. */
const whereOf = (cwd: AbsPath): Where => {
	const root = realPosix(gitTop(cwd));
	return { root, home: decisionLogHome(root) };
};

const isAllowed = (rel: RepoPath) =>
	ALLOWED.some(
		(prefix) => rel.startsWith(prefix) && rel.length > prefix.length,
	);

/** Why the target at `abs` cannot be a target, or null when it is a file. */
const fileProblem = (abs: AbsPath): string | null => {
	const link = lstatSync(abs, { throwIfNoEntry: false });
	if (link === undefined) return "does not exist";
	const stat = statSync(abs, { throwIfNoEntry: false });
	if (stat === undefined) return "is a link to a missing file";
	if (stat.isDirectory()) return "is a folder";
	return stat.isFile() ? null : "is not a regular file";
};

/** `abs` repository-relative: inside the worktree, else inside the home's `.odin/`. */
const relOf = ({ root, home }: Where, abs: AbsPath): RepoPath | null => {
	const rel = insidePath(root, abs);
	if (rel !== null || home === root) return rel;
	const inHome = insidePath(home, abs);
	return inHome?.startsWith(".odin/") ? inHome : null;
};

/** The target `given` (from `cwd`) repository-relative; throws when it is outside the
    repository or the allowed folders. */
const allowedRel = (given: string, cwd: AbsPath, where: Where): RepoPath => {
	const rel = relOf(where, realPosix(realArg(given, cwd)));
	if (rel === null)
		throw new Error(`--target is outside the repository: ${given}`);
	if (!isAllowed(rel))
		throw new Error(
			`--target must be under .odin/artifacts/, docs/spec/, docs/adr/ or docs/maps/: ${rel}`,
		);
	return rel;
};

/** Where `rel` may live: the worktree, then for a `.odin/` path the home. */
const placesOf = ({ root, home }: Where, rel: RepoPath): AbsPath[] =>
	rel.startsWith(".odin/") && home !== root
		? [`${root}/${rel}`, `${home}/${rel}`]
		: [`${root}/${rel}`];

/** The target repository-relative and the file it names; throws when it is outside the
    allowed folders, missing, a folder or a dangling link. A `.odin/` path is looked up
    in the worktree, then in the home (`.odin/` gitignored in a linked worktree). */
const resolveTarget = (given: string, cwd: AbsPath, where: Where) => {
	const rel = allowedRel(given, cwd, where);
	const [first = rel, ...rest] = placesOf(where, rel);
	const found = [first, ...rest].find((path) => fileProblem(path) === null);
	if (found === undefined)
		throw new Error(`--target ${rel} ${fileProblem(first)}`);
	return { rel, abs: found };
};

/** The cite `text` as a path and line; throws for a malformed or escaping one. */
const citeOf = (text: string): Cite => {
	const m = CITE.exec(text);
	if (!m) throw new Error(`--cites is not <path:line>: ${text}`);
	requireInside(m[1] ?? "", "--cites");
	return { path: cleanPath(m[1] ?? ""), line: Number(m[2]) };
};

// ---- the gates -------------------------------------------------------------------------

type Blocked = { readonly field: string; readonly rule_id: string };

/** Each secret rule each field hits, field by field; never the value. */
const secretHits = (call: Call, target: RepoPath): Blocked[] => {
	const fields: [string, string][] = [
		["choice", call.choice],
		...call.rejected.map((r, i): [string, string] => [`rejected[${i}]`, r]),
		["source", call.source],
		["target", target],
		...call.cites.map((c, i): [string, string] => [`cites[${i}]`, c]),
	];
	const terms = privateTerms().map(privateTermPattern);
	return fields.flatMap(([field, value]) =>
		[
			...new Set(
				value.split(/\r?\n/).flatMap((line) => lineRuleIds(line, terms)),
			),
		].map((rule_id) => ({ field, rule_id })),
	);
};

type Answer =
	| { readonly provenance: Provenance; readonly sessionId: string | null }
	| { readonly refused: string };

/** The fresh human answer of the worktree `cwd` records `target` from, or why there is
    none to use. Throws when git cannot say where that is. */
const humanAnswer = (target: AbsPath, cwd: AbsPath, now: number): Answer => {
	const answer = humanAnswerAt(target, cwd, now);
	if (answer.kind === "problem")
		return { refused: `odin: ${answer.problem}; ${ASK_FIRST}` };
	if (answer.kind === "none") return { refused: NO_ANSWER };
	const { last } = answer;
	const sessionId = last.session_id ?? null;
	return {
		provenance: {
			asked_at: last.at,
			session_id: sessionId,
			questions: last.questions,
		},
		sessionId,
	};
};

const refused = (reason: string, blocked: readonly Blocked[] = []) =>
	({
		status: "ok",
		exitCode: 1,
		verdict: "changes-required",
		summary: reason,
		data: { decision: "blocked", reason, blocked: [...blocked] },
	}) as const;

/** The result of one call at `now` (ms); throws on a broken one. */
const decide = (
	args: readonly string[],
	cwd: AbsPath,
	now: number,
): CommandResult => {
	const call = parse(args);
	const where = whereOf(cwd);
	const target = resolveTarget(call.target, cwd, where);
	const blocked = secretHits(call, target.rel);
	if (blocked.length)
		return refused(
			`odin: a secret in ${[...new Set(blocked.map((b) => b.field))].join(", ")}: nothing written`,
			blocked,
		);
	const cites = call.cites.map(citeOf);
	const answer =
		call.owner === "human"
			? humanAnswer(target.abs, cwd, now)
			: { provenance: null, sessionId: null };
	if ("refused" in answer) return refused(answer.refused);
	const decided = new Date(now).toISOString();
	const written = writeDecision(where.home, {
		schema_version: 1,
		target: target.rel,
		choice: call.choice,
		rejected: call.rejected,
		owner: call.owner,
		source: call.source,
		decided,
		session_id: answer.sessionId,
		cites,
		provenance: answer.provenance,
	});
	return {
		status: "ok",
		exitCode: 0,
		verdict: "acceptable",
		summary: `decision recorded: ${written.file}`,
		data: {
			decision: "recorded",
			file: written.file,
			path: written.abs,
			target: target.rel,
			owner: call.owner,
			decided,
			session_id: answer.sessionId,
			provenance: answer.provenance,
		},
	};
};

const nullable = (item: ReturnType<typeof schema.string>) =>
	schema.oneOf(item, schema.null());

const PROVENANCE = schema.object({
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

const DATA_SCHEMA = schema.oneOf(
	schema.object({
		decision: schema.constant("recorded"),
		file: schema.string(),
		path: schema.string(),
		target: schema.string(),
		owner: schema.oneOfValues(OWNERS),
		decided: schema.string(),
		session_id: nullable(schema.string()),
		provenance: nullable(PROVENANCE),
	}),
	schema.object({
		decision: schema.constant("blocked"),
		reason: schema.string(),
		blocked: schema.array(
			schema.object({ field: schema.string(), rule_id: schema.string() }),
		),
	}),
);

/** The decide command reading the time from `now` (tests inject a clock). */
export const makeDecideCommand = (now: () => number): Command => ({
	name: "decide",
	summary:
		"Record one feature or slice decision (choice, rejected options, owner, source) in .odin/decisions/log/.",
	usage: USAGE,
	judges: true,
	dataSchema: DATA_SCHEMA,
	run: (args, { cwd }) => decide(args, cwd, now()),
});

export const decideCommand: Command = makeDecideCommand(Date.now);
