// cross.ts — `odin cross run|ingest|packet`: a second opinion from a headless model of
// another provider, checked like any finding before anyone acts on it. A judging
// command.
//
//   odin cross run --role scout|review --packet <file> --rev <rev> [--driver auto|agy]
//                  [--model <m>] [--effort <e>] [--timeout <ms>] [--base <rev>]
//   odin cross run --role review --base <rev> --rev <rev> [...]   (no --packet)
//   odin cross ingest --role scout|review --file <json> --rev <rev> [--driver t3|agy]
//                  [--provider <p>] [--model <m>]
//   odin cross packet --role verify|sweep (--input <json> | --store <review.json>)
//                  [--ids <id,...>] --out <file>
//   odin cross schema --role review|scout|verify|sweep
//
// schema prints the role's answer JSON Schema (cross-result.ts `answerSchemaFile`, the
// file a run hands the driver) as `data.answer_schema`, for the T3 path; it reads no
// repository and spawns nothing.
//
// The verify and sweep roles (an architectural review's claims, or its findings, from
// cross-input.ts) take exactly one of --input and --store, and optional --ids, on run,
// ingest and packet alike; the review and scout roles take none of them. packet builds
// the role's portable packet (cross-packet.ts): gated before it is written, a hit is
// changes-required with nothing written.
//
// `--base <rev>` (run, --role review only) makes the packet shell-free: the run writes
// `git diff --no-ext-diff --no-color <base> <rev>` as `diff.patch` beside the packet, and
// the prompt names it. Without it no patch is written and the prompt names none. With
// `--base` the review's `--packet` is optional: left out, the run builds the range packet
// (cross-range.ts), gates it like a given packet and writes it to the run's `in/` folder
// the same way. A review with neither, and any other role without `--packet`, is a usage
// error.
//
// run, in order (the first that applies decides):
//   1. a bad call, an unknown --rev or --base, a broken --input or --store, an invalid
//      .odin/config.json, an unreadable packet or ODIN_PRIVATE_TERMS, a failing git diff,
//      or a git log or diff a built range packet needs that fails -> broken, exit 2
//   2. no `review.cross` in .odin/config.json and no --driver -> uncertain, `unavailable:
//      cross-model review is off`; nothing is spawned. In a linked worktree with no config
//      of its own, `review.cross` of the main checkout's is no consent: off too, and the
//      message says that it is on only there
//   2b. no `review.cross` but a --driver: the run needs a fresh human answer of this
//      worktree (human-answer.ts, the rule `odin decide --owner human` uses); none to use
//      -> changes-required, exit 1, `data { role, reason, driver }`, nothing spawned; an
//      unreadable last-answer.json -> broken. With `review.cross` set the config is the
//      consent and no answer is checked
//   3. the packet, the patch, or the prompt of a driver of the choice, trips the pre-send
//      gate (cross-gate.ts) -> changes-required, exit 1, `data.blocked` lists `{ file,
//      line, rule_id }` (the patch's file is `diff.patch`, each patch hit with the
//      repository file it is from as `source`; a prompt's file is `<driver> prompt`);
//      nothing is spawned. A patch hit `.odin/config.json` `secrets.allow` accepts never
//      blocks, nor does a built range packet's changed-files line whose path it accepts
//      (gateListedPacket): it is counted in `data.suppressed` as `{ source, rule_id,
//      count }`, on the blocked result and on the normalised review alike
//   4. each driver of the choice in turn (cross-drivers.ts): not found, no answer to
//      --version or a known sign-in/quota/billing failure -> try the next; none left ->
//      uncertain, `unavailable: <why>; use the T3 delegate_task path and odin cross ingest`
//   5. any other driver failure, a timeout, output that is not the documented shape, a
//      worktree the model changed (`cross model changed the worktree`) or an answer
//      cross-ingest.ts finds broken -> broken, exit 2
//   6. otherwise the normalised answer: acceptable, or uncertain when ingest says so
// Each driver call gets its own worktree (cross-worktree.ts), removed in a finally; a
// cleanup failure is a diagnostic and never changes the verdict.
//
// ingest checks and normalises a result produced elsewhere the same way, recording the
// driver that made it: `t3` (the default) or a registry driver run by hand, such as
// `agy`; any other is a usage error. Provider and model are `unknown` when not given,
// and the attribution stays `cross:<provider>/<model>`. It never spawns anything, and
// never writes the review store.

