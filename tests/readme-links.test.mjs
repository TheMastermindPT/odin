// readme-links.test.mjs: the root README and docs/reference.md (its long half) point only
// at things that exist.
//
// Every relative Markdown link and every picture resolves, from the file's own folder, to
// a tracked file, every repository path they name in code (`docs/...`, `hooks/...`,
// `bin/...` and the other top folders except src/ and docs/maps/, which name places in a
// user's project) is tracked, every `odin <command>` they name is a command `odin --help`
// lists, every flag or subcommand they give a command is in that command's usage line, and
// every `/odin:<name>` is a tracked skill.
// Neither carries an em dash, and the reference keeps the documented subagent-model
// override.

import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf-8");
const REFERENCE = read("docs/reference.md");
/** The two files, each with the folder its relative links start from. */
const DOCS = [
	{ name: "README.md", folder: ".", text: read("README.md") },
	{ name: "docs/reference.md", folder: "docs", text: REFERENCE },
];
/** Both files as one text, for what only has to be named somewhere in them. */
const BOTH = DOCS.map(({ text }) => text).join("\n");
const TRACKED = new Set(
	execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf-8" })
		.split("\n")
		.filter(Boolean),
);

/** The text of every fenced block and inline code span in `markdown`. */
const codeOf = (markdown) =>
	[...markdown.matchAll(/```[^\n]*\n([\s\S]*?)```|`([^`\n]+)`/g)].map(
		(m) => m[1] ?? m[2],
	);

/** The relative link and picture targets in `markdown`, without `#anchor`, as repo paths;
    the file they are in lies in `folder`. */
