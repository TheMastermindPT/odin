// tests/no-rpiv-leftovers.test.mjs — guard for the rpiv → odin rename.
// Odin was seeded from the rpiv plugin. Every tracked file (git ls-files, so hidden
// folders count and ignored files do not) is searched for "rpiv" in any case; a hit
// fails the test unless the small allowlist below explains it. Binary files are
// skipped. A line passes only when every "rpiv" on it is covered by an allowed
// phrase, so an allowed phrase cannot hide a leftover beside it.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SELF = "tests/no-rpiv-leftovers.test.mjs";

/** Files that may say rpiv anywhere, in their path or their text. */
const WHOLE_FILES = [
	"NOTICE", // the MIT notice of the code Odin was originally derived from
	"tests/notice-attributions.test.mjs", // pins that NOTICE credits rpiv-mono
	SELF,
	// byte-identical copies of files from before the rename, compared against by tests
	"tests/fixtures/history/hooks-before-cycle-events.json.txt",
	"tests/fixtures/history/hooks-before-approved-branch.json.txt",
	"tests/fixtures/history/tool-probe-before-roots.mjs.txt",
];

const LANE_FILES = [
	"skills/_shared/lane.mjs",
	"skills/_shared/source-vocab.mjs",
	"tests/lane.test.mjs",
	"tests/lane-cli.test.mjs",
	"tests/path-vocab.test.mjs",
	// frozen copies of the two files above in the eval snapshot trees (the
	// ACV-CONTROL-1 snapshot holds no lane.mjs)
	...[
		"ACV-OMIT-1/tree/skills/_shared/lane.mjs",
		"ACV-OMIT-1/tree/skills/_shared/source-vocab.mjs",
		"ACV-CONTROL-1/tree/skills/_shared/source-vocab.mjs",
	].map((f) => `evals/public/artifact-coverage-reviewer/fixtures/${f}`),
];
const CO_INSTALL_FILES = [
	"hooks/bootstrap-session.mjs",
	"tests/bootstrap-session.test.mjs",
];

/** Phrases that may say rpiv: `files` (all files when absent) and the phrases. */
const ALLOWED_PHRASES = [
	{
		why: "the README credits the project Odin was derived from, once",
		files: ["README.md"],
		phrases: [
			/\[rpiv-mono\]\(https:\/\/github\.com\/juicesharp\/rpiv-mono\) by juicesharp/g,
		],
	},
	{
		why: "rpiv state folders stay ignored",
		files: [".gitignore"],
		phrases: [/^\.rpiv\/$/g],
	},
	{
		why: "a project that ran rpiv keeps its artifacts in .rpiv/; the duplicate check skips them",
		files: ["hooks/fence-duplication-check.mjs"],
		phrases: [
			/"\*\*\/\.rpiv\/\*\*"/g,
			/\bA project that ran rpiv before switching\b/g,
		],
	},
	{
		why: "the .rpiv-lanes.json fallback",
		files: LANE_FILES,
		phrases: [
			/\\?\.rpiv-lanes\\?\.json/g,
			/\bRPIV_CONFIG\b/g,
			/\brpiv-named\b/g,
			/set up for rpiv/g,
			/"rpiv only"/g,
		],
	},
	{
		why: "the warning when the rpiv plugin is enabled too",
		files: CO_INSTALL_FILES,
		phrases: [
			/\bRPIV_(PLUGIN_KEY|CO_INSTALL_WARNING)\b/g,
			/\benablesRpiv\b/g,
			/\/\^rpiv@\//g,
			/"x?rpiv@[\w-]+"/g,
			/\b[Tt]he rpiv plugin\b/g,
			/\b(enables?|when) rpiv\b/g,
			/\brpiv co-install\b/g,
			/includes\("rpiv"\)/g,
		],
	},
];

const matches = (patterns, path) =>
	patterns.some((p) => (typeof p === "string" ? p === path : p.test(path)));

