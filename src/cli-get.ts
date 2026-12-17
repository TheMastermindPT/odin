// cli-get.ts: `odin <command> ... --get <dotted.field>` prints one value of the JSON the
// call prints instead of all of it: a string raw, any other value as JSON, each with a
// newline. `data.slice_file`, `next`, `data.earlier_proofs.0.file` (a number picks an
// array item). The exit code stays the command's. A broken envelope is printed whole, so
// the reason is never lost; a field the JSON does not have is a broken envelope of the
// command (exit 2), never an empty answer. `--get` is read only before a `--`, so a
// wrapped runner's own arguments reach it unchanged.
//
// Importable: takeGet (the call without its `--get`), pickField (the printed value).

import { UsageError } from "./contract.ts";

export type GetCall = {
	readonly args: readonly string[];
	readonly field: string | undefined;
};

const GET = "--get";

const isField = (word: string | undefined): word is string =>
	word !== undefined && /^[^-]/.test(word);

/** `args` without `--get <field>` and the field; throws a UsageError for a `--get` with no
    field or a second one. */
export const takeGet = (args: readonly string[]): GetCall => {
	const end = args.indexOf("--");
	const own = end === -1 ? args : args.slice(0, end);
	const at = own.indexOf(GET);
	if (at === -1) return { args, field: undefined };
	const field = own[at + 1];
	if (!isField(field))
		throw new UsageError(`${GET} needs a field, as in ${GET} data.summary`);
	if (own.lastIndexOf(GET) !== at)
		throw new UsageError(`${GET} given more than once`);
	return { args: [...args.slice(0, at), ...args.slice(at + 2)], field };
};

type Picked =
	| { readonly ok: true; readonly text: string }
	| { readonly ok: false; readonly why: string; readonly fields: string[] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null;

/** The child `key` of `value`, or undefined when it has none. */
const childOf = (value: unknown, key: string): unknown => {
	if (Array.isArray(value))
		return /^\d+$/.test(key) ? value[Number(key)] : undefined;
	if (isRecord(value) && Object.hasOwn(value, key)) return value[key];
	return undefined;
};

const fieldsOf = (value: unknown): string[] => {
	if (Array.isArray(value))
		return value.length > 0 ? [`0-${value.length - 1}`] : [];
	return isRecord(value) ? Object.keys(value) : [];
};

/** The text `--get field` prints for the JSON value `value`. */
export const pickField = (value: unknown, field: string): Picked => {
	let at = value;
	const walked: string[] = [];
	for (const key of field.split(".")) {
		const child = childOf(at, key);
		if (child === undefined)
			return {
				ok: false,
				why: `${GET} ${field}: no field ${key} in ${walked.join(".") || "the output"}`,
				fields: fieldsOf(at),
			};
		walked.push(key);
		at = child;
	}
	return {
		ok: true,
		text: typeof at === "string" ? `${at}\n` : `${JSON.stringify(at)}\n`,
	};
};
