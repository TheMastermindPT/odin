// facts/js-sweep.mjs: the one-shot comparison behind `odin facts-sweep --lang js`
// (src/facts-sweep.ts). It takes every git-tracked `*.test.*` and `*.spec.*` JS/TS file
// under a folder and compares every test title either reader finds in it: the text scanner
// and the syntax tree ast-grep reads (facts/js-compare.mjs, as the shadow does).
//
// Read-only, as the Python sweep (facts/sweep.mjs). A runner setting that changes which
// files are tests (Vitest's `include`, `testMatch`, `testRegex`) is named, not read.
//
// Importable: sweepJsFacts.

import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { loadOdinConfig } from "../odin-config.mjs";
import { withoutComments } from "../playwright-configs.mjs";
import { isJs } from "./js.mjs";
import { compareJsFiles } from "./js-compare.mjs";
import { differenceOf, trackedFiles, trackedPaths } from "./sweep.mjs";

/** True for a test file of a type the adapter reads, whatever the case of its name. */
const isTestFile = (name) =>
	/\.(?:test|spec)\.[^.]+$/i.test(name) && isJs(name);
const CONFIG = /^(?:vite|vitest|jest|playwright.*)\.config\.[cm]?[jt]s$/;
const SETTING = /\b(include|testMatch|testRegex)\s*:/g;
// Vitest's coverage has an `include` of its own, which picks no tests.
const COVERAGE = /\bcoverage\s*:\s*\{[^{}]*\}/g;

/** The diagnostics naming the runner settings under `folder` this sweep does not read. */
const settingNotes = (top, folder) =>
	trackedPaths(top, folder)
		.filter((path) => CONFIG.test(posix.basename(path)))
		.flatMap((path) => {
			let text;
			try {
				text = withoutComments(readFileSync(join(top, path), "utf-8"));
			} catch {
				return [];
			}
			const keys = [...text.replace(COVERAGE, "").matchAll(SETTING)].map(
				(m) => m[1],
			);
			return keys.length
				? [
						`${path} sets ${[...new Set(keys)].join(", ")}: not read; facts-sweep uses *.test.* and *.spec.* files`,
					]
				: [];
		});

const reasonOf = ({ path, test, why, adapter }) => ({
	path,
	test,
	why: why ?? adapter.why,
});

/** The sweep of the repository at `top` under `folder` (default `top`): `{ summary,
    disagreements, title_disagreements, unsure, scanner_unread, broken, unreadable, notes,
    lines }`, `lines` the shadow's log lines, the summary last. Throws when git cannot
    list the files. */
export const sweepJsFacts = ({ top, folder = top }) => {
	const { files, unreadable } = trackedFiles(top, folder, isTestFile);
	const compared = compareJsFiles(files, {
		root: top,
		configured: loadOdinConfig(top).facts.astGrep,
	});
	const logged = compared.pop();
	const lines = compared.map((line) =>
		line.kind === "disagreement" && line.zone === "test-range"
			? { ...line, differs: differenceOf(line) }
			: line,
	);
	const of = (kind, zone = "test-range") =>
		lines.filter((line) => line.kind === kind && line.zone === zone);
	const { kind, lang, verdict, zone, odin, at, sources, ...counts } = logged;
	return {
		summary: {
			...counts,
			why: counts.why ?? null,
			unreadable: unreadable.length,
		},
		disagreements: of("disagreement").map((line) => ({
			path: line.path,
			test: line.test,
			differs: line.differs,
			scanner: line.scanner,
			ast: line.adapter.value,
		})),
		title_disagreements: of("disagreement", "title").map((line) => ({
			path: line.path,
			test: line.test,
			differs: line.differs,
			scanner: line.scanner,
		})),
		unsure: of("unsure").map(reasonOf),
		scanner_unread: of("scanner-unread").map(reasonOf),
		broken: of("broken").map(({ path, tests, adapter }) => ({
			path,
			tests,
			why: adapter.why,
		})),
		unreadable,
		notes: settingNotes(top, folder),
		lines: [...lines, { ...logged, unreadable: unreadable.length }],
	};
};
