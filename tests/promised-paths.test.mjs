// tests/promised-paths.test.mjs — every script, hook or file a shipped skill, agent or
// template names must exist in the plugin. Four path shapes count as a promise:
// `${CLAUDE_PLUGIN_ROOT}/<path>` (the variable stripped), `skills/_shared/<name>.mjs`,
// `hooks/<name>.mjs` and `bin/<name>`, each resolved from the repo root. A path with a
// `<...>` or `{...}` placeholder is an example, not a promise. A skill that points at a
// script the plugin does not ship fails here, not in a user's session.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const PLUGIN_ROOT = /\$\{CLAUDE_PLUGIN_ROOT\}\/([^\s`"')\]]+)/g;
// A bare repo path: not preceded by a path character, so `.claude/hooks/x.mjs`,
// `/usr/bin/env` and `${CLAUDE_PLUGIN_ROOT}/hooks/x.mjs` do not match here. The whole
// path token is captured, so a placeholder anywhere in it (`bin/odin-<x>`) is seen
// before the token is checked against the three bare shapes (BARE_SHAPE).
const BARE = /(?<![\w./${}-])((?:skills\/_shared|hooks|bin)\/[^\s`"')\]]+)/g;
const BARE_SHAPE =
	/^(?:skills\/_shared\/[\w.-]+\.mjs|hooks\/[\w.-]+\.mjs|bin\/[\w.-]+)$/;
const PLACEHOLDER = /[<>{}]/;

/** The paths of `matches`, trailing sentence punctuation and a `:line` suffix dropped,
    placeholders out. */
const pathsOf = (matches) =>
	[...matches]
		.map((match) =>
			match[1].replace(/[.,:;]+$/, "").replace(/:\d+(?:-\d+)?$/, ""),
		)
		.filter((path) => !PLACEHOLDER.test(path));

/** The repo-relative paths `text` promises. */
const promisedPaths = (text) => [
	...pathsOf(text.matchAll(PLUGIN_ROOT)),
	...pathsOf(text.matchAll(BARE)).filter((path) => BARE_SHAPE.test(path)),
];

/** Repo-relative `.md` files under each of `dirs` that exists. */
const markdownUnder = (dirs) =>
	dirs
		.filter((dir) => existsSync(join(ROOT, dir)))
		.flatMap((dir) =>
			readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })
				.filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
				.map((entry) =>
					join(entry.parentPath, entry.name)
						.slice(ROOT.length)
						.replace(/\\/g, "/"),
				),
		);

describe("paths promised by shipped skills, agents and templates", () => {
	it("promisedPaths: reads all four shapes, drops punctuation, keeps folders", () => {
		expect(
			promisedPaths(
				'node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/lane.mjs" and `${CLAUDE_PLUGIN_ROOT}/skills/deep-review/`, then ${CLAUDE_PLUGIN_ROOT}/agents/x.md. Run skills/_shared/store.mjs, hooks/guard.mjs; or bin/odin.',
			),
		).toEqual([
			"skills/_shared/lane.mjs",
			"skills/deep-review/",
			"agents/x.md",
			"skills/_shared/store.mjs",
			"hooks/guard.mjs",
			"bin/odin",
		]);
	});

	it("promisedPaths: skips placeholders and paths that belong to something else", () => {
		expect(
			promisedPaths(
				"`${CLAUDE_PLUGIN_ROOT}/skills/<skill>/SKILL.md`, hooks/<name>.mjs, .claude/hooks/x.mjs, /usr/bin/env, node_modules/.bin/vitest, src/hooks/use.mjs",
			),
		).toEqual([]);
	});

	it("A5: a placeholder anywhere in the path token skips it, and the plain path is still read", () => {
		expect(
			promisedPaths(
				"run `bin/odin-<x>` or bin/odin-{name}, skills/_shared/<n>-x.mjs, hooks/a-<b>.mjs; then bin/odin.",
			),
		).toEqual(["bin/odin"]);
	});

	it("every promised path exists on disk", () => {
		const files = markdownUnder(["skills", "agents", "templates"]);
		expect(files.length).toBeGreaterThan(20);
		const refs = files.flatMap((rel) =>
			promisedPaths(readFileSync(join(ROOT, rel), "utf-8")).map((path) => ({
				rel,
				path,
			})),
		);
		expect(refs.length).toBeGreaterThan(20);
		const missing = refs
			.filter(({ path }) => !existsSync(join(ROOT, path)))
			.map(({ rel, path }) => `${rel} -> ${path}`);
		expect(missing).toEqual([]);
	});
});
