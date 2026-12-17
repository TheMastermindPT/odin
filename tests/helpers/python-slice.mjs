// tests/helpers/python-slice.mjs: one Python slice in a new repository at `dir`, its
// commits made with fixed names and dates so their ids are the same on every run. Both
// engines place every test in it alike (a test in a class, a comment kept at a method's
// end, a skipif, a test found by its behavior ID), so the preflight's printed output must
// not change when ast decides: tests/facts-decide-pin.test.mjs pins it.

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const ENV = {
	...process.env,
	GIT_AUTHOR_NAME: "p",
	GIT_AUTHOR_EMAIL: "p@example.invalid",
	GIT_COMMITTER_NAME: "p",
	GIT_COMMITTER_EMAIL: "p@example.invalid",
	GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
	GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
};

const git = (dir, ...args) =>
	execFileSync("git", args, {
		cwd: dir,
		env: ENV,
		encoding: "utf-8",
		stdio: ["ignore", "pipe", "ignore"],
	}).trim();

const put = (dir, path, text) => {
	mkdirSync(dirname(join(dir, path)), { recursive: true });
	writeFileSync(join(dir, path), text);
};

const BASE_TESTS = [
	"import pytest",
	"",
	"",
	"class TestCart:",
	"    def test_b0_old(self):",
	"        assert True",
	"",
	"    # a comment the scanner keeps",
	"",
	"",
	'@pytest.mark.skipif(True, reason="later")',
	"def test_later():",
	"    pass",
	"",
].join("\n");

const NEW_TESTS = [
	"",
	"",
	"class TestTotal:",
	"    def test_b1_total(self):",
	"        assert total([1, 2]) == 3",
	"",
].join("\n");

export const SLICE_FILE = ".odin/brief.md";

const brief = (base) =>
	[
		"## Next Slice",
		"",
		"### Test Contract: s1",
		"",
		"- **Behavior B1**: the cart totals its items.",
		"  - Test: `test_b1_total` in `tests/test_cart.py`",
		`  - Expected red: ${base}`,
		"- **Behavior B2**: the cart counts its items.",
		`  - Expected red: ${base}`,
		"- **Behavior B3**: an old cart test still holds.",
		"  - Test: `TestCart::test_b0_old` in `tests/test_cart.py`",
		"  - Expected red: none - refactor pin",
		"- **Behavior B4**: a later test is pinned too.",
		"  - Test: `test_later` in `tests/test_cart.py`",
		"  - Expected red: none - refactor pin",
		"",
	].join("\n");

/** The slice: `{ base, candidate }`, its brief at SLICE_FILE (ignored by git). */
export const pythonSlice = (dir) => {
	mkdirSync(dir, { recursive: true });
	git(dir, "init", "-q", "-b", "main");
	git(dir, "config", "core.autocrlf", "false");
	put(dir, ".gitignore", ".odin/\n");
	put(dir, "src/cart.py", "def total(items):\n    return sum(items)\n");
	put(dir, "tests/test_cart.py", BASE_TESTS);
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", "base");
	const base = git(dir, "rev-parse", "HEAD");
	put(dir, "src/cart.py", "def total(items):\n    return sum(list(items))\n");
	put(dir, "tests/test_cart.py", BASE_TESTS + NEW_TESTS);
	put(
		dir,
		"tests/test_count.py",
		"def test_b2_counts():\n    assert len([1]) == 1\n",
	);
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", "slice");
	const candidate = git(dir, "rev-parse", "HEAD");
	put(dir, SLICE_FILE, brief(base));
	return { base, candidate };
};
