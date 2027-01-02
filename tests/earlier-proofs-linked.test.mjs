// tests/earlier-proofs-linked.test.mjs: Touches lines in the record a slice's
// `## TDD Evidence (implement)` links (odin#71). The record counts like the section;
// a linked slice file adds only its own TDD Evidence; a link that leaves the
// repository, through a symbolic link too, or a record that cannot be read, or a
// `file:` link, is broken, never "no Touches line". The repository is the checkout that
// holds the slice file, also when the call runs in a linked worktree (odin#137). Real temporary git repositories.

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
import { runCli } from "../src/cli.ts";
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

	describe("read from a linked worktree, the slice files in the main checkout (odin#137)", () => {
		const IN_MAIN = "../../../../evidence/demo/slices/01-s1/tdd-record.md";
		/** A feature whose `slice` links `target`, and a linked worktree at its candidate. */
		const fromWorktree = (slice, target) => {
			const f = feature({ mutate: editB3 });
			appendFileSync(
				join(f.repo, FEATURE, slice),
				`\n- Evidence: [record](${target})\n`,
			);
			put(f.repo, ".odin/evidence/demo/slices/01-s1/tdd-record.md", ACK);
			const wt = join(tempDir(), "wt");
			gitIn(f.repo, "worktree", "add", "-q", "--detach", wt, f.candidate);
			const { base, candidate, path } = f;
			const call = `preflight --slice-file ${path.replaceAll("\\", "/")} --base ${base} --candidate ${candidate}`;
			const odin = (line) => runCli(line.split(" "), { cwd: wt }).text;
			return { ...f, wt, odin, preflight: () => odin(call) };
		};
		const LEAVES = "TDD Evidence link leaves the repository";

		it(
			"the record an earlier slice links beside itself is read by preflight and accept",
			() => {
				const w = fromWorktree("01-s1.md", IN_MAIN);
				const data = JSON.parse(w.preflight());
				expect(data.diagnostics.join("\n")).not.toContain(LEAVES);
				expect(data.status).not.toBe("broken");
				const file = `${w.repo}/${FEATURE}/03-s3.md`.replaceAll("\\", "/");
				const asked = w.odin(`accept ${file} --commit ${w.candidate} --check`);
				expect(asked).not.toContain(LEAVES);
				expect(JSON.parse(asked).status).not.toBe("broken");
			},
			TEST_TIMEOUT,
		);

		it(
			"its Touches line counts as it does from the main checkout",
			() => {
				const w = fromWorktree("03-s3.md", IN_MAIN);
				expect(recordedTouches(w.path, w.wt)).toEqual([ACK.trim()]);
			},
			TEST_TIMEOUT,
		);

		it(
			"a link that leaves the main checkout is refused, into the worktree too",
			() => {
				const outside = tempDir();
				put(outside, "s3.md", ACK);
				const up = "../".repeat(6);
				const w = fromWorktree(
					"01-s1.md",
					`${up}${outside.split(/[\\/]/).pop()}/s3.md`,
				);
				expect(w.preflight()).toContain(LEAVES);

				put(w.wt, "s3.md", ACK);
				const holder = w.wt.split(/[\\/]/).at(-2);
				appendFileSync(w.path, `\n- Evidence: [r](${up}${holder}/wt/s3.md)\n`);
				expect(() => recordedTouches(w.path, w.wt)).toThrow(LEAVES);
			},
			TEST_TIMEOUT,
		);

		it(
			"a slice file of another repository is judged against the one of the call",
			() => {
				const w = fromWorktree("03-s3.md", IN_MAIN);
				const other = tempDir();
				gitIn(other, "init", "-q");
				expect(() => recordedTouches(w.path, other)).toThrow(LEAVES);
			},
			TEST_TIMEOUT,
		);
	});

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
