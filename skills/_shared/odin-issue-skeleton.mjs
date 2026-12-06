// odin-issue-skeleton.mjs — the starter regression test a `broken` odin issue draft
// carries (W2a S5c), so whoever fixes the bug starts from a failing test shape. It is
// built only from the draft's fields after odin-issue.mjs has scrubbed them (that
// module owns the one scrubber): the command that broke, the repository files the
// draft names (relative paths and file kinds only), what odin printed, and TODOs where
// the fixer pins the expected result. A gap in the draft is said in a comment, never
// filled in. The code follows tests/fixtures/zoo: it rebuilds the repository at test
// time.
//
// Importable: skeletonSection.

const lit = (text) => JSON.stringify(text);

/** `text` on one line, for a comment that must not spill into code. */
const oneLine = (text) => text.replace(/\s+/g, " ").trim();

/** `text` as `//` comment lines, split on every character JavaScript ends a line on
    (LF, CR, U+2028, U+2029), so none of it can run as code (S5c-6). */
const commented = (text) =>
	text.split(/\r\n|[\r\n\u2028\u2029]/).map((line) => `// ${line}`.trimEnd());

/** A tilde fence longer than any run of tildes in `text`. */
const fenceFor = (text) =>
	"~".repeat(
		Math.max(3, ...[...text.matchAll(/~+/g)].map(([run]) => run.length + 1)),
	);

/** `component` as a file-name word: `lane.mjs` -> `lane-mjs`. */
const slug = (component) =>
	component
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "") || "odin";

/** The repo-relative form of a scrubbed path, or null when it lies outside. */
function repoRelative(path) {
	const plain = path.replaceAll("\\", "/").replace(/^<project>\//, "");
	const outside =
		/^(?:<|\/|[A-Za-z]:)/.test(plain) || plain.split("/").includes("..");
	return outside ? null : plain;
}

/** What a file's name says of its kind: its extension, or none. */
const kindOf = (path) => {
	const ext = /\.[\w-]+$/.exec(path.split("/").pop() ?? "")?.[0];
	return ext ? `${ext} file` : "file without an extension";
};

/** The FILES constant, and a comment for each named path the skeleton cannot rebuild. */
function filesBlock(files) {
	const paths = (files ?? "").split(/\s+/).filter(Boolean);
	if (paths.length === 0)
		return [
			"const FILES = []; // The draft names no files: add the ones the repro needs (relative paths).",
		];
	const kept = [];
	const leftOut = [];
	for (const path of paths) {
		const rel = repoRelative(path);
		if (rel === null)
			leftOut.push(`// Left out: ${lit(path)} is outside the repository.`);
		else
			kept.push(
				`\t${lit(rel)}, // ${kindOf(rel)}; its contents are not in the draft`,
			);
	}
	return [
		"// The repository shape the draft names: relative paths only.",
		"const FILES = [",
		...kept,
		"];",
		...leftOut,
	];
}

function commandBlock(command) {
	if (command === undefined)
		return [
			"const COMMAND = null; // TODO: the draft did not record the command line; rebuild it from the repro below.",
		];
	const lines = [
		"// The command that broke, as the draft recorded it. <odin> is odin's checkout,",
		"// <project> the zoo repository; any other path is read from the zoo repository.",
		`const COMMAND = ${lit(command)};`,
	];
	if (/<(?!odin>|project>)[\w-]+>/.test(command))
		lines.push(
			"// A <…> placeholder in COMMAND stands for a value the draft removed; replace it by hand.",
		);
	return lines;
}

function observedBlock(diagnostic) {
	if (diagnostic === undefined)
		return [
			"const OBSERVED = null; // TODO: the draft carries no diagnostic; record what odin printed.",
		];
	return [
		"// What odin printed while broken (the draft's diagnostic).",
		`const OBSERVED = ${lit(diagnostic)};`,
	];
}

/** The test body: rebuild the repository, run the command, check the output. */
function testBlock(opts) {
	const guards = [];
	if (opts.command === undefined)
		guards.push('\t\texpect(COMMAND, "TODO: set COMMAND").not.toBe(null);');
	if (opts.diagnostic === undefined)
		guards.push('\t\texpect(OBSERVED, "TODO: set OBSERVED").not.toBe(null);');
	const observed =
		opts.diagnostic === undefined
			? []
			: ["\t\texpect(output).not.toContain(OBSERVED);"];
	return [
		`describe(${lit(`regression: ${opts.title}`)}, () => {`,
		`\tit(${lit(`${opts.component} no longer breaks`)}, () => {`,
		...guards,
		"\t\tconst repo = zooRepo();",
		'\t\tfor (const path of FILES) repo.put(path, ""); // TODO: the contents the bug needs',
		'\t\trepo.git("add", "-A");',
		'\t\trepo.git("commit", "-q", "--allow-empty", "-m", "zoo: the failing shape");',
		"\t\tconst [program, ...args] = shellWords(COMMAND).map((word) =>",
		'\t\t\tword.replaceAll("<odin>", ODIN).replaceAll("<project>", repo.dir),',
		"\t\t);",
		'\t\tconst res = spawnSync(program, args, { cwd: repo.dir, encoding: "utf-8" });',
		"\t\tconst output = `${res.stdout}${res.stderr}`;",
		...observed,
		"\t\t// TODO: pin the expected result (exit status and output), then delete expect.fail.",
		'\t\texpect.fail("TODO: pin the expected result");',
		"\t}, ZOO_TIMEOUT);",
		"});",
	];
}

/** The skeleton's code for a draft whose (scrubbed) fields are `opts`. */
function skeletonCode(opts) {
	return [
		`// tests/regression-${slug(opts.component)}.test.mjs — regression: ${oneLine(opts.title)}`,
		`// Drafted by odin from a \`broken\` issue in \`${oneLine(opts.component)}\`. Built from the draft`,
		"// alone: a gap the draft could not fill is marked TODO, never guessed.",
		"",
		'import { spawnSync } from "node:child_process";',
		'import { fileURLToPath } from "node:url";',
		'import { afterEach, describe, expect, it } from "vitest";',
		'import { cleanupZoo, shellWords, ZOO_TIMEOUT, zooRepo } from "./fixtures/zoo/repo.mjs";',
		"",
		"afterEach(cleanupZoo);",
		"",
		'const ODIN = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\\\/]$/, "");',
		"",
		...commandBlock(opts.command),
		...filesBlock(opts.files),
		...observedBlock(opts.diagnostic),
		"// Expected behaviour: TODO. The draft records what went wrong, not what should happen.",
		"",
		"// Repro, as drafted:",
		...commented(opts.repro),
		"",
		...testBlock(opts),
	].join("\n");
}

/** The draft body's "Regression fixture skeleton" section for scrubbed `opts`. */
export function skeletonSection(opts) {
	const code = skeletonCode(opts);
	const fence = fenceFor(code);
	return `## Regression fixture skeleton\nA starting test for whoever fixes this (Vitest, in the style of odin's \`tests/fixtures/zoo\`). Built from this draft alone; each gap is a TODO. Copy it into odin's \`tests/\` and make it pass.\n\n${fence}js\n${code}\n${fence}\n`;
}
