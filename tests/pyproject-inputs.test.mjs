// pyproject-inputs.test.mjs: which `[tool.*]` tables of a pyproject.toml count as inputs
// of an install or a test run (skills/_shared/pyproject-inputs.mjs). The runs that act on
// the answer are in reprove-red-link-deps.test.mjs.
//
//   npx vitest run tests/pyproject-inputs.test.mjs

import { describe, expect, it } from "vitest";
import { samePyprojectInputs } from "../skills/_shared/pyproject-inputs.mjs";

/** Whether a changed setting of `[tool.<name>]` leaves the inputs the same. */
const isIgnored = (name) => {
	const file = (value) =>
		Buffer.from(`[project]\nname = "x"\n\n[tool.${name}]\na = ${value}\n`);
	return samePyprojectInputs(file(1), file(2));
};

describe("samePyprojectInputs", () => {
	it.each([
		"coverage",
		"hatch",
		"pdm",
		"poetry",
		"pytest",
		"setuptools",
		"tox",
		"uv",
	])("a change of [tool.%s] counts", (name) => {
		expect(isIgnored(name)).toBe(false);
	});

	it.each(["mutmut", "ruff"])("a change of [tool.%s] does not", (name) => {
		expect(isIgnored(name)).toBe(true);
	});
});
