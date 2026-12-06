// tests/no-dropped-qa-tools.test.mjs — guard for dropping the manual-QA test-case tools.
// Odin no longer ships outline-test-cases, write-test-cases or the test-case-locator
// agent. No committable file may name them, in its path or its text. The evals tree
// is left out: it keeps its old fixtures until they are moved.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { committableFiles } from "./helpers/committable-files.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SELF = "tests/no-dropped-qa-tools.test.mjs";
const DROPPED = /outline-test-cases|write-test-cases|test-case-locator/;

const inScope = (path) => path !== SELF && !path.startsWith("evals/");

/** The `path` or `path:line` of each mention of a dropped tool. */
const mentions = (path) => {
	if (DROPPED.test(path)) return [path];
	const buffer = readFileSync(join(ROOT, path));
	if (buffer.includes(0)) return [];
	return buffer
		.toString("utf-8")
		.split(/\r?\n/)
		.flatMap((line, i) => (DROPPED.test(line) ? [`${path}:${i + 1}`] : []));
};

describe("the dropped manual-QA tools", () => {
	it(
		"no shipped file names outline-test-cases, write-test-cases or test-case-locator",
		() => {
			const hits = committableFiles(ROOT).filter(inScope).flatMap(mentions);
			expect(hits, hits.join("\n")).toEqual([]);
		},
		scaled(60_000),
	);
});
