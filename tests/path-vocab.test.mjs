// tests/path-vocab.test.mjs — contract tests for the risk vocabulary owned by
// skills/_shared/source-vocab.mjs (slice S3-path-vocab, D15, of
// .odin/artifacts/designs/2026-10-04_19-05-47_risk-lanes-short-cycles.md), and for
// review-range.mjs using it.

import { execFileSync } from "node:child_process";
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
import { describe, expect, it } from "vitest";
import {
	isCiConfig,
	isContainerFile,
	isEnvFile,
	isFixture,
	isFixtureOrMock,
	isGenerated,
	isJsSupportCode,
	isJsTestHelper,
	isLaneConfig,
	isLockfile,
	isManifest,
	isMedia,
	isMigration,
	isPythonSupportCode,
	isPythonTest,
	isPythonTestSupport,
	isTest,
	isTestData,
	isTestTree,
	SCHEMA_KINDS,
} from "../skills/_shared/source-vocab.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REVIEW_RANGE = join(ROOT, "skills/deep-review/_helpers/review-range.mjs");
const TEST_TIMEOUT = scaled(120_000);
// The test that runs the whole review-range suite takes about 50 s alone and once
// timed out at 120 s in a full Windows run: about 3x its own time (W4h E).
const REVIEW_RANGE_RUN_TIMEOUT = scaled(180_000);

/** Paths for which `predicate` does not answer `want`. */
const mismatches = (predicate, paths, want) =>
	paths.filter((path) => predicate(path) !== want);

// The names review-range.mjs's MANIFEST_BASENAME_RE accepted at a historical baseline.
const OLD_BASENAME_MANIFESTS = [
	"package.json",
	"package-lock.json",
	"pnpm-lock.yaml",
	"yarn.lock",
	"bun.lock",
	"bun.lockb",
	"Cargo.toml",
	"Cargo.lock",
	"go.mod",
	"go.sum",
	"pyproject.toml",
	"poetry.lock",
];

const MANIFESTS = [
	"package.json",
	"package-lock.json",
	"npm-shrinkwrap.json",
	"pnpm-lock.yaml",
	"yarn.lock",
	"bun.lock",
	"bun.lockb",
	"deno.json",
	"deno.jsonc",
	"deno.lock",
	"Cargo.toml",
	"Cargo.lock",
	"go.mod",
	"go.sum",
	"pyproject.toml",
	"requirements.txt",
	"requirements-dev.txt",
	"poetry.lock",
	"Pipfile",
	"Pipfile.lock",
	"setup.py",
	"setup.cfg",
	"Gemfile",
	"Gemfile.lock",
	"composer.json",
	"composer.lock",
	"pom.xml",
	"build.gradle",
	"build.gradle.kts",
	"settings.gradle",
	"settings.gradle.kts",
	"mix.exs",
	"mix.lock",
	"App.csproj",
	"packages.config",
	"paket.dependencies",
	"paket.lock",
	"apps/web/package.json",
	"PACKAGE.JSON",
];

const LOCKFILES = [
	"package-lock.json",
	"npm-shrinkwrap.json",
	"pnpm-lock.yaml",
	"yarn.lock",
	"bun.lock",
	"bun.lockb",
	"deno.lock",
	"Cargo.lock",
	"go.sum",
	"poetry.lock",
	"Pipfile.lock",
	"Gemfile.lock",
	"composer.lock",
	"mix.lock",
	"paket.lock",
];

