// tests/reprove-red-src-support.test.mjs: `--support` of a test helper kept inside a `src`
// folder. Overlaying production code would run the slice's own code in the run at the
// base and prove nothing, so only the developer can say that such a file is test support:
// a `Test support:` line of the slice's own approved contract names it. Odin does not
// check who uses the file. It says so every time, with the files that mention its name, in
// the result, in the proof record and before the slice is accepted. The recorder stands in
// for the runner, except in the case that runs the real Vitest.

import { readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { recordApproval } from "../skills/_shared/approval.mjs";
import {
	cleanup,
	commitAll,
	NODE,
	newRepo,
	put,
	RECORDER,
	runHelper,
	TEST_TIMEOUT,
	tempDir,
} from "./fixtures/reprove-red-harness.mjs";
import { accept, on } from "./helpers/accept-fixtures.mjs";
import {
	passedAt,
	preflightAt,
	redAt,
	S1,
	sliceText,
	world,
} from "./helpers/next-fixtures.mjs";
import { runOdin } from "./helpers/odin.ts";

afterEach(cleanup);

const FAKE = "src/rates/fake.ts";
const TEST = "tests/rates.test.ts";
const USES = 'import { rate } from "../src/rates/fake";\nvoid rate;\n';
const SLICE = ".odin/artifacts/features/demo/slices/01-s1.md";
const EXAMPLE = "  - Example: 1 -> 1.\n";
const lineOf = (...paths) =>
	`  - Test support: ${paths.map((path) => `\`${path}\``).join(", ")}\n`;

/** A slice file of one contract per id, each with one behavior and the lines `under` has
    for that id beneath it. */
const slices = (under) => {
	const lines = Object.values(under);
	return sliceText({
		contracts: Object.keys(under),
		ids: ["B1"],
		branch: "main",
		buildBranch: "main",
	}).replaceAll(EXAMPLE, () => EXAMPLE + lines.shift());
};
const contract = (line = "") => slices({ s1: line });

/** Writes the slice file and records its approval, answered by the developer. */
const approve = (repo, text, ids = ["s1"]) => {
	put(repo, SLICE, text);
	put(
		repo,
		".git/odin/last-answer.json",
		JSON.stringify({
			at: new Date().toISOString(),
			worktree: repo,
			session_id: "fixture",
			questions: [
				{ header: "Approve", question_sha256: "0".repeat(64), answer: "Yes" },
			],
		}),
	);
	expect(recordApproval(join(repo, SLICE), ids, repo)).toMatchObject({
		decision: "recorded",
	});
};

/** A slice that changes the file at `path` and adds `test`, `more` committed before it,
    its contract approved with the line `line`. */
const sliceOf = ({ path = FAKE, test = USES, more = {}, line = "" } = {}) => {
	const repo = newRepo();
	const base = {
		".gitignore": ".odin/\nnode_modules/\n",
		"rec.mjs": RECORDER,
		[path]: "export const rate = 1;\n",
		...more,
	};
	for (const [file, text] of Object.entries(base)) put(repo, file, text);
	commitAll(repo, "base");
	put(repo, path, "export const rate = 2;\n");
	put(repo, path.endsWith(".py") ? "tests/test_rates.py" : TEST, test);
	const commit = commitAll(repo, "slice");
	approve(repo, contract(line));
	return { repo, commit };
};

/** The words that overlay `path` in a re-proof of `commit`. */
const words = ({ repo, commit }, path, options = []) => [
	...["--commit", commit, "--support", path, ...options, "--"],
	...[NODE, join(repo, "rec.mjs"), "--out", join(tempDir(), "out.json")],
	...["{tests}", "--code", "1"],
];

const odin = (s, args) =>
	runOdin(["reprove-red", "--slice-file", SLICE, ...args], s.repo).json();
const overlay = (s, path, options) => odin(s, words(s, path, options));

const NO_MENTION =
	"No other file mentions its name; Odin cannot rule out a use.";
const noteOf = (path, mentions = NO_MENTION) =>
	`\`${path}\` was written over the base as test support, as the contract says. If the application uses it, this proof does not count. ${mentions}`;
const NOT_NAMED = "it names no such file";
const unnamed = (path, { why = NOT_NAMED, mentions = NO_MENTION } = {}) =>
	`--support ${path}: a file inside src is overlaid only when the slice's own approved contract names it (${why}). If the application does not use it, add "  - Test support: \`${path}\`" under the behavior whose test needs it, and have the contract approved again. ${mentions}`;

