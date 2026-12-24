// tests/helpers/next-fixtures.mjs: throwaway repositories for the `odin next` tests
// (odin-next-v1). A repository on `main` (its `.odin/` gitignored) holds feature
// `alpha`: an approved `intent.md` and slice file `01-s1.md` (file id `s1`) whose one
// Test Contract is `parse-v1` (B1, B2), built on `feat/s1`: base X (main), candidate
// Y. Proof lines are written straight into `<git-common-dir>/odin/proof/t.jsonl`, in
// the shape proof-log.ts appends.

import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { recordApproval } from "../../skills/_shared/approval.mjs";
import { shellWords } from "../../skills/_shared/shell-word.mjs";
import { runCli } from "../../src/cli.ts";
import { commonDirOf, git, ignoredOdinRepo, put } from "./status.mjs";

export const FEATURE = ".odin/artifacts/features/alpha";
export const S1 = `${FEATURE}/slices/01-s1.md`;
export const S2 = `${FEATURE}/slices/02-s2.md`;
export const INTENT = `${FEATURE}/intent.md`;

const front = (fields) =>
	`---\n${Object.entries({
		date: "d",
		author: "a",
		commit: "c",
		repository: "r",
		...fields,
	})
		.filter(([, value]) => value !== undefined)
		.map(([key, value]) => `${key}: ${value}`)
		.join("\n")}\n---\n`;

const behaviours = (ids) =>
	ids
		.map((id) => `- **Behavior ${id}**: It works.\n  - Example: 1 -> 1.\n`)
		.join("");

/** A slice (or design) document: frontmatter, a `Lane:` line unless null, and one
    Test Contract per entry of `contracts`. */
export const sliceText = ({
	contracts = ["parse-v1"],
	buildBranch = "feat/s1",
	branch = "feat/alpha",
	status = "in-progress",
	lane = "normal",
	ids = ["B1", "B2"],
} = {}) => `${front({ branch, build_branch: buildBranch || undefined, status })}
# Slice

${lane === null ? "" : `Lane: ${lane}\n`}
${contracts.map((c) => `### Test Contract: ${c}\n\n${behaviours(ids)}`).join("\n")}
## Write set

- \`src/a.mjs\`

## Developer Context

- 2026-11-20: agreed.
`;

export const intentText = ({
	branch = "feat/alpha",
	lane = "normal",
	later,
} = {}) =>
	`${front({ branch, status: "ready", lane, lane_reasons: '["fixture"]', later_slices: later })}
# Alpha

### Test Contract: alpha

${behaviours(["B1"])}
## Developer Context

- 2026-11-20: agreed.
`;

/** Writes `text` at `rel` and records its approval of `ids`; returns the path. */
export const approved = (dir, rel, text, ids) => {
	const path = put(dir, rel, text);
	const { decision } = recordApproval(path, ids, dir);
	if (decision !== "recorded")
		throw new Error(`approval of ${rel}: ${decision}`);
	return path;
};

/** Commits `text` at `rel` with `message` lines; returns the new HEAD. */
export const commit = (dir, rel, text, ...message) => {
	put(dir, rel, text);
	git(dir, "add", "-A");
	git(dir, "commit", "-q", ...message.flatMap((m) => ["-m", m]));
	return git(dir, "rev-parse", "HEAD");
};

/** Makes `origin/HEAD` name `origin/main`, at `sha`. */
export const originAt = (dir, sha) => {
	git(dir, "update-ref", "refs/remotes/origin/main", sha);
	git(
		dir,
		"symbolic-ref",
		"refs/remotes/origin/HEAD",
		"refs/remotes/origin/main",
	);
};

/** Feature alpha with slice s1 approved; on `feat/s1` with candidate Y unless
    `build` is false. `intent` and `slice` override their documents. */
export const world = (root, { intent = {}, slice = {}, build = true } = {}) => {
	const dir = ignoredOdinRepo(root);
	const X = git(dir, "rev-parse", "HEAD");
	approved(dir, INTENT, intentText(intent), ["alpha"]);
	const s1 = approved(
		dir,
		S1,
		sliceText(slice),
		slice.contracts ?? ["parse-v1"],
	);
	// No build_branch: work on the intent's branch, which names the feature.
	const branch =
		slice.buildBranch === undefined
			? "feat/s1"
			: slice.buildBranch || "feat/alpha";
	git(dir, "switch", "-q", "-c", branch);
	const Y = build
		? commit(
				dir,
				"tests/a.test.mjs",
				'it("B1: adds", () => {});\nit("B2: subtracts", () => {});\n',
				"s1",
			)
		: X;
	return { dir, X, Y, s1 };
};

/** The text of s1 whose contract has one behaviour (`B1` on) for each entry of
    `written`, with those lines (`Test: ...`, `Expected red: ...`) under it. */
export const writtenSlice = (written) =>
	sliceText({ ids: [] }).replace(
		"### Test Contract: parse-v1\n\n",
		`### Test Contract: parse-v1\n\n${written
			.map(
				(lines, i) =>
					`${behaviours([`B${i + 1}`])}${lines.map((line) => `  - ${line}\n`).join("")}`,
			)
			.join("")}`,
	);

/** Feature alpha with that slice approved, on `feat/s1` at the base X; an empty venv
    python (kept out of git) is enough for a plan to name pytest. */
