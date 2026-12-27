// accept-several.ts: the one answer of `odin accept --check` for all the slices it names, such
// as those of a fast lane that are accepted together: the first that is not ready, or that
// they all are, with one question that covers each (skills/_shared/bound-question.mjs). Its
// yes then records them one by one.
//
// Importable: checkedAll, Judged.

import { printedFor } from "../skills/_shared/approval.mjs";
import {
	acceptQuestion,
	type Question,
	type ToAccept,
} from "../skills/_shared/bound-question.mjs";
import type { CommandResult } from "./contract.ts";

/** What a call says of one slice, and with `--check` the acceptance to ask for when it is
    ready (`toAsk`): none when the developer said yes to the gap, which is the acceptance. */
export type Judged = {
	readonly result: CommandResult;
	readonly toAsk?: ToAccept | undefined;
};

type Ready = {
	readonly slice_file: string;
	readonly decision_notes: readonly string[];
};

const dataOf = ({ result }: Judged): Ready & { readonly decision?: string } =>
	Object(result.status === "ok" ? result.data : null);

const questionFor = (cwd: string, all: readonly Judged[]): Question | null => {
	const asked = all.flatMap(({ toAsk = null }) => (toAsk ? [toAsk] : []));
	const [first] = asked;
	return first === undefined
		? null
		: printedFor(first.artifact, cwd, acceptQuestion(asked));
};

/** The answer for `all` that a call from `cwd` judged. */
export const checkedAll = (
	cwd: string,
	all: readonly [Judged, ...Judged[]],
): CommandResult => {
	const open = all.find((one) => dataOf(one).decision !== "ready");
	if (open !== undefined) return open.result;
	const told = all.map(dataOf);
	const notes = told.flatMap(({ decision_notes }) => decision_notes);
	const said = all.flatMap(({ result }) => result.diagnostics ?? []);
	return {
		status: "ok",
		exitCode: 0,
		summary: all.map(({ result }) => result.summary).join(" "),
		data: {
			...told[0],
			slice_files: told.map(({ slice_file }) => slice_file),
			decision_notes: [...new Set(notes)],
			question: questionFor(cwd, all),
		},
		diagnostics: [...new Set(said)],
	};
};
