// tests/fixtures/zoo/node-runners.mjs — JavaScript test runners for zoo repositories.
// Vitest is the real one: odin's own install, linked into the repository's
// `<folder>/node_modules/vitest` (a junction on Windows, so no admin right is needed), so
// its JUnit report and its load failures are the real ones. Playwright is a stand-in at
// `<folder>/node_modules/@playwright/test/cli.js` (installing Playwright and a browser
// costs minutes): it writes a Playwright-shaped JSON report, paths from its testDir as
// Playwright writes them, failing every `test("…", async …)` of the specs it is given.
// A case that pins Playwright's own wording uses the real one instead (realPlaywright,
// linkPlaywright): installed once with npm into the zoo's user-private cache (zooCache),
// no browser; without npm or the network such a case skips, naming why, and with
// ODIN_ZOO_REQUIRE_PLAYWRIGHT=1 (CI) it fails instead. Jest is a stand-in too
// (fakeJest), for the same reason: installing it needs the network.

import { spawnSync } from "node:child_process";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { withEnv } from "./repo.mjs";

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

/** A file a slice adds beside the package's own: with it, the stand-ins below pass every
    test, as on the slice's commit; without it, as at the base, every test fails. */
export const SLICE_DONE = "slice-done";

const PLAYWRIGHT_STAND_IN = String.raw`const { existsSync, readFileSync, writeFileSync } = require("node:fs");
const { join, relative, sep } = require("node:path");
const passes = existsSync("slice-done");
const ran = passes
	? { status: "expected", results: [{ status: "passed" }] }
	: { status: "unexpected", results: [{ status: "failed", error: { message: "Error: red as expected" } }] };
const rootDir = join(process.cwd(), "tests", "e2e");
const specs = process.argv.slice(2).filter((a) => a.endsWith(".spec.ts"));
const suites = specs.map((file) => {
	const titles = [...readFileSync(file, "utf-8").matchAll(/test\(("[^\n]*"), async/g)].map((m) => JSON.parse(m[1]));
	const rel = relative(rootDir, file).split(sep).join("/");
	return { title: rel, file: rel, suites: [], specs: titles.map((title) => ({ title, file: rel, tests: [
		{ projectName: "chromium", expectedStatus: "passed", ...ran },
	] })) };
});
writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_FILE, JSON.stringify({ config: { rootDir }, suites, errors: [] }));
process.exit(passes ? 0 : 1);
`;

/** Why the POSIX cache folder `stat` describes is not private to `uid`, or undefined. */
const notPrivate = (dir, stat, uid) => {
	if (stat.isSymbolicLink()) return `${dir} is a symbolic link`;
	if (stat.uid !== uid) return `${dir} is owned by uid ${stat.uid}, not ${uid}`;
	const mode = (stat.mode & 0o777).toString(8);
	return (stat.mode & 0o022) === 0
		? undefined
		: `${dir}: group or others can write it (mode ${mode})`;
};

/** The zoo's user-private cache folder: `{ dir }`, or `{ unavailable: why }`. On
    Windows `%LOCALAPPDATA%\odin-zoo-cache`; elsewhere `${XDG_CACHE_HOME || ~/.cache}/
    odin-zoo`, made 0o700 and used only when it is no symbolic link, `uid` owns it and
    neither group nor others can write it (a shared temporary folder would let another
    user plant the Playwright the tests run). The fs calls are seams for tests. */
export const zooCache = ({
	platform = process.platform,
	env = process.env,
	home = homedir(),
	uid = process.getuid?.(),
	mkdir = mkdirSync,
	lstat = lstatSync,
} = {}) => {
	if (platform === "win32")
		return {
			dir: join(
				env.LOCALAPPDATA || join(home, "AppData", "Local"),
				"odin-zoo-cache",
			),
		};
	const dir = join(env.XDG_CACHE_HOME || join(home, ".cache"), "odin-zoo");
	try {
		mkdir(dir, { recursive: true, mode: 0o700 });
		const why = notPrivate(dir, lstat(dir), uid);
		return why === undefined ? { dir } : { unavailable: `zoo cache ${why}` };
	} catch (error) {
		return { unavailable: `zoo cache ${dir}: ${error.message}` };
	}
};

// The real Playwright the zoo installs once into its cache, a version pinned so its
// load-error wording is the one the tests pin. Only `@playwright/test` is installed,
// never a browser: a spec that fails to load, or a test that takes no `page`, needs none.
const PLAYWRIGHT_VERSION = "1.65.1";

/** The cached install's folder and CLI inside the cache folder `dir`. */
const playwrightAt = (dir) => {
	const cache = join(dir, `playwright-${PLAYWRIGHT_VERSION}`);
	return {
		cache,
		cli: join(cache, "node_modules", "@playwright", "test", "cli.js"),
	};
};

