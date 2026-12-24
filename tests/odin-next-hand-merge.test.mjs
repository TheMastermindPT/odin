// tests/odin-next-hand-merge.test.mjs: a merge of the target solved by hand may lose what a
// slice built, so each slice whose files it changed owes one run that is red on the
// target's side and green on the merge (src/hand-merge.ts). `odin next` names that run
// before anything else and `odin accept` asks for the same one. A clean merge costs
// nothing. The commands are run as printed, on a stand-in for Vitest.

import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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
	review as writeReview,
} from "./helpers/next-fixtures.mjs";
import { git, ignoredOdinRepo, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-hand-merge-");
afterEach(clean);

// The test `B1: a one` passes when `src/a.mjs` holds the word `one`.
const RUNNER = `import { existsSync, readFileSync, writeFileSync } from "node:fs";
const out = process.argv.find((a) => a.startsWith("--outputFile="))?.slice(13);
const files = process.argv.slice(2).filter((a) => /\\.test\\.mjs$/.test(a) && existsSync(a));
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

const testFile = (file) => `tests/${file}.test.mjs`;

/** The document of a slice on `src/<file>.mjs`, with a behaviour for each of `lines` (what
    stands under it). */
const document = (contract, { file, lines, ...fields }) =>
	sliceText({ contracts: [contract], ids: [], ...fields })
		.replace("src/a.mjs", `src/${file}.mjs`)
		.replace(
			`### Test Contract: ${contract}\n\n`,
			`### Test Contract: ${contract}\n\n${lines
				.map(
					(under, i) =>
						`- **Behavior B${i + 1}**: It works.\n  - Example: 1 -> 1.\n${under.map((line) => `  - ${line}\n`).join("")}`,
				)
				.join("")}`,
		);

const named = (file, word, i = 1) => [
	`Test: \`B${i}: ${file} ${word}\` in \`${testFile(file)}\``,
];

const repository = () => {
	const dir = ignoredOdinRepo(temp());
	put(dir, "node_modules/vitest/vitest.mjs", RUNNER);
	appendFileSync(join(dir, ".git/info/exclude"), "node_modules/\n");
	put(dir, "src/z.mjs", "base\n");
	commit(dir, "src/a.mjs", "base\n", "base");
	return dir;
};

/** Alpha with s1 on src/a.mjs built at W on feat/alpha, its commands not run yet. */
const world = ({ lane = "normal", lines = [named("a", "one")] } = {}) => {
	const dir = repository();
	approved(dir, INTENT, intentText({ lane }), ["alpha"]);
	const s1 = { file: "a", lines, lane, buildBranch: "feat/alpha" };
	approved(dir, S1, document("s1-v1", s1), ["s1-v1"]);
	git(dir, "switch", "-q", "-c", "feat/alpha");
	put(
		dir,
		testFile("a"),
		'it("B1: a one", () => {});\nit("B2: a two", () => {});\n',
	);
	put(dir, "src/z.mjs", "ours\n");
	return { dir, lane, W: commit(dir, "src/a.mjs", "one two\n", "s1") };
};

const planSecond = ({ dir, lane }) =>
	approved(
		dir,
		S2,
		document("s2-v1", {
			file: "b",
			lines: [named("b", "one")],
			lane,
			buildBranch: "feat/alpha",
		}),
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
	commit(dir, file, `main ${existsSync(join(dir, file))}\n`, "theirs");
	git(dir, "switch", "-q", back);
	try {
		git(dir, "merge", "-q", "--no-ff", "--no-edit", "main");
	} catch {
		writeFileSync(join(dir, file), solved);
		git(dir, "add", file);
		git(dir, "commit", "-q", "--no-edit");
	}
	return git(dir, "rev-parse", "HEAD");
};

const record = (dir) => {
	git(dir, "add", "-f", put(dir, ".odin/evidence/note.md", "n\n"));
	git(dir, "commit", "-q", "-m", "record");
};

/** Runs every command `odin next` names until another kind of step; none may come twice. */
const walk = (dir) => {
	const lines = [];
	for (;;) {
		const { envelope } = next(dir);
		if (envelope.data?.who !== "command")
			return { lines, stop: envelope, state: envelope.data?.state };
		expect(lines).not.toContain(envelope.next);
		lines.push(envelope.next);
		const { exitCode, envelope: ran } = perform(dir, envelope.next);
		expect(exitCode, `${envelope.next}: ${ran.summary}`).not.toBe(2);
	}
};

