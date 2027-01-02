// tests/odin-next-mutation.test.mjs: `odin next` names the production files that no mutation
// run judged as they are now, and the command, before validation ends
// (src/mutation-owed.ts). It stays a diagnostic: no step, no question, and nothing at all in
// a project without a mutation tool. What a run judged is read from its words, never guessed.

import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { suiteRunsFile } from "../skills/_shared/suite-runs.mjs";
import {
	commit,
	INTENT,
	next,
	passedAt,
	review,
	S1,
	short,
	validation,
	world,
} from "./helpers/next-fixtures.mjs";
import { recordAcceptance } from "./helpers/said-yes.mjs";
import { commonDirOf, git, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ODIN = fileURLToPath(new URL("../bin/odin", import.meta.url));
const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-next-mutation-");
afterEach(clean);

const FIX = "Review: .odin/artifacts/reviews/r.md";
const TOOL = [process.execPath, "-e", "0", "{files}"];
/** The words of a run of TOOL on `files`. */
const toolOn = (...files) => [...TOOL.slice(0, 3), ...files];
const configured = (dir, command = TOOL) =>
	put(
		dir,
		".odin/config.json",
		JSON.stringify({ version: 1, mutation: { command } }),
	);

/** One finished `odin queue` run of `command` at `at`. */
const ran = (dir, at, command, fields = {}) => {
	const file = suiteRunsFile(commonDirOf(dir));
	mkdirSync(dirname(file), { recursive: true });
	const time = new Date().toISOString();
	const line = {
		...{ schema: 1, command, cwd: dir, worktree: dir },
		...{ commit: at, commit_at_end: at, dirty: false, suite: false },
		...{ started: time, ended: time, exit: 0, ...fields },
	};
	appendFileSync(file, `\n${JSON.stringify(line)}\n`);
};

/** Slice s1 with production code at `at`, accepted there, its deep-review clear. */
const settled = (dir, at) => {
	recordAcceptance(join(dir, S1), at, dir);
	review(dir, "r", { branch: "feat/s1", commit: at });
};

const built = () => {
	const w = world(temp());
	passedAt(w.dir, w.Y, { base: w.X });
	recordAcceptance(join(w.dir, S1), w.Y, w.dir);
	const A = commit(w.dir, "src/a.mjs", "a\n", "a");
	settled(w.dir, A);
	return { ...w, A };
};

/** The fix round after that: another production file, a test and a document. */
const fixed = (w) => {
	commit(w.dir, "docs/n.md", "n\n", "docs", FIX);
	commit(w.dir, "tests/b.test.mjs", "// b\n", "test", FIX);
	const F = commit(w.dir, "src/b.mjs", "b\n", "fix", FIX);
	settled(w.dir, F);
	return F;
};

const toldBy = ({ envelope }) =>
	envelope.diagnostics.filter((line) => line.startsWith("mutation: "));
const told = (dir) => toldBy(next(dir));

const OWED = "mutation: owed before validation ends for";
const NONE = "no run on record judged them as they are now";
const HAND = ["stryker", "run", "--mutate"];

describe("the mutation run after a fix round", () => {
	it(
		"names the files changed since the last run and the command, once, and changes no step",
		() => {
			const w = built();
			configured(w.dir);
			ran(w.dir, w.A, toolOn("src/a.mjs"));
			expect(told(w.dir)).toEqual([]);
			fixed(w);
			const out = next(w.dir);
			expect(out.exitCode).toBe(0);
			expect(out.envelope.next).toBe(`/odin:validate ${INTENT}`);
			expect(out.envelope.data.decision_notes).toEqual([]);
			expect(toldBy(out)).toEqual([
				`${OWED} src/b.mjs, ${NONE}: odin queue --mutation ${w.A}`,
			]);
		},
		TIMEOUT,
	);

	it(
		"the named command settles it",
		() => {
			const w = built();
			configured(w.dir);
			ran(w.dir, w.A, toolOn("src/a.mjs"));
			fixed(w);
			const [line] = told(w.dir);
			const args = line.split(": odin ")[1].split(" ");
			const env = { ...process.env, ODIN_QUEUE_DIR: `${temp()}/queue` };
			const { status } = spawnSync(process.execPath, [ODIN, ...args], {
				cwd: w.dir,
				env,
			});
			expect(status).toBe(0);
			expect(told(w.dir)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"with a command and no run yet, every production file of the feature is owed",
		() => {
			const w = built();
			configured(w.dir);
			fixed(w);
			expect(told(w.dir)).toEqual([
				`${OWED} src/a.mjs, src/b.mjs, ${NONE}: odin queue --mutation ${w.X}`,
			]);
		},
		TIMEOUT,
	);

	it(
		"a run by hand counts without mutation.command, and its own words are named",
		() => {
			const w = built();
			ran(w.dir, w.A, ["pnpm", "exec", ...HAND, "src/a.mjs"]);
			expect(told(w.dir)).toEqual([]);
			fixed(w);
			expect(told(w.dir)).toEqual([
				`${OWED} src/b.mjs, ${NONE}: the last run was odin queue -- pnpm exec stryker run --mutate src/a.mjs; run that tool on these files`,
			]);
		},
		TIMEOUT,
	);

	it(
		"after a run on two files, only the one that changed is owed, from that run's commit",
		() => {
			const w = built();
			configured(w.dir);
			const F = fixed(w);
			ran(w.dir, F, toolOn("src/a.mjs", "src/b.mjs"));
			settled(w.dir, commit(w.dir, "src/b.mjs", "b2\n", "fix", FIX));
			expect(told(w.dir)).toEqual([
				`${OWED} src/b.mjs, ${NONE}: odin queue --mutation ${F}`,
			]);
		},
		TIMEOUT,
	);

	it(
		"tests added after a run owe nothing; one that changed is named, and owes nothing",
		() => {
			const w = built();
			configured(w.dir);
			const ONE = 'it("b", () => {\n\tb();\n});\n';
			const T = commit(w.dir, "tests/b.test.mjs", ONE, "t", FIX);
			ran(w.dir, T, toolOn("src/a.mjs"));
			commit(w.dir, "tests/c.test.mjs", ONE, "t", FIX);
			const two = ONE + ONE.replace('"b"', '"c"');
			settled(w.dir, commit(w.dir, "tests/b.test.mjs", two, "t", FIX));
			expect(told(w.dir)).toEqual([]);
			// In both tests: with one old line kept, git shows only added lines.
			const other = two.replaceAll("b()", "d()");
			settled(w.dir, commit(w.dir, "tests/b.test.mjs", other, "t", FIX));
			expect(told(w.dir)).toEqual([
				`mutation: the run at ${short(T)} counts, but may now be too kind: tests/b.test.mjs changed since by more than added lines, so look at that change`,
			]);
		},
		TIMEOUT,
	);

	it(
		"tests and documents alone owe nothing, nor does a file that only moved",
		() => {
			const w = built();
			configured(w.dir);
			ran(w.dir, w.A, toolOn("src/a.mjs"));
			commit(w.dir, "docs/n.md", "n\n", "docs", FIX);
			commit(w.dir, "tests/b.test.mjs", "//\n", "t", FIX);
			git(w.dir, "mv", "src/a.mjs", "src/moved.mjs");
			git(w.dir, "commit", "-q", "-m", "move", "-m", FIX);
			settled(w.dir, git(w.dir, "rev-parse", "HEAD"));
			expect(told(w.dir)).toEqual([]);
		},
		TIMEOUT,
	);

	it.each([
		[
			"another program on a folder of that name",
			["vitest", "run", "tests/stryker"],
		],
		[
			"another program on such a file",
			["vitest", "run", "tests/mutation.test.mjs"],
		],
		["a report of an older run", ["mutmut", "results"]],
		["a dry run", ["stryker", "run", "--dryRunOnly"]],
	])(
		"%s is no mutation run, and a project with none hears nothing",
		(_, command) => {
			const w = built();
			ran(w.dir, w.A, command);
			fixed(w);
			expect(told(w.dir)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"after a merge of the target the command starts at the feature's own base",
		() => {
			const w = built();
			configured(w.dir);
			ran(w.dir, w.A, toolOn("src/a.mjs"));
			git(w.dir, "switch", "-q", "main");
			const M = commit(w.dir, "src/theirs.mjs", "t\n", "target moves");
			git(w.dir, "switch", "-q", "feat/s1");
			git(w.dir, "merge", "-q", "--no-ff", "-m", "merge main", "main");
			fixed(w);
			expect(told(w.dir)).toEqual([
				`${OWED} src/b.mjs, ${NONE}: odin queue --mutation ${M}`,
			]);
		},
		TIMEOUT,
	);
});

describe("what a run judged", () => {
	it.each([
		["names no file", ["stryker", "run"], {}],
		["names lines of the file alone", [...HAND, "src/a.mjs:1-5"], {}],
		["ran in another folder", [...HAND, "src/a.mjs"], { cwd: "packages/x" }],
		["is a script of the project", ["pnpm", "run", "mutation"], {}],
		["is a script with the tool's name", ["npm", "run", "stryker"], {}],
		["is a script with its name in it", ["yarn", "test:stryker"], {}],
		["is a tool without a verb", ["vendor/bin/infection", "-j4"], {}],
	])(
		"cannot be told of one that %s: its report is to be read, not the run made again",
		(_, command, { cwd }) => {
			const w = built();
			const at = cwd === undefined ? {} : { cwd: `${w.dir}/${cwd}` };
			ran(w.dir, w.A, command, at);
			const [line, ...more] = told(w.dir);
			expect(more).toEqual([]);
			expect(line).toBe(
				`mutation: cannot tell whether the run at ${short(w.A)} judged src/a.mjs whole, since its words do not say so: read its report before any other run (${command.join(" ")})`,
			);
		},
		TIMEOUT,
	);

	it(
		"in a folder below the top is told by the names from there",
		() => {
			const w = built();
			ran(w.dir, w.A, [...HAND, "a.mjs"], { cwd: `${w.dir}/src` });
			expect(told(w.dir)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"stands after a later run on other files: its failure is still told",
		() => {
			const w = built();
			ran(w.dir, w.A, [...HAND, "src/a.mjs"], { exit: 1 });
			const F = fixed(w);
			ran(w.dir, F, [...HAND, "src/b.mjs"]);
			expect(told(w.dir)).toEqual([
				`mutation: the run at ${short(w.A)} on src/a.mjs ended with exit 1: mutants survived, or the tool broke and judged nothing; read its report`,
			]);
			ran(w.dir, F, [...HAND, "src/a.mjs"]);
			expect(told(w.dir)).toEqual([]);
		},
		TIMEOUT,
	);

	it.each([
		[{ dirty: true }, "the work tree had uncommitted changes"],
		[{ commit_at_end: "0".repeat(40) }, "HEAD moved while it ran"],
	])(
		"is nothing when %j: that is said with the reason, before the command",
		(fields, why) => {
			const w = built();
			ran(w.dir, w.A, [...HAND, "src/a.mjs"]);
			const F = fixed(w);
			ran(w.dir, F, [...HAND, "src/b.mjs"], fields);
			expect(told(w.dir)).toEqual([
				`${OWED} src/b.mjs, ${NONE}: the run at ${short(F)} did not count, since ${why}, so settle that first; the last run was odin queue -- stryker run --mutate src/b.mjs; run that tool on these files`,
			]);
			ran(w.dir, F, [...HAND, "src/b.mjs"]);
			expect(told(w.dir)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"is not hidden by what the tool of mutation.command leaves in the work tree",
		() => {
			const w = built();
			configured(w.dir);
			ran(w.dir, w.A, toolOn("src/a.mjs"), { dirty: true });
			expect(told(w.dir)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a record or a config that cannot be read is told, never taken for a run",
		() => {
			const w = built();
			ran(w.dir, w.A, [...HAND, "src/a.mjs"]);
			appendFileSync(suiteRunsFile(commonDirOf(w.dir)), "{torn\n");
			expect(told(w.dir)).toEqual([
				expect.stringMatching(/^mutation: a run may be missing: .* line \d+: /),
			]);
			put(w.dir, ".odin/config.json", "{");
			expect(told(w.dir).join("\n")).toMatch(
				/^mutation: cannot tell what is owed: /,
			);
		},
		TIMEOUT,
	);
});

describe("when it is said", () => {
	it(
		"not while a fix may still come, nor once a validation of the head passed",
		() => {
			const w = built();
			configured(w.dir);
			const F = commit(w.dir, "src/b.mjs", "b\n", "fix", FIX);
			recordAcceptance(join(w.dir, S1), F, w.dir);
			const cap = next(w.dir);
			expect(cap.envelope.data.state).toBe("review-cap");
			expect(toldBy(cap)).toEqual([]);
			settled(w.dir, F);
			expect(told(w.dir)).toHaveLength(1);
			validation(w.dir, "v", { parent: INTENT, verdict: "fail" });
			const failed = next(w.dir);
			expect(failed.envelope.data.state).toBe("validation-failed");
			expect(toldBy(failed)).toEqual([]);
			const report = validation(w.dir, "v", {
				parent: INTENT,
				verdict: "pass",
			});
			expect(told(w.dir)).toHaveLength(1);
			appendFileSync(
				report,
				`\n- Review input: candidate_revision: \`${F}\`\n`,
			);
			expect(next(w.dir).envelope.data.state).toBe("pr-confirm");
			expect(told(w.dir)).toEqual([]);
		},
		TIMEOUT,
	);
});
