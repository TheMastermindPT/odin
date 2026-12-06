// tests/playwright-report.test.mjs — reading a Playwright JSON report's load errors (W3a
// S1b). In an ESM project ("type": "module") Playwright names no file for a module that
// cannot be found: the error's `location.file` is `<anonymous>` (or missing), its
// message `Error: Cannot find module '<path>' imported from <importer>`. Such a load
// error stands in its importer, but only when that importer is inside the scratch copy
// and not under node_modules/; every other one keeps its own place, so a run stopped on
// it still reads broken. The real Playwright's wording is pinned in
// tests/fixture-zoo-js-import-red.test.mjs; these cases feed reports directly.

import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
	parsePlaywrightReport,
	stoppedOutsideTargets,
} from "../skills/_shared/playwright-report.mjs";

const SCRATCH = resolve("/scratch/odin-rr-abc");
const at = (...parts) => join(SCRATCH, ...parts);
const NO_TESTS = { message: "Error: No tests found.\nMake sure that…" };

/** Node's ESM missing-module message, as Playwright 1.65.1 reports it. */
const esmMissing = (missing, importer) =>
	`Error: Cannot find module '${missing}' imported from ${importer}`;

/** A report of a run in `runDir` that stopped before any test on `errors`. */
const stoppedOn = (errors, runDir = SCRATCH) =>
	JSON.stringify({
		config: { rootDir: join(runDir, "e2e") },
		suites: [],
		errors: [...errors, NO_TESTS],
	});

const anonymous = (message) => ({
	message,
	location: { file: "<anonymous>", line: 1, column: 1 },
});

/** The parsed report's load files and why its run is broken for `targets`. */
const read = (errors, { runDir = SCRATCH, targets = [] } = {}) => {
	const report = parsePlaywrightReport(
		stoppedOn(errors, runDir),
		runDir,
		SCRATCH,
	);
	return {
		files: report.loads.map(({ classname }) => classname),
		broken: report.broken ?? stoppedOutsideTargets(report, new Set(targets)),
	};
};

const SPEC = "e2e/cart.spec.ts";
const SPEC_MISSING = esmMissing(
	at("e2e", "pages", "cart.page"),
	at("e2e", "cart.spec.ts"),
);

describe("W3a S1b: an ESM load error stands in the importer its message names", () => {
	it("location <anonymous>, imported from the spec: the spec's load, so a target, not broken", () => {
		const run = read([anonymous(SPEC_MISSING)], { targets: [SPEC] });
		expect(run).toEqual({ files: [SPEC], broken: undefined });
	});

	it("no location at all, imported from the spec: the spec's load too", () => {
		const run = read([{ message: SPEC_MISSING }], { targets: [SPEC] });
		expect(run).toEqual({ files: [SPEC], broken: undefined });
	});

	it("--in web: the importer is read from the run folder", () => {
		const runDir = at("web");
		const message = esmMissing(
			at("web", "e2e", "x"),
			at("web", "e2e", "cart.spec.ts"),
		);
		const run = read([anonymous(message)], { runDir, targets: [SPEC] });
		expect(run).toEqual({ files: [SPEC], broken: undefined });
	});

	it("a non-target helper's import: the helper's load, so the run stopped outside the targets", () => {
		const message = esmMissing(
			at("e2e", "helpers", "gone.mjs"),
			at("e2e", "helpers", "shared.mjs"),
		);
		const run = read([anonymous(message)], { targets: [SPEC] });
		expect(run).toEqual({
			files: ["e2e/helpers/shared.mjs"],
			broken: `playwright stopped before any test: e2e/helpers/shared.mjs: ${message}`,
		});
	});
});

describe("W3a S1b: every other unplaced load error keeps its place, so the run stays broken", () => {
	it("imported from a file under node_modules/ inside the scratch copy", () => {
		const message = esmMissing(
			at("node_modules", "pkg", "missing.js"),
			at("node_modules", "pkg", "index.js"),
		);
		const run = read([anonymous(message)], { targets: [SPEC] });
		expect(run).toEqual({
			files: ["e2e/<anonymous>"],
			broken: `playwright stopped before any test: e2e/<anonymous>: ${message}`,
		});
	});

	it("imported from a file outside the scratch copy", () => {
		const outside = resolve("/elsewhere/app/e2e/cart.spec.ts");
		const message = esmMissing(resolve("/elsewhere/app/e2e/x"), outside);
		expect(read([anonymous(message)], { targets: [SPEC] })).toEqual({
			files: ["e2e/<anonymous>"],
			broken: `playwright stopped before any test: e2e/<anonymous>: ${message}`,
		});
		expect(read([{ message }], { targets: [SPEC] })).toEqual({
			files: [],
			broken: `playwright ran no test: ${message}`,
		});
	});

	it("imported from a path whose ../ climbs out of the scratch copy", () => {
		const climbing = `${at("e2e")}/../../outside/cart.spec.ts`;
		const message = esmMissing(at("e2e", "x"), climbing);
		expect(read([anonymous(message)], { targets: [SPEC] }).files).toEqual([
			"e2e/<anonymous>",
		]);
	});

	it("a load error with its own file keeps it, whatever its message names", () => {
		const message = esmMissing(at("e2e", "x"), at("e2e", "other.spec.ts"));
		const run = read(
			[{ message, location: { file: at("e2e", "cart.spec.ts") } }],
			{
				targets: [SPEC],
			},
		);
		expect(run.files).toEqual([SPEC]);
	});

	it("an ESM syntax error names its spec and no importer: the spec's load as before", () => {
		const message = `SyntaxError: ${at("e2e", "cart.spec.ts")}: Unexpected token (3:0)`;
		const run = read(
			[{ message, location: { file: at("e2e", "cart.spec.ts"), line: 3 } }],
			{ targets: [SPEC] },
		);
		expect(run).toEqual({ files: [SPEC], broken: undefined });
	});
});
describe("an unplaced error beside a placed load error is broken, but Playwright's own No tests found summary is not", () => {
	it("a globalSetup error with no file, next to a spec's load error: broken", () => {
		const setup = { message: "Error: globalSetup failed: database down" };
		const spec = {
			message: `SyntaxError: ${at("e2e", "cart.spec.ts")}: Unexpected token (3:0)`,
			location: { file: at("e2e", "cart.spec.ts"), line: 3 },
		};
		expect(read([setup, spec], { targets: [SPEC] })).toEqual({
			files: [SPEC],
			broken:
				"playwright reported an error no file holds: Error: globalSetup failed: database down",
		});
	});

	it("only the trailing No tests found summary beside a spec's load error: not broken", () => {
		const spec = {
			message: `SyntaxError: ${at("e2e", "cart.spec.ts")}: Unexpected token (3:0)`,
			location: { file: at("e2e", "cart.spec.ts"), line: 3 },
		};
		expect(read([spec], { targets: [SPEC] }).broken).toBeUndefined();
	});
});

