// tests/odin-next-mutation.test.mjs: `odin next` names the production files that no mutation
// run judged as they are now, and the command, before validation ends
// (src/mutation-owed.ts). It stays a diagnostic: no step, no question, and nothing at all in
// a project without a mutation tool.

import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { recordAcceptance } from "../skills/_shared/acceptance.mjs";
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
import { commonDirOf, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ODIN = fileURLToPath(new URL("../bin/odin", import.meta.url));
const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-next-mutation-");
afterEach(clean);

const FIX = "Review: .odin/artifacts/reviews/r.md";
const TOOL = [process.execPath, "-e", "0", "{files}"];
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

describe("the mutation run after a fix round", () => {
	it(
		"names the files changed since the last run and the command, once, and changes no step",
		() => {
			const w = built();
			configured(w.dir);
			ran(w.dir, w.A, [...TOOL.slice(0, 3), "src/a.mjs"]);
			expect(told(w.dir)).toEqual([]);
			fixed(w);
			const out = next(w.dir);
			expect(out.exitCode).toBe(0);
			expect(out.envelope.next).toBe(`/odin:validate ${INTENT}`);
			expect(toldBy(out)).toEqual([
				`mutation: owed before validation ends for src/b.mjs, changed since the last run on it or never mutated: odin queue --mutation ${w.A}`,
			]);
		},
		TIMEOUT,
	);

	it(
		"the named command settles it",
		() => {
			const w = built();
			configured(w.dir);
			ran(w.dir, w.A, [...TOOL.slice(0, 3), "src/a.mjs"]);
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
				`mutation: owed before validation ends for src/a.mjs, src/b.mjs, changed since the last run on it or never mutated: odin queue --mutation ${w.X}`,
			]);
		},
		TIMEOUT,
	);

	it(
		"a run by hand counts without mutation.command, and its own words are the command",
		() => {
			const w = built();
			ran(w.dir, w.A, ["pnpm", "exec", "stryker", "run"]);
			expect(told(w.dir)).toEqual([]);
			fixed(w);
			expect(told(w.dir)).toEqual([
				"mutation: owed before validation ends for src/b.mjs, changed since the last run on it or never mutated: the last run was odin queue -- pnpm exec stryker run; run it again so that it judges these files",
			]);
		},
		TIMEOUT,
	);

	it(
		"tests and documents alone owe nothing",
		() => {
			const w = built();
			configured(w.dir);
			ran(w.dir, w.A, ["stryker", "run"]);
			commit(w.dir, "docs/n.md", "n\n", "docs", FIX);
			const T = commit(w.dir, "tests/b.test.mjs", "//\n", "t", FIX);
			settled(w.dir, T);
			expect(told(w.dir)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a project with no mutation tool hears nothing",
		() => {
			const w = built();
			ran(w.dir, w.A, ["vitest", "run", "tests/mutation.test.mjs"]);
			fixed(w);
			expect(told(w.dir)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a run on uncommitted work, or whose head moved, judged no commit",
		() => {
			const w = built();
			ran(w.dir, w.A, ["stryker", "run"]);
			const F = fixed(w);
			ran(w.dir, F, ["stryker", "run"], { dirty: true });
			ran(w.dir, F, ["stryker", "run"], { commit_at_end: w.A });
			expect(told(w.dir)).toHaveLength(1);
			ran(w.dir, F, ["stryker", "run"]);
			expect(told(w.dir)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a run that failed is told as such: survivors, or a tool that broke",
		() => {
			const w = built();
			ran(w.dir, w.A, ["stryker", "run"], { exit: 1 });
			expect(told(w.dir)).toEqual([
				`mutation: the last run, at ${short(w.A)}, ended with exit 1: mutants survived, or the tool broke and judged nothing; read its report`,
			]);
		},
		TIMEOUT,
	);

	it(
		"a record or a config that cannot be read is told, never taken for a run",
		() => {
			const w = built();
			ran(w.dir, w.A, ["stryker", "run"]);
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

	it(
		"it is said at the review cap too, and no more once a validation of the head passed",
		() => {
			const w = built();
			configured(w.dir);
			ran(w.dir, w.A, ["stryker", "run"]);
			const F = commit(w.dir, "src/b.mjs", "b\n", "fix", FIX);
			recordAcceptance(join(w.dir, S1), F, w.dir);
			const cap = next(w.dir);
			expect(cap.envelope.summary).toMatch(/^next: review-cap/);
			expect(cap.envelope.data.state).toBe("review-cap");
			expect(toldBy(cap)).toHaveLength(1);
			expect(cap.envelope.data.decision_notes).toEqual([]);
			settled(w.dir, F);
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