export const writtenWorld = (root, written) => {
	const w = world(root, { build: false });
	approved(w.dir, S1, writtenSlice(written), ["parse-v1"]);
	put(w.dir, ".venv/Scripts/python.exe", "");
	appendFileSync(join(w.dir, ".git", "info", "exclude"), ".venv/\n");
	return w;
};

const proofFile = (dir) => {
	const folder = join(commonDirOf(dir), "odin", "proof");
	mkdirSync(folder, { recursive: true });
	return join(folder, "t.jsonl");
};

/** Appends one proof record line, `fields` over a schema-1 red line of alpha
    parse-v1. */
export const proofLine = (dir, fields) =>
	appendFileSync(
		proofFile(dir),
		`\n${JSON.stringify({
			schema: 1,
			odin: "0.3.0",
			at: new Date().toISOString(),
			kind: "red",
			verdict: "acceptable",
			summary: "s",
			worktree: dir,
			branch: "feat/s1",
			feature: "alpha",
			slice: "parse-v1",
			base: null,
			outcome: null,
			tests: [],
			preflight: null,
			...fields,
		})}\n`,
	);

export const preflightAt = (dir, commit, verdict = "acceptable", fields = {}) =>
	proofLine(dir, {
		kind: "preflight",
		verdict,
		commit,
		preflight: { findings: 0, unchecked: 0 },
		...fields,
	});

/** The titles of the tests `world` commits. */
const TITLES = { B1: "B1: adds", B2: "B2: subtracts" };

/** A red line of `behaviour` at `commit`: its test (`test`, `<path>::<title>`) landed in
    `bucket`. */
export const redAt = (
	dir,
	commit,
	behaviour,
	{
		test = `tests/a.test.mjs::${TITLES[behaviour]}`,
		bucket = "failed",
		...fields
	} = {},
) =>
	proofLine(dir, {
		commit,
		tests: [
			{
				id: test,
				behaviour,
				bucket,
				two_sided: null,
				two_sided_why: null,
			},
		],
		...fields,
	});

/** Preflight acceptable and B1, B2 red at `commit` (gate-passed). */
export const passedAt = (dir, commit, fields = {}) => {
	preflightAt(dir, commit, "acceptable", fields);
	for (const b of ["B1", "B2"]) redAt(dir, commit, b, fields);
};

/** B1 and B2 red on `base` and green at `commit`, as `--shadow two-sided` records a run:
    what a slice owes after a merge solved by hand (src/hand-merge.ts). */
export const greenAt = (dir, commit, { base, ...fields }) => {
	for (const [behaviour, title] of Object.entries(TITLES))
		proofLine(dir, {
			commit,
			base,
			tests: [
				{
					id: `tests/a.test.mjs::${title}`,
					behaviour,
					bucket: "failed",
					two_sided: "red",
					two_sided_why: null,
				},
			],
			...fields,
		});
};

/** A deep-review file `name` on `branch` at `commit`. */
export const review = (dir, name, { branch, commit: at, status = "clear" }) =>
	put(
		dir,
		`.odin/artifacts/reviews/${name}.md`,
		`${front({ branch, commit: at, status: "ready", merge_status: status })}\n# Code Review\n`,
	);

/** A validation report `name` of `parent`, dated `date`. */
export const validation = (dir, name, { parent, verdict, date = "d" }) =>
	put(
		dir,
		`.odin/artifacts/validation/${name}.md`,
		`${front({ date, status: "ready", verdict, parent: `"${parent}"` })}\n## Validation Report\n`,
	);

/** `odin ...args` in-process in `cwd`: its exit code and envelope. */
export const odin = (cwd, args) => {
	const { text, exitCode } = runCli(args, { cwd });
	return { exitCode, envelope: JSON.parse(text) };
};

export const next = (cwd, args = []) => odin(cwd, ["next", ...args]);

// A vitest stand-in the runner detection finds (kept out of git): it writes a JUnit
// report where B1 and B2 pass only when `src/a.mjs` exists, so a commit adding it is
// red against a base without it.
const FAKE_VITEST = `import { existsSync, writeFileSync } from "node:fs";
const out = process.argv.find((a) => a.startsWith("--outputFile="))?.slice(13);
const pass = existsSync("src/a.mjs");
const fail = pass ? "" : '<failure message="no src/a.mjs">t</failure>';
const cases = ["B1: adds", "B2: subtracts"]
	.map((n) => \`<testcase classname="tests/a.test.mjs" name="\${n}">\${fail}</testcase>\`)
	.join("");
if (out) writeFileSync(out, \`<?xml version="1.0"?><testsuites><testsuite name="t">\${cases}</testsuite></testsuites>\`);
process.exit(pass ? 0 : 1);
`;

/** Installs the vitest stand-in in `dir`, ignored by git. */
export const withRunner = (dir) => {
	put(dir, "node_modules/vitest/vitest.mjs", FAKE_VITEST);
	appendFileSync(join(dir, ".git", "info", "exclude"), "node_modules/\n");
};

/** Runs the `odin ...` command step `line` in `dir`: its exit code and envelope. */
export const perform = (dir, line) => {
	if (!line.startsWith("odin ")) throw new Error(`not a command step: ${line}`);
	return odin(dir, shellWords(line).slice(1));
};

/** The preflight call odin names for s1 of `world`, at its candidate. */
export const preflightOf = ({ X, Y }) =>
	`odin preflight --slice-file ${S1} --slice parse-v1 --base ${X} --candidate ${Y}`;

export const short = (sha) => sha.slice(0, 7);
