// tests/fixtures/zoo/node-runners.mjs — JavaScript test runners for zoo repositories.
// Vitest is the real one: odin's own install, linked into the repository's
// `<folder>/node_modules/vitest` (a junction on Windows, so no admin right is needed), so
// its JUnit report and its load failures are the real ones. Playwright is a stand-in at
// `<folder>/node_modules/@playwright/test/cli.js` (installing Playwright and a browser
// costs minutes): it writes a Playwright-shaped JSON report, paths from its testDir as
// Playwright writes them, failing every `test("…", async …)` of the specs it is given.

import { realpathSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ODIN_VITEST = realpathSync(
	fileURLToPath(new URL("../../../node_modules/vitest", import.meta.url)),
);

const under = (folder, path) => (folder ? `${folder}/${path}` : path);

/** Links odin's real Vitest into `repo`'s `<folder>/node_modules/vitest` (folder ""
    is the root) and ignores node_modules there. */
export const linkVitest = (repo, folder = "") => {
	const at = join(repo.dir, ...under(folder, "node_modules/vitest").split("/"));
	repo.put(under(folder, "node_modules/.keep"), "");
	symlinkSync(ODIN_VITEST, at, "junction");
	repo.put(under(folder, ".gitignore"), "node_modules/\n");
	return dirname(at);
};

const PLAYWRIGHT_STAND_IN = String.raw`const { readFileSync, writeFileSync } = require("node:fs");
const { join, relative, sep } = require("node:path");
const rootDir = join(process.cwd(), "tests", "e2e");
const specs = process.argv.slice(2).filter((a) => a.endsWith(".spec.ts"));
const suites = specs.map((file) => {
	const titles = [...readFileSync(file, "utf-8").matchAll(/test\(("[^\n]*"), async/g)].map((m) => JSON.parse(m[1]));
	const rel = relative(rootDir, file).split(sep).join("/");
	return { title: rel, file: rel, suites: [], specs: titles.map((title) => ({ title, file: rel, tests: [
		{ projectName: "chromium", status: "unexpected", expectedStatus: "passed", results: [{ status: "failed", error: { message: "Error: red as expected" } }] },
	] })) };
});
writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_FILE, JSON.stringify({ config: { rootDir }, suites, errors: [] }));
process.exit(1);
`;

/** Writes the Playwright stand-in into `repo`'s `<folder>/node_modules/@playwright/test`
    and a `playwright.config.ts` whose testDir is `./tests/e2e`. */
export const fakePlaywright = (repo, folder = "") => {
	repo.put(
		under(folder, "node_modules/@playwright/test/cli.js"),
		PLAYWRIGHT_STAND_IN,
	);
	repo.put(
		under(folder, "playwright.config.ts"),
		'export default { testDir: "./tests/e2e" };\n',
	);
};
