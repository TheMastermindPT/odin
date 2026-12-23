// js-test-names.mjs: what the name of a JS/TS call says about it: that it registers a test,
// that it groups tests, how it skips what it holds. The one vocabulary of the text scanner
// (test-ranges.mjs) and the syntax tree facts (facts/js-tests.mjs).
//
// A name is its parts: `test.describe.skip` is `["test", "describe", "skip"]`.
//
// Importable (pure): TEST_HEADS, DESCRIBE_HEADS, registersTest, groupsTests, skipOfName,
// strongest.

// A call registers a test only through one of these names, each modifier after it one of
// TEST_MODIFIERS: `describe`, `console.log`, `expect(x).toBe`, `test.describe`,
// `test.step`, `test.use` and the hooks never hold a test title.
export const TEST_HEADS = new Set([
	"it",
	"test",
	"xit",
	"xtest",
	"fit",
	"ftest",
	"specify",
]);
const TEST_MODIFIERS = new Set([
	"skip",
	"only",
	"each",
	"for",
	"todo",
	"fixme",
	"concurrent",
	"sequential",
	"fails",
	"skipIf",
	"runIf",
]);

/** True when a call named `parts` registers a test (`it`, `test.only`, …). */
export const registersTest = ([head, ...modifiers]) =>
	TEST_HEADS.has(head) && modifiers.every((m) => TEST_MODIFIERS.has(m));

// A call groups tests (never is one) through these names, or `test.describe`, each
// modifier after it one of TEST_MODIFIERS or DESCRIBE_MODIFIERS.
export const DESCRIBE_HEADS = new Set([
	"describe",
	"xdescribe",
	"fdescribe",
	"suite",
	"context",
]);
const DESCRIBE_MODIFIERS = new Set(["parallel", "serial", "shuffle"]);

/** True when a call named `parts` groups tests (`describe`, `test.describe.serial`, …). */
export const groupsTests = (parts) => {
	const at = parts[0] === "test" && parts[1] === "describe" ? 2 : 1;
	const head = at === 2 || DESCRIBE_HEADS.has(parts[0]);
	return (
		head &&
		parts
			.slice(at)
			.every((m) => TEST_MODIFIERS.has(m) || DESCRIBE_MODIFIERS.has(m))
	);
};

// `runIf` turns the test off when its condition is false, so any conditional run counts.
const SKIP_PART = new Map([
	["skip", "unconditional"],
	["todo", "unconditional"],
	["fixme", "unconditional"],
	["skipIf", "conditional"],
	["runIf", "conditional"],
]);
const SKIP_HEAD = new Set(["xit", "xtest", "xdescribe"]);

/** The strongest of skip kinds: `"unconditional"` over `"conditional"` over false. */
export const strongest = (kinds) =>
	["unconditional", "conditional"].find((k) => kinds.includes(k)) ?? false;

/** How a call named `parts` skips what it holds: `"unconditional"`, `"conditional"` or
    false. */
export const skipOfName = (parts) =>
	SKIP_HEAD.has(parts[0])
		? "unconditional"
		: strongest(parts.map((p) => SKIP_PART.get(p)));