const relativeLinks = (markdown, folder = ".") =>
	[...markdown.matchAll(/\]\(([^)\s]+)\)|<img [^>]*\bsrc="([^"]+)"/g)]
		.map((m) => m[1] ?? m[2])
		.filter((target) => !/^([a-z]+:|#)/i.test(target))
		.map((target) => posix.join(folder, target.replace(/#.*$/, "")));

/** Where `/odin:wayfinder` writes a map in the user's project: no path of this one. */
const USER_MAPS = "docs/maps";

/** Repository paths named in code: under a top folder of this repository. */
const repoPaths = (markdown) => [
	...new Set(
		codeOf(markdown).flatMap((code) =>
			[
				...code.matchAll(
					/(?:^|[\s(`])((?:docs|hooks|bin|skills|agents|scripts|evals)\/[\w./-]*[\w])/g,
				),
			]
				.map((m) => m[1])
				.filter((path) => path !== USER_MAPS),
		),
	),
];

/** The first word after `odin ` in every code span: the commands the README names. */
const odinCommands = (markdown) => [
	...new Set(
		codeOf(markdown).flatMap((code) =>
			[...code.matchAll(/(?:^|[\s(])odin ([a-z][a-z0-9-]*)/gm)].map(
				(m) => m[1],
			),
		),
	),
];

const listedCommands = () => {
	const res = spawnSync(
		process.execPath,
		[join(ROOT, "bin", "odin"), "--help"],
		{
			cwd: ROOT,
			encoding: "utf-8",
		},
	);
	expect(res.status, res.stderr).toBe(0);
	return JSON.parse(res.stdout).data.commands.map((c) => c.name);
};

/** `odin --help`'s usage line for each command, by name. */
const USAGES = (() => {
	const res = spawnSync(
		process.execPath,
		[join(ROOT, "bin", "odin"), "--help"],
		{
			cwd: ROOT,
			encoding: "utf-8",
		},
	);
	if (res.status !== 0) throw new Error(`odin --help failed: ${res.stderr}`);
	return new Map(
		JSON.parse(res.stdout).data.commands.map((c) => [c.name, c.usage]),
	);
})();

/** Flags every command takes. */
const GLOBAL_FLAGS = new Set(["--schema", "--help"]);
const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The words the README gives an `odin <command>`: those after it in its own code
    span, and the code spans inside the parenthesis right after it (`odin status`
    (`--all`, `--brief`)), except a span that is itself an `odin ...` call (it is
    matched on its own). Each is `{ command, word }`. */
const commandWords = (markdown) =>
	markdown
		.split("\n")
		.flatMap((line) =>
			[
				...line.matchAll(/`odin ([a-z][a-z0-9-]*)([^`]*)`(?: \(([^)]*)\))?/g),
			].flatMap(([, command, rest, paren]) =>
				[
					...rest.trim().split(/\s+/).filter(Boolean).slice(0, 1),
					...[...(paren ?? "").matchAll(/`([^`]+)`/g)]
						.filter((m) => !m[1].startsWith("odin "))
						.map((m) => m[1].split(" ")[0]),
				].map((word) => ({ command, word })),
			),
		);

/** True when `usage` (an `odin --help` usage line) takes `word` after `command`: a
    flag it names, a global flag, or a subcommand it lists. */
const takes = (usage, command, word) => {
	if (word.startsWith("--"))
		return (
			GLOBAL_FLAGS.has(word) || new RegExp(`${escapeRe(word)}\\b`).test(usage)
		);
	return new RegExp(
		`odin ${escapeRe(command)} (?:[\\w-]+\\|)*${escapeRe(word)}(?:[|\\s]|$)`,
	).test(usage);
};

/** `odin <command> <word>` for each flag or subcommand the README gives a command
    that its usage does not take. A bare `--` (the escape hatch) and `<placeholders>`
    are not words. */
const usageProblems = (markdown, usages) =>
	commandWords(markdown)
		.filter(({ word }) => word !== "--" && !word.startsWith("<"))
		.filter(
			({ command, word }) =>
				usages.has(command) && !takes(usages.get(command), command, word),
		)
		.map(({ command, word }) => `odin ${command} ${word}`);

/** Each `/odin:<name>` in `markdown` with no tracked skills/<name>/SKILL.md. */
const unknownSkills = (markdown) => [
	...new Set(
		[...markdown.matchAll(/\/odin:([a-z][a-z0-9-]*)/g)]
			.filter((m) => !TRACKED.has(`skills/${m[1]}/SKILL.md`))
			.map((m) => m[0]),
	),
];

describe.each(DOCS)("$name", ({ text, folder }) => {
	it("every relative link and picture resolves to a tracked file", () => {
		const links = relativeLinks(text, folder);
		expect(links.length).toBeGreaterThan(0);
		expect(links.filter((link) => !TRACKED.has(link))).toEqual([]);
	});

	it("has no em dash", () => {
		expect(text).not.toContain(String.fromCodePoint(0x2014));
	});
});

describe("README.md and docs/reference.md together", () => {
	it("every repository path they name in code is tracked", () => {
		const paths = repoPaths(BOTH);
		expect(paths.length).toBeGreaterThan(0);
		expect(
			paths.filter(
				(path) =>
					!TRACKED.has(path) &&
					![...TRACKED].some((f) => f.startsWith(`${path}/`)),
			),
		).toEqual([]);
	});

	it("every `odin <command>` they name is one `odin --help` lists", () => {
		const named = odinCommands(BOTH);
		expect(named.length).toBeGreaterThan(15);
		const listed = listedCommands();
		expect(named.filter((name) => !listed.includes(name))).toEqual([]);
	});

	it("every flag and subcommand they give an `odin` command is in that command's usage", () => {
		expect(commandWords(BOTH).length).toBeGreaterThan(15);
		expect(usageProblems(BOTH, USAGES)).toEqual([]);
	});

	it("every `/odin:<name>` they name is a shipped skill", () => {
		expect(unknownSkills(BOTH)).toEqual([]);
	});

	it("the reference documents the subagent model override", () => {
		expect(REFERENCE).toContain("`CLAUDE_CODE_SUBAGENT_MODEL_FORCE`");
	});
});

describe("the README checks themselves", () => {
	const broken = [
		"See [the guide](./docs/nope.md) and [ok](./LICENSE).",
		"Run `odin frobnicate --schema` or `odin doctor`.",
		"Hooks live in `hooks/nope.json`.",
	].join("\n");

	it("catch an unknown flag, an unknown subcommand and an unknown skill", () => {
		const text = [
			"- `odin status` (`--all`, `--frobnicate`), `odin doctor --nope`",
			"- `odin cross` (`packet`, `zap`)",
			"Run `/odin:plan` or `/odin:nope`.",
		].join("\n");
		expect(usageProblems(text, USAGES)).toEqual([
			"odin status --frobnicate",
			"odin doctor --nope",
			"odin cross zap",
		]);
		expect(unknownSkills(text)).toEqual(["/odin:nope"]);
	});

	it("catch a missing link, an unknown command and a missing path", () => {
		expect(relativeLinks(broken).filter((l) => !TRACKED.has(l))).toEqual([
			"docs/nope.md",
		]);
		expect(odinCommands(broken)).toEqual(["frobnicate", "doctor"]);
		expect(repoPaths(broken)).toEqual(["hooks/nope.json"]);
	});

	it("read a link and a picture from the file's own folder", () => {
		const text = '[s](./SECURITY.md) [up](../SECURITY.md) <img src="./a.webp">';
		expect(relativeLinks(text, "docs")).toEqual([
			"docs/SECURITY.md",
			"SECURITY.md",
			"docs/a.webp",
		]);
	});

	it("leave out only the user's own maps folder", () => {
		expect(repoPaths("`docs/maps/` and `docs/mapz/x.md`")).toEqual([
			"docs/mapz/x.md",
		]);
	});
});
