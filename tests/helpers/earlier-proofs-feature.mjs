// tests/helpers/earlier-proofs-feature.mjs: the feature repository the earlier-proof
// tests share (tests/earlier-proofs.test.mjs, tests/earlier-proofs-linked.test.mjs):
// earlier slices' tests at the base, S3 at the candidate, the slice files on disk and
// the earlier ones approved with approval.mjs. Call cleanTemps after each test.

import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { recordApproval } from "../../skills/_shared/approval.mjs";
import { realPath } from "../../skills/_shared/real-path.mjs";
import { runPreflight } from "../../skills/_shared/slice-preflight.mjs";
import { scannerFacts } from "./scanner-facts.mjs";

const dirs = [];
/** Removes every folder tempDir made. */
export const cleanTemps = () => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
};
export const tempDir = () => {
	const dir = realPath(mkdtempSync(join(tmpdir(), "odin-earlier-")));
	dirs.push(dir);
	return dir;
};
export const gitIn = (repo, ...args) =>
	execFileSync("git", args, {
		cwd: repo,
		encoding: "utf-8",
		stdio: ["ignore", "pipe", "ignore"],
	}).trim();
export const put = (dir, path, text) => {
	mkdirSync(dirname(join(dir, path)), { recursive: true });
	writeFileSync(join(dir, path), text);
};
export const read = (dir, path) => readFileSync(join(dir, path), "utf-8");

export const FEATURE = ".odin/artifacts/features/demo/slices";
export const FRONTMATTER = `---
date: d
author: a
commit: c
branch: b
repository: r
status: in-progress
---
`;
export const sliceFile = (id, body, extra = "") => `${FRONTMATTER}# Slice ${id}

## Next Slice

${body}

### Test Contract: ${id}
${extra}
## Developer Context

- 2026-11-24: the developer approved ${id}.

## TDD Evidence (implement)

- ${id}: red, then green.
`;

export const S1_CONTRACT = sliceFile(
	"S1",
	"S1 adds `tests/s1.test.mjs`, its tests titled by behavior ID.",
	"- **Behavior B1**: s1 does a thing.\n  - Expected red: none — pin\n",
);
export const S2_CONTRACT = sliceFile(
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
export const S3_CONTRACT = sliceFile(
	"S3",
	"S3 adds its own suite.",
	"- **Behavior B1**: s3 does its thing.\n  - Test: `B1: s3 thing` -> `tests/s3.test.mjs`\n  - Expected red: none — pin\n",
);

export const S2_JS = `import { expect, it } from "vitest";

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
export const S2_PY = `import pytest


def test_b3_rejects():
    assert check("bad") is False


def test_other():
    assert True
`;
export const BASE_FILES = {
	"tests/s1.test.mjs":
		'it("B1: s1 does a thing", () => {\n\texpect(1).toBe(1);\n});\n',
	"tests/other.test.mjs":
		'it("B1: other thing", () => {\n\texpect(2).toBe(2);\n});\n',
	"tests/s2.test.mjs": S2_JS,
	"tests/test_s2.py": S2_PY,
	"tests/s2-whole.test.mjs": 'it("whole", () => {\n\texpect(3).toBe(3);\n});\n',
};

export const CART_PY = `import pytest


class TestCart:
    def test_b1_foo(self):
        assert 1 == 1

    def test_other(self):
        assert True
`;
export const CART_TESTED = sliceFile(
	"S2",
	"S2 adds the cart suite.",
	"- **Behavior B1**: cart foo.\n  - Test: `test_b1_foo` in `tests/test_cart.py`\n  - Expected red: none — pin\n",
);
export const CART_UNTESTED = sliceFile(
	"S2",
	"S2 adds `tests/test_cart.py`, its tests named by behavior ID.",
	"- **Behavior B1**: cart foo.\n  - Expected red: none — pin\n",
);
export const THREE_SLICES = {
	"01-s1.md": S1_CONTRACT,
	"02-s2.md": S2_CONTRACT,
	"03-s3.md": S3_CONTRACT,
};

/** Replace `from` with `to` in the repository file `path`; throws when absent. */
export const edit = (repo, path, from, to) => {
	const text = read(repo, path);
	if (!text.includes(from)) throw new Error(`fixture: ${from} not in ${path}`);
	put(repo, path, text.replace(from, to));
};

/** A feature repository: earlier slices' tests at the base, the candidate adding S3's
    suite after `mutate(repo)`, and the slice files `slices` (file name -> text) on disk,
    each named in `approve` recorded as approved. `.odin/` stays out of git. */
export const feature = ({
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

export const B3_EDIT = [
	'expect(check("worse")).toBe(false);',
	"expect(1).toBe(1);",
];
export const editB3 = (repo) => edit(repo, "tests/s2.test.mjs", ...B3_EDIT);
