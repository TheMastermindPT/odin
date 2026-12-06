// args.ts — option parsing for the odin commands, on node:util parseArgs (no npm
// dependency). Strict: an unknown option, a missing value or a stray value is a
// UsageError, which the dispatcher reports as a broken envelope with the usage line.

import { type ParseArgsOptionsConfig, parseArgs } from "node:util";
import { UsageError } from "./contract.ts";

/** The options and positionals of `args`, parsed strictly by `options`. */
export function parseCall<const T extends ParseArgsOptionsConfig>(
	args: readonly string[],
	options: T,
) {
	try {
		return parseArgs({
			args: [...args],
			options,
			strict: true,
			allowPositionals: true,
		});
	} catch (error) {
		throw new UsageError(
			error instanceof Error ? error.message : String(error),
		);
	}
}

/** Throws a UsageError unless exactly `count` positionals were given. */
export const requirePositionals = (
	positionals: readonly string[],
	count: number,
	what: string,
): void => {
	if (positionals.length < count) throw new UsageError(`missing ${what}`);
	if (positionals.length > count)
		throw new UsageError(
			`unexpected argument: ${positionals.slice(count).join(" ")}`,
		);
};