import { writeFileSync } from "node:fs";
import {
	CONFIG_PATH,
	CROSS_EFFORTS,
	crossOnlyIn,
	loadOdinConfig,
	type SecretAllowEntry,
} from "../skills/_shared/odin-config.mjs";
import { parseCall, requirePositionals } from "./args.ts";
import { type Command, type CommandResult, UsageError } from "./contract.ts";
import {
	AUTO_ORDER,
	DRIVERS,
	type Driver,
	type DriverCall,
	type Outcome,
	PACKET_NAME,
	PATCH_NAME,
	type PromptFor,
	schemaName,
} from "./cross-drivers.ts";
import {
	blockedResult,
	type GateHit,
	gateListedPacket,
	gatePacket,
	gatePatch,
	mergeSuppressed,
	type Suppressed,
} from "./cross-gate.ts";
import type { IngestContext } from "./cross-ground.ts";
import { ingestAnswer } from "./cross-ingest.ts";
import { loadArchInput, readGiven } from "./cross-input.ts";
import { archPacketResult } from "./cross-packet.ts";
import { type RangePacket, rangePacket } from "./cross-range.ts";
import {
	ARCH_ROLES,
	answerSchemaFile,
	crossDataSchema,
	isArchRole,
	ROLES,
	type Role,
} from "./cross-result.ts";
import { closeRun, openRun, tamperProblem } from "./cross-worktree.ts";
import { gitProblem, gitTop, runGit } from "./git.ts";
import { humanAnswerAt } from "./human-answer.ts";
import { verifyCommit } from "./packet-input.ts";
import type { AbsPath } from "./packet-types.ts";

const ARCH_SOURCE = "(--input <json> | --store <review.json>) [--ids <id,...>]";

const USAGE = [
	"odin cross run --role scout|review --packet <file> --rev <rev> [--driver auto|agy] [--model <m>] [--effort <e>] [--timeout <ms>] [--base <rev>, review only; with --base a review's --packet is optional and the run builds the range packet]",
	"odin cross ingest --role scout|review --file <json> --rev <rev> [--driver t3|agy] [--provider <p>] [--model <m>]",
	`odin cross packet --role verify|sweep ${ARCH_SOURCE} --out <file>`,
	"odin cross schema --role review|scout|verify|sweep",
	`(run and ingest take --role verify|sweep with ${ARCH_SOURCE} too)`,
].join(" | ");

const T3_POINTER = "use the T3 delegate_task path and odin cross ingest";
const CONSENT_FIRST =
	"cross-model review is off: ask the developer before sending to a second model, then run again";
/** A review of a whole feature at high effort takes a second model more than 15 minutes. */
const DEFAULT_TIMEOUT_MS = 40 * 60 * 1000;
const INGEST_DRIVER = "t3";
/** Who may have made an ingested answer: the T3 path (the default) or a registry driver
    run by hand. */
const INGEST_DRIVERS: readonly string[] = [
	INGEST_DRIVER,
	...Object.keys(DRIVERS),
];

const OPTIONS = {
	role: { type: "string" },
	packet: { type: "string" },
	file: { type: "string" },
	rev: { type: "string" },
	base: { type: "string" },
	driver: { type: "string" },
	provider: { type: "string" },
	model: { type: "string" },
	effort: { type: "string" },
	timeout: { type: "string" },
	input: { type: "string" },
	store: { type: "string" },
	ids: { type: "string" },
	out: { type: "string" },
} as const;

type Values = ReturnType<typeof parseCall<typeof OPTIONS>>["values"];
type Option = keyof Values;
const ACTIONS = ["run", "ingest", "packet", "schema"] as const;
type Action = (typeof ACTIONS)[number];

/** The options that name an architectural review's input (verify and sweep only). */
const SOURCE: readonly Option[] = ["input", "store", "ids"];

const ALLOWED: { readonly [action in Action]: readonly Option[] } = {
	run: [
		"role",
		"packet",
		"rev",
		"base",
		"driver",
		"model",
		"effort",
		"timeout",
		...SOURCE,
	],
	ingest: ["role", "file", "rev", "driver", "provider", "model", ...SOURCE],
	packet: ["role", "out", ...SOURCE],
	schema: ["role"],
};
const REQUIRED: { readonly [action in Action]: readonly Option[] } = {
	run: ["role", "rev"],
	ingest: ["role", "file", "rev"],
	packet: ["role", "out"],
	schema: ["role"],
};

