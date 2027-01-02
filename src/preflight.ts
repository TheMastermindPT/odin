// preflight.ts — `odin preflight --slice-file <path> [--slice <id>] --base <rev>
// --candidate <rev> [--evidence <path>]...`: slice-preflight.mjs's checks in-process,
// as a judging command. clean -> acceptable (exit 0), partial -> uncertain (exit 0: some
// Test lines could not be read and are listed in `unchecked`, never reported clean),
// findings -> changes-required (exit 1). A test of an earlier approved slice of the
// feature that this slice lost or touched is in `earlier_proofs` (earlier-proofs.mjs):
// lost, or touched without a Touches line, is a finding; an acknowledged touch, a rename
// to a live test (`new_test`) and a retirement the approved contract names are partial.
// The tests found by a behavior's ID that another slice was accepted with are in
// `data.other_slices`, there only when there are any (accepted-tests.mjs).
// `data.reprove` holds the red re-proof calls only; a refactor pin (`Expected red: none —
// refactor pin`) gets `data.reprove_pin` (`odin reprove-red --expect green` calls at the
// base) and `data.rerun_pin` (plain green runs at the candidate), and one lost at the
// candidate is a `refactor-pin-lost:` finding. The slice id defaults to the slice file's one
// `Test Contract` section; none or several is broken. Any broken call is exit 2 with
// verdict broken and data null. Each judged run is appended to
// `<git-dir>/odin/verdicts.jsonl` (verdict-log.ts recordRun; a usage error is not), and
// to the proof record (proof-log.ts) with its slice file and id.
// A slice file, base or candidate not given is worked out from the branch and the
// feature's slices (call-context.ts), told in the `context:` diagnostic; `next` names the
// next step (next-step.ts).

import { readFileSync } from "node:fs";
import { foundPath } from "../skills/_shared/main-checkout.mjs";
import { realArg } from "../skills/_shared/real-path.mjs";
import {
	type PreflightResult,
	runPreflight,
} from "../skills/_shared/slice-preflight.mjs";
import { contractSections } from "../skills/_shared/test-contract.mjs";
import { parseCall, requirePositionals } from "./args.ts";
import { fillContext } from "./call-context.ts";
import {
	type Command,
	type CommandResult,
	schema,
	withGuidance,
} from "./contract.ts";
import { preflightNext } from "./next-step.ts";
import { type ProofPlace, sliceIdOf } from "./proof-log.ts";
import { recordRun } from "./verdict-log.ts";

const USAGE =
	"odin preflight --slice-file <path> [--slice <id>] --base <rev> --candidate <rev> [--evidence <path>]...";

const VERDICT = {
	clean: { verdict: "acceptable", exitCode: 0 },
	partial: { verdict: "uncertain", exitCode: 0 },
	findings: { verdict: "changes-required", exitCode: 1 },
} as const satisfies Record<PreflightResult["outcome"], object>;

const LIST = schema.array(schema.string());

const DATA_FIELDS = {
	outcome: schema.oneOfValues(Object.keys(VERDICT)),
	slice_file: schema.string(),
	slice: schema.string(),
	base: schema.string(),
	candidate: schema.string(),
	findings: LIST,
	unchecked: LIST,
	reprove: LIST,
	reprove_pin: LIST,
	rerun_pin: LIST,
	earlier_proofs: schema.array(
		schema.object(
			{
				slice: schema.string(),
				file: schema.string(),
				test: schema.string(),
				state: schema.oneOfValues(["lost", "touched", "retired"]),
				new_file: schema.string(),
				new_test: schema.string(),
				acknowledged: schema.boolean(),
				rerun: schema.string(),
			},
			["slice", "file", "state"],
		),
	),
};

const DATA_SCHEMA = schema.object(
	{
		...DATA_FIELDS,
		other_slices: schema.array(
			schema.object({
				slice: schema.string(),
				commit: schema.string(),
				tests: LIST,
				unsure: schema.array(
					schema.object({ test: schema.string(), why: schema.string() }),
				),
			}),
		),
	},
	Object.keys(DATA_FIELDS),
);

