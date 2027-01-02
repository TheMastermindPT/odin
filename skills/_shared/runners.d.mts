// Types of runners.mjs, for the TypeScript sources and tests (allowJs is off).

import type { OdinConfig } from "./odin-config.d.mts";

/** The checked .odin/config.json (loadOdinConfig); detection alone when left out. */
export type RunnerOptions = { readonly config?: OdinConfig };

/** The runner tail of a re-proof line as words, or why none can be named. */
export type RunnerTail =
	| {
			readonly tail: readonly string[];
			/** Why the Vitest config the tests need cannot be told. */
			readonly note?: string;
	  }
	| { readonly why: string }
	| {
			readonly ambiguous: string;
			/** The advice for this kind of ambiguity, when it has its own. */
			readonly fix?: string;
	  };

export type RunnerName = "vitest" | "playwright" | "pytest" | "jest";

/** One runner a repository holds, with what showed it. */
export type DetectedRunner = {
	readonly runner: RunnerName;
	/** Its folder from the repository root, `""` for the root. */
	readonly root: string;
	readonly evidence: readonly string[];
};

export type TestDirReading =
	| { readonly kind: "literal"; readonly value: string }
	| { readonly kind: "absent" }
	| { readonly kind: "dynamic" };

export declare const detectRunners: (
	root: string,
	files: readonly string[],
	options?: RunnerOptions,
) => DetectedRunner[];

/** A runner a dependency file names that is not installed, and what is missing. */
export type UninstalledRunner = {
	readonly runner: RunnerName;
	/** The file naming it, from the repository root. */
	readonly manifest: string;
	readonly why: string;
};

export declare const uninstalledRunners: (
	root: string,
	files: readonly string[],
) => UninstalledRunner[];

export declare const readTestDir: (source: string) => TestDirReading;

export declare const runnerTail: (
	root: string,
	paths: readonly string[],
	options?: RunnerOptions,
) => RunnerTail;

/** The runner run from a folder: its executable and home (`.venv` or `node_modules`),
    paths from the root, or why none is installed. */
export type RunnerPlace =
	| { readonly exe: string; readonly home: string }
	| { readonly why: string };

export declare const runnerAt: (
	root: string,
	folder: string,
	name: RunnerName,
) => RunnerPlace;

export declare const isPythonManifest: (path: string) => boolean;

/** Where a venv keeps its python, from the venv's folder: Windows, then POSIX. */
export declare const VENV_PYTHONS: readonly string[];

/** True for a file Vitest, Jest or Playwright can run. */
export declare const isJs: (path: string) => boolean;