const KINDS = {
	migration: {
		check: isMigration,
		yes: [
			"db/migrations/001_init.sql",
			"migration/x.ts",
			"schema.sql",
			String.raw`db\migrations\x.ts`, // S3 rev. 1 pin
		],
		no: ["src/migrate.ts"],
	},
	ci: {
		check: isCiConfig,
		yes: [
			".github/workflows/ci.yml",
			".github/workflows/release.yaml",
			".gitlab-ci.yml",
			".circleci/config.yml",
			"azure-pipelines.yml",
			"Jenkinsfile",
			".travis.yml",
			"bitbucket-pipelines.yml",
			".buildkite/pipeline.yml",
			"azure-pipelines.yaml", // S3 rev. 1
		],
		no: [".github/CODEOWNERS", "docs/ci.md"],
	},
	container: {
		check: isContainerFile,
		yes: [
			"Dockerfile",
			"Dockerfile.prod",
			"api.dockerfile",
			"Containerfile",
			"docker-compose.yml",
			"docker-compose.override.yaml",
			"compose.yaml",
			".dockerignore",
			"compose.override.yaml", // S3 rev. 1
			"compose.yml", // S3 rev. 1 pin
		],
		no: ["docs/docker.md"],
	},
	env: {
		check: isEnvFile,
		yes: [".env", ".env.local", ".env.production", "config/app.env"],
		no: [
			".env.example",
			".env.sample",
			".env.template",
			"src/environment.ts",
			".env.production.example", // S3 rev. 1
			".env.local.example", // S3 rev. 1
			".env.dist", // W3a S3a: a placeholder template too
			".env.local.dist",
			"config/app.env.example",
			"config/app.env.dist",
		],
	},
};

const git = (repo, ...args) =>
	execFileSync("git", args, {
		cwd: repo,
		encoding: "utf-8",
		stdio: ["ignore", "pipe", "ignore"],
	}).trim();

/** review-range's category and manifest flag for a change to `file` alone. */
function reviewRangeOf(file) {
	const { kv, manifest } = reviewRangeRun(file);
	return `${manifest.shards[0]?.category}/${kv.manifest_changed}`;
}

/** review-range's shard categories and excluded files for a change to `file` alone. */
function reviewRangeSplitOf(file) {
	const { manifest } = reviewRangeRun(file);
	return {
		categories: manifest.shards.map((shard) => shard.category),
		excluded: manifest.excludedFiles,
	};
}

/** review-range's header fields and changed-files manifest for a working-tree
    change to `file` alone (force-added, so vendored paths are committed too). */
function reviewRangeRun(file) {
	const repo = mkdtempSync(join(tmpdir(), "odin-s3-"));
	try {
		git(repo, "init", "-q", "-b", "main");
		git(repo, "config", "user.email", "s3@example.invalid");
		git(repo, "config", "user.name", "s3");
		mkdirSync(dirname(join(repo, file)), { recursive: true });
		writeFileSync(join(repo, file), "v1\n");
		writeFileSync(join(repo, "README.md"), "x\n");
		git(repo, "add", "-f", ".");
		git(repo, "commit", "-q", "-m", "init");
		writeFileSync(join(repo, file), "v2\n");
		const out = execFileSync("node", [REVIEW_RANGE, "working"], {
			cwd: repo,
			encoding: "utf-8",
		});
		const head = out.split("---changed-files---\n")[0];
		const kv = Object.fromEntries(
			head
				.trim()
				.split("\n")
				.map((line) => line.match(/^(\w+):\s+(.*)$/))
				.filter(Boolean)
				.map((m) => [m[1], m[2]]),
		);
		const manifest = JSON.parse(
			readFileSync(resolve(repo, kv.changed_files_manifest), "utf8"),
		);
		return { kv, manifest };
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
}

/**
 * "OK" when a sibling Vitest suite under the repository root passes on its own run.
 * Those suites were plain `node <file>` scripts that printed OK last; they now run
 * under Vitest, so this runs them the same way and throws (with its output) on failure.
 */
const scriptResult = (script) => {
	execFileSync(
		process.execPath,
		[join(ROOT, "node_modules/vitest/vitest.mjs"), "run", script],
		{
			cwd: ROOT,
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "pipe"],
		},
	);
	return "OK";
};