/** Throws a UsageError unless `value` is one of `allowed`. */
const oneOf = <T extends string>(
	value: string,
	allowed: readonly T[],
	what: string,
): T => {
	if ((allowed as readonly string[]).includes(value)) return value as T;
	throw new UsageError(
		`unknown ${what}: ${value} (expected ${allowed.join(" or ")})`,
	);
};

const given = (values: Values) =>
	(Object.keys(values) as Option[]).filter(
		(name) => values[name] !== undefined,
	);

/** Throws a UsageError for an option missing, or one the action does not take. */
const checkActionOptions = (action: Action, values: Values): void => {
	const missing = REQUIRED[action].find((name) => values[name] === undefined);
	if (missing)
		throw new UsageError(`--${missing} is required for cross ${action}`);
	const extra = given(values).find((name) => !ALLOWED[action].includes(name));
	if (extra) throw new UsageError(`--${extra} is not for cross ${action}`);
};

/** Throws a UsageError for an input option given to a role that takes none. */
const checkRoleOptions = (role: Role, values: Values): void => {
	if (values.base !== undefined && role !== "review")
		throw new UsageError("--base is for --role review only");
	if (isArchRole(role)) return;
	const source = given(values).find((name) => SOURCE.includes(name));
	if (source)
		throw new UsageError(
			`--${source} is for --role ${ARCH_ROLES.join("|")} only`,
		);
};

/** Throws a UsageError for a run with no --packet, unless it is a review with --base
    (the run builds the range packet then: cross-range.ts). */
const checkRunPacket = (role: Role, values: Values): void => {
	if (values.packet !== undefined || values.base !== undefined) return;
	throw new UsageError(
		role === "review"
			? "--packet is required for cross run --role review without --base (give --packet, or --base to build the range packet)"
			: "--packet is required for cross run",
	);
};

/** Throws a UsageError for a call the action or role does not take. */
const checkOptions = (action: Action, role: Role, values: Values): void => {
	checkActionOptions(action, values);
	if (action === "packet") oneOf(role, ARCH_ROLES, "packet role");
	checkRoleOptions(role, values);
	if (action === "run") checkRunPacket(role, values);
};

const timeoutOf = (raw: string | undefined): number => {
	if (raw === undefined) return DEFAULT_TIMEOUT_MS;
	if (!/^[1-9]\d*$/.test(raw))
		throw new UsageError(
			`--timeout must be a positive whole number of ms, got ${raw}`,
		);
	return Number(raw);
};

type Call = {
	readonly action: Action;
	readonly role: Role;
	readonly values: Values;
	readonly timeoutMs: number;
};

const parseCrossCall = (args: readonly string[]): Call => {
	const { values, positionals } = parseCall(args, OPTIONS);
	requirePositionals(positionals, 1, ACTIONS.join("|"));
	const action = oneOf(positionals[0] ?? "", ACTIONS, "action");
	const role = oneOf(values.role ?? "", ROLES, "role");
	checkOptions(action, role, values);
	if (values.effort !== undefined)
		oneOf(values.effort, CROSS_EFFORTS, "effort");
	return { action, role, values, timeoutMs: timeoutOf(values.timeout) };
};

/** The ids a verify or sweep answer may name (its input's), or undefined for the other
    roles; throws when the input is broken. */
const knownIds = (call: Call, cwd: AbsPath): readonly string[] | undefined =>
	isArchRole(call.role)
		? loadArchInput(call.role, call.values, cwd).items.map((item) => item.id)
		: undefined;

const unavailable = (
	role: Role,
	reason: string,
	tried: readonly string[],
): CommandResult => ({
	status: "ok",
	exitCode: 0,
	verdict: "uncertain",
	summary: `unavailable: ${reason}`,
	data: { role, unavailable: reason, tried: [...tried] },
});

const broken = (
	summary: string,
	diagnostics: readonly string[],
): CommandResult => ({
	status: "broken",
	summary,
	diagnostics: [...diagnostics],
});

