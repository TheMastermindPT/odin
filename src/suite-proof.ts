// suite-proof.ts: `odin suite-proof [--commit <rev>]`, whether the project's full test
// suite passed on a commit (HEAD when left out), read only from the run record `odin queue`
// keeps (skills/_shared/suite-runs.mjs suiteProofAt). A `- Full suite:` line in a report
// proves nothing on its own: only a recorded run does.
//
//   exit 0  proven: the latest run of the configured suite command on exactly that commit,
//           from a clean work tree, exited 0
//   exit 1  owed: no such run, or the latest one failed; `next` is the command to run
//           (`odin queue -- <suite command>`), or how to configure a suite
//   exit 2  broken: a record line that cannot be read, a config that cannot be read, a
//           revision that does not resolve, or no git work tree
//
//   data: { state, commit, command, why, run, file }

import {
	type SuiteProof,
	suiteProofAt,
} from "../skills/_shared/suite-runs.mjs";
import { parseCall, requirePositionals } from "./args.ts";
import { type Command, type CommandResult, schema } from "./contract.ts";

const USAGE = "odin suite-proof [--commit <rev>]";

const text = schema.string;
const RUN = schema.object({
	schema: schema.integer(),
	command: schema.array(text()),
	cwd: text(),
	worktree: text(),
	commit: schema.oneOf(text(), schema.null()),
	commit_at_end: schema.oneOf(text(), schema.null()),
	dirty: schema.boolean(),
	suite: schema.boolean(),
	started: text(),
	ended: text(),
	exit: schema.integer(),
});

const DATA_SCHEMA = schema.object({
	state: schema.oneOfValues(["proven", "owed"]),
	commit: text(),
	command: schema.oneOf(schema.array(text()), schema.null()),
	why: text(),
	run: schema.oneOf(RUN, schema.null()),
	file: text(),
});

type Judged = Exclude<SuiteProof, { state: "broken" }>;

const resultOf = (proof: Judged): CommandResult => {
	const { state, commit, command, why, run, file, next } = proof;
	const data = { state, commit, command, why, run, file };
	if (state === "proven")
		return {
			status: "ok",
			exitCode: 0,
			verdict: "acceptable",
			summary: `suite-proof: proven: ${why}`,
			data,
		};
	return {
		status: "ok",
		exitCode: 1,
		verdict: "changes-required",
		summary: `suite-proof: owed: ${why}`,
		data,
		...(next === null ? {} : { next }),
	};
};

const run = (args: readonly string[], cwd: string): CommandResult => {
	const { values, positionals } = parseCall(args, {
		commit: { type: "string" },
	});
	requirePositionals(positionals, 0, "nothing");
	const proof = suiteProofAt(cwd, { commit: values.commit ?? "HEAD" });
	if (proof.state === "broken")
		return {
			status: "broken",
			summary: `suite-proof: ${proof.why}`,
			diagnostics: proof.problems.slice(1),
		};
	return resultOf(proof);
};

export const suiteProofCommand: Command = {
	name: "suite-proof",
	summary:
		"Say whether the project's full test suite passed on a commit, from the runs odin queue recorded; a report line alone proves nothing.",
	usage: USAGE,
	judges: true,
	dataSchema: DATA_SCHEMA,
	run: (args, { cwd }) => run(args, cwd),
};
