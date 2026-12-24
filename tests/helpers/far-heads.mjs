// far-heads.mjs: `it` and `test` on receivers Odin does not know, for the tests of both
// JS/TS readers (test-ranges.mjs and facts/js-tests.mjs), which follow one rule: such a call
// is a test when its first argument is a title and a function follows.

export const FAR_HEADS = [
	"vitest.it",
	"t.test",
	"(globalThis as any).it",
	"import.meta.vitest!.it",
	"import.meta.vitest?.it",
	'require("node:test").test',
	'(require("node:test")).test',
	'require("vitest")!.it',
	'require("vitest")?.it',
	'(await import("vitest")).it',
	'mods["vitest"].it',
	"runner().it",
];