const fromIngest = (
	role: Role,
	text: string,
	ctx: IngestContext,
	diagnostics: readonly string[],
): CommandResult => {
	try {
		const ingested = ingestAnswer(role, text, ctx);
		return {
			status: "ok",
			exitCode: 0,
			verdict: ingested.verdict,
			summary: ingested.summary,
			data: ingested.data,
			diagnostics: [...ingested.diagnostics, ...diagnostics],
		};
	} catch (error) {
		return broken(
			error instanceof Error ? error.message : String(error),
			diagnostics,
		);
	}
};

type RunSetup = {
	readonly top: AbsPath;
	readonly rev: string;
	readonly role: Role;
	readonly packet: string;
	/** The `--base` review patch, or null when there is none. */
	readonly patch: string | null;
	readonly timeoutMs: number;
	readonly env: NodeJS.ProcessEnv;
	readonly model: string | undefined;
	readonly effort: string | undefined;
	readonly known: readonly string[] | undefined;
};

/** One driver call in its own worktree: the outcome, with the worktree checked after
    and removed in any case. */
const attempt = (
	driver: Driver,
	bin: string,
	setup: RunSetup,
): { readonly outcome: Outcome; readonly diagnostics: string[] } => {
	const { run, diagnostics } = openRun(setup.top, setup.rev);
	try {
		const schemaFile = `${run.inDir}/${schemaName(setup.role)}`;
		writeFileSync(`${run.inDir}/${PACKET_NAME}`, setup.packet);
		if (setup.patch !== null)
			writeFileSync(`${run.inDir}/${PATCH_NAME}`, setup.patch);
		writeFileSync(
			schemaFile,
			JSON.stringify(answerSchemaFile(setup.role), null, 2),
		);
		const call: DriverCall = {
			role: setup.role,
			patch: setup.patch !== null,
			wt: run.wt,
			inDir: run.inDir,
			schemaFile,
			model: setup.model,
			effort: setup.effort,
			timeoutMs: setup.timeoutMs,
		};
		const outcome = driver.run(bin, call, setup.env);
		const tamper = tamperProblem(run, setup.rev);
		return {
			outcome: tamper
				? {
						kind: "broken",
						reason: `cross model changed the worktree: ${tamper}`,
					}
				: outcome,
			diagnostics,
		};
	} finally {
		diagnostics.push(...closeRun(setup.top, run));
	}
};

/** Why `driver` cannot be asked here (not found, no --version), or its binary. */
const readyBin = (
	driver: Driver,
	env: NodeJS.ProcessEnv,
): { readonly why: string } | { readonly bin: string } => {
	const bin = driver.resolve(env);
	if (bin === null) return { why: `${driver.name}: not found` };
	if (!driver.probe(bin, env))
		return { why: `${driver.name}: does not answer --version` };
	return { bin };
};

/** The registry entries `names` picks, in order. */
const driversOf = (names: readonly string[]): Driver[] =>
	names.flatMap((name) => {
		const driver = DRIVERS[name];
		return driver ? [driver] : [];
	});

/** The gate hits of each driver's prompt, shown as `<driver> prompt`. */
const promptHits = (drivers: readonly Driver[], what: PromptFor): GateHit[] =>
	drivers.flatMap((driver) =>
		gatePacket(`${driver.name} prompt`, driver.prompt(what)),
	);

/** The `--base` review patch: `git diff <base> <rev>`, with the `a/` and `b/` prefixes
    the patch gate reads whatever the git config says; throws when git fails. */
const reviewPatch = (top: AbsPath, base: string, rev: string): string => {
	const diff = runGit(top, [
		"diff",
		"--no-ext-diff",
		"--no-color",
		"--src-prefix=a/",
		"--dst-prefix=b/",
		base,
		rev,
	]);
	if (!diff.ok)
		throw new Error(`git diff of --base failed: ${gitProblem(diff)}`);
	return diff.stdout;
};

/** Where a run reads: the repository, the revision, and `--base` (null: none). */
type Revs = {
	readonly top: AbsPath;
	readonly rev: string;
	readonly base: string | null;
};

/** The packet of a run: the `--packet` file, or with none (a review with `--base`, as
    checkRunPacket ensures) the range packet built from git (cross-range.ts). Throws when
    the file cannot be read or git fails. */
const packetOf = ({ values }: Call, revs: Revs, cwd: AbsPath): RangePacket => {
	if (values.packet !== undefined)
		return {
			text: readGiven(values.packet, cwd, "--packet"),
			listed: new Map(),
		};
	if (revs.base === null) throw new UsageError("--packet is required");
	return rangePacket({ top: revs.top, base: revs.base, rev: revs.rev });
};

