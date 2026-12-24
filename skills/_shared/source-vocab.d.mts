// Types of source-vocab.mjs's test-file vocabulary, for src/ (allowJs is off).

export declare const isTest: (path: string) => boolean;
/** A path that exists for tests in any form: isTest, a fixture or e2e tree, a `test/`,
    `tests/` or `spec/` folder, or a fixture-named file. */
export declare const isTestTree: (path: string) => boolean;
/** Lower-cased extension of a path ("" when none). */
export declare const extOf: (path: string) => string;
/** The extensions a `file.ext:line` citation can point at. */
export declare const CITE_EXT: ReadonlySet<string>;
/** The JS/TS code extensions, in a module resolver's order. */
export declare const JS_CODE_EXTS: readonly string[];
/** JS support code, or a JS/TS helper under a test tree outside `src/` (odin#6). */
export declare const isJsTestHelper: (path: string) => boolean;
export declare const isPythonTest: (path: string) => boolean;
export declare const isFixtureOrMock: (path: string) => boolean;
export declare const isToolHome: (path: string) => boolean;
/** A tool config file (`*.config.ts`, `.eslintrc.js`, `.dependency-cruiser.cjs`). */
export declare const isToolConfig: (path: string) => boolean;
export declare const isMigration: (path: string) => boolean;
export declare const isEnvFile: (path: string) => boolean;
/** The kind of secret file `path` is ("env file", "SSH private key", "key or
    certificate file", "credentials file"), or null when it is none. */
export declare const secretPathKind: (path: string) => string | null;
export declare const isCiConfig: (path: string) => boolean;
export declare const isContainerFile: (path: string) => boolean;
export declare const isManifest: (path: string) => boolean;
export declare const isInstallInput: (path: string) => boolean;
/** A reviewable source extension, in any supported language. */
export declare const isSource: (path: string) => boolean;
/** A dependency lockfile, in any directory, any case. */
export declare const isLockfile: (path: string) => boolean;
/** A generated or vendored path (build output, coverage, dependencies, artifacts). */
export declare const isGenerated: (path: string) => boolean;
/** A media file (image, video, audio, font, PDF). */
export declare const isMedia: (path: string) => boolean;
/** `[label, predicate]` per schema or API-surface kind. */
export declare const SCHEMA_KINDS: readonly (readonly [
	string,
	(path: string) => boolean,
])[];
export declare const LANE_CONFIG_FILE: ".odin-lanes.json";
export declare const LANE_CONFIG_FILES: readonly string[];
