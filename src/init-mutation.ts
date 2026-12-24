// init-mutation.ts: the `mutation.command` that `odin init` (`data.mutation`) and `odin
// doctor` propose, read from the project files at the repository root. It only proposes:
// neither ever writes the key.
//
// Stryker (a dependency in package.json) takes a list of files, so its command is
// proposed whole. mutmut chooses mutants by name, not by file (its 3.x command line), so
// there is no command to propose that keeps to the changed files: a note says so.
//
// Importable: MutationProposal, detectMutation, mutationHint.

import { packageManager } from "./package-manager.ts";
import { textOf } from "./project-text.ts";

/** The words found and where (both null: none), the words the config holds (null: none)
    and what to know before a command is set (null: nothing). */
export type MutationProposal = {
	readonly detected: readonly string[] | null;
	readonly from: string | null;
	readonly configured: readonly string[] | null;
	readonly note: string | null;
};

const STRYKER = "@stryker-mutator/core";
const STARTERS: { readonly [manager: string]: readonly string[] } = {
	pnpm: ["pnpm", "exec"],
	yarn: ["yarn"],
	bun: ["bunx"],
	npm: ["npx"],
};

const MUTMUT_NOTE =
	"mutmut chooses mutants by name, not by file: point mutation.command at a script of the project that takes {files} and names their mutants";

/** True when the root package.json depends on Stryker. */
const hasStryker = (root: string): boolean => {
	try {
		const pkg = JSON.parse(textOf({ root }, "package.json") ?? "{}");
		return [pkg?.dependencies, pkg?.devDependencies].some(
			(deps) => typeof deps?.[STRYKER] === "string",
		);
	} catch {
		return false;
	}
};

const hasMutmut = (root: string): boolean =>
	["pyproject.toml", "setup.cfg"].some((file) =>
		/\bmutmut\b/.test(textOf({ root }, file) ?? ""),
	);

/** The mutation proposal for the project at `root`, with the words its config holds. */
export const detectMutation = (
	root: string,
	configured: readonly string[] | null,
): MutationProposal => {
	if (hasStryker(root)) {
		const start = STARTERS[packageManager({ root })] ?? ["npx"];
		return {
			detected: [...start, "stryker", "run", "--mutate", "{files:,}"],
			from: `package.json ${STRYKER}`,
			configured,
			note: null,
		};
	}
	const note = hasMutmut(root) ? MUTMUT_NOTE : null;
	return { detected: null, from: null, configured, note };
};

/** Doctor's words for a proposal the config does not have yet, or null. */
export const mutationHint = (proposal: MutationProposal): string | null => {
	const { detected, from, configured, note } = proposal;
	if (configured !== null) return null;
	if (detected !== null)
		return `mutation: not configured (${from}); mutation.command could be ${JSON.stringify(detected)}`;
	return note === null ? null : `mutation: not configured; ${note}`;
};
