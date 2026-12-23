// run-answer-file.ts: the answer that a call of `odin run` gives, as `--answer=<text>` or
// in a file, `--answer-file=<path>`: the way for an answer of several lines from
// PowerShell and cmd, where an argument ends at its first line break (cmd-line.ts). The
// file is UTF-8, with or without a mark in front. Any other encoding is refused, not
// guessed, since a wrong letter in an answer would not be seen. The file is left as it is.
//
// Importable: answerGiven.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { UsageError } from "./contract.ts";

type Given = {
	readonly answer?: string | undefined;
	readonly "answer-file"?: string | undefined;
};

const bytesOf = (path: string): Buffer => {
	try {
		return readFileSync(path);
	} catch (error) {
		const { code } = error as NodeJS.ErrnoException;
		throw new UsageError(`--answer-file ${path} cannot be read (${code})`);
	}
};

/** `bytes` as text; null when they are not UTF-8. A zero byte is the sign of UTF-16
    without a mark. */
const decoded = (bytes: Buffer): string | null => {
	if (bytes.includes(0)) return null;
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		return null;
	}
};

const textOf = (path: string): string => {
	const text = decoded(bytesOf(path));
	if (text !== null) return text;
	throw new UsageError(
		`--answer-file ${path} is not UTF-8: save it as UTF-8 and give it again`,
	);
};

/** The answer of a call from `cwd`; undefined when it gives none. */
export const answerGiven = (
	{ answer, "answer-file": file }: Given,
	cwd: string,
): string | undefined => {
	if (file === undefined) return answer;
	if (answer !== undefined)
		throw new UsageError("--answer-file does not go with --answer");
	if (file.trim() === "")
		throw new UsageError("--answer-file takes the path of a file");
	const text = textOf(resolve(cwd, file)).replaceAll("\r\n", "\n");
	if (text.trim() === "")
		throw new UsageError(`--answer-file ${file} is empty`);
	return text;
};