// The real Playwright 1.65.1 JSON reports of an ESM project ("type": "module") whose spec
// imports a named export a local file lacks (`.mjs`, and `.ts` imported without its
// extension), captured once and kept in tests/fixtures/playwright/ (absolute paths
// replaced by /app). Their shape: no suites, an error with NO `location` at all whose
// message is `SyntaxError: The requested module './pages/cart.page.mjs' does not
// provide an export named 'CartPage'` (the specifier as the spec wrote it, never a
// path), then the trailing `Error: No tests found.` summary.
const FIXTURES = join(
	dirname(fileURLToPath(import.meta.url)),
	"fixtures/playwright",
);

const scratchDirs = [];
afterEach(() => {
	for (const dir of scratchDirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

/** A scratch run folder holding `files`, and the captured report `name` re-rooted there. */
const capturedRun = (name, files) => {
	const dir = mkdtempSync(join(tmpdir(), "odin-pw-report-"));
	scratchDirs.push(dir);
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), text);
	}
	const report = JSON.parse(
		readFileSync(join(FIXTURES, `${name}.json`), "utf-8"),
	);
	report.config.rootDir = join(dir, "e2e");
	return { dir, text: JSON.stringify(report) };
};

const importing = (names, from) =>
	`import { test } from "@playwright/test";\nimport { ${names} } from "${from}";\ntest("B1: counts", async () => {});\n`;

/** The load files and broken reason of a captured run with `targets`. */
const readCaptured = ({ dir, text }, targets) => {
	const report = parsePlaywrightReport(text, dir, dir, { targets });
	return {
		files: report.loads.map(({ classname }) => classname),
		failures: report.loads.map(({ failure }) => failure),
		broken: report.broken ?? stoppedOutsideTargets(report, new Set(targets)),
	};
};

describe("a real native-ESM missing export stands in the one target spec importing that name", () => {
	it.each([
		["esm-missing-export-mjs", "./pages/cart.page.mjs"],
		["esm-missing-export-ts", "./pages/cart.page"],
	])("%s: the spec importing CartPage from %s is the load", (name, from) => {
		const run = capturedRun(name, {
			"e2e/cart.spec.ts": importing("CartPage", from),
			"e2e/other.spec.ts": importing("Other", from),
		});
		expect(
			readCaptured(run, ["e2e/cart.spec.ts", "e2e/other.spec.ts"]),
		).toEqual({
			files: ["e2e/cart.spec.ts"],
			failures: [
				`SyntaxError: The requested module '${from}' does not provide an export named 'CartPage'`,
			],
			broken: undefined,
		});
	});

	it("two target specs importing the name from that module: unplaced, so broken", () => {
		const run = capturedRun("esm-missing-export-mjs", {
			"e2e/cart.spec.ts": importing("CartPage", "./pages/cart.page.mjs"),
			"e2e/again.spec.ts": importing(
				"CartPage as Page",
				"./pages/cart.page.mjs",
			),
		});
		expect(
			readCaptured(run, ["e2e/cart.spec.ts", "e2e/again.spec.ts"]),
		).toEqual({
			files: [],
			failures: [],
			broken:
				"playwright ran no test: SyntaxError: The requested module './pages/cart.page.mjs' does not provide an export named 'CartPage'",
		});
	});

	it("no target spec importing the name from that module (a helper does): unplaced, so broken", () => {
		const run = capturedRun("esm-missing-export-mjs", {
			"e2e/cart.spec.ts": importing("CartPage", "./helpers/pages.mjs"),
		});
		expect(readCaptured(run, ["e2e/cart.spec.ts"]).broken).toBe(
			"playwright ran no test: SyntaxError: The requested module './pages/cart.page.mjs' does not provide an export named 'CartPage'",
		);
	});
});