describe("path vocabulary (S3)", () => {
	it("recognizes every manifest and lockfile of the union", () => {
		expect.soft(mismatches(isManifest, MANIFESTS, true)).toEqual([]);
		expect
			.soft(mismatches(isManifest, OLD_BASENAME_MANIFESTS, true))
			.toEqual([]);
		expect
			.soft(
				mismatches(
					isManifest,
					[
						"mypackage.json",
						"package.json.bak",
						"src/pom.xml.txt",
						"docs/requirements.md",
					],
					false,
				),
			)
			.toEqual([]);
		expect.soft(mismatches(isLockfile, LOCKFILES, true)).toEqual([]);
		expect
			.soft(
				mismatches(
					isLockfile,
					[
						"package.json",
						"Cargo.toml",
						"pom.xml",
						// S3 revision 1 pins
						"go.mod",
						"Pipfile",
						"deno.json",
					],
					false,
				),
			)
			.toEqual([]);
		// S3 revision 1 pinned `uv.lock` out; D15 of S2-scratch-copy adds it (B20).
	});

	it("recognizes the root lane config and nothing that looks like it (S22)", () => {
		expect
			.soft(
				mismatches(
					isLaneConfig,
					[
						".odin-lanes.json",
						"./.odin-lanes.json",
						".\\.odin-lanes.json",
						".rpiv-lanes.json",
						"./.rpiv-lanes.json",
					],
					true,
				),
			)
			.toEqual([]);
		expect
			.soft(
				mismatches(
					isLaneConfig,
					[
						"sub/.odin-lanes.json",
						"odin-lanes.json",
						".odin-lanes.json.bak",
						"docs/.odin-lanes.json.md",
						"sub/.rpiv-lanes.json",
						".rpiv-lanes.json.bak",
					],
					false,
				),
			)
			.toEqual([]);
	});

	it("recognizes migrations, CI config, container files and env files", () => {
		for (const [kind, { check, yes, no }] of Object.entries(KINDS)) {
			expect.soft(mismatches(check, yes, true), `${kind} yes`).toEqual([]);
			expect.soft(mismatches(check, no, false), `${kind} no`).toEqual([]);
		}
	});

	it(
		"categorizes every manifest-only change as manifest",
		() => {
			const cases = {
				"pom.xml": "manifest/yes",
				"requirements.txt": "manifest/yes",
				"build.gradle": "manifest/yes",
				"package.json": "manifest/yes",
				"db/migrations/001.sql": "migration/no",
				Dockerfile: "other/no",
				".env": "other/no",
				// S3 revision 1 pins: ratified precedence.
				"setup.py": "source/yes",
				"docs/package.json": "docs/yes",
				"deno.json": "manifest/yes",
				Gemfile: "manifest/yes",
			};
			const wrong = Object.entries(cases)
				.map(([file, want]) => [file, want, reviewRangeOf(file)])
				.filter(([, want, got]) => got !== want)
				.map(([file, want, got]) => `${file}: got ${got}, want ${want}`);
			expect.soft(wrong).toEqual([]);
			expect.soft(scriptResult("tests/review-range.test.mjs")).toBe("OK");
		},
		REVIEW_RANGE_RUN_TIMEOUT,
	);

	it("keeps the existing source vocabulary", () => {
		expect(scriptResult("tests/source-vocab.test.mjs")).toBe("OK");
	});

	// S4 B34: the S3 residual test debt (s3-review-2-probe.txt) — pins only.
	it(
		"pins the S3 residual vocabulary cases",
		() => {
			expect.soft(reviewRangeOf("src/test/resources/pom.xml")).toBe("test/yes");
			expect
				.soft(
					mismatches(
						isEnvFile,
						[".env.production.sample", ".env.local.template"],
						false,
					),
				)
				.toEqual([]);
			expect.soft(isContainerFile("compose.override.yml")).toBe(true);
		},
		TEST_TIMEOUT,
	);

	// S5 B35 (D17): review-range's GENERATED_PATH_RE and MEDIA_EXT, moved unchanged.
	it(
		"owns the generated and media vocabulary",
		() => {
			const generated = [
				".odin/artifacts/designs/x.md",
				"coverage/lcov.info",
				"dist/a.js",
				"pkg/build/out.js",
				"node_modules/x/index.js",
				"DIST/a.js",
				// The directory word at the end of the path (mutation hardening).
				"pkg/dist",
				// Tool-written files in target repos: migration metadata and codegen output.
				"drizzle/meta/0002_snapshot.json",
				"db/migrations/meta/_journal.json",
				"src/__generated__/schema.ts",
				"src/routeTree.gen.ts",
				"src/api.generated.ts",
				"vendor/jquery.min.js",
				"styles/site.MIN.css",
			];
			expect.soft(mismatches(isGenerated, generated, true)).toEqual([]);
			expect
				.soft(
					mismatches(
						isGenerated,
						[
							"src/distance.ts",
							"builder/x.ts",
							"src/a.ts",
							"distribution.md",
							"src/meta/x.ts",
							"migrations/0001_add_index.sql",
							"src/general.ts",
							"src/generator.ts",
							"src/admin.ts",
						],
						false,
					),
				)
				.toEqual([]);
			const media = [
				..."avif bmp gif ico jpeg jpg mov mp3 mp4 pdf png svg webm webp woff woff2"
					.split(" ")
					.map((ext) => `a.${ext}`),
				"img/A.PNG",
			];
			expect.soft(mismatches(isMedia, media, true)).toEqual([]);
			expect
				.soft(mismatches(isMedia, ["a.ts", "png", "a.png.ts", "a.tiff"], false))
				.toEqual([]);
			// Pins: review-range's exclusions as probed at a historical baseline (s5-brief-probe-rr.txt).
			for (const file of [
				"dist/a.js",
				"DIST/a.js",
				"pkg/build/out.js",
				".odin/artifacts/x.md",
				"coverage/lcov.info",
				"node_modules/x/i.js",
				"img/logo.png",
				"fonts/a.WOFF2",
			]) {
				expect
					.soft(reviewRangeSplitOf(file), file)
					.toEqual({ categories: [], excluded: [file] });
			}
			for (const [file, category] of [
				["src/distance.ts", "source"],
				["builder/x.ts", "source"],
				["a.tiff", "other"],
			]) {
				expect
					.soft(reviewRangeSplitOf(file), file)
					.toEqual({ categories: [category], excluded: [] });
			}
		},
		TEST_TIMEOUT,
	);
});

