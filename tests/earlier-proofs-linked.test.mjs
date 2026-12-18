// tests/earlier-proofs-linked.test.mjs: Touches lines in the record a slice's
// `## TDD Evidence (implement)` links (odin#71). The record counts like the section;
// a linked slice file adds only its own TDD Evidence; a link that leaves the
// repository, through a symbolic link too, or a record that cannot be read, or a
// `file:` link, is broken, never "no Touches line". Real temporary git repositories.

import {
	appendFileSync,
	mkdirSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recordedTouches } from "../skills/_shared/slice-lines.mjs";
import {
	cleanTemps,
	editB3,
	FEATURE,
	feature,
	gitIn,
	put,
	sliceFile,
	tempDir,
} from "./helpers/earlier-proofs-feature.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TEST_TIMEOUT = scaled(120_000);

afterEach(cleanTemps);

describe("a record linked from TDD Evidence (odin#71)", () => {
	const ACK =
		"- Touches S2: tests/s2.test.mjs :: B3: rejects bad input -- split in two.\n";
	const RECORD = ".odin/artifacts/features/demo/slices/evidence/s3.md";
	const linked = (target) => {
		const f = feature({ mutate: editB3 });
		appendFileSync(f.path, `\n- Evidence: [s3 record](${target})\n`);
		return f;
	};

	it(
		"a Touches line in the linked record acknowledges the touch",
		() => {
			const f = linked("evidence/s3.md");
			put(f.repo, RECORD, `# S3 evidence\n\n${ACK}`);
			const r = f.preflight();
			expect(r.earlierProofs[0]).toMatchObject({ acknowledged: true });
			expect(r.outcome).toBe("partial");
		},
		TEST_TIMEOUT,
	);

	it(
		"a fenced Touches line in the linked record acknowledges nothing",
		() => {
			const f = linked("evidence/s3.md");
			put(f.repo, RECORD, `\`\`\`text\n${ACK}\`\`\`\n`);
			expect(f.preflight().earlierProofs[0]).toMatchObject({
				acknowledged: false,
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"a linked record that is missing is broken, never `no Touches line`",
		() => {
			const f = linked("evidence/missing.md");
			expect(() => f.preflight()).toThrow(
				/TDD Evidence link cannot be read: evidence\/missing\.md/,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"a link that leaves the repository is broken, and the file is never read",
		() => {
			const outside = tempDir();
			put(outside, "s3.md", ACK);
			const f = linked(
				`${"../".repeat(6)}${outside.split(/[\\/]/).pop()}/s3.md`,
			);
			expect(() => f.preflight()).toThrow(
				/TDD Evidence link leaves the repository/,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"a link through a symbolic link (a junction on Windows) out of the repository is broken",
		(ctx) => {
			const outside = tempDir();
			put(outside, "s3.md", ACK);
			const f = linked("evidence/s3.md");
			const folder = dirname(join(f.repo, RECORD));
			mkdirSync(dirname(folder), { recursive: true });
			try {
				symlinkSync(outside, folder, "junction");
			} catch {
				ctx.skip("this host cannot make a folder link");
			}
			expect(() => f.preflight()).toThrow(
				/TDD Evidence link leaves the repository/,
			);
		},
		TEST_TIMEOUT,
	);

	it.each([
		["the slice file itself", "03-s3.md"],
		["another slice file", "04-s4.md"],
	])(
		"a link to %s reads only its TDD Evidence, never its design text",
		(_name, target) => {
			const f = linked(target);
			const other = join(f.repo, FEATURE, "04-s4.md");
			writeFileSync(other, sliceFile("S4", "S4 waits.", ""));
			for (const path of [f.path, other])
				writeFileSync(
					path,
					readFileSync(path, "utf-8").replace(
						"## Next Slice\n",
						`## Next Slice\n\n${ACK}`,
					),
				);
			expect(f.preflight().earlierProofs[0]).toMatchObject({
				acknowledged: false,
			});
		},
		TEST_TIMEOUT,
	);

	it.each([
		[
			"an angle-bracket target with a space",
			"<evidence/my s3.md>",
			"evidence/my s3.md",
		],
		["a reference-style link", "", "evidence/s3.md"],
	])(
		"%s is followed",
		(_name, target, file) => {
			const f = target ? linked(target) : feature({ mutate: editB3 });
			if (!target)
				appendFileSync(
					f.path,
					"\n- Evidence: [s3 record][rec]\n\n[rec]: evidence/s3.md\n",
				);
			put(f.repo, `.odin/artifacts/features/demo/slices/${file}`, ACK);
			expect(f.preflight().earlierProofs[0]).toMatchObject({
				acknowledged: true,
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"a file: link to a record is broken, never read as no Touches line",
		() => {
			const f = linked("file:///records/s3.md");
			expect(() => f.preflight()).toThrow(
				/TDD Evidence link is not a relative path: file:\/\/\/records\/s3\.md/,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"a link shown as inline code is no link",
		() => {
			const f = feature({ mutate: editB3 });
			appendFileSync(f.path, "\n- Wrote `[e](missing.md)` as an example.\n");
			expect(f.preflight().earlierProofs[0]).toMatchObject({
				acknowledged: false,
			});
		},
		TEST_TIMEOUT,
	);

	it("a line both the section and its record hold is read once", () => {
		const repo = tempDir();
		gitIn(repo, "init", "-q");
		put(
			repo,
			"slices/01-s1.md",
			`## TDD Evidence (implement)\n\n${ACK}[r](ev.md)\n`,
		);
		put(repo, "slices/ev.md", `${ACK}${ACK}`);
		expect(recordedTouches(join(repo, "slices/01-s1.md"), repo)).toEqual([
			ACK.trim(),
		]);
	});

	it(
		"a link to a web page or to a file that is no Markdown is not followed",
		() => {
			const f = linked("https://example.invalid/s3.md");
			appendFileSync(f.path, "- Log: [run](evidence/run.log)\n");
			expect(f.preflight().earlierProofs[0]).toMatchObject({
				acknowledged: false,
			});
		},
		TEST_TIMEOUT,
	);
});