/** The phrase groups that apply to `path`, each with its index in ALLOWED_PHRASES. */
const groupsFor = (path) =>
	ALLOWED_PHRASES.map((group, index) => ({ ...group, index })).filter(
		(group) => !group.files || matches(group.files, path),
	);

/** `line` with every allowed phrase of `groups` removed; adds the index of each
    group that removed something to `used`. */
const unexplained = (line, groups, used) => {
	let rest = line;
	for (const group of groups)
		for (const phrase of group.phrases) {
			const next = rest.replace(phrase, "");
			if (next !== rest) used.add(group.index);
			rest = next;
		}
	return rest;
};

/** The `file:line: text` of each rpiv mention the allowlist does not explain in
    `files` ({ path, text }), and the indexes of the phrase groups that were used. */
const leftovers = (files) => {
	const hits = [];
	const used = new Set();
	for (const { path, text } of files.filter(
		({ path }) => !matches(WHOLE_FILES, path),
	)) {
		if (/rpiv/i.test(path)) hits.push(`${path}: the file name says rpiv`);
		const groups = groupsFor(path);
		text.split(/\r?\n/).forEach((line, i) => {
			if (/rpiv/i.test(line) && /rpiv/i.test(unexplained(line, groups, used)))
				hits.push(`${path}:${i + 1}: ${line.trim()}`);
		});
	}
	return { hits, used };
};

/** Every tracked text file of the repository as { path, text }. */
const trackedFiles = () =>
	execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf-8" })
		.split("\0")
		.filter(Boolean)
		.flatMap((path) => {
			let buffer;
			try {
				buffer = readFileSync(join(ROOT, path));
			} catch {
				return []; // deleted in the working tree, not yet in the index
			}
			return buffer.includes(0)
				? []
				: [{ path, text: buffer.toString("utf-8") }];
		});

describe("no rpiv leftovers", () => {
	it(
		"no tracked file names rpiv outside the allowlist",
		() => {
			const { hits } = leftovers(trackedFiles());
			expect(hits, hits.join("\n")).toEqual([]);
		},
		scaled(60_000),
	);

	it(
		"every allowlist entry is still needed",
		() => {
			const { used } = leftovers(trackedFiles());
			const unused = ALLOWED_PHRASES.filter((_, index) => !used.has(index)).map(
				(group) => group.why,
			);
			expect(unused).toEqual([]);
		},
		scaled(60_000),
	);

	it("every file the allowlist names by path is tracked", () => {
		const tracked = new Set(trackedFiles().map((f) => f.path));
		const named = [
			...WHOLE_FILES,
			...ALLOWED_PHRASES.flatMap((group) => group.files ?? []),
		].filter((p) => typeof p === "string");
		expect(named.filter((path) => !tracked.has(path))).toEqual([]);
	});

	it("reports a leftover, even beside an allowed phrase", () => {
		const { hits } = leftovers([
			{
				path: "skills/x/SKILL.md",
				text: "ok\r\nRun `/rpiv:implement`.\nRPIV_AGENTS_DIR\n",
			},
			{ path: "skills/_shared/rpiv-thing.mjs", text: "" },
			{ path: "skills/_shared/other.mjs", text: "reads .rpiv-lanes.json\n" },
			{
				path: "tests/a.test.mjs",
				text: "// ported from rpiv, see .rpiv/\n",
			},
			{ path: ".gitignore", text: "node_modules/\n.rpiv/\n" },
		]);
		expect(hits).toEqual([
			"skills/x/SKILL.md:2: Run `/rpiv:implement`.",
			"skills/x/SKILL.md:3: RPIV_AGENTS_DIR",
			"skills/_shared/rpiv-thing.mjs: the file name says rpiv",
			"skills/_shared/other.mjs:1: reads .rpiv-lanes.json",
			"tests/a.test.mjs:1: // ported from rpiv, see .rpiv/",
		]);
	});
});