// S1-pytest-report (.odin/artifacts/designs/2026-11-22_14-04-13_python-project-support.md):
// the Python runner-test vocabulary reprove-red counts languages with.
describe("Python runner-test vocabulary (S1-pytest-report)", () => {
	// isTest and isFixture as answered at a historical baseline, before S1: [isTest, isFixture].
	const AT_BASE = {
		"tests/test_ok.py": [true, false],
		"a/b_test.py": [true, false],
		"test_x.py": [true, false],
		"tests/foo_tests.py": [true, false],
		"tests/x.test.py": [true, false],
		"tests/e2e/test_login.py": [true, true],
		"tests/test_utils/test_x.py": [true, false],
		"tests/test_ok.pyi": [false, false],
		"tests/test_ok.txt": [false, false],
		"src/test/resources/helper.py": [true, false],
		"src/test/resources/latest_data.py": [true, false],
		"tests/conftest.py": [false, false],
		"tests/testing.py": [false, false],
		"tests/test_utils/helper.py": [false, false],
		"tests/a.test.mjs": [true, false],
		"tests/fixtures/x.json": [false, true],
		"fixture/a.py": [false, true],
		"src/__fixtures__/a.ts": [false, true],
		"tests/fixtures/py/tests/test_ok.py": [true, true],
		"testing/test_x.py": [true, true],
		"mocks/x.py": [false, true],
		"__mocks__/a.ts": [false, true],
		"tests/fixtures.py": [false, false],
		"tests/my-fixtures/a.json": [false, false],
	};

	it("B11: isPythonTest and isTestData accept exactly their paths, and reprove-red takes both from source-vocab", () => {
		const PYTHON_TESTS = [
			"tests/test_ok.py",
			"a/b_test.py",
			"test_x.py",
			"tests/foo_tests.py",
			"tests/x.test.py",
			"tests/e2e/test_login.py",
			"tests/test_utils/test_x.py",
			"src/tests/test_x.py",
		];
		const NOT_PYTHON_TESTS = [
			"app/src/test/resources/helper.py",
			"tests/test_ok.pyi",
			"tests/test_ok.txt",
			"src/test/resources/helper.py",
			"src/test/resources/latest_data.py",
			"tests/conftest.py",
			"tests/testing.py",
			"tests/test_utils/helper.py",
			"tests/a.test.mjs",
		];
		const TEST_DATA = [
			"tests/fixtures/x.json",
			"fixture/a.py",
			"src/__fixtures__/a.ts",
			"tests/fixtures/py/tests/test_ok.py",
		];
		const NOT_TEST_DATA = [
			"tests/e2e/test_login.py",
			"testing/test_x.py",
			"mocks/x.py",
			"__mocks__/a.ts",
			"tests/fixtures.py",
			"tests/my-fixtures/a.json",
		];
		expect.soft(mismatches(isPythonTest, PYTHON_TESTS, true)).toEqual([]);
		expect.soft(mismatches(isPythonTest, NOT_PYTHON_TESTS, false)).toEqual([]);
		expect.soft(mismatches(isTestData, TEST_DATA, true)).toEqual([]);
		expect.soft(mismatches(isTestData, NOT_TEST_DATA, false)).toEqual([]);
		for (const [path, answers] of Object.entries(AT_BASE)) {
			expect.soft([isTest(path), isFixture(path)], path).toEqual(answers);
		}
		const reproveRed = readFileSync(
			join(ROOT, "skills/_shared/reprove-red.mjs"),
			"utf-8",
		);
		const fromVocab = reproveRed.match(
			/import\s*\{([^}]*)\}\s*from\s*"\.\/source-vocab\.mjs"/,
		);
		const names = (fromVocab?.[1] ?? "").split(",").map((name) => name.trim());
		expect
			.soft(names)
			.toEqual(expect.arrayContaining(["isPythonTest", "isTestData"]));
	});
});

