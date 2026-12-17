// tests/earlier-proofs.test.mjs — cross-slice proof invalidation in the slice preflight
// (earlier-proofs.mjs): a later slice of a feature that deletes, renames away, skips or
// edits a test an earlier approved slice proved itself with is reported in
// `earlier_proofs`, as `lost` (always changes-required) or `touched` (changes-required
// until a `- Touches <slice-id>: <file> :: <test> — <reason>` line acknowledges it, then
// uncertain), each touched test with the `rerun` command that runs it green. Real
// temporary git repositories; the earlier slices are approved with approval.mjs.

import { execFileSync, spawnSync } from "node:child_process";
import {
	appendFileSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { recordApproval } from "../skills/_shared/approval.mjs";
import { rerunCommand } from "../skills/_shared/earlier-proofs.mjs";
import { realPath } from "../skills/_shared/real-path.mjs";
import { recordedTouches } from "../skills/_shared/slice-lines.mjs";
import { runPreflight } from "../skills/_shared/slice-preflight.mjs";
import { validate } from "./helpers/json-schema.ts";
import { scannerFacts } from "./helpers/scanner-facts.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HELPER = join(ROOT, "skills/_shared/slice-preflight.mjs");
const ODIN = join(ROOT, "bin/odin");
const TEST_TIMEOUT = scaled(120_000);

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});
const tempDir = () => {
	const dir = realPath(mkdtempSync(join(tmpdir(), "odin-earlier-")));
	dirs.push(dir);
	return dir;
};
const gitIn = (repo, ...args) =>
	execFileSync("git", args, {
		cwd: repo,
		encoding: "utf-8",
		stdio: ["ignore", "pipe", "ignore"],
	}).trim();
const put = (dir, path, text) => {
	mkdirSync(dirname(join(dir, path)), { recursive: true });
	writeFileSync(join(dir, path), text);
};
const read = (dir, path) => readFileSync(join(dir, path), "utf-8");
/** The words of a call line as a POSIX shell reads them (single quotes and `'\''`). */
const shellWordsOf = (line) =>
	[...line.matchAll(/(?:'[^']*'|\\.|[^\s'\\])+/g)].map(([word]) =>
		word.replace(/'([^']*)'|\\(.)/g, (_, quoted, escaped) => quoted ?? escaped),
	);

const FEATURE = ".odin/artifacts/features/demo/slices";
const FRONTMATTER = `---
date: d
author: a
commit: c
branch: b
repository: r
status: in-progress
---
`;
const sliceFile = (id, body, extra = "") => `${FRONTMATTER}# Slice ${id}

## Next Slice

${body}

### Test Contract: ${id}
${extra}
## Developer Context

- 2026-11-24: the developer approved ${id}.

## TDD Evidence (implement)

- ${id}: red, then green.
`;

const S1_CONTRACT = sliceFile(
	"S1",
	"S1 adds `tests/s1.test.mjs`, its tests titled by behavior ID.",
	"- **Behavior B1**: s1 does a thing.\n  - Expected red: none — pin\n",
);
const S2_CONTRACT = sliceFile(
	"S2",
	"S2 hardens input checks.",
	[
		"- **Behavior B3**: rejects bad input.",
		"  - Test: `B3: rejects bad input` -> `tests/s2.test.mjs`",
		"  - Expected red: none — pin",
		"- **Behavior B4**: the Python check rejects bad input.",
		"  - Test: `test_b3_rejects` in `tests/test_s2.py`",
		"  - Expected red: none — pin",
		"- **Behavior B6**: the whole suite file.",
		"  - Test: `tests/s2-whole.test.mjs`",
		"  - Expected red: none — pin",
		"- **Behavior B7**: a quoted title.",
		'  - Test: `B7: it\'s "quoted"` -> `tests/s2.test.mjs`',
		"  - Expected red: none — pin",
		"",
	].join("\n"),
);
const S3_CONTRACT = sliceFile(
	"S3",
	"S3 adds its own suite.",
	"- **Behavior B1**: s3 does its thing.\n  - Test: `B1: s3 thing` -> `tests/s3.test.mjs`\n  - Expected red: none — pin\n",
);

const S2_JS = `import { expect, it } from "vitest";

it("B3: rejects bad input", () => {
	expect(check("bad")).toBe(false);
	expect(check("worse")).toBe(false);
});

it("B5: keeps other", () => {
	expect(1).toBe(1);
});

it("B7: it's \\"quoted\\"", () => {
	expect(2).toBe(2);
});
`;
const S2_PY = `import pytest


def test_b3_rejects():
    assert check("bad") is False


def test_other():
    assert True
`;
const BASE_FILES = {
	"tests/s1.test.mjs":
		'it("B1: s1 does a thing", () => {\n\texpect(1).toBe(1);\n});\n',
	"tests/other.test.mjs":
		'it("B1: other thing", () => {\n\texpect(2).toBe(2);\n});\n',
	"tests/s2.test.mjs": S2_JS,
	"tests/test_s2.py": S2_PY,
	"tests/s2-whole.test.mjs": 'it("whole", () => {\n\texpect(3).toBe(3);\n});\n',
};

const CART_PY = `import pytest


class TestCart:
    def test_b1_foo(self):
        assert 1 == 1

    def test_other(self):
        assert True
`;
const CART_TESTED = sliceFile(
	"S2",
	"S2 adds the cart suite.",
	"- **Behavior B1**: cart foo.\n  - Test: `test_b1_foo` in `tests/test_cart.py`\n  - Expected red: none — pin\n",
);
const CART_UNTESTED = sliceFile(
	"S2",
	"S2 adds `tests/test_cart.py`, its tests named by behavior ID.",
	"- **Behavior B1**: cart foo.\n  - Expected red: none — pin\n",
);
const THREE_SLICES = {
	"01-s1.md": S1_CONTRACT,
	"02-s2.md": S2_CONTRACT,
	"03-s3.md": S3_CONTRACT,
};

/** Replace `from` with `to` in the repository file `path`; throws when absent. */
const edit = (repo, path, from, to) => {
	const text = read(repo, path);
	if (!text.includes(from)) throw new Error(`fixture: ${from} not in ${path}`);
	put(repo, path, text.replace(from, to));
};

/** A feature repository: earlier slices' tests at the base, the candidate adding S3's
    suite after `mutate(repo)`, and the slice files `slices` (file name -> text) on disk,
    each named in `approve` recorded as approved. `.odin/` stays out of git. */
