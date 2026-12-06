// skill-script-promises.test.mjs: no shipped skill or agent promises a script that a
// copied install does not have.
//
// Every `*.mjs`, `*.js`, `*.cjs`, `*.sh`, `*.py` and `*.ts` path in skills/**/*.md and
// agents/*.md is read and must be one of:
//   - `${CLAUDE_PLUGIN_ROOT}/<path>`, where <path> is tracked and shipped (the copied
//     plugin's code: scripts/dev/ and scripts/git-hooks/ are not shipped);
//   - a bare file name that names a shipped Odin file, as a mention (`metrics.mjs`
//     reports ...), never one that exists only in an unshipped folder;
//   - an entry on ALLOWED below, each with its reason (mostly example files of the
//     project under review, which are not Odin's).
// A bare name is a run promise when its code span carries arguments (`lane.mjs
// --paths`) or a runner comes right before it (node, bash, sh, python, run). A run
// promise must be rooted, unless the same paragraph gives the full rooted call for
// that file (the bare form is then shorthand for it). A bare path to an Odin file
// (`skills/...`, `hooks/...`, `node scripts/dev/x.mjs`) is never accepted: from a
// user's project it resolves against the wrong folder. Globs and `{placeholder}`
// paths are not paths and are skipped.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isShippedPath } from "../scripts/dev/smoke-copied-plugin.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TRACKED = execFileSync("git", ["ls-files"], {
	cwd: ROOT,
	encoding: "utf-8",
})
	.split("\n")
	.filter(Boolean);
const TRACKED_SET = new Set(TRACKED);
const SHIPPED = new Set(TRACKED.filter(isShippedPath));
const SHIPPED_NAMES = new Set([...SHIPPED].map((f) => posix.basename(f)));
const DOCS = TRACKED.filter(
	(f) => /^skills\/.*\.md$/.test(f) || /^agents\/[^/]+\.md$/.test(f),
);

/** Paths that are not Odin's, or Odin names awaiting rewording, each with its reason.
    `docs`, when set, limits the entry to those files. */
const ALLOWED = [
	{
		match:
			/^(src|lib|tests|types|another|adaptive-context|api|handlers|services|stores|factories|middleware|config|utils|e2e)\//,
		reason:
			"an example path in the project under review (finding rows, citation rules, template samples), not an Odin file",
	},
	{
		match:
			/^(a|b|c|file|lock|service|types|validation|snapshots|domain\.types|adaptive-context|default-agents)\.ts$/,
		reason:
			"a bare example file name in the project under review (template cells, citation-format examples)",
	},
	{
		match: /^order-service\.js$/,
		docs: ["agents/codebase-locator.md"],
		reason: "a bare example file name in the codebase-locator's sample output",
	},
	{
		match: /^\.dependency-cruiser\.cjs$/,
		alsoOdin: true,
		reason:
			"the dependency-cruiser config of the project under review (Odin happens to have one too)",
	},
	{
		match: /^conftest\.py$/,
		reason: "pytest's conftest.py in the project under review",
	},
	{
		match: /^path\/to\/file\.py$/,
		docs: ["skills/research/templates/research.md"],
		reason: "the research template's placeholder citation",
	},
	{
		match: /^scripts\/deploy\.sh$/,
		docs: ["agents/diff-auditor.md"],
		reason: "the audited project's patched file in the diff-auditor example",
	},
	{
		match: /^node_modules\/x\/scheduler\.ts$/,
		docs: ["agents/claim-verifier.md"],
		reason: "a dependency file of the project in the claim-verifier example",
	},
	{
		match: /^node_modules\/(vitest\/vitest\.mjs|@playwright\/test\/cli\.js)$/,
		docs: ["skills/validate/SKILL.md"],
		reason:
			"the project's own Vitest or Playwright entry, run from the project's root as the reprove-red runner",
	},
	{
		match: /^regen-decisions-index\.mjs$/,
		docs: ["skills/_shared/decision-ledger.md"],
		reason:
			"describes the --check gate the finalization lint runs; not an instruction to run it",
	},
	{
		match: /^validate-artifact\.mjs$/,
		docs: ["skills/_shared/test-contract-authoring.md"],
		reason:
			"describes what validate-artifact --finalizing rejects; not an instruction to run it",
	},
	{
		match: /^store\.mjs$/,
		docs: ["skills/architectural-review/templates/architecture-review.md"],
		reason:
			"a store-managed marker comment naming the store command that renders the block; not an instruction",
	},
	{
		match: /^metrics\.mjs$/,
		docs: ["skills/architectural-review/references/drift-and-follow-ups.md"],
		reason:
			"tells the agent to re-run metrics.mjs by bare name; the full ${CLAUDE_PLUGIN_ROOT} wording is pending Tech Lead prose (PP-v020 R2)",
	},
	{
		match: /^warrant\.mjs$/,
		docs: ["skills/architectural-review/references/tool-ingestion.md"],
		reason:
			"tells the agent to pass --semantic to warrant.mjs by bare name; the full ${CLAUDE_PLUGIN_ROOT} wording is pending Tech Lead prose (PP-v020 R2)",
	},
];