// S2-scratch-copy (.odin/artifacts/designs/2026-11-22_14-04-13_python-project-support.md).
describe("Python scratch-copy vocabulary (S2-scratch-copy)", () => {
	it("B20: uv.lock is a dependency manifest and a lockfile in any folder", () => {
		expect
			.soft(mismatches(isManifest, ["uv.lock", "py/uv.lock"], true))
			.toEqual([]);
		expect
			.soft(mismatches(isLockfile, ["uv.lock", "py/UV.LOCK"], true))
			.toEqual([]);
		expect.soft(isManifest("uv.lock.bak")).toBe(false);
	});

	// isTestTree's answers at a historical baseline, before S2, for every B15 path.
	const TEST_TREE_AT_BASE = {
		"tests/conftest.py": true,
		"conftest.py": false,
		"src/pkg/conftest.py": false,
		"tests/__init__.py": true,
		"tests/golden/out.json": true,
		"tests/helpers.py": true,
		"tests/fixtures/x.json": true,
		"tests/test_ok.py": true,
		"src/pkg/test_mod.py": true,
		"src/demo/__init__.py": false,
		"src/pkg/helpers.py": false,
		"src/demo/test/utils.py": true,
		"src/demo/specs/x.py": true,
		"my_conftest.py": false,
		"conftest.pyi": false,
		"docs/conftest.md": false,
		"src/conftest.py.bak": false,
	};

	it("B15: isPythonTestSupport accepts conftest.py files, tests and test-tree paths outside src, and reprove-red takes it from source-vocab", () => {
		const SUPPORT = [
			"tests/conftest.py",
			"conftest.py",
			"src/pkg/conftest.py",
			"tests/__init__.py",
			"tests/golden/out.json",
			"tests/helpers.py",
			"tests/fixtures/x.json",
			"tests/test_ok.py",
			"src/pkg/test_mod.py",
		];
		const NOT_SUPPORT = [
			"src/demo/__init__.py",
			"src/pkg/helpers.py",
			"src/demo/test/utils.py",
			"src/demo/specs/x.py",
			"my_conftest.py",
			"conftest.pyi",
			"docs/conftest.md",
			"src/conftest.py.bak",
		];
		expect.soft(mismatches(isPythonTestSupport, SUPPORT, true)).toEqual([]);
		expect
			.soft(mismatches(isPythonTestSupport, NOT_SUPPORT, false))
			.toEqual([]);
		for (const [path, answer] of Object.entries(TEST_TREE_AT_BASE)) {
			expect.soft(isTestTree(path), path).toBe(answer);
		}
		const reproveRed = readFileSync(
			join(ROOT, "skills/_shared/reprove-red.mjs"),
			"utf-8",
		);
		const fromVocab = reproveRed.match(
			/import\s*\{([^}]*)\}\s*from\s*"\.\/source-vocab\.mjs"/,
		);
		const names = (fromVocab?.[1] ?? "").split(",").map((name) => name.trim());
		expect.soft(names).toContain("isPythonTestSupport");
		const vocab = readFileSync(
			join(ROOT, "skills/_shared/source-vocab.mjs"),
			"utf-8",
		);
		// \r?\n: a checkout with core.autocrlf writes this file with CRLF line endings.
		const importable =
			vocab.match(/\/\/ Importable:([\s\S]*?)\r?\n\r?\n/)?.[1] ?? "";
		expect.soft(importable).toMatch(/\bisPythonTestSupport\b/);
	});

	// #17: a re-proof runs the slice's new tests against the base's code, so the support
	// code that sits under the test tree stays at its base version.
	it("#17: isPythonSupportCode accepts a .py file that is neither a test nor a conftest.py", () => {
		const SUPPORT_CODE = [
			"tests/pkg/impl.py",
			"tests/pkg/__init__.py",
			"tests/__init__.py",
			"tests/helpers.py",
			"tests/fixtures/store.py",
			"tests/fixtures/__main__.py",
			"src/demo/fixtures/store.py",
		];
		const NOT_SUPPORT_CODE = [
			"tests/pkg/test_impl.py",
			"tests/fixtures/test_manifest.py",
			"tests/x_test.py",
			"tests/conftest.py",
			"conftest.py",
			"tests/fixtures/manifest.toml",
			"tests/fixtures/x.json",
			"tests/golden/out.csv",
			"tests/conftest.pyi",
			// Production code is outside the test tree: never in the copy set at all.
			"src/demo/__init__.py",
			"src/demo/test/utils.py",
		];
		expect
			.soft(mismatches(isPythonSupportCode, SUPPORT_CODE, true))
			.toEqual([]);
		expect
			.soft(mismatches(isPythonSupportCode, NOT_SUPPORT_CODE, false))
			.toEqual([]);
	});

	// W3a S1 (B3, B4): the JS parallel. A JS/TS code file under a fixture, e2e or mock
	// folder that is not a test is support code, kept at its base version in a re-proof;
	// `__mocks__/` files are wiring (the parallel of `conftest.py`) and stay overlaid, and
	// so does anything that is not JS/TS code (data, even a `.py` file in a JS repo).
	it("W3a S1: isJsSupportCode accepts a JS/TS code file under a fixture folder that is neither a test nor a __mocks__ file", () => {
		const SUPPORT_CODE = [
			"tests/fixtures/store.ts",
			"tests/fixtures/store.tsx",
			"tests/fixtures/a.mts",
			"tests/fixtures/a.cts",
			"tests/fixtures/a.js",
			"tests/fixtures/a.jsx",
			"tests/fixtures/a.mjs",
			"tests/fixtures/a.cjs",
			"e2e/pages/cart.page.ts",
			"web/e2e/helpers/login.ts",
			"testing/setup.ts",
			"src/mocks/server.ts",
			"tests/__fixtures__/users.ts",
		];
		const NOT_SUPPORT_CODE = [
			"tests/fixtures/store.test.ts",
			"e2e/cart.spec.ts",
			"src/__mocks__/api.ts",
			"tests/__mocks__/api.ts",
			"__mocks__/fs.js",
			"tests/fixtures/cart.json",
			"tests/fixtures/data.py",
			"tests/fixtures/style.css",
			"tests/fixtures/types.d.json",
			"tests/helpers.ts",
			"src/cart.ts",
		];
		expect.soft(mismatches(isJsSupportCode, SUPPORT_CODE, true)).toEqual([]);
		expect
			.soft(mismatches(isJsSupportCode, NOT_SUPPORT_CODE, false))
			.toEqual([]);
		// Python keeps its own rule: a .py support file is Python's, never JS's.
		expect.soft(isJsSupportCode("tests/fixtures/store.py")).toBe(false);
		expect.soft(isPythonSupportCode("tests/fixtures/store.ts")).toBe(false);
	});

	it("isJsTestHelper takes JS support code and a JS/TS helper under a test tree outside src/", () => {
		const HELPERS = [
			"tests/helpers.ts",
			"test/utils.js",
			"spec/support/login.mjs",
			"web/tests/setup.tsx",
			"users.fixture.ts",
			"tests/fixtures/store.ts",
			"e2e/pages/cart.page.ts",
			"src/mocks/server.ts",
		];
		const NOT_HELPERS = [
			"tests/cart.test.ts",
			"e2e/cart.spec.ts",
			"tests/__mocks__/api.ts",
			"__mocks__/fs.js",
			"src/demo/tests/helpers.ts",
			"src/cart.ts",
			"tests/helpers.py",
			"tests/data.json",
			"lib/helpers.ts",
		];
		expect.soft(mismatches(isJsTestHelper, HELPERS, true)).toEqual([]);
		expect.soft(mismatches(isJsTestHelper, NOT_HELPERS, false)).toEqual([]);
	});
});