/** npm in `cwd` (Windows runs npm.cmd through a shell; the arguments are fixed). */
const npm = (cwd, args) =>
	spawnSync("npm", args, {
		cwd,
		encoding: "utf-8",
		timeout: 300_000,
		shell: process.platform === "win32",
		env: withEnv({ PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1" }),
	});

/** Installs `@playwright/test` into the cache unless it is there: into a fresh folder
    first, then renamed into place, so two workers never share a half-made install.
    Returns why it could not, or undefined. */
const installPlaywright = ({ cache, cli }) => {
	if (existsSync(cli)) return undefined;
	mkdirSync(dirname(cache), { recursive: true });
	const fresh = mkdtempSync(`${cache}-`);
	try {
		writeFileSync(join(fresh, "package.json"), '{ "private": true }\n');
		const res = npm(fresh, [
			"install",
			"--no-audit",
			"--no-fund",
			"--no-package-lock",
			`@playwright/test@${PLAYWRIGHT_VERSION}`,
		]);
		if (res.error || res.status !== 0) {
			const why = String(res.error ?? res.stderr)
				.trim()
				.split("\n")[0];
			return `npm install @playwright/test@${PLAYWRIGHT_VERSION} failed: ${why}`;
		}
		try {
			renameSync(fresh, cache);
		} catch (error) {
			// Another worker's install landed first; it is used instead.
			if (!existsSync(cli)) throw error;
		}
		return undefined;
	} finally {
		rmSync(fresh, { recursive: true, force: true });
	}
};

/** The cached install, or why the zoo's cache cannot hold one. */
const playwrightInstall = () => {
	const cache = zooCache();
	if (cache.unavailable) return { why: cache.unavailable };
	return { why: installPlaywright(playwrightAt(cache.dir)) };
};

/** `{ ok: true }` when the real Playwright is in the zoo's cache (installed here when
    npm can), else `{ unavailable: why }`; throws instead when
    ODIN_ZOO_REQUIRE_PLAYWRIGHT=1, so a CI runner never skips its cases silently. */
export const realPlaywright = () => {
	const { why } = playwrightInstall();
	if (why === undefined) return { ok: true };
	if (process.env.ODIN_ZOO_REQUIRE_PLAYWRIGHT === "1")
		throw new Error(`ODIN_ZOO_REQUIRE_PLAYWRIGHT=1 but ${why}`);
	return { unavailable: `unavailable: ${why}` };
};

/** Links the cached real Playwright into `repo`'s `<folder>/node_modules/@playwright/test`
    (a junction; its own dependencies resolve from the cache) and ignores node_modules
    there. Call realPlaywright first. */
export const linkPlaywright = (repo, folder = "") => {
	repo.put(under(folder, "node_modules/.keep"), "");
	const at = join(
		repo.dir,
		...under(folder, "node_modules/@playwright/test").split("/"),
	);
	mkdirSync(dirname(at), { recursive: true });
	const cache = zooCache();
	if (cache.unavailable) throw new Error(cache.unavailable);
	symlinkSync(dirname(playwrightAt(cache.dir).cli), at, "junction");
	repo.put(under(folder, ".gitignore"), "node_modules/\n");
};

// The Jest stand-in (W4f B): installing Jest needs the network, so it writes a report
// shaped as Jest's `--json` writes one to `--outputFile`, for the files after
// `--runTestsByPath`, each named by its absolute path. A file whose relative `require`
// does not resolve, or whose source does not parse (odin#1), fails to run with Jest's
// own message; every other file's
// `test("…", …)` fails with `Error: red as expected`, or passes (SLICE_DONE). Any other call shape exits 9.
const JEST_STAND_IN = String.raw`const { existsSync, readFileSync, writeFileSync } = require("node:fs");
const { dirname, resolve } = require("node:path");
const args = process.argv.slice(2);
const out = args.find((a) => a.startsWith("--outputFile="));
const by = args.indexOf("--runTestsByPath");
if (!args.includes("--json") || !out || by < 0) process.exit(9);
const passes = existsSync("slice-done");
const ran = passes ? { status: "passed", failureMessages: [], failureDetails: [] } : { status: "failed", failureMessages: ["Error: red as expected\n    at Object.<anonymous>"], failureDetails: [{}] };
const resolves = (file, spec) => [".js", "/index.js", ""].some((ext) => existsSync(resolve(dirname(file), spec + ext)));
const testResults = args.slice(by + 1).map((file) => {
	const source = readFileSync(file, "utf-8");
	const name = resolve(file);
	const gone = [...source.matchAll(/require\("(\.[^"]+)"\)/g)].map((m) => m[1]).find((spec) => !resolves(file, spec));
	if (gone) return { assertionResults: [], message: "  ● Test suite failed to run\n\n    Cannot find module '" + gone + "' from '" + file + "'\n", name, status: "failed", summary: "", startTime: 1, endTime: 2 };
	try { new Function(source); } catch (error) { return { assertionResults: [], message: "  ● Test suite failed to run\n\n    SyntaxError: " + error.message + "\n", name, status: "failed", summary: "", startTime: 1, endTime: 2 }; }
	const titles = [...source.matchAll(/test\(("[^\n]*?"),/g)].map((m) => JSON.parse(m[1]));
	const assertionResults = titles.map((title) => ({ ancestorTitles: [], title, fullName: title, ...ran, location: null, numPassingAsserts: 0, invocations: 1, retryReasons: [], duration: 1 }));
	return { assertionResults, message: "", name, status: ran.status, summary: "", startTime: 1, endTime: 2 };
});
writeFileSync(out.slice("--outputFile=".length), JSON.stringify({ success: passes, numTotalTestSuites: testResults.length, testResults, wasInterrupted: false, openHandles: [], snapshot: {} }));
process.exit(testResults.every((r) => r.status === "passed") ? 0 : 1);
`;

/** Writes the Jest stand-in into `repo`'s `<folder>/node_modules/jest/bin/jest.js` and
    ignores node_modules there. */
export const fakeJest = (repo, folder = "") => {
	repo.put(under(folder, "node_modules/jest/bin/jest.js"), JEST_STAND_IN);
	repo.put(under(folder, ".gitignore"), "node_modules/\n");
};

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
