// tests/no-private-terms.test.mjs: no committable file holds a term of the private
// list ODIN_PRIVATE_TERMS names (skills/_shared/odin-issue.mjs `privateTerms`, matched
// with `privateTermPattern`, the same terms odin scan and the pre-send gate use).
//
// The scope is the one tests/no-personal-paths.test.mjs scans: every file git would
// commit (tracked, plus untracked and not ignored). A hit is reported as
// `path:line: term #<index>`, the index into the list, never the term or the line, so a
// failing run never prints what it guards. A term in a file's path is a hit too,
// reported as `<redacted path>:0: term #<index>`, and that path is redacted in every
// line the scan reports. Binary files and files over 2 MiB are
// skipped and named. With ODIN_PRIVATE_TERMS unset the repository scan reports skipped,
// never a silent pass; the self-tests plant a term in a temp list and a temp repository,
// so the scanner is tested either way.

import {
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
	privateTermPattern,
	privateTerms,
} from "../skills/_shared/odin-issue.mjs";
import { committableFiles } from "./helpers/committable-files.mjs";
import { initRepo } from "./helpers/git-fixtures.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MAX_BYTES = 2 * 1024 * 1024;
const TMP = mkdtempSync(join(tmpdir(), "odin-private-terms-"));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

/** What a report shows for a path that holds a term. */
const REDACTED_PATH = "<redacted path>";

/** Each private term of `terms` in the committable files under `root`: `hits` as
    `path:line: term #<index>` (never the term or the line), and `skipped` naming each
    binary or over-2-MiB file. A term in a path is itself a hit, at line 0, and that
    path is shown as `<redacted path>` in every hit and skipped entry. */
const scanTerms = (root, terms) => {
	const patterns = terms.map(privateTermPattern);
	/** The index of each term `text` holds. */
	const termsIn = (text) =>
		patterns.flatMap((pattern, index) => {
			pattern.lastIndex = 0;
			return pattern.test(text) ? [index] : [];
		});
	const hits = [];
	const skipped = [];
	for (const path of committableFiles(root)) {
		const inPath = termsIn(path);
		const shown = inPath.length > 0 ? REDACTED_PATH : path;
		for (const index of inPath) hits.push(`${shown}:0: term #${index}`);
		const file = join(root, path);
		if (statSync(file).size > MAX_BYTES) {
			skipped.push(`${shown} (over 2 MiB)`);
			continue;
		}
		const bytes = readFileSync(file);
		if (bytes.includes(0)) {
			skipped.push(`${shown} (binary)`);
			continue;
		}
		bytes
			.toString("utf-8")
			.split(/\r?\n/)
			.forEach((line, i) => {
				for (const index of termsIn(line))
					hits.push(`${shown}:${i + 1}: term #${index}`);
			});
	}
	return { hits, skipped };
};

describe("no private terms", () => {
	it(
		"finds a planted term by file, line and index, and names skipped files",
		() => {
			const repo = initRepo(join(TMP, "found"));
			const list = join(TMP, "terms-found.txt");
			writeFileSync(list, "# a comment\nquillwort\nMarrowfen\n");
			writeFileSync(join(repo, "a.txt"), "clean\nthe marrowfen road\n");
			writeFileSync(join(repo, "b.bin"), Buffer.from([0, 1, 2, 0]));
			writeFileSync(join(repo, "big.txt"), "x".repeat(MAX_BYTES + 1));
			const { hits, skipped } = scanTerms(repo, privateTerms(list));
			expect(hits).toEqual(["a.txt:2: term #1"]);
			expect(skipped.sort()).toEqual([
				"b.bin (binary)",
				"big.txt (over 2 MiB)",
			]);
		},
		scaled(60_000),
	);

	it(
		"the output never holds the term or the line it is on",
		() => {
			const repo = initRepo(join(TMP, "quiet"));
			const list = join(TMP, "terms-quiet.txt");
			writeFileSync(list, "Fennimoss\n");
			writeFileSync(join(repo, "n.md"), "a FENNIMOSS note here\n");
			const result = scanTerms(repo, privateTerms(list));
			expect(result.hits).toEqual(["n.md:1: term #0"]);
			const out = JSON.stringify(result).toLowerCase();
			expect(out).not.toContain("fennimoss");
			expect(out).not.toContain("note here");
		},
		scaled(60_000),
	);

	const unset = !process.env.ODIN_PRIVATE_TERMS;
	it(
		"CR15: a term in a file path is itself a hit, and the path is redacted wherever it is reported",
		() => {
			const repo = initRepo(join(TMP, "named"));
			const list = join(TMP, "terms-named.txt");
			writeFileSync(list, "Fennimoss\n");
			writeFileSync(join(repo, "Fennimoss.md"), "about fennimoss\n");
			writeFileSync(join(repo, "fennimoss.bin"), Buffer.from([0, 1, 0]));
			writeFileSync(join(repo, "plain.md"), "a fennimoss line\n");
			const result = scanTerms(repo, privateTerms(list));
			expect(result.hits.sort()).toEqual(
				[
					"<redacted path>:0: term #0",
					"<redacted path>:0: term #0",
					"<redacted path>:1: term #0",
					"plain.md:1: term #0",
				].sort(),
			);
			expect(result.skipped).toEqual(["<redacted path> (binary)"]);
			expect(JSON.stringify(result).toLowerCase()).not.toContain("fennimoss");
		},
		scaled(60_000),
	);

	it.skipIf(unset)(
		`no committable file holds a private term${unset ? " (skipped: ODIN_PRIVATE_TERMS is unset)" : ""}`,
		() => {
			const { hits, skipped } = scanTerms(ROOT, privateTerms());
			expect(
				hits,
				[...hits, ...skipped.map((s) => `skipped ${s}`)].join("\n"),
			).toEqual([]);
		},
		scaled(60_000),
	);
});