// W2a S4b: doctor's python check skips fixture and mock folders, but not `e2e/` or
// `testing/`, which may hold a real standalone Python project.
describe("fixture-or-mock folder vocabulary (doctor python, W2a S4b)", () => {
	// isFixture's pattern at a historical baseline, before it was split.
	const IS_FIXTURE_AT_BASE =
		/(^|\/)(e2e|fixtures?|__fixtures__|__mocks__|mocks|testing)(\/|$)/i;
	const SEGMENTS = [
		"e2e",
		"E2E",
		"fixture",
		"fixtures",
		"Fixtures",
		"__fixtures__",
		"__mocks__",
		"mocks",
		"mock",
		"testing",
		"tests",
		"src",
		"my-fixtures",
		"fixtures.py",
		"e2eSettings.ts",
		"mocking-bird.ts",
		"a.py",
	];
	/** Every path of one to three SEGMENTS. */
	const PATHS = SEGMENTS.flatMap((a) => [
		a,
		...SEGMENTS.flatMap((b) => [
			`${a}/${b}`,
			...SEGMENTS.map((c) => `${a}/${b}/${c}`),
		]),
	]);

	it("isFixtureOrMock takes fixture and mock folders, never e2e or testing", () => {
		const FIXTURE_OR_MOCK = [
			"tests/fixtures/pytest-sample/pyproject.toml",
			"tests/fixtures/pytest-sample/tests/test_ok.py",
			"fixture/a.py",
			"src/__fixtures__/a.ts",
			"__mocks__/a.ts",
			"lib/mocks/x.py",
			"Fixtures/a.py",
			"tests/fixtures",
		];
		const NOT_FIXTURE_OR_MOCK = [
			"e2e/pyproject.toml",
			"e2e/tests/test_login.py",
			"testing/test_x.py",
			"tests/e2e/test_login.py",
			"tests/fixtures.py",
			"tests/my-fixtures/a.json",
			"lib/mocking-bird.ts",
			"src/mock/x.py",
			"pyproject.toml",
		];
		expect.soft(mismatches(isFixtureOrMock, FIXTURE_OR_MOCK, true)).toEqual([]);
		expect
			.soft(mismatches(isFixtureOrMock, NOT_FIXTURE_OR_MOCK, false))
			.toEqual([]);
	});

	it("isFixture answers as it did before the split, and isFixtureOrMock is inside it", () => {
		expect(PATHS.length).toBeGreaterThan(5000);
		expect(
			PATHS.filter((path) => isFixture(path) !== IS_FIXTURE_AT_BASE.test(path)),
		).toEqual([]);
		expect(
			PATHS.filter((path) => isFixtureOrMock(path) && !isFixture(path)),
		).toEqual([]);
		expect(
			PATHS.filter((path) => isTestData(path) && !isFixtureOrMock(path)),
		).toEqual([]);
	});
});