/** The one Test Contract id of the slice file at `path`; throws for none or several. */
const soleSliceId = (path: string): string => {
	const ids = contractSections(readFileSync(path, "utf-8")).map((s) => s.id);
	if (ids.length === 1 && ids[0] !== undefined) return ids[0];
	if (ids.length === 0)
		throw new Error(`no \`Test Contract\` section in ${path}: pass --slice`);
	throw new Error(
		`${ids.length} \`Test Contract\` sections in ${path} (${ids.join(", ")}): pass --slice`,
	);
};

/** The call's options, with what it did not give worked out (call-context.ts). */
const parse = (args: readonly string[], cwd: string) => {
	const { values, positionals } = parseCall(args, {
		"slice-file": { type: "string" },
		slice: { type: "string" },
		base: { type: "string" },
		candidate: { type: "string" },
		evidence: { type: "string", multiple: true },
	});
	requirePositionals(positionals, 0, "nothing");
	const filled = fillContext(
		cwd,
		{
			"slice-file": values["slice-file"],
			base: values.base,
			candidate: values.candidate,
		},
		["slice-file", "base", "candidate"],
	);
	const { values: got } = filled;
	return {
		sliceFile: got["slice-file"] ?? "",
		slice: values.slice,
		base: got.base ?? "",
		candidate: got.candidate ?? "",
		evidence: (values.evidence ?? []).map((path) => foundPath(path, cwd)),
		filled,
	};
};

const summaryOf = (result: PreflightResult, slice: string): string => {
	const counts = [
		`${result.findings.length} finding(s)`,
		`${result.unchecked.length} unchecked`,
		`${result.earlierProofs.length} earlier proof(s) altered`,
	].join(", ");
	return `preflight ${result.outcome} for ${slice}: ${counts}`;
};

export const preflightCommand: Command = {
	name: "preflight",
	summary:
		"Run a slice's deterministic checks on its candidate before any reviewer.",
	usage: USAGE,
	judges: true,
	dataSchema: DATA_SCHEMA,
	run: (args, { cwd }): CommandResult => {
		const options = parse(args, cwd);
		const place = {
			command: "preflight",
			slice: options.slice ?? null,
			base: options.base,
			candidate: options.candidate,
			expect: null,
			proof: proofPlaceOf(options, cwd),
		} as const;
		const result = recordRun({ cwd, place, usage: USAGE }, () =>
			judge(options, cwd),
		);
		return withGuidance(result, {
			...(options.filled.context === undefined
				? {}
				: { context: options.filled.context }),
			next: preflightNext(result, options.filled),
		});
	},
};

/** The proof record's place: the slice file given or worked out, and its id. */
const proofPlaceOf = (
	options: ReturnType<typeof parse>,
	cwd: string,
): ProofPlace => {
	const file = realArg(options.sliceFile, cwd);
	return {
		kind: "preflight",
		slice: { file, id: options.slice ?? sliceIdOf(file) },
		tests: [],
	};
};

/** The preflight run itself, and what its result says for the verdict log. */
const judge = (options: ReturnType<typeof parse>, cwd: string) => {
	const sliceFile = realArg(options.sliceFile, cwd);
	const slice = options.slice ?? soleSliceId(sliceFile);
	const result = runPreflight({
		artifact: sliceFile,
		slice,
		base: options.base,
		candidate: options.candidate,
		evidence: options.evidence,
		cwd,
	});
	const { verdict, exitCode } = VERDICT[result.outcome];
	const ok: CommandResult = {
		status: "ok",
		exitCode,
		verdict,
		summary: summaryOf(result, slice),
		data: {
			outcome: result.outcome,
			slice_file: sliceFile,
			slice,
			base: result.base,
			candidate: result.candidate,
			findings: [...result.findings],
			unchecked: [...result.unchecked],
			reprove: [...result.reprove],
			reprove_pin: [...result.reprovePin],
			rerun_pin: [...result.rerunPin],
			earlier_proofs: result.earlierProofs.map((p) => ({ ...p })),
			...(result.otherSlices.length === 0
				? {}
				: { other_slices: result.otherSlices }),
		},
		diagnostics: result.diagnostics,
	};
	return {
		result: ok,
		facts: { slice, base: result.base, candidate: result.candidate },
	};
};