const accept = (dir, slice, sha) =>
	odin(dir, ["accept", slice, "--commit", sha]).envelope;

/** What the one line that proves `contract` after the merge M holds. */
const expectRun = (line, contract, M) => {
	expect(line).toContain("odin reprove-red ");
	expect(line).toContain(`--slice ${contract} `);
	expect(line).toContain(`--commit ${M} `);
	expect(line).toContain("--shadow two-sided");
};

describe("a merge of the target solved by hand in a slice's file", () => {
	it.each([
		["on top", () => {}],
		["with a record on it", record],
	])(
		"%s: one that lost the slice's code stops the feature and its acceptance there",
		(_, after) => {
			const { dir, W } = world();
			walk(dir);
			const M = mergeMain(dir, "src/a.mjs", "main\n");
			after(dir);
			const owed = next(dir).envelope;
			expect(owed.data.state).toBe("red-owed");
			expect(owed.data.reason ?? owed.summary).toContain(short(M));
			const { lines, stop, state } = walk(dir);
			expect(lines).toHaveLength(1);
			expectRun(lines[0], "s1-v1", M);
			expect(state).toBe("proof-failed");
			expect(stop.next).toContain("src/a.mjs");
			const tip = git(dir, "rev-parse", "HEAD");
			expect(accept(dir, S1, tip).data.decision).toBe("refused");
			// The slice itself was good, and stays accepted; the feature does not go on.
			expect(accept(dir, S1, W).data.decision).toBe("recorded");
			expect(next(dir).envelope.data.state).toBe("proof-failed");
		},
		TIMEOUT,
	);

	it(
		"one that kept it costs one run, then no question",
		() => {
			const { dir } = world();
			walk(dir);
			const M = mergeMain(dir, "src/a.mjs", "one two main\n");
			const tip = accept(dir, S1, M);
			expect(tip.data.decision).toBe("refused");
			expectRun(tip.next, "s1-v1", M);
			const { lines, state } = walk(dir);
			expect(lines).toEqual([tip.next]);
			expect(state).toBe("review-or-accept");
			expect(accept(dir, S1, M).data.decision).toBe("recorded");
			expect(walk(dir)).toMatchObject({ lines: [], state: "more-or-finish" });
		},
		TIMEOUT,
	);

	it(
		"an accepted slice owes the run before the next one is built, and nothing after it",
		() => {
			const w = world();
			walk(w.dir);
			accept(w.dir, S1, w.W);
			const M = mergeMain(w.dir, "src/a.mjs", "one two main\n");
			planSecond(w);
			const first = walk(w.dir);
			expect(first.lines).toHaveLength(1);
			expectRun(first.lines[0], "s1-v1", M);
			expect(first.state).toBe("build-owed");
			const Y = buildSecond(w);
			const second = walk(w.dir);
			expect(second.lines[0]).toContain(`--base ${M} --candidate ${Y}`);
			expect(second.lines.join()).not.toContain("two-sided");
			expect(second.state).toBe("review-or-accept");
			expect(accept(w.dir, S2, Y).data.decision).toBe("recorded");
			expect(walk(w.dir).state).toBe("more-or-finish");
		},
		TIMEOUT,
	);

	it(
		"in the fast lane next names the run, and both slices are then accepted at one commit",
		() => {
			const w = world({ lane: "fast" });
			walk(w.dir);
			const M = mergeMain(w.dir, "src/a.mjs", "one two main\n");
			planSecond(w);
			const Y = buildSecond(w);
			expectRun(next(w.dir).envelope.next, "s1-v1", M);
			const { lines, stop } = walk(w.dir);
			expect(lines.filter((l) => l.includes("two-sided"))).toHaveLength(1);
			expect(stop.next).not.toContain("odin reprove-red");
			for (const slice of [S1, S2])
				expect(accept(w.dir, slice, Y).data.decision).toBe("recorded");
		},
		TIMEOUT,
	);

	it(
		"a red without the green side is no such run, and a repair on top is run in its turn",
		() => {
			const { dir } = world();
			walk(dir);
			accept(dir, S1, git(dir, "rev-parse", "HEAD"));
			mergeMain(dir, "src/a.mjs", "main\n");
			const line = next(dir).envelope.next;
			const { envelope } = perform(
				dir,
				line.replace("--shadow two-sided ", ""),
			);
			expect(envelope.verdict).toBe("acceptable");
			expect(next(dir).envelope.next).toBe(line);
			expect(walk(dir).state).toBe("proof-failed");
			const F = commit(dir, "src/a.mjs", "one two main\n", "solve it again");
			const { lines, state } = walk(dir);
			expect(lines).toHaveLength(1);
			expectRun(lines[0], "s1-v1", F);
			expect(state).toBe("more-or-finish");
		},
		TIMEOUT,
	);

	it.each([
		["two tests are one run", [named("a", "one"), named("a", "two", 2)], 2],
		["a whole test file", [[`Test: \`${testFile("a")}\``]], 0],
		[
			"a refactor pin is run on the merge itself",
			[[...named("a", "base"), "Expected red: none — refactor pin"]],
			1,
		],
	])(
		"%s",
		(name, lines, tests) => {
			const { dir } = world({ lines });
			const isPin = name.includes("pin");
			if (isPin) {
				put(dir, testFile("a"), 'it("B1: a base", () => {});\n');
				commit(dir, "src/a.mjs", "base one\n", "s1 again");
			}
			walk(dir);
			const M = mergeMain(dir, "src/a.mjs", "base one two main\n");
			const ran = walk(dir);
			expect(ran.lines).toHaveLength(1);
			const [line] = ran.lines;
			expect(line).toContain(`--commit ${M} `);
			expect(line.split("--test ")).toHaveLength(tests + 1);
			expect(line).toContain(isPin ? `--base ${M} ` : "--shadow two-sided");
			expect(ran.state).toBe("review-or-accept");
		},
		TIMEOUT,
	);

	it(
		"one that lost only a fix round's work is seen by the run of that round",
		() => {
			const { dir, W } = world();
			walk(dir);
			const review = ".odin/artifacts/reviews/r1.md";
			writeReview(dir, "r1", {
				branch: "feat/alpha",
				commit: W,
				status: "blocked",
			});
			appendFileSync(
				join(dir, S1),
				`\n#### Test Contract: fix1\n\nReview: ${review}\n\n- **Behavior F1**: It is fixed.\n  - Example: 1 -> 1.\n  - Test: \`F1: a three\` in \`${testFile("a")}\`\n`,
			);
			appendFileSync(
				join(dir, testFile("a")),
				'it("F1: a three", () => {});\n',
			);
			commit(dir, "src/a.mjs", "one two three\n", "fix", `Review: ${review}`);
			expect(walk(dir).state).toBe("review-or-accept");
			const M = mergeMain(dir, "src/a.mjs", "one two main\n");
			const { lines, state, stop } = walk(dir);
			expect(lines).toHaveLength(2);
			expectRun(lines[0], "s1-v1", M);
			expectRun(lines[1], "fix1", M);
			expect(state).toBe("proof-failed");
			expect(stop.next).toContain("fix1");
		},
		TIMEOUT,
	);

	it(
		"a flat brief owes it too",
		() => {
			const dir = repository();
			const design = ".odin/artifacts/designs/x.md";
			const text = { file: "a", lines: [named("a", "one")], buildBranch: "" };
			approved(dir, design, document("x-v1", { ...text, branch: "feat/x" }), [
				"x-v1",
			]);
			git(dir, "switch", "-q", "-c", "feat/x");
			put(dir, testFile("a"), 'it("B1: a one", () => {});\n');
			commit(dir, "src/a.mjs", "one\n", "x");
			expect(walk(dir).state).toBe("flat-decision");
			const M = mergeMain(dir, "src/a.mjs", "one main\n");
			const { lines } = walk(dir);
			expect(lines).toHaveLength(1);
			expectRun(lines[0], "x-v1", M);
		},
		TIMEOUT,
	);
});

describe("a merge of the target that owes nothing", () => {
	it(
		"solved by hand in no slice's file, it is named in one line",
		() => {
			const { dir, W } = world();
			walk(dir);
			const M = mergeMain(dir, "src/z.mjs", "both\n");
			const { lines, stop, state } = walk(dir);
			expect(lines).toEqual([]);
			expect(state).toBe("review-or-accept");
			const told = stop.diagnostics.filter((d) => d.includes(short(M)));
			expect(told).toHaveLength(1);
			expect(told[0]).toContain("src/z.mjs");
			expect(accept(dir, S1, W).data.decision).toBe("recorded");
			expect(walk(dir)).toMatchObject({ lines: [], state: "more-or-finish" });
		},
		TIMEOUT,
	);

	it(
		"a clean one costs nothing, at the merge too",
		() => {
			const { dir } = world();
			walk(dir);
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