const refused = (envelope, why) => {
	expect(envelope.summary, JSON.stringify(envelope)).toBe(why);
	expect(envelope.verdict).toBe("broken");
	expect(envelope.data).toBe(null);
};
const taken = (envelope, path, note = noteOf(path)) => {
	expect(envelope.data?.support_overlaid, JSON.stringify(envelope)).toEqual([
		path,
	]);
	expect(envelope.data.support_notes).toEqual([note]);
	expect(envelope.diagnostics).toContain(note);
};

describe("a file in src is support only when the slice's own approved contract names it", () => {
	it(
		"is refused without the line and overlaid with it",
		() => {
			refused(overlay(sliceOf(), FAKE), unnamed(FAKE));
			const line = lineOf("src/other.ts", FAKE);
			taken(overlay(sliceOf({ line }), FAKE), FAKE);
		},
		TEST_TIMEOUT,
	);

	it(
		"the line counts only in the approved contract: not added since, in the Developer Context, in a fix contract or in prose",
		() => {
			const s = sliceOf();
			const line = lineOf(FAKE);
			const says = (why) => refused(overlay(s, FAKE), unnamed(FAKE, { why }));
			put(s.repo, SLICE, contract(line));
			says("the slice contract changed since it was approved");
			const bullet = `\n- **Behavior B2**: It is so.\n${EXAMPLE}${line}`;
			put(s.repo, SLICE, contract() + bullet);
			says(NOT_NAMED);
			put(s.repo, SLICE, `${contract()}\n### Test Contract: fix1\n${bullet}`);
			says(NOT_NAMED);
			const prose = (at) => `Test support: \`${FAKE}\`\n\n${at}`;
			approve(s.repo, contract().replace("## Write set\n", prose));
			says(NOT_NAMED);
			rmSync(join(s.repo, ".odin/evidence"), { recursive: true });
			put(s.repo, SLICE, contract(line));
			says("the slice contract has no approval");
		},
		TEST_TIMEOUT,
	);

	it(
		"a line under another contract of the document names nothing for this one",
		() => {
			const s = sliceOf();
			approve(s.repo, slices({ s1: "", s2: lineOf(FAKE) }), ["s1", "s2"]);
			const as = (...id) => odin(s, [...id, ...words(s, FAKE)]);
			refused(as("--slice", "s1"), unnamed(FAKE));
			taken(as("--slice", "s2"), FAKE);
			const why =
				"the slice file holds several contracts: name the slice's with --slice";
			refused(as(), unnamed(FAKE, { why }));
		},
		TEST_TIMEOUT,
	);

	it(
		"a fix round of the slice reads the slice's own contract",
		() => {
			const s = sliceOf({ line: lineOf(FAKE) });
			const fix = `\n### Test Contract: fix1\n\n- **Behavior B2**: It is so.\n${EXAMPLE}`;
			put(s.repo, SLICE, contract(lineOf(FAKE)) + fix);
			taken(odin(s, ["--slice", "fix1", ...words(s, FAKE)]), FAKE);
		},
		TEST_TIMEOUT,
	);

	it(
		"a path of the contract is from the repository's top, wherever the call runs",
		() => {
			const path = `web/${FAKE}`;
			const inWeb = ["--in", "web"];
			refused(
				overlay(sliceOf({ path, line: lineOf(FAKE) }), path, inWeb),
				unnamed(path),
			);
			const s = sliceOf({ path, line: lineOf(path) });
			taken(overlay(s, FAKE, inWeb), path);
		},
		TEST_TIMEOUT,
	);

	it(
		"an approval with no answer of the developer on record names nothing",
		() => {
			const s = sliceOf();
			put(s.repo, SLICE, contract(lineOf(FAKE)));
			rmSync(join(s.repo, ".git/odin"), { recursive: true });
			recordApproval(join(s.repo, SLICE), ["s1"], s.repo);
			expect(overlay(s, FAKE).summary).toContain(
				"no human answer is on record for the approval",
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"the helper on its own knows no contract, so it refuses",
		() => {
			const s = sliceOf({ line: lineOf(FAKE) });
			const run = runHelper(words(s, FAKE), s.repo);
			expect(run.status).toBe(2);
			const why =
				"no slice file tells which contract: name it with --slice-file";
			expect(run.stderr).toContain(unnamed(FAKE, { why }));
		},
		TEST_TIMEOUT,
	);
});

describe("the files that mention the name are listed, and decide nothing", () => {
	const twelve = Array.from({ length: 12 }, (_, i) => `src/m${i + 10}.ts`);
	it.each([
		[
			"any file but the tests and the file itself, by the whole word",
			FAKE,
			{
				"src/a.ts": 'import "./rates/fake";\n',
				"notes.md": "The fake one.\n",
				"src/b.ts": "const fakes = unfake;\n",
				"src/old.test.ts": 'import "./rates/fake";\n',
			},
			"notes.md, src/a.ts",
		],
		[
			"a name with several endings by its first part",
			"src/theme.css.ts",
			{ "src/a.ts": 'import "./theme.css";\n' },
			"src/a.ts",
		],
		[
			"an index file by its folder",
			"src/fakes/index.ts",
			{ "src/a.ts": 'import "./fakes";\n' },
			"src/a.ts",
		],
		[
			"a long list by its first ten and how many there are",
			FAKE,
			Object.fromEntries(twelve.map((path) => [path, "// fake\n"])),
			`${twelve.slice(0, 10).join(", ")} and 2 more (12 in all)`,
		],
	])(
		"%s",
		(_name, path, more, list) => {
			const mentions = `Mentioned in: ${list}`;
			refused(
				overlay(sliceOf({ path, more }), path),
				unnamed(path, { mentions }),
			);
			const s = sliceOf({ path, more, line: lineOf(path) });
			taken(overlay(s, path), path, noteOf(path, mentions));
		},
		TEST_TIMEOUT,
	);

	it.each([["src/shop/testing/carts.py"], ["src/shop/testing/__init__.py"]])(
		"Python: %s",
		(path) => {
			const test = "from shop.testing import carts\n";
			const more = { "src/shop/main.py": test };
			const mentions = "Mentioned in: src/shop/main.py";
			const s = sliceOf({ path, test, more });
			refused(overlay(s, path), unnamed(path, { mentions }));
		},
		TEST_TIMEOUT,
	);
});

describe("the note reaches the developer's decision", () => {
	it(
		"the proof record keeps it, with an empty list too",
		() => {
			const s = sliceOf({ line: lineOf(FAKE) });
			overlay(s, FAKE);
			const folder = join(s.repo, ".git/odin/proof");
			const [shard] = readdirSync(folder);
			expect(
				JSON.parse(readFileSync(join(folder, shard), "utf-8")).support_notes,
			).toEqual([noteOf(FAKE)]);
		},
		TEST_TIMEOUT,
	);

	it(
		"odin accept says it in its summary and in the question about a missing proof",
		() => {
			const note = noteOf(FAKE);
			const w = world(tempDir());
			const check = () =>
				accept(w.dir, "--check", S1, "--commit", w.Y).envelope;
			passedAt(w.dir, w.Y, on(w));
			expect(check().summary).not.toContain("test support");
			redAt(w.dir, w.Y, "B1", { ...on(w), support_notes: [note] });
			expect(check().data.decision).toBe("ready");
			expect(check().summary).toContain(note);
			expect(check().diagnostics).toContain(note);

			const half = world(tempDir());
			preflightAt(half.dir, half.Y, "uncertain", on(half));
			redAt(half.dir, half.Y, "B1", { ...on(half), support_notes: [note] });
			const call = [S1, "--commit", half.Y, "--unproven", "no database here"];
			const { data } = accept(half.dir, ...call).envelope;
			expect(data.question.question).toContain(note);
		},
		TEST_TIMEOUT,
	);

	it(
		"odin accept refuses a contract that got the line after its approval",
		() => {
			const w = world(tempDir());
			passedAt(w.dir, w.Y, on(w));
			const added = sliceText().replace(EXAMPLE, () => EXAMPLE + lineOf(FAKE));
			put(w.dir, S1, added);
			const { data } = accept(w.dir, "--check", S1, "--commit", w.Y).envelope;
			expect(data.decision).toBe("refused");
			expect(JSON.stringify(data)).toContain("Test support");
		},
		TEST_TIMEOUT,
	);
});

describe("with the real Vitest", () => {
	it(
		"a pin that needs the new fake runs at the base only once the contract names it",
		() => {
			const vitest = join(
				dirname(fileURLToPath(import.meta.url)),
				"../node_modules/vitest",
			);
			const test = `import { expect, it } from "vitest";\n${USES}it("B1: rates", () => { expect(rate).toBe(2); });\n`;
			const more = { "package.json": '{ "type": "module" }\n' };
			const pin = (line) => {
				const s = sliceOf({ test, more, line });
				put(s.repo, "node_modules/.keep", "");
				symlinkSync(vitest, join(s.repo, "node_modules/vitest"), "junction");
				return odin(s, [
					...["--expect", "green", "--commit", s.commit],
					...["--test", `${TEST}::B1: rates`, "--support", FAKE],
					...["--link", "node_modules", "--"],
					...["node", "node_modules/vitest/vitest.mjs", "run"],
					...["--reporter=junit", "--outputFile={report}", "{tests}"],
				]);
			};
			refused(pin(""), unnamed(FAKE));
			const envelope = pin(lineOf(FAKE));
			expect(envelope.verdict, JSON.stringify(envelope)).toBe("acceptable");
			taken(envelope, FAKE);
		},
		TEST_TIMEOUT,
	);
});
