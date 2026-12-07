// reprove-language.mjs — which runner a reprove-red.mjs run is for (odin#3). One run has
// one runner: the named tests pick its language, else `--language python|other` does,
// else the slice's runner tests do. Every way a call cannot pick one is broken (it
// throws), never a guess (degrade-distinguishes-broken). It owns a test file's language,
// so slice-preflight.mjs splits its whole-file calls by the same rule the run reads.
//
// Importable: languageOfPath (one runner test's language), runLanguage (the run's
// language, or a throw naming why there is none) and otherRunners (the runner tests a
// run in that language leaves out).

import { extOf, isPythonTest, SOURCE_EXT } from "./source-vocab.mjs";

/** Extensions of a runner test outside Python: every source extension but `py`, plus the
    test languages isTest names that are no source extension (Elixir `_test.exs`, Kotlin
    script `FooTest.kts`) and shell (`x.test.sh`). A data file a test name matches
    (`docker-compose.test.yml`, a `src/test/` resource) is in neither language: a Python
    run copies it as a fixture. */
const OTHER_RUNNER_EXT = new Set([
	...[...SOURCE_EXT].filter((ext) => ext !== "py"),
	"ex",
	"exs",
	"kts",
	"sh",
	"bash",
]);

/** The language of one runner test: `python` (isPythonTest), `other` (a test file of
    another language, OTHER_RUNNER_EXT) or undefined (neither: it never picks or splits a
    run). slice-preflight.mjs and reprove-red.mjs both read it. */
export const languageOfPath = (path) => {
	if (isPythonTest(path)) return "python";
	return OTHER_RUNNER_EXT.has(extOf(path)) ? "other" : undefined;
};

/** The language of a slice's runner tests: `python` (Python only), `mixed` (Python and
    another language) or `other` (no Python test). */
const runnerLanguage = (runners) => {
	const languages = new Set(runners.map(languageOfPath));
	if (!languages.has("python")) return "other";
	return languages.has("other") ? "mixed" : "python";
};

const MIXED_RUNNERS =
	"tests in Python and another language: name the tests with --test, or pick a runner with --language python|other, one call per runner";

const NO_RUNNER_TEST = {
	python: "the slice changed no Python test",
	other: "the slice changed no test outside Python",
};

/** The language the named tests pick, which a `--language` given must match. */
const namedLanguage = (namedPaths, chosen) => {
	const language = runnerLanguage([...namedPaths]);
	if (language === "mixed")
		throw new Error(
			"named tests in Python and another language: one call per runner",
		);
	if (chosen !== undefined && chosen !== language)
		throw new Error(
			`--language ${chosen} disagrees with the named tests (${language})`,
		);
	return language;
};

/** The language `--language` picks with no named test: a slice that changed runner tests
    must have changed one in it, so the choice never ends in a run of nothing read as a
    pass. A slice that changed no runner test in either language is not refused: the run
    takes what the slice changed, so a whole-file call slice-preflight emits for tests the
    slice did not change ends in `no-tests`, as it would without the option. */
const chosenLanguage = (runners, chosen) => {
	const languages = new Set(runners.map(languageOfPath));
	languages.delete(undefined);
	if (languages.size > 0 && !languages.has(chosen))
		throw new Error(`--language ${chosen}: ${NO_RUNNER_TEST[chosen]}`);
	return chosen;
};

/** The run's language, `python` or `other`: the named tests' (`namedPaths`, from the top
    folder) when the call names any, else `--language`'s (`chosen`), else the slice's
    runner tests', where a mix of Python and another language is broken. */
export const runLanguage = ({ runners, namedPaths, chosen }) => {
	if (namedPaths.size > 0) return namedLanguage(namedPaths, chosen);
	if (chosen !== undefined) return chosenLanguage(runners, chosen);
	const language = runnerLanguage(runners);
	if (language === "mixed") throw new Error(MIXED_RUNNERS);
	return language;
};

/** The runner tests of the other language than `language`, which its run leaves out. */
export const otherRunners = (runners, language) =>
	runners.filter((path) => {
		const own = languageOfPath(path);
		return own !== undefined && own !== language;
	});