const feature = ({
	mutate = () => {},
	slices = {
		"01-s1.md": S1_CONTRACT,
		"02-s2.md": S2_CONTRACT,
		"03-s3.md": S3_CONTRACT,
	},
	approve = ["01-s1.md", "02-s2.md"],
	current = "03-s3.md",
	extraBase = {},
	beforeBase,
} = {}) => {
	const repo = tempDir();
	const git = (...args) => gitIn(repo, ...args);
	git("init", "-q", "-b", "main");
	git("config", "user.email", "p@example.invalid");
	git("config", "user.name", "p");
	git("config", "core.autocrlf", "false");
	put(repo, ".git/info/exclude", ".odin/\n");
	for (const [path, text] of Object.entries({ ...BASE_FILES, ...extraBase }))
		put(repo, path, text);
	git("add", "-A");
	git("commit", "-q", "-m", "earlier slices");
	if (beforeBase) {
		beforeBase(git);
		git("commit", "-q", "-m", "a later slice");
	}
	const base = git("rev-parse", "HEAD");
	put(repo, "tests/s3.test.mjs", 'it("B1: s3 thing", () => {});\n');
	mutate(repo);
	git("add", "-A");
	git("commit", "-q", "-m", "S3");
	const candidate = git("rev-parse", "HEAD");
	for (const [name, text] of Object.entries(slices))
		put(repo, `${FEATURE}/${name}`, text);
	for (const name of approve) {
		const id = /^\d+-(.*)\.md$/.exec(name)[1].toUpperCase();
		const r = recordApproval(join(repo, FEATURE, name), [id], repo);
		if (r.decision !== "recorded")
			throw new Error(`fixture: ${name} not approved: ${r.errors}`);
	}
	const path = join(repo, FEATURE, current);
	const preflight = ({ slice, evidence, facts } = {}) =>
		runPreflight({
			artifact: path,
			slice: slice ?? /^\d+-(.*)\.md$/.exec(current)[1].toUpperCase(),
			base,
			candidate,
			evidence,
			cwd: repo,
			// Python files are read by a session answered from the text scanner, so no
			// outcome here turns on whether this machine has Python.
			facts: facts ?? scannerFacts(repo, tempDir()).facts,
		});
	return { repo, base, candidate, path, preflight };
};

describe("B6: one interpreter call for every Python file the preflight asks about", () => {
	it("the slice's own changed test and an earlier slice's unchanged one share one call", () => {
		const S3_PY = sliceFile(
			"S3",
			"S3 adds its Python suite.",
			"- **Behavior B1**: s3 does its thing.\n  - Test: `test_b1_s3` in `tests/test_s3.py`\n  - Expected red: none — pin\n",
		);
		const OWN_PY = "def test_b1_s3():\n    assert True\n";
		const UNRELATED = "def test_elsewhere():\n    assert 'unrelated'\n";
		const f = feature({
			mutate: (r) => put(r, "tests/test_s3.py", OWN_PY),
			slices: { ...THREE_SLICES, "03-s3.md": S3_PY },
			extraBase: { "lib/tests/test_unrelated.py": UNRELATED },
		});
		const scanner = scannerFacts(f.repo);
		try {
			const r = f.preflight({ facts: scanner.facts });
			expect(r.findings).toEqual([]);
			expect(scanner.calls).toHaveLength(1);
			expect(scanner.calls[0]).toEqual(expect.arrayContaining([OWN_PY, S2_PY]));
			// A test file no slice names and the slice did not change is never sent.
			expect(scanner.calls[0]).not.toContain(UNRELATED);
		} finally {
			scanner.remove();
		}
	});

	it("an earlier test file a later slice renamed, unedited, is in that one call too", () => {
		const S3_PY = sliceFile(
			"S3",
			"S3 adds its Python suite.",
			"- **Behavior B1**: s3 does its thing.\n  - Test: `test_b1_s3` in `tests/test_s3.py`\n  - Expected red: none — pin\n",
		);
		const OWN_PY = "def test_b1_s3():\n    assert True\n";
		const f = feature({
			beforeBase: (git) =>
				git("mv", "tests/test_s2.py", "tests/test_s2_moved.py"),
			mutate: (r) => put(r, "tests/test_s3.py", OWN_PY),
			slices: { ...THREE_SLICES, "03-s3.md": S3_PY },
		});
		const scanner = scannerFacts(f.repo);
		try {
			const r = f.preflight({ facts: scanner.facts });
			expect(r.diagnostics).toContain(
				"earlier proof followed rename: tests/test_s2.py → tests/test_s2_moved.py",
			);
			expect(scanner.calls).toHaveLength(1);
			expect(scanner.calls[0]).toEqual(expect.arrayContaining([OWN_PY, S2_PY]));
		} finally {
			scanner.remove();
		}
	});
});

// A4: a Slice 0 pin-first prep refactor whose characterization test is a refactor pin,
// and the Slice 1 that builds on it.
const S0_PIN_TEST =
	'it("B1: parses a line", () => {\n\texpect(parse("a,b")).toEqual(["a", "b"]);\n});\n';
const S0_REFACTOR = sliceFile(
	"S0",
	"S0 restructures the parser behind a characterization test.",
	"- **Behavior B1**: parsing is unchanged.\n  - Test: `B1: parses a line` -> `tests/s0.test.mjs`\n  - Expected red: none — refactor pin\n",
);
const S1_AFTER_PIN = sliceFile(
	"S1",
	"S1 adds its own suite.",
	"- **Behavior B2**: s1 thing.\n  - Test: `B1: s3 thing` -> `tests/s3.test.mjs`\n",
);

/** A feature whose approved Slice 0 refactor-pins `tests/s0.test.mjs`, the current Slice 1
    applying `mutate`. */
const afterRefactorPin = (mutate) =>
	feature({
		mutate,
		slices: { "00-s0.md": S0_REFACTOR, "01-s1.md": S1_AFTER_PIN },
		approve: ["00-s0.md"],
		current: "01-s1.md",
		extraBase: { "tests/s0.test.mjs": S0_PIN_TEST },
	});

