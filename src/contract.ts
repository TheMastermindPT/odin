// contract.ts — the one shape every `odin` command prints (docs/design/w1-cli-and-slices.md
// section 3): a JSON envelope on stdout, whatever the exit code.
//
//   { contract: 1, command, status: "ok" | "broken", verdict?, summary, data, diagnostics }
//
// Exit 0 is ok with nothing to act on, 1 is ok with findings or a question, 2 is broken
// (never 0). A broken envelope always has `data: null`, and its first diagnostic is
// `broken: <summary>`, so a broken call is never silent. `verdict` appears only on a
// command that judges something, and a broken judging command says `verdict: "broken"`.
// Each command's envelope is described by a JSON Schema (draft 2020-12) built here, so
// `odin <command> --schema` and the envelopes can never drift apart.
//
// No runtime npm dependency: a GitHub install of the plugin has no node_modules.

const CONTRACT_VERSION = 1;

const VERDICTS = [
	"acceptable",
	"changes-required",
	"uncertain",
	"broken",
] as const;
type Verdict = (typeof VERDICTS)[number];
/** The verdicts an ok result can carry; `broken` belongs to a broken envelope only. */
type OkVerdict = Exclude<Verdict, "broken">;

export type ExitCode = 0 | 1 | 2;

/** What a command's run returns: ok with its data, or broken with why. */
export type CommandResult<D = unknown> =
	| {
			readonly status: "ok";
			/** 0: nothing to act on; 1: findings or a question. */
			readonly exitCode: 0 | 1;
			readonly verdict?: OkVerdict;
			readonly summary: string;
			readonly data: D;
			readonly diagnostics?: readonly string[];
	  }
	| {
			readonly status: "broken";
			readonly summary: string;
			readonly diagnostics?: readonly string[];
	  };

export type Envelope = {
	readonly contract: typeof CONTRACT_VERSION;
	readonly command: string;
	readonly status: "ok" | "broken";
	readonly verdict?: Verdict;
	readonly summary: string;
	readonly data: unknown;
	readonly diagnostics: readonly string[];
};

export type JsonSchema = { readonly [keyword: string]: unknown };

export type Context = {
	readonly cwd: string;
	/** A millisecond clock, performance.now when left out: a seam for tests. */
	readonly now?: () => number;
};

export interface Command {
	readonly name: string;
	/** One line for `odin --help`. */
	readonly summary: string;
	readonly usage: string;
	/** True for a command that judges something: its envelope carries a `verdict`. */
	readonly judges: boolean;
	/** The schema of `data` in an ok envelope. */
	readonly dataSchema: JsonSchema;
	readonly run: (args: readonly string[], context: Context) => CommandResult;
}

/** A call the command cannot run as given (unknown option, missing value): broken. */
export class UsageError extends Error {
	override name = "UsageError";
}

/** The broken result for `error`, with the usage when the call itself was wrong. */
export const brokenResult = (error: unknown, usage?: string): CommandResult => {
	const message = error instanceof Error ? error.message : String(error);
	const summary = message.split("\n")[0] ?? "broken";
	const usageLine =
		error instanceof UsageError && usage ? [`usage: ${usage}`] : [];
	return { status: "broken", summary, diagnostics: usageLine };
};

/** The envelope and exit code for one command's result. */
export const toEnvelope = (
	command: Pick<Command, "name" | "judges">,
	result: CommandResult,
): { envelope: Envelope; exitCode: ExitCode } => {
	const base = {
		contract: CONTRACT_VERSION,
		command: command.name,
		status: result.status,
	} as const;
	const diagnostics = [...(result.diagnostics ?? [])];
	if (result.status === "broken") {
		const verdict = command.judges ? { verdict: "broken" as const } : {};
		return {
			envelope: {
				...base,
				...verdict,
				summary: result.summary,
				data: null,
				diagnostics: [`broken: ${result.summary}`, ...diagnostics],
			},
			exitCode: 2,
		};
	}
	if (command.judges && result.verdict === undefined)
		return toEnvelope(command, {
			status: "broken",
			summary: `${command.name} judged nothing: no verdict`,
		});
	const verdict = command.judges ? { verdict: result.verdict } : {};
	return {
		envelope: {
			...base,
			...verdict,
			summary: result.summary,
			data: result.data,
			diagnostics,
		},
		exitCode: result.exitCode,
	};
};

// ---- JSON Schema (draft 2020-12), the few keywords the envelopes need ----------------

export const SCHEMA_DIALECT = "https://json-schema.org/draft/2020-12/schema";

export const schema = {
	string: (): JsonSchema => ({ type: "string" }),
	integer: (): JsonSchema => ({ type: "integer" }),
	number: (): JsonSchema => ({ type: "number" }),
	boolean: (): JsonSchema => ({ type: "boolean" }),
	null: (): JsonSchema => ({ type: "null" }),
	constant: (value: string | number): JsonSchema => ({ const: value }),
	oneOfValues: (values: readonly string[]): JsonSchema => ({
		enum: [...values],
	}),
	array: (items: JsonSchema): JsonSchema => ({ type: "array", items }),
	/** A closed object: every property listed, `required` defaulting to all of them. */
	object: (
		properties: { readonly [name: string]: JsonSchema },
		required: readonly string[] = Object.keys(properties),
	): JsonSchema => ({
		type: "object",
		properties,
		required: [...required],
		additionalProperties: false,
	}),
	oneOf: (...branches: readonly JsonSchema[]): JsonSchema => ({
		oneOf: [...branches],
	}),
};

const OK_VERDICTS = VERDICTS.filter((v) => v !== "broken");

/** The envelope fields both branches share, with this command's status and verdict. */
const branch = (
	command: Pick<Command, "name" | "judges">,
	status: "ok" | "broken",
	data: JsonSchema,
): JsonSchema => {
	const verdictSchema =
		status === "ok"
			? schema.oneOfValues(OK_VERDICTS)
			: schema.constant("broken");
	const verdict: { [name: string]: JsonSchema } = command.judges
		? { verdict: verdictSchema }
		: {};
	return schema.object({
		contract: schema.constant(CONTRACT_VERSION),
		command: schema.constant(command.name),
		status: schema.constant(status),
		...verdict,
		summary: schema.string(),
		data,
		diagnostics: schema.array(schema.string()),
	});
};

/** The JSON Schema of `command`'s envelope: its ok branch or its broken branch. */
export const envelopeSchema = (
	command: Pick<Command, "name" | "judges" | "dataSchema">,
): JsonSchema => ({
	$schema: SCHEMA_DIALECT,
	$id: `https://github.com/TheMastermindPT/odin/schemas/contract-${CONTRACT_VERSION}/${command.name}.json`,
	title: `odin ${command.name} envelope (contract ${CONTRACT_VERSION})`,
	...schema.oneOf(
		branch(command, "ok", command.dataSchema),
		branch(command, "broken", schema.null()),
	),
});
