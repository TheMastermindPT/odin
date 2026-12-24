// refactor-pins.mjs — the slice preflight's checks for refactor pins (`Expected red:
// none — refactor pin`, test-contract.mjs `refactorPin`): characterization tests that
// pass at the base and still pass at the candidate, whose file the slice may add, change
// or leave alone. slice-preflight.mjs asks it three things:
//
//   - refactorPinOutcome: a titled pin whose title is missing at the candidate (gone, or
//     only in a comment) or that the candidate skips (test-ranges.mjs tells a skip, gated
//     or outright) is `refactor-pin-lost`, as is a pin whose file is missing there. A
//     whole-file pin cannot be re-proved alone (reprove-red runs a call without `--test`
//     on the tests the slice changed), so it gets a diagnostic saying to name its tests.
//   - rerunPinLines: each pin's plain green command at the candidate, the runner and
//     quoting earlier-proofs.mjs uses for a touched earlier test (rerunCommand).
//   - noRefactorDiagnostic: a contract whose every behavior is a refactor pin, while
//     base..candidate changes no non-test source, refactors nothing.
//
// Importable: refactorPinOutcome, missingPinFile, rerunPinLines, noRefactorDiagnostic.

import { rerunCommand } from "./earlier-proofs.mjs";
import { holdsIn, locateIn } from "./repo-view.mjs";
import { isSource, isTestTree } from "./source-vocab.mjs";
import { hasTitle } from "./test-titles.mjs";

const lost = (b, what) => ({ finding: `refactor-pin-lost: ${b.id} ${what}` });

/** The finding of a refactor pin whose file is missing at the candidate. */
export const missingPinFile = (b, test) =>
	lost(b, `${test.path} (file missing at candidate)`).finding;

/** The title check of a file that cannot be scanned: by its text, with a diagnostic. */
const unscanned = (repo, b, test, path) => ({
	...(hasTitle(repo.sourceOf(path) ?? "", test.title, path)
		? {}
		: lost(b, `${test.path} :: ${test.title} (title missing at candidate)`)),
	diagnostic: `refactor pin file cannot be scanned at candidate, its title read as text: ${path}`,
});

/** A pin file the facts cannot read (Python's or ast-grep's): never lost, never
    read as text; the run lists it as unchecked. */
const broken = (path, why) => ({
	diagnostic: `refactor pin file is broken at candidate, its tests cannot be told: ${path}: ${why}`,
});

/** The outcome of a pin the candidate holds: lost when it is skipped, a diagnostic when a
    condition in it (`test.skip(isWebkit)`) skips it in some runs. */
const skipOutcome = (b, named, { skipped, gated }) => {
	if (gated)
		return {
			diagnostic: `refactor pin ${b.id} is skipped under a condition: ${named}`,
		};
	return skipped ? lost(b, `${named} (skipped at candidate)`) : {};
};

/** The finding and diagnostic of one refactor-pin test found at the candidate's `path`
    (`repo` is the candidate's view): `{ finding?, diagnostic? }`. */
export const refactorPinOutcome = (repo, b, test, path) => {
	if (test.title === undefined)
		return {
			diagnostic: `refactor pin ${b.id} ${test.path} names no test title: its reprove-pin line runs the tests the slice changed, not this file; name its tests`,
		};
	const at = locateIn(repo, path, test.title);
	if (at.broken !== undefined) return broken(path, at.broken);
	if (!at.ok) return unscanned(repo, b, test, path);
	const named = `${test.path} :: ${test.title}`;
	if (at.found) return skipOutcome(b, named, at);
	// null: a computed title may be this one, noted for the run.
	return !at.commented && holdsIn(repo, path, test.title) === null
		? { diagnostic: `refactor pin cannot be told: ${named} (${at.computed})` }
		: lost(b, `${named} (title missing at candidate)`);
};

/** The refactor pins' plain green commands at the candidate (one per test, its path
    found by `resolve`, a path that is missing or ambiguous left out: the preflight
    reports it), plus the runner's diagnostics: `{ lines, diagnostics }`. */
export const rerunPinLines = ({ root, config }, behaviors, resolve) => {
	const lines = new Set();
	const diagnostics = new Set();
	for (const b of behaviors.filter((behavior) => behavior.refactorPin)) {
		for (const test of b.tests) {
			const where = resolve(test.path);
			if (where.path === undefined) continue;
			const { command, diagnostic } = rerunCommand(
				root,
				config,
				where.path,
				test.title,
			);
			lines.add(command);
			if (diagnostic) diagnostics.add(diagnostic);
		}
	}
	return { lines: [...lines], diagnostics: [...diagnostics] };
};

/** The diagnostic of a contract of refactor pins only whose slice (`changed`, the paths
    base..candidate changes) changes no non-test source, else none. */
export const noRefactorDiagnostic = (behaviors, changed) => {
	const pinsOnly =
		behaviors.length > 0 && behaviors.every((b) => b.refactorPin);
	const refactors = [...changed].some(
		(path) => isSource(path) && !isTestTree(path),
	);
	return pinsOnly && !refactors
		? [
				"a pin-first slice with no refactor: every behavior is a refactor pin, and base..candidate changes no non-test source",
			]
		: [];
};
