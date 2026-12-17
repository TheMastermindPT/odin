// source-vocab.mjs — the single owner of the language/file vocabulary shared across
// BOTH skills' helpers (shared-vocab-union): which extensions count as reviewable
// source, which extensions a citation can point at, and which paths are tests.
//
// Extracted when two copies were found with OPPOSITE language postures: the AR
// helpers' source set spans ten non-JS languages (source-set.mjs) while the
// citation grammar's extension whitelist was JS/web-only — so on a Python/Go
// target the prose-cite ambiguity gates silently no-oped. The values here are the
// UNION of the prior copies; `skills/architectural-review/_helpers/source-set.mjs`
// re-exports them so its consumers (metrics, mutation, semantic, layer-rules)
// keep their import path.
//
// It also owns the RISK vocabulary (D15 of the risk-lanes design, S3): dependency
// manifests and lockfiles (the union of review-range.mjs's two former regexes), the
// install inputs a linked dependency folder was installed from (their union with
// package-manager config, odin#67),
// migrations, CI config, container files and env files —
// so the lane classifier and review-range read one list instead of copies — and the
// schema and API-surface kinds the lane classifier reports (SCHEMA_KINDS, W2a S5b).
//
// Importable-only: no CLI, no isMain.
// Importable: SOURCE_EXT, CITE_EXT, extOf, isSource, isTest, isFixtureOrMock, isFixture,
// isTestTree, isPythonTest, isTestData, isPythonTestSupport, isPythonSupportCode,
// JS_CODE_EXTS, isJsSupportCode, isJsTestHelper, TEST_EXCLUDE_RE, isManifest, isLockfile, isInstallInput, isMigration, isCiConfig, isContainerFile, LANE_CONFIG_FILE,
// LANE_CONFIG_FILES, isLaneConfig, isEnvFile, secretPathKind, isSecretPath, SCHEMA_KINDS, isGenerated, isMedia,
// isToolConfig, isToolHome, COSMIC_SESSIONS.

import { homedir } from "node:os";

/** Extensions that count as reviewable source code (metrics, mutation, semantic). */
export const SOURCE_EXT = new Set([
	"ts",
	"tsx",
	"js",
	"jsx",
	"mjs",
	"cjs",
	"cts",
	"mts",
	"py",
	"go",
	"rs",
	"java",
	"kt",
	"cs",
	"rb",
	"php",
	"swift",
	"scala",
]);

/**
 * Extensions a `file.ext:line` citation can point at: every source extension PLUS
 * the non-code citation targets the old citation-grammar whitelist carried
 * (SQL, styles, config, docs). Strict union of the two prior copies — no novelties.
 */
export const CITE_EXT = new Set([
	...SOURCE_EXT,
	"sql",
	"css",
	"scss",
	"json",
	"yaml",
	"yml",
	"toml",
	"md",
]);

/** Lower-cased extension of a path ("" when none). */
export const extOf = (p) => {
	const b = p.slice(p.lastIndexOf("/") + 1);
	const dot = b.lastIndexOf(".");
	return dot < 0 ? "" : b.slice(dot + 1).toLowerCase();
};

/** True if the path's extension is a reviewable source extension. */
export const isSource = (p) => SOURCE_EXT.has(extOf(p));

/**
 * True if the path is a test file by ANY supported language's convention — not just
 * the JS/TS `.test./.spec./__tests__` idioms. The per-language FILE patterns are
 * unambiguous; generic `test/`/`tests/`/`spec/` DIRECTORY matching is deliberately
 * NOT included (a JS repo's `test/` utilities dir would silently reclassify and move
 * every metrics baseline) — `src/test/` is the one directory convention included
 * because it is the Maven/Gradle standard and collides with nothing.
 */