describe("A4: a Slice 0 refactor pin is an earlier proof of Slice 1", () => {
	it(
		"Slice 1 editing the pinned test touches it",
		() => {
			const f = afterRefactorPin((repo) =>
				edit(repo, "tests/s0.test.mjs", '["a", "b"]', '["a", "c"]'),
			);
			const r = f.preflight();
			expect(r.earlierProofs).toEqual([
				{
					slice: "S0",
					file: "tests/s0.test.mjs",
					test: "B1: parses a line",
					state: "touched",
					acknowledged: false,
					rerun: "vitest run tests/s0.test.mjs -t 'B1: parses a line'",
				},
			]);
			expect(r.findings).toContain(
				"earlier-proof-touched: S0 tests/s0.test.mjs :: B1: parses a line (no Touches line)",
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"Slice 1 deleting the pinned test loses it",
		() => {
			const f = afterRefactorPin((repo) =>
				rmSync(join(repo, "tests/s0.test.mjs")),
			);
			const r = f.preflight();
			expect(r.earlierProofs).toEqual([
				{
					slice: "S0",
					file: "tests/s0.test.mjs",
					test: "B1: parses a line",
					state: "lost",
				},
			]);
			expect(r.outcome).toBe("findings");
			expect(r.findings).toContain(
				"earlier-proof-lost: S0 tests/s0.test.mjs :: B1: parses a line",
			);
		},
		TEST_TIMEOUT,
	);
});

const B3_EDIT = ['expect(check("worse")).toBe(false);', "expect(1).toBe(1);"];
const editB3 = (repo) => edit(repo, "tests/s2.test.mjs", ...B3_EDIT);

describe("earlier proofs: what a later slice does to an earlier slice's tests", () => {
	it(
		"(1)(13) editing the body of S2's B3 test is touched, unacknowledged: findings",
		() => {
			const f = feature({ mutate: editB3 });
			const r = f.preflight();
			expect(r.earlierProofs).toEqual([
				{
					slice: "S2",
					file: "tests/s2.test.mjs",
					test: "B3: rejects bad input",
					state: "touched",
					acknowledged: false,
					rerun: "vitest run tests/s2.test.mjs -t 'B3: rejects bad input'",
				},
			]);
			expect(r.outcome).toBe("findings");
			expect(r.findings).toContain(
				"earlier-proof-touched: S2 tests/s2.test.mjs :: B3: rejects bad input (no Touches line)",
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"(2) deleting S2's test file loses every test S2 named in it",
		() => {
			const f = feature({
				mutate: (repo) => rmSync(join(repo, "tests/s2.test.mjs")),
			});
			const r = f.preflight();
			expect(r.earlierProofs).toEqual([
				{
					slice: "S2",
					file: "tests/s2.test.mjs",
					test: "B3: rejects bad input",
					state: "lost",
				},
				{
					slice: "S2",
					file: "tests/s2.test.mjs",
					test: 'B7: it\'s "quoted"',
					state: "lost",
				},
			]);
			expect(r.outcome).toBe("findings");
			expect(r.findings).toContain(
				"earlier-proof-lost: S2 tests/s2.test.mjs :: B3: rejects bad input",
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"(3) renaming the title B3: to B3b: loses the test",
		() => {
			const f = feature({
				mutate: (repo) =>
					edit(repo, "tests/s2.test.mjs", '"B3: rejects', '"B3b: rejects'),
			});
			expect(f.preflight().earlierProofs).toEqual([
				expect.objectContaining({
					test: "B3: rejects bad input",
					state: "lost",
				}),
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"(4) adding a new test to the same file is nothing",
		() => {
			const f = feature({
				mutate: (repo) =>
					appendFileSync(
						join(repo, "tests/s2.test.mjs"),
						'\nit("B9: new", () => {\n\texpect(9).toBe(9);\n});\n',
					),
			});
			const r = f.preflight();
			expect(r.earlierProofs).toEqual([]);
			expect(r.outcome).toBe("clean");
		},
		TEST_TIMEOUT,
	);

	it(
		"a hunk elsewhere in the file and a test that only moved are nothing",
		() => {
			const f = feature({
				mutate: (repo) => {
					const moved = S2_JS.replace(
						'it("B3: rejects bad input", () => {\n\texpect(check("bad")).toBe(false);\n\texpect(check("worse")).toBe(false);\n});\n\n',
						"",
					).replace(
						'it("B7:',
						'it("B3: rejects bad input", () => {\n\texpect(check("bad")).toBe(false);\n\texpect(check("worse")).toBe(false);\n});\n\nit("B7:',
					);
					put(repo, "tests/s2.test.mjs", moved.replace("toBe(1)", "toBe(11)"));
				},
			});
			expect(f.preflight().earlierProofs).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it(
		"(5) an unapproved earlier slice owns nothing, silently",
		() => {
			const f = feature({ mutate: editB3, approve: ["01-s1.md"] });
			const r = f.preflight();
			expect(r.earlierProofs).toEqual([]);
			expect(r.outcome).toBe("clean");
			expect(r.diagnostics.filter((d) => d.includes("02-s2"))).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it(
		"(6) an earlier slice whose approval reopens is a diagnostic only",
		() => {
			const f = feature({ mutate: editB3 });
			const s2 = join(f.path, "..", "02-s2.md");
			writeFileSync(
				s2,
				readFileSync(s2, "utf-8").replace(
					"rejects bad input.",
					"rejects all input.",
				),
			);
			const r = f.preflight();
			expect(r.earlierProofs).toEqual([]);
			expect(r.outcome).toBe("clean");
			expect(r.diagnostics).toContain(
				`earlier slice ${FEATURE}/02-s2.md skipped (reopens)`,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"(7) a Python test body edit is touched, with a pytest rerun",
		() => {
			const f = feature({
				mutate: (repo) =>
					edit(repo, "tests/test_s2.py", 'check("bad") is False', "True"),
			});
			expect(f.preflight().earlierProofs).toEqual([
				{
					slice: "S2",
					file: "tests/test_s2.py",
					test: "test_b3_rejects",
					state: "touched",
					acknowledged: false,
					rerun: "pytest tests/test_s2.py::test_b3_rejects",
				},
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a Python decorator added above the test counts as touching it",
		() => {
			const f = feature({
				mutate: (repo) =>
					edit(
						repo,
						"tests/test_s2.py",
						"def test_b3_rejects",
						"@pytest.mark.slow\ndef test_b3_rejects",
					),
			});
			expect(f.preflight().earlierProofs).toEqual([
				expect.objectContaining({ test: "test_b3_rejects", state: "touched" }),
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"an edit to the body of a Python test with a multi-line def header touches it",
		() => {
			const f = feature({
				extraBase: {
					"tests/test_s2.py":
						'def test_b3_rejects(\n    x="bad",\n):\n    assert check(x) is False\n    assert check("worse") is False\n',
				},
				mutate: (repo) =>
					edit(repo, "tests/test_s2.py", 'check("worse") is False', "True"),
			});
			expect(f.preflight().earlierProofs).toEqual([
				expect.objectContaining({ test: "test_b3_rejects", state: "touched" }),
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a console.log carrying the title never masks the earlier test skipped beside it",
		() => {
			const f = feature({
				mutate: (repo) =>
					edit(
						repo,
						"tests/s2.test.mjs",
						'it("B3:',
						'console.log("B3: rejects bad input");\nit.skip("B3:',
					),
			});
			expect(f.preflight().earlierProofs).toEqual([
				expect.objectContaining({
					test: "B3: rejects bad input",
					state: "lost",
				}),
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"(8) an acknowledged touch is partial with its rerun, never a re-proof line",
		() => {
			const f = feature({ mutate: editB3 });
			appendFileSync(
				f.path,
				"\n- Touches S2: tests/s2.test.mjs :: B3: rejects bad input — the second check moved to B5.\n",
			);
			const r = f.preflight();
			expect(r.earlierProofs).toEqual([
				expect.objectContaining({
					state: "touched",
					acknowledged: true,
					rerun: "vitest run tests/s2.test.mjs -t 'B3: rejects bad input'",
				}),
			]);
			expect(r.outcome).toBe("partial");
			expect(r.findings).toEqual([]);
			expect(r.reprove.join("\n")).not.toContain("s2.test.mjs");
		},
		TEST_TIMEOUT,
	);

	it.each([
		["the slice file's TDD Evidence", "slice"],
		["an --evidence file", "evidence"],
	])(
		"a Touches line inside a code fence in %s acknowledges nothing",
		(_name, where) => {
			const f = feature({ mutate: editB3 });
			const fenced =
				"\n```text\n- Touches S2: tests/s2.test.mjs :: B3: rejects bad input — an example only.\n```\n";
			if (where === "slice") appendFileSync(f.path, fenced);
			else put(f.repo, "evidence.log", `green at ${f.candidate}\n${fenced}`);
			const r = f.preflight(
				where === "slice" ? {} : { evidence: ["evidence.log"] },
			);
			expect(r.earlierProofs[0]).toMatchObject({ acknowledged: false });
			expect(r.outcome).toBe("findings");
		},
		TEST_TIMEOUT,
	);

	it(
		"an acknowledgement in an --evidence file counts, and -- separates like an em dash",
		() => {
			const f = feature({ mutate: editB3 });
			put(
				f.repo,
				"evidence.log",
				`green at ${f.candidate}\n- Touches S2: tests/s2.test.mjs :: B3: rejects bad input -- split in two.\n`,
			);
			const r = f.preflight({ evidence: ["evidence.log"] });
			expect(r.earlierProofs[0]).toMatchObject({ acknowledged: true });
			expect(r.outcome).toBe("partial");
		},
		TEST_TIMEOUT,
	);

	it(
		"an acknowledgement with no reason, or outside TDD Evidence, does not count",
		() => {
			const f = feature({ mutate: editB3 });
			const text = readFileSync(f.path, "utf-8");
			const misplaced = text.replace(
				"## Developer Context\n",
				"## Developer Context\n\n- Touches S2: tests/s2.test.mjs :: B3: rejects bad input — said in the wrong place.\n",
			);
			writeFileSync(
				f.path,
				`${misplaced}\n- Touches S2: tests/s2.test.mjs :: B3: rejects bad input — \n`,
			);
			const r = f.preflight();
			expect(r.earlierProofs[0]).toMatchObject({ acknowledged: false });
			expect(r.outcome).toBe("findings");
		},
		TEST_TIMEOUT,
	);

	it(
		"an acknowledgement never waives a lost test",
		() => {
			const f = feature({
				mutate: (repo) =>
					edit(repo, "tests/s2.test.mjs", '"B3: rejects', '"B3b: rejects'),
			});
			appendFileSync(
				f.path,
				"\n- Touches S2: tests/s2.test.mjs :: B3: rejects bad input — renamed.\n",
			);
			const r = f.preflight();
			expect(r.earlierProofs[0]).toMatchObject({ state: "lost" });
			expect(r.outcome).toBe("findings");
		},
		TEST_TIMEOUT,
	);

	it(
		"a whole-file test is touched by any change to its file, acknowledged by file",
		() => {
			const f = feature({
				mutate: (repo) =>
					appendFileSync(join(repo, "tests/s2-whole.test.mjs"), "// more\n"),
			});
			appendFileSync(
				f.path,
				"\n- Touches S2: tests/s2-whole.test.mjs — a comment only.\n",
			);
			const r = f.preflight();
			expect(r.earlierProofs).toEqual([
				{
					slice: "S2",
					file: "tests/s2-whole.test.mjs",
					state: "touched",
					acknowledged: true,
					rerun: "vitest run tests/s2-whole.test.mjs",
				},
			]);
			expect(r.outcome).toBe("partial");
		},
		TEST_TIMEOUT,
	);

	it(
		"(9) a flat brief has no feature slices: a diagnostic, no effect",
		() => {
			const f = feature({ mutate: editB3 });
			const brief = join(f.repo, ".odin/artifacts/designs/flat.md");
			put(f.repo, ".odin/artifacts/designs/flat.md", S3_CONTRACT);
			const r = runPreflight({
				artifact: brief,
				slice: "S3",
				base: f.base,
				candidate: f.candidate,
				cwd: f.repo,
			});
			expect(r.earlierProofs).toEqual([]);
			expect(r.outcome).toBe("clean");
			expect(r.diagnostics).toContain(
				"earlier proofs: no feature slices (not a slices/NN-*.md file)",
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"(10) earlier slices are ordered by number, not text: 9 comes before 10",
		() => {
			const s9 = sliceFile(
				"S9",
				"S9 hardens input checks.",
				"- **Behavior B3**: rejects bad input.\n  - Test: `B3: rejects bad input` -> `tests/s2.test.mjs`\n  - Expected red: none — pin\n",
			);
			const f = feature({
				mutate: editB3,
				slices: {
					"01-s1.md": S1_CONTRACT,
					"9-s9.md": s9,
					"10-s10.md": S3_CONTRACT.replaceAll("S3", "S10"),
					"11-s11.md": S2_CONTRACT.replaceAll("S2", "S11"),
				},
				approve: ["01-s1.md", "9-s9.md", "11-s11.md"],
				current: "10-s10.md",
			});
			expect(f.preflight().earlierProofs).toEqual([
				expect.objectContaining({ slice: "S9", state: "touched" }),
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"(11) a behavior without Test lines is tracked in the files its slice names, only there",
		() => {
			const onlyOther = feature({
				mutate: (repo) =>
					edit(repo, "tests/other.test.mjs", "toBe(2)", "toBe(22)"),
			});
			expect(onlyOther.preflight().earlierProofs).toEqual([]);
			const own = feature({
				mutate: (repo) =>
					edit(repo, "tests/s1.test.mjs", "toBe(1)", "toBe(11)"),
			});
			expect(own.preflight().earlierProofs).toEqual([
				expect.objectContaining({
					slice: "S1",
					file: "tests/s1.test.mjs",
					test: "B1: s1 does a thing",
					state: "touched",
				}),
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a behavior with neither Test lines nor a named test file is a diagnostic, never silent",
		() => {
			const f = feature({
				slices: {
					"01-s1.md": S1_CONTRACT.replace(
						"adds `tests/s1.test.mjs`",
						"adds a suite",
					),
					"03-s3.md": S3_CONTRACT,
				},
				approve: ["01-s1.md"],
			});
			expect(f.preflight().diagnostics).toContain(
				"earlier proof for S1 (B1) has no named test file to track",
			);
		},
		TEST_TIMEOUT,
	);

	it.each([
		["it.skip", (r) => edit(r, "tests/s2.test.mjs", 'it("B3:', 'it.skip("B3:')],
		["xit", (r) => edit(r, "tests/s2.test.mjs", 'it("B3:', 'xit("B3:')],
		[
			"test.todo",
			(r) => edit(r, "tests/s2.test.mjs", 'it("B3:', 'test.todo("B3:'),
		],
		[
			"describe.skip around it",
			(r) =>
				edit(
					r,
					"tests/s2.test.mjs",
					'it("B3: rejects bad input", () => {\n\texpect(check("bad")).toBe(false);\n\texpect(check("worse")).toBe(false);\n});',
					'describe.skip("group", () => {\nit("B3: rejects bad input", () => {\n\texpect(check("bad")).toBe(false);\n\texpect(check("worse")).toBe(false);\n});\n});',
				),
		],
		[
			"it.skipIf(cond)",
			(r) =>
				edit(
					r,
					"tests/s2.test.mjs",
					'it("B3:',
					'it.skipIf(process.env.CI)("B3:',
				),
		],
		[
			"test.runIf(cond)",
			(r) =>
				edit(
					r,
					"tests/s2.test.mjs",
					'it("B3:',
					'test.runIf(process.env.CI)("B3:',
				),
		],
		[
			"describe.skipIf(cond) around it",
			(r) =>
				edit(
					r,
					"tests/s2.test.mjs",
					'it("B3: rejects bad input", () => {\n\texpect(check("bad")).toBe(false);\n\texpect(check("worse")).toBe(false);\n});',
					'describe.skipIf(process.env.CI)("group", () => {\nit("B3: rejects bad input", () => {\n\texpect(check("bad")).toBe(false);\n\texpect(check("worse")).toBe(false);\n});\n});',
				),
		],
		[
			"// comments",
			(r) =>
				edit(
					r,
					"tests/s2.test.mjs",
					'it("B3: rejects bad input", () => {\n\texpect(check("bad")).toBe(false);\n\texpect(check("worse")).toBe(false);\n});',
					'// it("B3: rejects bad input", () => {\n// \texpect(check("bad")).toBe(false);\n// \texpect(check("worse")).toBe(false);\n// });',
				),
		],
		[
			"a /* */ comment",
			(r) =>
				edit(
					r,
					"tests/s2.test.mjs",
					'it("B3: rejects bad input", () => {\n\texpect(check("bad")).toBe(false);\n\texpect(check("worse")).toBe(false);\n});',
					'/*\nit("B3: rejects bad input", () => {\n\texpect(check("bad")).toBe(false);\n\texpect(check("worse")).toBe(false);\n});\n*/',
				),
		],
	])(
		"(12) a test skipped or commented out by %s is lost",
		(_, mutate) => {
			const f = feature({ mutate });
			expect(f.preflight().earlierProofs).toEqual([
				expect.objectContaining({
					test: "B3: rejects bad input",
					state: "lost",
				}),
			]);
		},
		TEST_TIMEOUT,
	);

	it.each([
		"@pytest.mark.skip",
		'@pytest.mark.skipif(True, reason="x")',
		"@pytest.mark.xfail",
	])(
		"(12) a Python test under %s is lost",
		(decorator) => {
			const f = feature({
				mutate: (r) =>
					edit(
						r,
						"tests/test_s2.py",
						"def test_b3_rejects",
						`${decorator}\ndef test_b3_rejects`,
					),
			});
			expect(f.preflight().earlierProofs).toEqual([
				expect.objectContaining({ test: "test_b3_rejects", state: "lost" }),
			]);
		},
		TEST_TIMEOUT,
	);

	it.each([
		["a module pytestmark", 'pytestmark = pytest.mark.skip(reason="x")\n'],
		[
			"a multi-line module pytestmark list",
			'pytestmark = [\n    pytest.mark.slow,\n    pytest.mark.skipif(True, reason="x"),\n]\n',
		],
	])(
		"(12) a Python test under %s that skips is lost",
		(_, mark) => {
			const f = feature({
				mutate: (r) =>
					edit(
						r,
						"tests/test_s2.py",
						"import pytest\n",
						`import pytest\n${mark}`,
					),
			});
			expect(f.preflight().earlierProofs).toEqual([
				expect.objectContaining({ test: "test_b3_rejects", state: "lost" }),
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a module pytestmark that only marks slow is nothing",
		() => {
			const f = feature({
				mutate: (r) =>
					edit(
						r,
						"tests/test_s2.py",
						"import pytest\n",
						"import pytest\npytestmark = [pytest.mark.slow]\n",
					),
			});
			expect(f.preflight().earlierProofs).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it.each([
		[
			"a @pytest.mark.skip class decorator",
			"class TestCart:",
			'@pytest.mark.skip(reason="x")\nclass TestCart:',
		],
		[
			"a class-level pytestmark",
			"class TestCart:\n",
			"class TestCart:\n    pytestmark = pytest.mark.xfail\n\n",
		],
	])(
		"(12) a Python class method under %s is lost",
		(_, from, to) => {
			const f = feature({
				extraBase: { "tests/test_cart.py": CART_PY },
				slices: { ...THREE_SLICES, "02-s2.md": CART_TESTED },
				mutate: (r) => edit(r, "tests/test_cart.py", from, to),
			});
			expect(f.preflight().earlierProofs).toEqual([
				expect.objectContaining({
					test: "TestCart::test_b1_foo",
					state: "lost",
				}),
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a Python class method of a behavior with no Test line is tracked by its node id",
		() => {
			const cart = (mutate) =>
				feature({
					extraBase: { "tests/test_cart.py": CART_PY },
					slices: { ...THREE_SLICES, "02-s2.md": CART_UNTESTED },
					mutate,
				}).preflight();
			const edited = cart((r) =>
				edit(r, "tests/test_cart.py", "assert 1 == 1", "assert 2 == 2"),
			);
			expect(edited.earlierProofs).toEqual([
				{
					slice: "S2",
					file: "tests/test_cart.py",
					test: "TestCart::test_b1_foo",
					state: "touched",
					acknowledged: false,
					rerun: "pytest tests/test_cart.py::TestCart::test_b1_foo",
				},
			]);
			expect(
				edited.diagnostics.filter((d) => d.includes("already absent")),
			).toEqual([]);
			const deleted = cart((r) =>
				edit(
					r,
					"tests/test_cart.py",
					"    def test_b1_foo(self):\n        assert 1 == 1\n\n",
					"",
				),
			);
			expect(deleted.earlierProofs).toEqual([
				expect.objectContaining({
					test: "TestCart::test_b1_foo",
					state: "lost",
				}),
			]);
		},
		TEST_TIMEOUT,
	);

	const RUNIF_B3 = 'it.runIf(process.env.CI)("B3:';
	const UNRELATED_JS = (r) =>
		appendFileSync(
			join(r, "tests/s2.test.mjs"),
			'\nit("B9: new", () => {\n\texpect(9).toBe(9);\n});\n',
		);
	const UNRELATED_PY = (r) =>
		appendFileSync(
			join(r, "tests/test_s2.py"),
			"\n\ndef test_new():\n    assert True\n",
		);
	const gatedJs = (head) => ({
		"tests/s2.test.mjs": S2_JS.replace('it("B3:', head),
	});

	it.each([
		["it.runIf(cond)", gatedJs(RUNIF_B3), UNRELATED_JS],
		['it.skip("B3")', gatedJs('it.skip("B3:'), UNRELATED_JS],
		[
			"@pytest.mark.skipif",
			{
				"tests/test_s2.py": S2_PY.replace(
					"def test_b3_rejects",
					'@pytest.mark.skipif(True, reason="x")\ndef test_b3_rejects',
				),
			},
			UNRELATED_PY,
		],
		[
			"a module pytestmark skipif",
			{
				"tests/test_s2.py": S2_PY.replace(
					"import pytest\n",
					'import pytest\npytestmark = pytest.mark.skipif(True, reason="x")\n',
				),
			},
			UNRELATED_PY,
		],
	])(
		"a test already gated by %s at base, with an unrelated test added, is nothing",
		(_, extraBase, mutate) => {
			const f = feature({ extraBase, mutate });
			expect(f.preflight().earlierProofs).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a test gated by runIf at base: made unconditional skip is lost, its body edited is touched",
		() => {
			const extraBase = gatedJs(RUNIF_B3);
			const skipped = feature({
				extraBase,
				mutate: (r) => edit(r, "tests/s2.test.mjs", RUNIF_B3, 'it.skip("B3:'),
			});
			expect(skipped.preflight().earlierProofs).toEqual([
				expect.objectContaining({
					test: "B3: rejects bad input",
					state: "lost",
				}),
			]);
			const edited = feature({ extraBase, mutate: editB3 });
			expect(edited.preflight().earlierProofs).toEqual([
				expect.objectContaining({
					test: "B3: rejects bad input",
					state: "touched",
				}),
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a live test made conditional with it.runIf is lost",
		() => {
			const f = feature({
				mutate: (r) => edit(r, "tests/s2.test.mjs", 'it("B3:', RUNIF_B3),
			});
			expect(f.preflight().earlierProofs).toEqual([
				expect.objectContaining({
					test: "B3: rejects bad input",
					state: "lost",
				}),
			]);
		},
		TEST_TIMEOUT,
	);

	it.each([["docs/s2.bak"], ["src/s2.mjs"]])(
		"a test file renamed unchanged to %s, not a test file, is lost",
		(target) => {
			const f = feature({
				mutate: (repo) => {
					mkdirSync(dirname(join(repo, target)), { recursive: true });
					renameSync(join(repo, "tests/s2.test.mjs"), join(repo, target));
				},
			});
			expect(f.preflight().earlierProofs).toEqual([
				expect.objectContaining({
					test: "B3: rejects bad input",
					state: "lost",
				}),
				expect.objectContaining({ test: 'B7: it\'s "quoted"', state: "lost" }),
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"(14) a fix round protects the owning slice's own tests",
		() => {
			const fix = `\n#### Test Contract: fix1\n- **Behavior F1**: s3 rejects more (finding Q1).\n  - Test: \`B1: s3 thing\` -> \`tests/s3.test.mjs\`\n  - Expected red: none — pin\n`;
			const f = feature({
				mutate: editB3,
				slices: { "01-s1.md": S1_CONTRACT, "02-s2.md": S2_CONTRACT },
				approve: ["01-s1.md", "02-s2.md"],
				current: "02-s2.md",
			});
			expect(f.preflight().earlierProofs).toEqual([]);
			writeFileSync(
				f.path,
				readFileSync(f.path, "utf-8").replace(
					"- 2026-11-24: the developer approved S2.\n",
					`- 2026-11-24: the developer approved S2.\n- 2026-11-25: fix round fix1 agreed.\n${fix}`,
				),
			);
			expect(f.preflight({ slice: "fix1" }).earlierProofs).toEqual([
				expect.objectContaining({
					slice: "S2",
					test: "B3: rejects bad input",
					state: "touched",
				}),
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"(15) a git rename with the test unchanged is nothing; with its body edited, touched with new_file",
		() => {
			const moved = (body) => (repo) => {
				renameSync(
					join(repo, "tests/s2.test.mjs"),
					join(repo, "tests/s2-renamed.test.mjs"),
				);
				if (body) edit(repo, "tests/s2-renamed.test.mjs", ...B3_EDIT);
			};
			expect(
				feature({ mutate: moved(false) }).preflight().earlierProofs,
			).toEqual([]);
			expect(
				feature({ mutate: moved(true) }).preflight().earlierProofs,
			).toEqual([
				{
					slice: "S2",
					file: "tests/s2.test.mjs",
					test: "B3: rejects bad input",
					state: "touched",
					new_file: "tests/s2-renamed.test.mjs",
					acknowledged: false,
					rerun:
						"vitest run tests/s2-renamed.test.mjs -t 'B3: rejects bad input'",
				},
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"(16) a tampered earlier approval is a broken call",
		() => {
			const f = feature({ mutate: editB3 });
			const dir = join(f.repo, ".odin/evidence/features/demo/slices/02-s2");
			const copy = readdirSync(dir).find((n) => n.endsWith(".md"));
			appendFileSync(join(dir, copy), "tampered\n");
			expect(() => f.preflight()).toThrow(/file_sha256 mismatch/);
			const res = spawnSync(
				process.execPath,
				[
					ODIN,
					"preflight",
					"--slice-file",
					f.path,
					"--base",
					f.base,
					"--candidate",
					f.candidate,
				],
				{ cwd: f.repo, encoding: "utf-8" },
			);
			expect(res.status).toBe(2);
			expect(JSON.parse(res.stdout)).toMatchObject({
				status: "broken",
				verdict: "broken",
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"a proof file already absent at the base is a diagnostic, no blame on this slice",
		() => {
			const f = feature({
				mutate: editB3,
				slices: {
					"02-s2.md": S2_CONTRACT.replace(
						"`tests/s2-whole.test.mjs`",
						"`tests/gone.test.mjs`",
					),
					"03-s3.md": S3_CONTRACT,
				},
				approve: ["02-s2.md"],
			});
			const r = f.preflight();
			expect(r.diagnostics).toContain(
				"earlier proof already absent at base: S2 tests/gone.test.mjs",
			);
			expect(r.earlierProofs.map((p) => p.file)).toEqual(["tests/s2.test.mjs"]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a JS file that cannot be balanced degrades to a whole-file touch with a diagnostic",
		() => {
			const f = feature({
				mutate: (repo) =>
					appendFileSync(
						join(repo, "tests/s2.test.mjs"),
						'it("B9: open", () => {\n',
					),
			});
			const r = f.preflight();
			expect(r.earlierProofs).toEqual([
				expect.objectContaining({
					test: "B3: rejects bad input",
					state: "touched",
				}),
				expect.objectContaining({
					test: 'B7: it\'s "quoted"',
					state: "touched",
				}),
			]);
			expect(r.diagnostics).toContain(
				"earlier proof file cannot be scanned at candidate, read as touched whole: tests/s2.test.mjs",
			);
		},
		TEST_TIMEOUT,
	);

	it.each([
		[
			"a JSX line added to another test leaves the earlier test alone",
			[
				"render(<Panel />);",
				"render(<Panel />);\n\trender(<Row name={name} />);",
			],
			[],
		],
		[
			"a JSX line changed in the earlier test touches it alone",
			["<Cart items={items} />", "<Cart items={none} />"],
			[
				expect.objectContaining({
					file: "tests/cart.test.tsx",
					test: "B3: shows the cart",
					state: "touched",
				}),
			],
		],
	])(
		"%s",
		(_name, change, touched) => {
			const f = feature({
				mutate: (repo) => edit(repo, "tests/cart.test.tsx", ...change),
				slices: {
					"02-s2.md": sliceFile(
						"S2",
						"S2 adds the cart suite.",
						"- **Behavior B3**: shows the cart.\n  - Test: `B3: shows the cart` -> `tests/cart.test.tsx`\n  - Expected red: none — pin\n- **Behavior B4**: empties the cart.\n  - Test: `B4: empties it` -> `tests/cart.test.tsx`\n  - Expected red: none — pin\n",
					),
					"03-s3.md": S3_CONTRACT,
				},
				approve: ["02-s2.md"],
				extraBase: {
					"tests/cart.test.tsx":
						'it("B3: shows the cart", () => {\n\trender(<Cart items={items} />);\n});\n\nit("B4: empties it", () => {\n\trender(<p>it\'s empty</p>);\n});\n\nit("shows a panel", () => {\n\trender(<Panel />);\n});\n',
				},
			});
			const r = f.preflight();
			expect(r.earlierProofs).toEqual(touched);
			expect(r.findings).toHaveLength(touched.length);
			expect(r.diagnostics.join("\n")).not.toContain("cannot be scanned");
		},
		TEST_TIMEOUT,
	);

	it(
		"a rerun of a title with quotes and spaces is quoted for a POSIX shell",
		() => {
			const f = feature({
				mutate: (repo) =>
					edit(repo, "tests/s2.test.mjs", "toBe(2)", "toBe(22)"),
			});
			expect(f.preflight().earlierProofs).toEqual([
				expect.objectContaining({
					test: 'B7: it\'s "quoted"',
					rerun: `vitest run tests/s2.test.mjs -t 'B7: it'\\''s "quoted"'`,
				}),
			]);
		},
		TEST_TIMEOUT,
	);
});

describe("earlier proofs in the CLI and the odin envelope", () => {
	it(
		"the CLI prints rerun-earlier lines and exits 1 for an unacknowledged touch",
		() => {
			const f = feature({ mutate: editB3 });
			const res = spawnSync(
				process.execPath,
				[
					HELPER,
					"--artifact",
					f.path,
					"--slice",
					"S3",
					"--base",
					f.base,
					"--candidate",
					f.candidate,
				],
				{ cwd: f.repo, encoding: "utf-8" },
			);
			expect(res.status).toBe(1);
			expect(res.stdout).toMatch(/^preflight: findings$/m);
			expect(res.stdout).toContain(
				"rerun-earlier: vitest run tests/s2.test.mjs -t 'B3: rejects bad input'\n",
			);
			expect(res.stdout).not.toMatch(/^reprove: .*s2\.test/m);
		},
		TEST_TIMEOUT,
	);

	it(
		"odin preflight: unacknowledged touched is changes-required exit 1; acknowledged is uncertain exit 0, and both fit the schema",
		() => {
			const f = feature({ mutate: editB3 });
			const odin = (...args) => {
				const res = spawnSync(process.execPath, [ODIN, "preflight", ...args], {
					cwd: f.repo,
					encoding: "utf-8",
				});
				return { status: res.status, env: JSON.parse(res.stdout) };
			};
			const call = [
				"--slice-file",
				f.path,
				"--base",
				f.base,
				"--candidate",
				f.candidate,
			];
			const schema = odin("--schema").env;
			const bare = odin(...call);
			expect(bare.status).toBe(1);
			expect(bare.env.verdict).toBe("changes-required");
			expect(bare.env.data.earlier_proofs).toEqual([
				expect.objectContaining({ state: "touched", acknowledged: false }),
			]);
			expect(validate(bare.env, schema)).toEqual([]);
			appendFileSync(
				f.path,
				"\n- Touches S2: tests/s2.test.mjs :: B3: rejects bad input — narrowed.\n",
			);
			const acked = odin(...call);
			expect(acked.status).toBe(0);
			expect(acked.env.verdict).toBe("uncertain");
			expect(acked.env.data.earlier_proofs[0].rerun).toContain("vitest run");
			expect(acked.env.data.reprove.join("\n")).not.toContain("s2.test.mjs");
			expect(validate(acked.env, schema)).toEqual([]);
		},
		TEST_TIMEOUT,
	);
});

describe("rerunCommand: a vitest -t pattern for an it.each title", () => {
	it.each([
		["adds (%s)", "adds (1)", "adds (%s)x"],
		["sums $a and $b.c", "sums 1 and 2", "sums  and 2x"],
		["100%% of %d", "100% of 7", "100x of 7"],
		["case %#: %o", "case 0: {}", "case : {}"],
	])("the title %s runs %s", (title, expanded, other) => {
		const { command } = rerunCommand(
			ROOT,
			undefined,
			"tests/x.test.mjs",
			title,
		);
		const pattern = shellWordsOf(command).at(-1);
		expect(new RegExp(pattern).test(expanded)).toBe(true);
		expect(new RegExp(`^${pattern}$`).test(other)).toBe(false);
	});

	it("a Jest project's test reruns with jest, by path, its title as a -t pattern (W4f B)", () => {
		const dir = tempDir();
		put(dir, "web/package.json", '{ "devDependencies": { "jest": "^30" } }');
		const { command, diagnostic } = rerunCommand(
			dir,
			undefined,
			"web/tests/x.test.js",
			"adds (%s)",
		);
		expect(diagnostic).toBeUndefined();
		expect(command).toBe(
			"cd web && jest --runTestsByPath tests/x.test.js -t 'adds \\(.+\\)'",
		);
	});

	it("a title with no placeholder stays a literal pattern", () => {
		const { command } = rerunCommand(
			ROOT,
			undefined,
			"tests/x.test.mjs",
			"B3: a (b) $5",
		);
		expect(command).toBe(
			String.raw`vitest run tests/x.test.mjs -t 'B3: a \(b\) \$5'`,
		);
	});
});

describe("a record linked from TDD Evidence (odin#71)", () => {
	const ACK =
		"- Touches S2: tests/s2.test.mjs :: B3: rejects bad input -- split in two.\n";
	const RECORD = ".odin/artifacts/features/demo/slices/evidence/s3.md";
	const linked = (target) => {
		const f = feature({ mutate: editB3 });
		appendFileSync(f.path, `\n- Evidence: [s3 record](${target})\n`);
		return f;
	};

	it(
		"a Touches line in the linked record acknowledges the touch",
		() => {
			const f = linked("evidence/s3.md");
			put(f.repo, RECORD, `# S3 evidence\n\n${ACK}`);
			const r = f.preflight();
			expect(r.earlierProofs[0]).toMatchObject({ acknowledged: true });
			expect(r.outcome).toBe("partial");
		},
		TEST_TIMEOUT,
	);

	it(
		"a fenced Touches line in the linked record acknowledges nothing",
		() => {
			const f = linked("evidence/s3.md");
			put(f.repo, RECORD, `\`\`\`text\n${ACK}\`\`\`\n`);
			expect(f.preflight().earlierProofs[0]).toMatchObject({
				acknowledged: false,
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"a linked record that is missing is broken, never `no Touches line`",
		() => {
			const f = linked("evidence/missing.md");
			expect(() => f.preflight()).toThrow(
				/TDD Evidence link cannot be read: evidence\/missing\.md/,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"a link that leaves the repository is broken, and the file is never read",
		() => {
			const outside = tempDir();
			put(outside, "s3.md", ACK);
			const f = linked(
				`${"../".repeat(6)}${outside.split(/[\\/]/).pop()}/s3.md`,
			);
			expect(() => f.preflight()).toThrow(
				/TDD Evidence link leaves the repository/,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"a link through a symbolic link (a junction on Windows) out of the repository is broken",
		(ctx) => {
			const outside = tempDir();
			put(outside, "s3.md", ACK);
			const f = linked("evidence/s3.md");
			const folder = dirname(join(f.repo, RECORD));
			mkdirSync(dirname(folder), { recursive: true });
			try {
				symlinkSync(outside, folder, "junction");
			} catch {
				ctx.skip("this host cannot make a folder link");
			}
			expect(() => f.preflight()).toThrow(
				/TDD Evidence link leaves the repository/,
			);
		},
		TEST_TIMEOUT,
	);

	it.each([
		["the slice file itself", "03-s3.md"],
		["another slice file", "04-s4.md"],
	])(
		"a link to %s reads only its TDD Evidence, never its design text",
		(_name, target) => {
			const f = linked(target);
			const other = join(f.repo, FEATURE, "04-s4.md");
			writeFileSync(other, sliceFile("S4", "S4 waits.", ""));
			for (const path of [f.path, other])
				writeFileSync(
					path,
					readFileSync(path, "utf-8").replace(
						"## Next Slice\n",
						`## Next Slice\n\n${ACK}`,
					),
				);
			expect(f.preflight().earlierProofs[0]).toMatchObject({
				acknowledged: false,
			});
		},
		TEST_TIMEOUT,
	);

	it.each([
		[
			"an angle-bracket target with a space",
			"<evidence/my s3.md>",
			"evidence/my s3.md",
		],
		["a reference-style link", "", "evidence/s3.md"],
	])(
		"%s is followed",
		(_name, target, file) => {
			const f = target ? linked(target) : feature({ mutate: editB3 });
			if (!target)
				appendFileSync(
					f.path,
					"\n- Evidence: [s3 record][rec]\n\n[rec]: evidence/s3.md\n",
				);
			put(f.repo, `.odin/artifacts/features/demo/slices/${file}`, ACK);
			expect(f.preflight().earlierProofs[0]).toMatchObject({
				acknowledged: true,
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"a file: link to a record is broken, never read as no Touches line",
		() => {
			const f = linked("file:///records/s3.md");
			expect(() => f.preflight()).toThrow(
				/TDD Evidence link is not a relative path: file:\/\/\/records\/s3\.md/,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"a link shown as inline code is no link",
		() => {
			const f = feature({ mutate: editB3 });
			appendFileSync(f.path, "\n- Wrote `[e](missing.md)` as an example.\n");
			expect(f.preflight().earlierProofs[0]).toMatchObject({
				acknowledged: false,
			});
		},
		TEST_TIMEOUT,
	);

	it("a line both the section and its record hold is read once", () => {
		const repo = tempDir();
		gitIn(repo, "init", "-q");
		put(
			repo,
			"slices/01-s1.md",
			`## TDD Evidence (implement)\n\n${ACK}[r](ev.md)\n`,
		);
		put(repo, "slices/ev.md", `${ACK}${ACK}`);
		expect(recordedTouches(join(repo, "slices/01-s1.md"), repo)).toEqual([
			ACK.trim(),
		]);
	});

	it(
		"a link to a web page or to a file that is no Markdown is not followed",
		() => {
			const f = linked("https://example.invalid/s3.md");
			appendFileSync(f.path, "- Log: [run](evidence/run.log)\n");
			expect(f.preflight().earlierProofs[0]).toMatchObject({
				acknowledged: false,
			});
		},
		TEST_TIMEOUT,
	);
});