type Inputs = {
	readonly packet: string;
	readonly patch: string | null;
	/** The patch hits `secrets.allow` accepted. */
	readonly suppressed: readonly Suppressed[];
};

/** The packet (read already) and the patch to send, or what the pre-send gate blocked
    in them; `allow` is the config's `secrets.allow`. */
const gatedInputs = (
	call: Call,
	{ text: packet, listed }: RangePacket,
	revs: Revs,
	allow: readonly SecretAllowEntry[],
): Inputs | { readonly blocked: CommandResult } => {
	const file = call.values.packet ?? PACKET_NAME;
	const sent = gateListedPacket(file, packet, listed, allow);
	if (sent.hits.length)
		return {
			blocked: blockedResult(call.role, "packet", sent.hits, sent.suppressed),
		};
	if (revs.base === null)
		return { packet, patch: null, suppressed: sent.suppressed };
	const patch = reviewPatch(revs.top, revs.base, revs.rev);
	const gate = gatePatch(patch, allow);
	const suppressed = mergeSuppressed(sent.suppressed, gate.suppressed);
	return gate.hits.length
		? { blocked: blockedResult(call.role, "patch", gate.hits, suppressed) }
		: { packet, patch, suppressed };
};

/** `result` with the suppressed patch hits beside a normalised review's findings. */
const withSuppressed = (
	result: CommandResult,
	suppressed: readonly Suppressed[],
): CommandResult => {
	if (!suppressed.length || result.status !== "ok") return result;
	const { data } = result;
	const review =
		typeof data === "object" && data !== null && "findings" in data;
	return review
		? { ...result, data: { ...data, suppressed: [...suppressed] } }
		: result;
};

/** Asks each of `drivers` in turn until one answers or breaks. */
const askDrivers = (
	drivers: readonly Driver[],
	setup: RunSetup,
): CommandResult => {
	const tried: string[] = [];
	const diagnostics: string[] = [];
	for (const driver of drivers) {
		const ready = readyBin(driver, setup.env);
		if ("why" in ready) {
			tried.push(ready.why);
			continue;
		}
		const done = attempt(driver, ready.bin, setup);
		diagnostics.push(...done.diagnostics);
		const { outcome } = done;
		if (outcome.kind === "broken") return broken(outcome.reason, diagnostics);
		if (outcome.kind === "unavailable") {
			tried.push(outcome.reason);
			continue;
		}
		return fromIngest(
			setup.role,
			outcome.text,
			{
				root: setup.top,
				rev: setup.rev,
				driver: driver.name,
				provider: driver.provider,
				model: setup.model ?? "default",
				known: setup.known,
			},
			diagnostics,
		);
	}
	const result = unavailable(
		setup.role,
		`${tried.join("; ")}; ${T3_POINTER}`,
		tried,
	);
	return { ...result, diagnostics };
};

/** The repository, `--rev` and `--base` of a run, each verified; throws otherwise. */
const revsOf = ({ values }: Call, cwd: AbsPath): Revs => {
	const top = gitTop(cwd);
	const rev = verifyCommit(top, values.rev ?? "", "rev");
	const base =
		values.base === undefined ? null : verifyCommit(top, values.base, "base");
	return { top, rev, base };
};

/** With cross-model review off, a `--driver` run needs a fresh human answer first
    (human-answer.ts): the refusal when there is none to use, or null to go on. Throws
    when the answer file cannot be read (broken, never "no answer"). */
const consentRefusal = (
	role: Role,
	driver: string,
	top: AbsPath,
	cwd: AbsPath,
): CommandResult | null => {
	// Any path directly inside `top` names its worktree (approvalPlaceOf reads its folder).
	const answer = humanAnswerAt(`${top}/.odin`, cwd, Date.now());
	if (answer.kind === "problem") throw new Error(`odin: ${answer.problem}`);
	if (answer.kind === "usable") return null;
	return {
		status: "ok",
		exitCode: 1,
		verdict: "changes-required",
		summary: `${CONSENT_FIRST}${onlyThere(top)}`,
		data: { role, reason: answer.reason, driver },
	};
};

type CrossConfig = ReturnType<typeof loadOdinConfig>["review"]["cross"];

/** The driver choice of a run (`--driver`, else the config's), or the result that ends
    it first: off with no `--driver`, or a `--driver` with cross off and no fresh human
    answer. Throws for an unknown driver or an unreadable answer file. */