export const isTest = (p) =>
	/\.(test|spec)\.[a-z]+$/i.test(p) || // JS/TS: foo.test.ts, foo.spec.js
	/(^|\/)__tests__\//.test(p) || // JS/TS: __tests__ trees
	/_tests?\.(go|py|rb|ex|exs)$/i.test(p) || // Go/Python/Ruby/Elixir: foo_test.go, foo_test.py
	/(^|\/)test_[^/]*\.py$/i.test(p) || // Python: test_foo.py
	/Tests?\.(java|kt|kts|cs|scala|swift|php)$/.test(p) || // JVM/C#/Swift/PHP: FooTest.java, FooTests.cs (case-sensitive — else contest.java classifies)
	/_spec\.rb$/i.test(p) || // Ruby: foo_spec.rb
	/(^|\/)src\/test\//.test(p); // Maven/Gradle standard test tree

/**
 * True for a path in a fixture or mock folder: `fixtures`, `fixture`, `__fixtures__`,
 * `mocks` or `__mocks__` (isTestData plus the mock folders). Narrower than isFixture,
 * which also takes `e2e/` and `testing/`: those may hold a real standalone project, so
 * doctor's python check skips only these.
 */
export const isFixtureOrMock = (p) =>
	isTestData(p) || /(^|\/)(__mocks__|mocks)(\/|$)/i.test(p);

/**
 * True if the path lives in a conventional test-SUPPORT directory: e2e harnesses,
 * fixture or mock trees. Deliberately separate from isTest — that names files a
 * runner EXECUTES, this names files that exist to FEED tests, where near-identical
 * shapes are the point rather than a defect.
 */
export const isFixture = (p) =>
	isFixtureOrMock(p) || /(^|\/)(e2e|testing)(\/|$)/i.test(p);

/**
 * True if the path exists FOR tests in any form: isTest, isFixture, a `test/`, `tests/` or
 * `spec/` directory, or a fixture-named file (`users.fixture.ts`, `user-fixtures.ts`).
 * Broader than isTest ON PURPOSE and kept separate from it — the generic test directories
 * isTest deliberately leaves out would move metrics' test-theater counts, mutation
 * eligibility and the depcruise exclude. For classifying duplication: test support
 * copying production code is a test finding, not an architecture one.
 */
export const isTestTree = (p) =>
	isTest(p) ||
	isFixture(p) ||
	/(^|\/)(tests?|specs?)\//i.test(p) ||
	/[._-]fixtures?\.[a-z]+$/i.test(p);

/**
 * True for a `.py` file isTest accepts outside a Maven/Gradle `src/test/` tree, where
 * `.py` files are resources. pytest runs any file it is handed by path, so every `.py`
 * file odin calls a test counts: `test_*.py`, `*_test.py`, `*_tests.py`, `x.test.py`,
 * and any `.py` file under `__tests__/`.
 * Narrower than isTest; reprove-red counts a slice's Python runner tests with it.
 */
export const isPythonTest = (p) =>
	isTest(p) && extOf(p) === "py" && !/(^|\/)src\/test\//.test(p);

/**
 * True for a path in a test-DATA folder: `fixtures`, `fixture` or `__fixtures__`.
 * Narrower than isFixture, which also takes `e2e/`, `testing/`, `mocks/` and
 * `__mocks__/` — folders that hold real tests, not data a test reads.
 */
export const isTestData = (p) =>
	/(^|\/)(fixtures?|__fixtures__)(\/|$)/i.test(p);

/** True for a file named exactly `conftest.py`, in any folder. */
const isConftest = (p) => /(^|\/)conftest\.py$/.test(p);

/**
 * True for a path a Python run's scratch copy takes from the slice (D19 of the
 * Python-support design, S2-scratch-copy): any file named exactly `conftest.py`, any
 * path isTest accepts, and any path isTestTree accepts that has no `src` folder in it.
 * isTestTree's folder rule also matches production packages (`src/demo/test/utils.py`),
 * so inside a `src` folder only tests and `conftest.py` count. From odin#17 on the copy
 * writes only the set's tests, `conftest.py` files and test data: its support code
 * (isPythonSupportCode) keeps its base version.
 */
