// doctor-ast-grep.ts: the ast_grep check of `odin doctor`, and the same words for
// `odin init`. ast-grep decides where a JavaScript or TypeScript test is
// (skills/_shared/facts/js-session.mjs), so a repository that holds one and has no usable
// ast-grep (none, too old, or only one inside the repository) has a problem: its slices
// cannot be checked. A repository with no such test needs none, and none is looked for.
// Fixture and mock folders are test data and do not count.
//
// The found program is asked for `--version`, from its own folder; one inside the
// repository is never run.

import { astGrepNeeded } from "../skills/_shared/ast-grep-tool.mjs";
import type { AstGrepSearch } from "../skills/_shared/facts/ast-grep-find.d.mts";
import { usableAstGrep } from "../skills/_shared/facts/ast-grep-find.mjs";
import { isFixtureOrMock, isTest } from "../skills/_shared/source-vocab.mjs";
import {
	type Check,
	type ConfigRead,
	check,
	type FileList,
	plural,
} from "./doctor-checks.ts";

const JS = /\.[cm]?[jt]sx?$/i;

/** The JS/TS test files among `paths`. */
const jsTests = (paths: readonly string[]): string[] =>
	paths.filter((p) => JS.test(p) && isTest(p) && !isFixtureOrMock(p));

/** Why the repository's JS/TS tests cannot be read and what to do, or null: ast-grep is
    usable, or no file of `paths` is such a test. */
export const astGrepProblem = (
	search: AstGrepSearch,
	paths: readonly string[],
): string | null => {
	if (jsTests(paths).length === 0) return null;
	const found = usableAstGrep(search);
	return "why" in found ? astGrepNeeded(found.why) : null;
};

/** The ast_grep check (see the header). */
export const astGrepCheck = (
	{ root, env }: { readonly root: string; readonly env: NodeJS.ProcessEnv },
	files: FileList,
	config: ConfigRead,
): Check => {
	if ("why" in files)
		return check("ast_grep", "unknown", `ast-grep not checked: ${files.why}`);
	const tests = jsTests(files.paths);
	if (tests.length === 0)
		return check(
			"ast_grep",
			"ok",
			"no JavaScript or TypeScript tests, so ast-grep is not needed",
		);
	if (config.kind === "invalid")
		return check(
			"ast_grep",
			"unknown",
			"ast-grep not checked: the config is invalid (see config)",
		);
	const configured =
		config.kind === "valid" ? config.config.facts.astGrep : undefined;
	const found = usableAstGrep({ root, configured, env });
	return "why" in found
		? check("ast_grep", "problem", astGrepNeeded(found.why))
		: check(
				"ast_grep",
				"ok",
				`ast-grep ${found.version} reads ${plural(tests.length, "JS/TS test file")}`,
			);
};