const driverChoice = (
	{ role, values }: Call,
	cross: CrossConfig,
	top: AbsPath,
	cwd: AbsPath,
): { readonly names: string } | { readonly result: CommandResult } => {
	const choice = values.driver ?? cross?.driver;
	if (choice === undefined) {
		const why = `cross-model review is off${onlyThere(top)}`;
		return { result: unavailable(role, why, []) };
	}
	const names = oneOf(choice, ["auto", ...Object.keys(DRIVERS)], "driver");
	const refusal = cross == null ? consentRefusal(role, names, top, cwd) : null;
	return refusal === null ? { names } : { result: refusal };
};

/** Why `review.cross` of the main checkout does not count in the worktree at `top`, to
    follow a reason; empty when it is not on there. */
const onlyThere = (top: AbsPath): string => {
	const main = crossOnlyIn(top);
	return main === null
		? ""
		: `; review.cross in ${main}/${CONFIG_PATH} turns it on only there`;
};

const runAction = (call: Call, cwd: AbsPath): CommandResult => {
	const { role, values, timeoutMs } = call;
	const revs = revsOf(call, cwd);
	const { top, rev } = revs;
	const known = knownIds(call, cwd);
	const packet = packetOf(call, revs, cwd);
	const config = loadOdinConfig(top);
	const { cross } = config.review;
	const chosen = driverChoice(call, cross, top, cwd);
	if ("result" in chosen) return chosen.result;
	const { names } = chosen;
	const inputs = gatedInputs(call, packet, revs, config.secrets.allow);
	if ("blocked" in inputs) return inputs.blocked;
	const drivers = driversOf(names === "auto" ? AUTO_ORDER : [names]);
	const prompted = promptHits(drivers, { role, patch: inputs.patch !== null });
	if (prompted.length) return blockedResult(role, "prompt", prompted);
	const result = askDrivers(drivers, {
		top,
		rev,
		role,
		packet: inputs.packet,
		patch: inputs.patch,
		timeoutMs,
		env: process.env,
		model: values.model ?? cross?.model,
		effort: values.effort ?? cross?.effort,
		known,
	});
	return withSuppressed(result, inputs.suppressed);
};

const ingestAction = (call: Call, cwd: AbsPath): CommandResult => {
	const { role, values } = call;
	const driver = oneOf(
		values.driver ?? INGEST_DRIVER,
		INGEST_DRIVERS,
		"driver",
	);
	const top = gitTop(cwd);
	const rev = verifyCommit(top, values.rev ?? "", "rev");
	const known = knownIds(call, cwd);
	const text = readGiven(values.file ?? "", cwd, "--file");
	return fromIngest(
		role,
		text,
		{
			root: top,
			rev,
			driver,
			provider: values.provider ?? "unknown",
			model: values.model ?? "unknown",
			known,
		},
		[],
	);
};

const packetAction = (call: Call, cwd: AbsPath): CommandResult => {
	const role = oneOf(call.role, ARCH_ROLES, "packet role");
	const input = loadArchInput(role, call.values, cwd);
	return archPacketResult(input, call.values.out ?? "", cwd);
};

/** The answer schema of the role: the file a run hands the driver, for the T3 path. */
const schemaAction = ({ role }: Call): CommandResult => ({
	status: "ok",
	exitCode: 0,
	verdict: "acceptable",
	summary: `cross ${role} answer schema (schema 1)`,
	data: { role, answer_schema: answerSchemaFile(role) },
});

const ACTION_RUNS: {
	readonly [action in Action]: (call: Call, cwd: AbsPath) => CommandResult;
} = {
	run: runAction,
	ingest: ingestAction,
	packet: packetAction,
	schema: schemaAction,
};

export const crossCommand: Command = {
	name: "cross",
	summary:
		"Ask a headless model of another provider (agy) for a scout, review, verify or sweep answer on a packet in a throwaway worktree, or ingest one made elsewhere; checks every cited quote at the revision. packet builds the verify or sweep packet of an architectural review; schema prints a role's answer schema.",
	usage: USAGE,
	judges: true,
	dataSchema: crossDataSchema(INGEST_DRIVERS),
	run: (args, { cwd }) => {
		const call = parseCrossCall(args);
		return ACTION_RUNS[call.action](call, cwd);
	},
};