export const isPythonTestSupport = (p) =>
	isConftest(p) || isTest(p) || (isTestTree(p) && !/(^|\/)src\//.test(p));

/**
 * True for SUPPORT CODE under the test tree: a `.py` file a Python run's scratch copy
 * would take (isFixture or isPythonTestSupport) that is neither a test (isTest) nor a
 * `conftest.py` — `tests/pkg/impl.py`, `tests/fixtures/store.py`, a test package's
 * `__init__.py`. A re-proof runs the slice's new tests against the base's code, and this
 * is code: it keeps its base version (odin#17). Tests, `conftest.py` files (test wiring)
 * and non-`.py` test data are not support code.
 */
export const isPythonSupportCode = (p) =>
	extOf(p) === "py" &&
	!isTest(p) &&
	!isConftest(p) &&
	(isFixture(p) || isPythonTestSupport(p));

/** The JS/TS code extensions, in the order a module resolver tries them for a
    specifier with none (js-import-red.mjs). */
export const JS_CODE_EXTS = Object.freeze([
	"ts",
	"tsx",
	"mts",
	"cts",
	"js",
	"jsx",
	"mjs",
	"cjs",
]);

/**
 * True for JS SUPPORT CODE (W3a S1), the parallel of isPythonSupportCode for a run that
 * is not Python's: a JS/TS code file (JS_CODE_EXTS) under a fixture, e2e, testing or mock
 * folder (isFixture) that is not a test (isTest) and not under `__mocks__/` —
 * `tests/fixtures/store.ts`, `e2e/pages/cart.page.ts`. It keeps its base version in a
 * re-proof. `__mocks__/` files are test wiring (the parallel of `conftest.py`), and a
 * file that is not JS/TS code (data, even a `.py` file in a JS repo) is not support code.
 * Unlike Python's rule it never takes the generic `tests/` folders (isTestTree): outside
 * a Python run only tests and fixtures are copied at all.
 */
export const isJsSupportCode = (p) =>
	JS_CODE_EXTS.includes(extOf(p)) &&
	isFixture(p) &&
	!isTest(p) &&
	!/(^|\/)__mocks__\//.test(p);

/**
 * True for a JS TEST HELPER (odin#6): JS support code (isJsSupportCode), or a JS/TS code
 * file under a test tree (isTestTree) outside a `src` folder that is not a test and not
 * under `__mocks__/`, such as `tests/helpers.ts`. A run that is not Python's writes none
 * of them from the slice: each keeps its base version and is named, unless the call
 * overlays it with `--support`. Wider than isJsSupportCode, which a run copies by.
 */
export const isJsTestHelper = (p) =>
	isJsSupportCode(p) ||
	(JS_CODE_EXTS.includes(extOf(p)) &&
		isTestTree(p) &&
		!isTest(p) &&
		!/(^|\/)src\//.test(p) &&
		!/(^|\/)__mocks__\//.test(p));

// Regex-source STRING for the generated .dependency-cruiser.cjs (layer-rules), kept
// byte-identical to the prior inline literal so the generated CI config is unchanged.
// Narrower than isTest ON PURPOSE: dependency-cruiser only cruises JS/TS, so the
// non-JS conventions above would be dead weight in a generated config.
export const TEST_EXCLUDE_RE = "\\.(test|spec)\\.[a-z]+$|(^|/)__tests__/";

// ---- risk vocabulary (D15, S3) -------------------------------------------------

/** A path with `/` separators, so one rule serves Windows paths too. */
const slashed = (p) => p.replace(/\\/g, "/");

/** The file name of a path ("a/b/C.txt" → "C.txt"). */
const baseOf = (p) => slashed(p).slice(slashed(p).lastIndexOf("/") + 1);

// Dependency manifests and lockfiles: the union of review-range.mjs's MANIFEST_RE
// (23 alternatives) and its strict subset MANIFEST_BASENAME_RE, plus uv's `uv.lock`
// (D15 of the Python-support design, S2-scratch-copy).
const MANIFEST_NAME_RE =
	/^(package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|deno\.(json|jsonc|lock)|cargo\.(toml|lock)|go\.(mod|sum)|pyproject\.toml|requirements[^/]*\.txt|poetry\.lock|uv\.lock|pipfile(\.lock)?|setup\.(py|cfg)|gemfile(\.lock)?|composer\.(json|lock)|pom\.xml|build\.gradle(\.kts)?|settings\.gradle(\.kts)?|mix\.(exs|lock)|[^/]+\.csproj|packages\.config|paket\.(dependencies|lock))$/i;
// The lockfile subset of that union, `uv.lock` included.
const LOCKFILE_NAME_RE =
	/^(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|deno\.lock|cargo\.lock|go\.sum|poetry\.lock|uv\.lock|pipfile\.lock|gemfile\.lock|composer\.lock|mix\.lock|paket\.lock)$/i;

/** True for a dependency manifest or lockfile, in any directory, any case. */
export const isManifest = (p) => MANIFEST_NAME_RE.test(baseOf(p));
/** True for a dependency lockfile (a subset of isManifest). */
export const isLockfile = (p) => LOCKFILE_NAME_RE.test(baseOf(p));

// Package-manager configuration that drives an install besides the manifests and
// lockfiles (odin#67): npm, pnpm, Yarn (Berry's Plug'n'Play files too) and Bun settings,
// and the Python version uv or pyenv pick a `.venv`'s interpreter from.
const INSTALL_CONFIG_NAME_RE =
	/^(\.npmrc|pnpm-workspace\.yaml|\.pnpmfile\.cjs|\.yarnrc(\.yml)?|\.pnp\.(cjs|loader\.mjs)|bunfig\.toml|\.python-version)$/i;

/** True for an install input: what a package manager reads when it installs a
    dependency folder. The union of the manifests and lockfiles (isManifest), the
    package-manager configuration above, and any file under a `patches/` folder (pnpm's
    patched dependencies). */
export const isInstallInput = (p) =>
	isManifest(p) ||
	INSTALL_CONFIG_NAME_RE.test(baseOf(p)) ||
	/(^|\/)patches\//i.test(slashed(p));

/** A migration: a `migration(s)` directory or a `.sql` file — the one rule
    review-range.mjs imports. */
export const isMigration = (p) =>
	/(^|\/)migrations?\//i.test(slashed(p)) || extOf(slashed(p)) === "sql";

const CI_PATH_RE =
	/(^|\/)(\.github\/workflows\/[^/]+\.ya?ml|\.gitlab-ci\.yml|\.circleci\/.+|azure-pipelines\.ya?ml|Jenkinsfile|\.travis\.yml|bitbucket-pipelines\.yml|\.buildkite\/.+)$/;
/** A CI pipeline definition. */
export const isCiConfig = (p) => CI_PATH_RE.test(slashed(p));

const CONTAINER_NAME_RE =
	/^(dockerfile(\..+)?|.+\.dockerfile|containerfile|docker-compose[^/]*\.ya?ml|compose(\.[^/]+)?\.ya?ml|\.dockerignore)$/i;
/** A container build or compose file. */
export const isContainerFile = (p) => CONTAINER_NAME_RE.test(baseOf(p));

/** The repo-root file of per-repository lane thresholds (D9, D33). */
export const LANE_CONFIG_FILE = ".odin-lanes.json";
/** The lane thresholds file a repository set up for rpiv still holds: read only
    where LANE_CONFIG_FILE is absent. */
const LEGACY_LANE_CONFIG_FILE = ".rpiv-lanes.json";
/** The lane thresholds files in the order they are looked for. */
export const LANE_CONFIG_FILES = Object.freeze([
	LANE_CONFIG_FILE,
	LEGACY_LANE_CONFIG_FILE,
]);

/** The Cosmic Ray session files looked for at a project root, in order (D52 of the
    Python-support design, S8-cosmic-ray): read by mutation.mjs, reported by tool-probe. */
export const COSMIC_SESSIONS = ["cosmic-ray.sqlite", "session.sqlite"];
/** A root lane thresholds file itself (either name) — never a nested or
    look-alike name (D33). */
export const isLaneConfig = (p) =>
	LANE_CONFIG_FILES.includes(slashed(p).replace(/^\.\//, ""));

// `.env`, `.env.<x>`, `<x>.env` — except the placeholder templates (developer
// choice, D15): `.env[.<x>]` or `<x>.env` ending in .example, .sample, .template or
// .dist (W3a S3a).
const ENV_NAME_RE = /^(\.env(\..+)?|.+\.env)$/i;
const ENV_TEMPLATE_RE =
	/^(\.env(\..+)?|.+\.env)\.(example|sample|template|dist)$/i;
/** A real environment file (templates excluded). */
export const isEnvFile = (p) => {
	const base = baseOf(p);
	return ENV_NAME_RE.test(base) && !ENV_TEMPLATE_RE.test(base);
};

// Files whose contents are a secret (W3a S3b): what the secret-read guard
// (hooks/guard-secret-reads.mjs) keeps out of Claude's context. Every name compares in
// lower case on every OS, so `.ENV` and `ID_RSA` count on Linux too. A `.pub` key is
// public, and the env templates (ENV_TEMPLATE_RE) hold no values.
const SSH_KEY_NAMES = new Set([
	"id_rsa",
	"id_dsa",
	"id_ecdsa",
	"id_ed25519",
	"id_ecdsa_sk",
	"id_ed25519_sk",
]);
const KEY_STORE_EXTS = new Set(["pem", "key", "p12", "pfx", "jks"]);
const CREDENTIAL_NAMES = new Set([
	".netrc",
	"_netrc",
	".pypirc",
	".git-credentials",
	".credentials.json",
	"application_default_credentials.json",
	"credentials.tfrc.json",
]);
// Terraform state (`*.tfstate`, its `.backup`) holds every secret its resources
// were given.
const TFSTATE_RE = /\.tfstate(\.backup)?$/;
// Credential files whose own name is too common to judge alone (`credentials`,
// `config`, `hosts.yml`, `secrets.json`): only the tool's own folder makes one a
// secret. Matched on the lower-cased `/` path.
const CREDENTIAL_PATH_RES = [
	/(^|\/)\.aws\/credentials$/,
	/(^|\/)(gh|github cli)\/hosts\.yml$/,
	/(^|\/)\.docker\/config\.json$/,
	/(^|\/)\.kube\/config$/,
	/(^|\/)usersecrets\/[^/]+\/secrets\.json$/,
	/(^|\/)gcloud\/(credentials|access_tokens)\.db$/,
	/(^|\/)\.azure\/msal_token_cache\.json$/,
];
// npm's user config holds registry tokens; a project's `.npmrc` usually holds only
// settings, so only the one in the home folder counts.
const homeNpmrcs = () => [
	"~/.npmrc",
	`${slashed(homedir()).toLowerCase()}/.npmrc`,
];
const isCredentialFile = (base, path) =>
	CREDENTIAL_NAMES.has(base) ||
	TFSTATE_RE.test(base) ||
	CREDENTIAL_PATH_RES.some((re) => re.test(path)) ||
	(base === ".npmrc" && homeNpmrcs().includes(path));
const SECRET_KINDS = [
	["env file", isEnvFile],
	["SSH private key", (base) => SSH_KEY_NAMES.has(base)],
	["key or certificate file", (base) => KEY_STORE_EXTS.has(extOf(base))],
	["credentials file", isCredentialFile],
];

/** The kind of secret file `p` is ("env file", "SSH private key", "key or certificate
    file", "credentials file"), or null when it is none. Either separator, any case. */
export const secretPathKind = (p) => {
	const path = slashed(String(p)).toLowerCase();
	const base = baseOf(path);
	return (
		SECRET_KINDS.find(([, test]) => base !== "" && test(base, path))?.[0] ??
		null
	);
};

/** True when `p` names a secret file (secretPathKind). */
export const isSecretPath = (p) => secretPathKind(p) !== null;

// Schema and API-surface files (W2a S5b): each kind is named by a file name or an
// extension that means that format and nothing else — never by a word inside a name
// (`schema-utils.ts`, `openapi-client.ts` say nothing). `.sql` is not here: every
// `.sql` file is already a migration (isMigration), so it is never counted twice.
// `.graphql`/`.gql` also hold client operations; they are the API contract too.
const SCHEMA_NAME_RES = [
	[
		"openapi spec",
		/^(openapi|swagger|.+\.openapi|.+\.swagger)\.(ya?ml|json)$/i,
	],
	["graphql schema", /\.(graphql|gql)$/i],
	["protobuf schema", /\.proto$/i],
	["prisma schema", /\.prisma$/i],
	["avro schema", /\.(avsc|avdl)$/i],
	["json schema", /^.+\.schema\.json$/i],
];
/** The schema and API-surface kinds, `[label, predicate]` in reason order: the lane
    classifier reports a match as `<label>: <path>`. */
export const SCHEMA_KINDS = Object.freeze(
	SCHEMA_NAME_RES.map(([kind, re]) =>
		Object.freeze([kind, (p) => re.test(baseOf(p))]),
	),
);

// Generated/vendored paths and media files (D17 of the risk-lanes design, S5):
// review-range.mjs's former GENERATED_PATH_RE and MEDIA_EXT, so review-range and
// the lane CLI drop the same files. metrics.mjs keeps its own, different
// "generated" rule (D15 note). Target repos add tool-written files: migration
// metadata (`<migrations|drizzle>/meta/`), codegen output (`__generated__/`,
// `*.gen.*`, `*.generated.*`) and minified bundles — reviewing them only produces
// false peers and inflated line counts.
const GENERATED_PATH_RE =
	/(^|\/)(\.odin\/artifacts|coverage|dist|build|node_modules|__generated__|(migrations?|drizzle)\/meta)(\/|$)/i;
const GENERATED_NAME_RE = /\.(gen|generated|min)\.[a-z0-9]+$/i;
const MEDIA_EXT = new Set([
	"avif",
	"bmp",
	"gif",
	"ico",
	"jpeg",
	"jpg",
	"mov",
	"mp3",
	"mp4",
	"pdf",
	"png",
	"svg",
	"webm",
	"webp",
	"woff",
	"woff2",
]);
/** A generated or vendored path (build output, coverage, dependencies, artifacts). */
export const isGenerated = (p) =>
	GENERATED_PATH_RE.test(p) || GENERATED_NAME_RE.test(p);
/** A media file (image, video, audio, font, PDF). */
export const isMedia = (p) => MEDIA_EXT.has(extOf(p));

// Tool config files (W4 fix 3 P3): a JS/TS file a build, lint or test tool loads for
// its settings, never a module another one imports. `odin surface` leaves them out of
// the public surface, so a settings edit (CommonJS, guessed) never reads as unseen API.
const TOOL_CONFIG_NAME_RES = [
	/^[^/]+\.config\.(js|cjs|mjs|ts|cts|mts)$/,
	/^\.[^/]*rc\.(js|cjs|mjs|ts|cts|mts)$/,
	/^\.dependency-cruiser\.[^/]+$/,
];
/** A tool config file: `*.config.<js|ts...>`, `.*rc.<js|ts...>`, `.dependency-cruiser.*`. */
export const isToolConfig = (p) =>
	TOOL_CONFIG_NAME_RES.some((re) => re.test(baseOf(p)));

// The tool's own folder: artifacts, evidence (review rounds, mutant scripts, logs),
// decisions and guidance. Wider than GENERATED_PATH_RE's `.odin/artifacts` on
// purpose: evidence is not generated (it stays reviewable), but no file in here is
// product code, even one with a source extension.
const TOOL_HOME_RE = /(^|\/)\.odin(\/|$)/;
/** A path inside the tool's own `.odin/` folder. */
export const isToolHome = (p) => TOOL_HOME_RE.test(slashed(p));