// W2a S5b: schema and API-surface files, named for certain by a file name or extension.
describe("schema and API-surface vocabulary (W2a S5b)", () => {
	const kindOf = (path) =>
		SCHEMA_KINDS.filter(([, is]) => is(path)).map(([kind]) => kind);

	it("owns one labelled predicate per kind, in reason order", () => {
		expect(SCHEMA_KINDS.map(([kind]) => kind)).toEqual([
			"openapi spec",
			"graphql schema",
			"protobuf schema",
			"prisma schema",
			"avro schema",
			"json schema",
		]);
		expect(Object.isFrozen(SCHEMA_KINDS)).toBe(true);
	});

	it("names each kind by file name or extension only, in any folder and case", () => {
		const yes = {
			"openapi.yaml": "openapi spec",
			"openapi.yml": "openapi spec",
			"openapi.json": "openapi spec",
			"swagger.yaml": "openapi spec",
			"swagger.yml": "openapi spec",
			"swagger.json": "openapi spec",
			"api/v1/billing.openapi.yaml": "openapi spec",
			"Swagger.JSON": "openapi spec",
			[String.raw`api\openapi.yaml`]: "openapi spec",
			"schema.graphql": "graphql schema",
			"src/user.graphql": "graphql schema",
			"src/user.GQL": "graphql schema",
			"proto/a.proto": "protobuf schema",
			"schema.prisma": "prisma schema",
			"prisma/schema/post.prisma": "prisma schema",
			"events/order.avsc": "avro schema",
			"events/order.avdl": "avro schema",
			"gen/api/v1/service.swagger.json": "openapi spec",
			"api/billing.swagger.yaml": "openapi spec",
			"config.schema.json": "json schema",
		};
		for (const [path, kind] of Object.entries(yes)) {
			expect.soft(kindOf(path), path).toEqual([kind]);
		}
		for (const path of [
			"src/schema-utils.ts",
			"src/openapi.ts",
			"openapi.md",
			"openapi.yaml.orig",
			"swagger-ui/index.html",
			"src/myopenapi.yaml",
			".openapi.yaml",
			"src/graphql/index.ts",
			"src/user.graphql.ts",
			"src/protocol.ts",
			"src/prisma/client.ts",
			"schema.json",
			".schema.json",
			"src/user.avsc.ts",
			"src/user.avdl.ts",
			".swagger.json",
			"db/schema.sql",
		]) {
			expect.soft(kindOf(path), path).toEqual([]);
		}
	});

	it("leaves a schema file in a generated folder generated", () => {
		for (const path of [
			"dist/openapi.json",
			"build/schema.graphql",
			"src/__generated__/schema.graphql",
			"src/api.generated.proto",
		]) {
			expect.soft(isGenerated(path), path).toBe(true);
		}
	});
});
