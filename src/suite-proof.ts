// suite-proof.ts: `odin suite-proof [--commit <rev>]`, whether the project's full test
// suite passed on a commit (HEAD when left out), read only from the run record `odin queue`
// keeps (skills/_shared/suite-runs.mjs suiteProofAt). A `- Full suite:` line in a report
// proves nothing on its own: only a recorded run does.
//
//   exit 0  proven: the latest run of the configured suite command on exactly that commit,
//           from a clean work tree, exited 0
//   exit 1  owed: no such run, or the latest one failed; `next` is the command to run
//           (`odin queue -- <suite command>`)
//   exit 0  unconfigured (verdict uncertain, as odin reports what is unavailable): no
//           suite.command in .odin/config.json; `next` says how to set one
//   exit 2  broken: a record line that cannot be read, a config that cannot be read, a
//           revision that does not resolve, or no git work tree
//
//   data: { state, commit, command, command_line, why, run, file }
//
// Every proven and owed summary names the suite command word for word (command_line): in
// solo mode .odin/config.json is not committed, so a swapped command shows only there. In
// a linked worktree that reads the main checkout's config, a diagnostic says so.
//
// With `test_groups` in the config, more diagnostics say which groups of tests still hold at
// the commit (test-groups.ts). They change neither the exit code nor the verdict. A broken
// call (exit 2) says nothing of them: what it names stands for every group.

import { loadOdinConfig } from "../skills/_shared/odin-config.mjs";
import {
	readSuiteRuns,
	type SuiteProof,
	suiteProofAt,
} from "../skills/_shared/suite-runs.mjs";
import { parseCall, requirePositionals } from "./args.ts";
import { type Command, type CommandResult, schema } from "./contract.ts";
import { gitTop } from "./git.ts";
import { groupLines } from "./test-groups.ts";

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
	state: schema.oneOfValues(["proven", "owed", "unconfigured"]),
	commit: text(),
	command: schema.oneOf(schema.array(text()), schema.null()),
	command_line: schema.oneOf(text(), schema.null()),
	why: text(),
	run: schema.oneOf(RUN, schema.null()),
	file: text(),
});

type Judged = Exclude<SuiteProof, { state: "broken" }>;

const OUTCOME = {
	proven: { exitCode: 0, verdict: "acceptable" },
	owed: { exitCode: 1, verdict: "changes-required" },
	unconfigured: { exitCode: 0, verdict: "uncertain" },
} as const;

const resultOf = (root: string, proof: Judged): CommandResult => {
	const { state, commit, command, command_line, why, run, file, next } = proof;
	const groups = loadOdinConfig(root).test_groups;
	const { runs } = readSuiteRuns(file);
	return {
		status: "ok",
		...OUTCOME[state],
		summary: `suite-proof: ${state}: ${why}`,
		data: { state, commit, command, command_line, why, run, file },
		diagnostics: groupLines(groups, runs, { root, commit }),
		...(next === null ? {} : { next }),
	};
};

const run = (args: readonly string[], cwd: string): CommandResult => {
	const { values, positionals } = parseCall(args, {
		commit: { type: "string" },
	});
	requirePositionals(positionals, 0, "nothing");
	const root = gitTop(cwd, "suite-proof: not in a git work tree");
	const proof = suiteProofAt(cwd, { commit: values.commit ?? "HEAD" });
	if (proof.state === "broken")
		return {
			status: "broken",
			summary: `suite-proof: ${proof.why}`,
			diagnostics: proof.problems.slice(1),
		};
	return resultOf(root, proof);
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
