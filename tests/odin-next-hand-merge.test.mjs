// tests/odin-next-hand-merge.test.mjs: a merge of the target solved by hand may lose what a
// slice built, so the full suite passes once at the merge, or above it, before the feature
// goes on (src/hand-merge.ts). `odin next` names that one run and `odin accept` asks for the
// same. A clean merge costs nothing, and a project with no suite is told once. The commands
// are run as printed; the tests and the suite are stand-ins that read the source files.

import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { shellWords } from "../skills/_shared/shell-word.mjs";
import { suiteRun } from "../src/run-suite.ts";
import {
	approved,
	commit,
	INTENT,
	intentText,
	next,
	odin,
	perform,
	S1,
	S2,
	short,
	sliceText,
} from "./helpers/next-fixtures.mjs";
import { git, ignoredOdinRepo, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-hand-merge-");
afterEach(() => {
	vi.unstubAllEnvs();
	clean();
});

// The test `B1: a one` passes when `src/a.mjs` holds the word `one`. With a report it runs
// the named files, else, as the suite, every one in tests/.
const RUNNER = `import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
const out = process.argv.find((a) => a.startsWith("--outputFile="))?.slice(13);
const all = readdirSync("tests").map((name) => "tests/" + name);
const files = out ? all.filter((f) => process.argv.includes(f)) : all;
const passes = (name) => {
	const [, file, word] = name.split(" ");
	const path = "src/" + file + ".mjs";
	return existsSync(path) && readFileSync(path, "utf-8").includes(word);
};
const cases = files.flatMap((f) =>
	[...readFileSync(f, "utf-8").matchAll(/it\\("([^"]+)"/g)].map(([, name]) => ({ f, name, ok: passes(name) })),
);
const xml = cases.map(({ f, name, ok }) => \`<testcase classname="\${f}" name="\${name}">\${ok ? "" : '<failure message="AssertionError: missing">t</failure>'}</testcase>\`).join("");
if (out) writeFileSync(out, \`<?xml version="1.0"?><testsuites><testsuite name="t">\${xml}</testsuite></testsuites>\`);
process.exit(cases.every((c) => c.ok) ? 0 : 1);
`;
const RUNNER_AT = "node_modules/vitest/vitest.mjs";
const SUITE = `odin queue -- node ${RUNNER_AT}`;

const testFile = (file) => `tests/${file}.test.mjs`;

/** The document of a slice on `src/<file>.mjs` whose one test is `B1: <file> one`. */
const document = (contract, { file, ...fields }) =>
	sliceText({ contracts: [contract], ids: ["B1"], ...fields })
		.replace("src/a.mjs", `src/${file}.mjs`)
		.replace(
			"Example: 1 -> 1.\n",
			`Example: 1 -> 1.\n  - Test: \`B1: ${file} one\` in \`${testFile(file)}\`\n`,
		);

const repository = ({ hasSuite = true } = {}) => {
	const dir = ignoredOdinRepo(temp());
	put(dir, RUNNER_AT, RUNNER);
	appendFileSync(join(dir, ".git/info/exclude"), "node_modules/\n");
	const suite = { command: ["node", RUNNER_AT] };
	const config = { version: 1, ...(hasSuite ? { suite } : {}) };
	put(dir, ".odin/config.json", JSON.stringify(config));
	put(dir, "src/old.mjs", "base\n");
	commit(dir, "src/a.mjs", "base\n", "base");
	return dir;
};

const buildFirst = (dir) => {
	put(dir, testFile("a"), 'it("B1: a one", () => {});\n');
	rmSync(join(dir, "src/old.mjs"));
	return commit(dir, "src/a.mjs", "one\n", "s1");
};

/** Runs the suite as `line` says it, as a step of `odin run`, with a queue of its own. */
const runSuite = (dir, line) => {
	vi.stubEnv("ODIN_QUEUE_DIR", join(dir, "../queue"));
	const [, name, ...args] = shellWords(line);
	expect(name).toBe(suiteRun.name);
	suiteRun.run(args, { cwd: dir });
};

/** Runs every command `odin next` names until another kind of step; none may come twice. */
const walk = (dir) => {
	const lines = [];
	for (;;) {
		const { envelope } = next(dir);
		const { who, state, reason } = envelope.data ?? {};
		if (who !== "command") return { lines, stop: envelope, state, reason };
		expect(lines).not.toContain(envelope.next);
		lines.push(envelope.next);
		if (state === "suite-owed") runSuite(dir, envelope.next);
		else expect(perform(dir, envelope.next).exitCode, envelope.next).toBe(0);
	}
};

/** Alpha with s1 on src/a.mjs built and proven at W on feat/alpha. */
const world = ({ lane = "normal", ...options } = {}) => {
	const dir = repository(options);
	approved(dir, INTENT, intentText({ lane }), ["alpha"]);
	const s1 = { file: "a", lane, buildBranch: "feat/alpha" };
	approved(dir, S1, document("s1-v1", s1), ["s1-v1"]);
	git(dir, "switch", "-q", "-c", "feat/alpha");
	const W = buildFirst(dir);
	walk(dir);
	return { dir, lane, W };
};

const planSecond = ({ dir, lane }) =>
	approved(
		dir,
		S2,
		document("s2-v1", { file: "b", lane, buildBranch: "feat/alpha" }),
		["s2-v1"],
	);

const buildSecond = ({ dir }) => {
	put(dir, testFile("b"), 'it("B1: b one", () => {});\n');
	return commit(dir, "src/b.mjs", "one\n", "s2");
};

/** main changes `file` and is merged into the checked-out branch; `solved` is what a
    person writes in it, or undefined where git merges alone. */
const mergeMain = (dir, file, solved) => {
	const back = git(dir, "symbolic-ref", "--short", "HEAD");
	git(dir, "switch", "-q", "main");
	commit(dir, file, "main\n", "theirs");
	git(dir, "switch", "-q", back);
	try {
		git(dir, "merge", "-q", "--no-ff", "--no-edit", "main");
	} catch {
		if (solved !== undefined) writeFileSync(join(dir, file), solved);
		git(dir, "add", file);
		git(dir, "commit", "-q", "--no-edit");
	}
	return git(dir, "rev-parse", "HEAD");
};

const record = (dir) => {
	git(dir, "add", "-f", put(dir, ".odin/evidence/note.md", "n\n"));
	git(dir, "commit", "-q", "-m", "record");
};

const accept = (dir, slice, sha) =>
	odin(dir, ["accept", slice, "--commit", sha]).envelope;

describe("a merge of the target solved by hand", () => {
	it.each([
		["on top", () => {}],
		["with a record on it", record],
	])(
		"%s: one that lost a slice's code stops until the suite passes on a repair",
		(_, after) => {
			const w = world();
			const { dir, W } = w;
			const M = mergeMain(dir, "src/a.mjs", "main\n");
			after(dir);
			const owed = next(dir).envelope;
			expect(owed.data.state).toBe("suite-owed");
			expect(owed.data.reason).toContain(short(M));
			expect(owed.data.reason).toContain("src/a.mjs");
			const { lines, stop, state } = walk(dir);
			expect(lines).toEqual([SUITE]);
			expect(state).toBe("suite-failed");
			expect(stop.next).toContain("git commit --amend");
			const tip = git(dir, "rev-parse", "HEAD");
			expect(accept(dir, S1, tip).data.decision).toBe("refused");
			// The slice itself was good, and is accepted; the feature does not go on.
			expect(accept(dir, S1, W).data.decision).toBe("recorded");
			expect(next(dir).envelope.data.state).toBe("suite-failed");

			const F = commit(dir, "src/a.mjs", "one main\n", "repair");
			const repaired = { lines: [SUITE], state: "more-or-finish" };
			expect(walk(dir)).toMatchObject(repaired);
			// The repair is no part of the next slice.
			planSecond(w);
			expect(next(dir).envelope.data.state).toBe("build-owed");
			const Y = buildSecond(w);
			expect(next(dir).envelope.next).toContain(`--base ${F} --candidate ${Y}`);
			expect(odin(dir, ["preflight"]).envelope.data.base).toBe(F);
			expect(walk(dir).state).toBe("review-or-accept");
		},
		TIMEOUT,
	);

	it(
		"one that kept everything costs one run of the suite, whatever comes after",
		() => {
			const w = world();
			const M = mergeMain(w.dir, "src/a.mjs", "one main\n");
			const refused = accept(w.dir, S1, M);
			expect(refused.data.decision).toBe("refused");
			expect(refused.next).toBe(SUITE);
			const kept = { lines: [SUITE], state: "review-or-accept" };
			expect(walk(w.dir)).toMatchObject(kept);
			expect(accept(w.dir, S1, M).data.decision).toBe("recorded");
			planSecond(w);
			const Y = buildSecond(w);
			const { lines } = walk(w.dir);
			expect(lines).not.toContain(SUITE);
			expect(lines[0]).toContain(`--base ${M} --candidate ${Y}`);
			expect(accept(w.dir, S2, Y).data.decision).toBe("recorded");
			expect(walk(w.dir)).toMatchObject({ lines: [], state: "more-or-finish" });
		},
		TIMEOUT,
	);

	it(
		"in the fast lane it is asked for once, and both slices are accepted at one commit",
		() => {
			const w = world({ lane: "fast" });
			mergeMain(w.dir, "src/a.mjs", "one main\n");
			planSecond(w);
			const Y = buildSecond(w);
			expect(walk(w.dir).lines.filter((l) => l === SUITE)).toHaveLength(1);
			for (const slice of [S1, S2])
				expect(accept(w.dir, slice, Y).data.decision).toBe("recorded");
		},
		TIMEOUT,
	);

	it(
		"a file one side deleted and the other changed is a conflict too",
		() => {
			const { dir } = world();
			const M = mergeMain(dir, "src/old.mjs");
			const { data } = next(dir).envelope;
			expect(data.state).toBe("suite-owed");
			expect(data.reason).toContain(short(M));
			expect(data.reason).toContain("src/old.mjs");
		},
		TIMEOUT,
	);

	it(
		"a test file of a slice changed there is named: the suite does not miss a lost test",
		() => {
			const { dir } = world();
			mergeMain(dir, testFile("a"), "// gone\n");
			const { data } = next(dir).envelope;
			expect(data.state).toBe("suite-owed");
			expect(data.reason).toMatch(/lost test.*tests\/a\.test\.mjs/);
		},
		TIMEOUT,
	);

	it(
		"one inside the work of a slice says to accept that slice before it",
		() => {
			const w = world();
			const { dir, W } = w;
			accept(dir, S1, W);
			planSecond(w);
			const Y = buildSecond(w);
			walk(dir);
			mergeMain(dir, "src/a.mjs", "one main\n");
			commit(dir, "src/a.mjs", "one more main\n", "repair");
			const { lines, stop } = walk(dir);
			expect(lines).toEqual([SUITE]);
			expect(stop.next).toContain(`--commit ${Y}`);
			expect(accept(dir, S2, Y).data.decision).toBe("recorded");
			expect(walk(dir)).toMatchObject({ lines: [], state: "more-or-finish" });
		},
		TIMEOUT,
	);

	it(
		"a flat brief owes it too",
		() => {
			const dir = repository();
			const design = ".odin/artifacts/designs/x.md";
			const fields = { file: "a", buildBranch: "", branch: "feat/x" };
			approved(dir, design, document("x-v1", fields), ["x-v1"]);
			git(dir, "switch", "-q", "-c", "feat/x");
			buildFirst(dir);
			expect(walk(dir).state).toBe("flat-decision");
			mergeMain(dir, "src/a.mjs", "one main\n");
			const { lines, state } = walk(dir);
			expect(lines).toEqual([SUITE]);
			expect(state).not.toBe("suite-failed");
		},
		TIMEOUT,
	);

	it(
		"with no suite in the project it is told, and nothing stops",
		() => {
			const { dir } = world({ hasSuite: false });
			const M = mergeMain(dir, "src/a.mjs", "one main\n");
			const { lines, stop, state } = walk(dir);
			expect(lines).toEqual([]);
			expect(state).toBe("review-or-accept");
			const told = stop.diagnostics.filter((d) => d.includes(short(M)));
			expect(told).toHaveLength(1);
			expect(told[0]).toContain("src/a.mjs");
			expect(accept(dir, S1, M).data.decision).toBe("recorded");
		},
		TIMEOUT,
	);
});

describe("a clean merge of the target", () => {
	it(
		"costs nothing, at the merge too",
		() => {
			const { dir } = world();
			const M = mergeMain(dir, "src/new.mjs");
			const { lines, stop, state } = walk(dir);
			expect(lines).toEqual([]);
			expect(state).toBe("review-or-accept");
			expect(stop.diagnostics.join()).not.toContain(short(M));
			expect(accept(dir, S1, M).data.decision).toBe("recorded");
		},
		TIMEOUT,
	);
});