const ROOTED = "${CLAUDE_PLUGIN_ROOT}/";
const TOKEN =
	/(\$\{CLAUDE_PLUGIN_ROOT\}\/)?([A-Za-z0-9_.@~*{}<>/-]*[A-Za-z0-9_}>-]\.(?:mjs|cjs|js|sh|py|ts))\b/g;
const RUNNER_BEFORE = /\b(?:node|bash|sh|python3?|run)\s+["'`]?$/i;
/** A glob or a `{placeholder}`/`<placeholder>` path: not a path to resolve. */
const isPattern = (path) => /[*{}<>]/.test(path);

/** True when the mention at `index` (length `length`) of `content` is run: its code
    span carries arguments after it, or a runner comes right before it. A mention
    inside a `<placeholder>` describes a value and is never run. */
const isRun = (content, index, length) => {
	const before = content.slice(0, index);
	if (before.lastIndexOf("<") > before.lastIndexOf(">")) return false;
	if (RUNNER_BEFORE.test(before)) return true;
	const inSpan = (before.match(/`/g) ?? []).length % 2 === 1;
	const rest = content.slice(index + length).split("`")[0];
	return inSpan && /^\s+\S/.test(rest);
};

/** Every script path `text` mentions: `{ path, rooted, line, run }`. Bold markup and
    a leading brace of a `{a,b}` list are not part of the path. */
function scriptMentions(text) {
	const out = [];
	text.split("\n").forEach((content, i) => {
		for (const m of content.matchAll(TOKEN)) {
			const path = m[2].replace(/^\*\*(?=\w)/, "").replace(/^\{(?=\w)/, "");
			if (!isPattern(path))
				out.push({
					path,
					rooted: Boolean(m[1]),
					line: i + 1,
					run: !m[1] && isRun(content, m.index, m[0].length),
				});
		}
	});
	return out;
}

/** The paragraph (blank-line separated) holding each line of `text`, by line number. */
const paragraphsOf = (text) => {
	const lines = text.split("\n");
	const byLine = [];
	let start = 0;
	for (let i = 0; i <= lines.length; i++)
		if (i === lines.length || lines[i].trim() === "") {
			const para = lines.slice(start, i).join("\n");
			for (let j = start; j < i; j++) byLine[j + 1] = para;
			start = i + 1;
		}
	return byLine;
};

/** True when `paragraph` gives the full rooted call for the file named `name`. */
const hasRootedCall = (paragraph, name) =>
	(paragraph ?? "").includes(ROOTED) &&
	scriptMentions(paragraph).some(
		(m) => m.rooted && posix.basename(m.path) === name,
	);

const allowedFor = (doc, path) =>
	ALLOWED.find(
		(entry) =>
			entry.match.test(path) && (!entry.docs || entry.docs.includes(doc)),
	);

/** Why a rooted `path` breaks the rule, or null when it holds. */
const rootedProblem = (path) => {
	if (!TRACKED_SET.has(path)) return "names a file Odin does not have";
	return SHIPPED.has(path)
		? null
		: "names a file a copied install does not ship";
};

/** Why a bare shipped `name` breaks the rule: a run promise needs the rooted call in
    its paragraph. */
const bareNameProblem = (name, run, paragraph) =>
	run && !hasRootedCall(paragraph, name)
		? `a bare run promise without ${ROOTED}`
		: null;

/** Why `mention` in `doc` breaks the rule, or null when it holds. `paragraph` is the
    text around the mention. */
function problemOf(doc, { path, rooted, run }, paragraph) {
	if (rooted) return rootedProblem(path);
	const allowed = allowedFor(doc, path);
	if (TRACKED_SET.has(path.replace(/^\.\//, "")) && !allowed?.alsoOdin)
		return `an Odin file without ${ROOTED}`;
	if (allowed) return null;
	if (!path.includes("/") && SHIPPED_NAMES.has(path))
		return bareNameProblem(path, run, paragraph);
	if (/^(\.\/)?(skills|hooks|scripts|bin|agents)\//.test(path))
		return `an Odin path without ${ROOTED} that names no shipped file`;
	return "names no shipped Odin file and is not on the allow-list";
}

const problemsIn = (doc, text) => {
	const paragraphs = paragraphsOf(text);
	return scriptMentions(text)
		.map((m) => ({ ...m, problem: problemOf(doc, m, paragraphs[m.line]) }))
		.filter((m) => m.problem)
		.map((m) => `${doc}:${m.line} ${m.path}: ${m.problem}`);
};

describe("the promise check itself", () => {
	it.each([
		["node scripts/dev/nope.mjs", "an Odin path without"],
		["node scripts/dev/skill-sizes.mjs", "an Odin file without"],
		["run `skills/_shared/lane.mjs --paths`", "an Odin file without"],
		[`node "${ROOTED}scripts/dev/skill-sizes.mjs"`, "does not ship"],
		[`node "${ROOTED}skills/_shared/nope.mjs"`, "does not have"],
		["run `nope-helper.mjs`", "not on the allow-list"],
		["`lane.mjs --paths`", "a bare run promise"],
		["run `slice-preflight.mjs --artifact <brief>`", "a bare run promise"],
		["node lane.mjs --paths", "a bare run promise"],
		["then run `regen-decisions-index.mjs`.", "a bare run promise"],
		["`helper.cjs --x`", "not on the allow-list"],
	])("%s is a broken promise", (text, problem) => {
		expect(problemsIn("skills/x/SKILL.md", text).join("\n")).toContain(problem);
	});

	it.each([
		`node "${ROOTED}skills/_shared/lane.mjs" --paths`,
		`Run \`lane.mjs --paths\` over them: \`node "${ROOTED}skills/_shared/lane.mjs" --paths <files>\`.`,
		"`metrics.mjs` reports the counts",
		"`**/*.test.ts` and `{Name}.test.ts`",
		"see `src/services/OrderService.ts:12`",
	])("%s holds", (text) => {
		expect(problemsIn("skills/x/SKILL.md", text)).toEqual([]);
	});
});

describe.each(DOCS)("%s", (doc) => {
	it("promises only scripts a copied install ships", () => {
		expect(problemsIn(doc, readFileSync(join(ROOT, doc), "utf-8"))).toEqual([]);
	});
});

describe("the allow-list", () => {
	const used = new Set();
	for (const doc of DOCS)
		for (const { path, rooted } of scriptMentions(
			readFileSync(join(ROOT, doc), "utf-8"),
		)) {
			const entry = rooted ? undefined : allowedFor(doc, path);
			if (entry) used.add(entry);
		}

	it.each(ALLOWED.map((entry) => [String(entry.match), entry]))(
		"%s has a reason and still matches a mention",
		(_name, entry) => {
			expect(entry.reason.length).toBeGreaterThan(20);
			expect(used.has(entry)).toBe(true);
		},
	);
});
