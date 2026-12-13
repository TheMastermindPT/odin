// accept.ts: `odin accept <slice-file> --commit <sha>`, acceptance.mjs in-process as an
// action command (no verdict): the developer accepted this built revision of a slice.
// `data.decision` is recorded (exit 0, with the new `record` file, the full `commit`,
// the `contract_hash` it was accepted under and the `provenance` the record keeps, or
// null with `provenance_note` saying why) or refused (exit 1, nothing written: no
// approval of the slice's contract holds, with the `changes` since the approved copy, or
// its `build_branch` is no local branch that holds the commit). `--evidence <path:line>`
// is for an acceptance given before records existed: it names the written line that shows
// it, and the record then claims no human answer. A
// broken call (a file that is no feature slice, a commit git cannot resolve, an earlier
// record that cannot be read) is exit 2.

import {
	type AcceptanceResult,
	recordAcceptance,
} from "../skills/_shared/acceptance.mjs";
import { approvalFile } from "../skills/_shared/approval.mjs";
import { PROVENANCE } from "./approve.ts";
import { parseCall, requirePositionals } from "./args.ts";
import {
	type Command,
	type CommandResult,
	schema,
	UsageError,
} from "./contract.ts";

const USAGE =
	"odin accept <slice-file> --commit <sha> [--evidence <path:line>]";

const str = schema.string;

const DATA_SCHEMA = schema.oneOf(
	schema.object({
		decision: schema.constant("recorded"),
		slice_file: str(),
		record: str(),
		commit: str(),
		contract_hash: str(),
		build_branch: schema.oneOf(str(), schema.null()),
		recorded_at: str(),
		provenance: schema.oneOf(PROVENANCE, schema.null()),
		provenance_note: schema.oneOf(str(), schema.null()),
	}),
	schema.object({
		decision: schema.constant("refused"),
		slice_file: str(),
		reason: str(),
		changes: schema.array(str()),
	}),
);

const resultFor = (
	sliceFile: string,
	result: AcceptanceResult,
): CommandResult => {
	if (result.decision === "refused")
		return {
			status: "ok",
			exitCode: 1,
			summary: `acceptance refused: ${result.reason}`,
			data: {
				decision: result.decision,
				slice_file: sliceFile,
				reason: result.reason,
				changes: [...result.changes],
			},
		};
	const { record, path } = result;
	return {
		status: "ok",
		exitCode: 0,
		summary: `acceptance recorded at ${record.commit.slice(0, 7)}: ${path}`,
		data: {
			decision: result.decision,
			slice_file: sliceFile,
			record: path,
			commit: record.commit,
			contract_hash: record.contract_hash,
			build_branch: record.build_branch ?? null,
			recorded_at: record.recorded_at,
			provenance: record.provenance,
			provenance_note: record.provenance_note ?? null,
		},
	};
};

export const acceptCommand: Command = {
	name: "accept",
	summary:
		"Record that the developer accepted a built slice at a commit; odin status shows it.",
	usage: USAGE,
	judges: false,
	dataSchema: DATA_SCHEMA,
	run: (args, { cwd }) => {
		const { values, positionals } = parseCall(args, {
			commit: { type: "string" },
			evidence: { type: "string" },
		});
		requirePositionals(positionals, 1, "<slice-file>");
		const [file = ""] = positionals;
		if (!values.commit) throw new UsageError("--commit is required");
		const sliceFile = approvalFile(file, cwd);
		return resultFor(
			sliceFile,
			recordAcceptance(sliceFile, values.commit, cwd, {
				evidence: values.evidence,
			}),
		);
	},
};
