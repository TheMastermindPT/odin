// tests/test-ranges.test.mjs — locateTest (test-ranges.mjs) read directly: only a real
// test-registration call holds a JS/TS title, and a Python test keeps its decorators and
// its body across blank lines, comments and a multi-line header.

import { describe, expect, it } from "vitest";
import { locateTest } from "../skills/_shared/test-ranges.mjs";

const TITLE = "B1: parses a line";
const q = JSON.stringify(TITLE);

describe("locateTest: only a test-registration call holds a JS/TS title", () => {
	it.each([
		["console.log", `console.log(${q});`],
		["describe", `describe(${q}, () => {});`],
		["expect().toBe", `expect(x).toBe(${q});`],
		["test.describe", `test.describe(${q}, () => {});`],
		["test.step", `test.step(${q}, async () => {});`],
		["test.beforeEach", `test.beforeEach(${q}, () => {});`],
		["test.use", `test.use(${q});`],
	])(
		"a %s call with the title never masks a skipped real test, nor a deleted one",
		(_name, other) => {
			const skipped = `${other}\nit.skip(${q}, () => {});\n`;
			expect(locateTest(skipped, TITLE, "a.test.mjs")).toMatchObject({
				found: true,
				skipped: "unconditional",
			});
			expect(locateTest(`${other}\n`, TITLE, "a.test.mjs")).toMatchObject({
				ok: true,
				found: false,
			});
		},
	);

	it.each([
		["it", `it(${q}, () => {});`, false],
		["test.only", `test.only(${q}, () => {});`, false],
		[
			"it.concurrent.skip",
			`it.concurrent.skip(${q}, () => {});`,
			"unconditional",
		],
		["it.each table", `it.each([[1]])(${q}, () => {});`, false],
		[
			"test.skipIf",
			`test.skipIf(process.env.CI)(${q}, () => {});`,
			"conditional",
		],
		["specify", `specify(${q}, () => {});`, false],
		["xtest", `xtest(${q}, () => {});`, "unconditional"],
		["test.fixme", `test.fixme(${q}, () => {});`, "unconditional"],
	])("a %s call is a test", (_name, source, skipped) => {
		expect(locateTest(`${source}\n`, TITLE, "a.test.mjs")).toMatchObject({
			found: true,
			skipped,
		});
	});

	it("a test inside describe.skip is still skipped by its enclosing call", () => {
		const source = `describe.skip("group", () => {\n\tit(${q}, () => {});\n});\n`;
		expect(locateTest(source, TITLE, "a.test.mjs")).toMatchObject({
			found: true,
			skipped: "unconditional",
		});
	});
});

describe("locateTest: a Python test's decorators and body", () => {
	it.each([
		["a blank line", "@pytest.mark.skip\n\ndef test_x():\n    assert True\n"],
		[
			"a comment",
			"@pytest.mark.skip\n# why it is skipped\ndef test_x():\n    assert True\n",
		],
	])("a skip mark above %s and the def still skips it", (_name, source) => {
		expect(
			locateTest(`import pytest\n\n${source}`, "test_x", "t.py"),
		).toMatchObject({
			found: true,
			skipped: "unconditional",
		});
	});

	it("code between a decorator and the def stops the decorator scan", () => {
		const source =
			"import pytest\n\n@pytest.mark.skip\ndef test_a():\n    pass\nx = 1\n\ndef test_x():\n    assert True\n";
		expect(locateTest(source, "test_x", "t.py")).toMatchObject({
			found: true,
			skipped: false,
		});
	});

	it("a multi-line def header keeps the body in the test's lines and text", () => {
		const source =
			"def test_x(\n    a,\n):\n    assert a == 1\n    assert a != 2\n\n\ndef test_y():\n    pass\n";
		const at = locateTest(source, "test_x", "t.py");
		expect(at).toMatchObject({ found: true, lines: [1, 7] });
		expect(at.text).toContain("assert a != 2");
	});

	it("a multi-line class header keeps its methods inside the class", () => {
		const source =
			"import pytest\n\n@pytest.mark.skip\nclass TestCart(\n    Base,\n):\n    def test_x(self):\n        assert True\n";
		expect(locateTest(source, "TestCart::test_x", "t.py")).toMatchObject({
			found: true,
			skipped: "unconditional",
		});
	});
});
