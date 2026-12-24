// tests/accept-unread.test.mjs: "cannot tell" never ends in "ready to accept". A pin or an
// earlier slice's test in a JS/TS file that ast-grep cannot read owes a recorded green run
// of that named test: `odin next` names the command and `odin accept` waits for it. A test
// missing from a file ast-grep did read is a finding, and an ast-grep that crashes stops
// the run.

import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { shellWords } from "../skills/_shared/shell-word.mjs";
import {
	approved,
	commit,
	next,
	odin,
	perform,
	preflightOf,
	S1,
	S2,
	sliceText,
	withRunner,
	world,
} from "./helpers/next-fixtures.mjs";
import { itReal } from "./helpers/real-ast-grep.ts";
import { git } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(180_000);
const dirs = [];
afterEach(() => {
	vi.unstubAllEnvs();
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});
const tempDir = () => {
	const dir = mkdtempSync(join(tmpdir(), "odin-accept-unread-"));
	dirs.push(dir);
	return dir;
};

const B1 = 'it("B1: adds", () => {});\n';
const B2 = 'it("B2: subtracts", () => {});\n';
const COMPUTED = "for (const n of names) it(n, () => {});\n";
// Valid new syntax that the grammars of ast-grep do not read yet, or no syntax at all.
const UNREAD = "const = ;\n";
const PINNED = sliceText().replace(
	"- **Behavior B2**: It works.\n",
	"- **Behavior B2**: It works.\n  - Test: `B2: subtracts` in `tests/a.test.mjs`\n  - Expected red: none - pin\n",
);

/** `world` with B2 a plain pin, `text` its built test file and a runner that finds both
    B1 and B2 red on the base, which has no src/a.mjs. */
const built = (text) => {
	const w = world(tempDir(), { build: false });
	withRunner(w.dir);
	approved(w.dir, S1, PINNED, ["parse-v1"]);
	mkdirSync(join(w.dir, "src"), { recursive: true });
	writeFileSync(join(w.dir, "src/a.mjs"), "export const a = 1;\n");
	return { ...w, Y: commit(w.dir, "tests/a.test.mjs", text, "s1") };
};

const preflight = (w) => odin(w.dir, shellWords(preflightOf(w)).slice(1));
const accept = (w) => odin(w.dir, ["accept", S1, "--commit", w.Y, "--check"]);

/** The commands `odin next` names, each run, until it names no re-proof. */
const walk = (w) => {
	const lines = [];
	for (let i = 0; i < 5; i++) {
		const { envelope } = next(w.dir);
		const line = envelope.next ?? "";
		if (!line.startsWith("odin reprove-red") || lines.includes(line)) break;
		lines.push(line);
		perform(w.dir, line);
	}
	return lines;
};

describe("a plain pin (Expected red: none - pin)", () => {
	itReal(
		"missing from a file ast-grep read is a finding, with computed titles or not",
		() => {
			for (const text of [B1, B1 + COMPUTED]) {
				const w = built(text);
				const { envelope } = preflight(w);
				expect(envelope.verdict).toBe("changes-required");
				expect(envelope.data.findings[0]).toMatch(
					/^missing-test-title: B2 tests\/a\.test\.mjs :: B2: subtracts/,
				);
				walk(w);
				expect(accept(w).envelope.data.decision).not.toBe("ready");
			}
		},
		TIMEOUT,
	);

	itReal(
		"in a file ast-grep cannot read owes its green run, which next names and accept waits for",
		() => {
			for (const text of [B1 + B2 + UNREAD, B1 + UNREAD]) {
				const w = built(text);
				expect(preflight(w).envelope.verdict).toBe("uncertain");
				const lines = walk(w);
				expect(lines.join("\n")).toMatch(
					/--expect green .*--test 'tests\/a\.test\.mjs::B2: subtracts'/,
				);
				// The stand-in runner fails B2 on the base, so the proof does not hold.
				const { envelope } = accept(w);
				expect(envelope.data.decision).not.toBe("ready");
				expect(JSON.stringify(envelope.data)).toContain("B2");
			}
		},
		TIMEOUT,
	);

	itReal(
		"is ready once that run is green, and never owes one in a file ast-grep reads",
		() => {
			const w = built(B1 + B2);
			preflight(w);
			expect(walk(w).join("\n")).not.toContain("--expect green");
			expect(accept(w).envelope.data.decision).toBe("ready");
			const unread = built(B1 + B2 + UNREAD);
			preflight(unread);
			const line = shellWords(next(unread.dir).envelope.next);
			expect(line).toContain("tests/a.test.mjs::B1: adds");
			perform(unread.dir, next(unread.dir).envelope.next);
			// A runner that finds B2 green on the base.
			writeFileSync(
				join(unread.dir, "node_modules/vitest/vitest.mjs"),
				GREEN_VITEST,
			);
			walk(unread);
			expect(accept(unread).envelope.data.decision).toBe("ready");
		},
		TIMEOUT,
	);
});

const GREEN_VITEST = `import { writeFileSync } from "node:fs";
const out = process.argv.find((a) => a.startsWith("--outputFile="))?.slice(13);
if (out) writeFileSync(out, '<?xml version="1.0"?><testsuites><testsuite name="t"><testcase classname="tests/a.test.mjs" name="B2: subtracts"></testcase></testsuite></testsuites>');
`;

describe("an ast-grep that crashes", () => {
	it(
		"is a broken preflight, and nothing is ready to accept",
		() => {
			const w = built(B1);
			const bin = tempDir();
			const script = join(bin, "fake.mjs");
			writeFileSync(
				script,
				'if (process.argv[2] === "--version") { console.log("ast-grep 0.44.0"); process.exit(0); }\nconsole.error("panicked"); process.exit(101);\n',
			);
			const isWindows = process.platform === "win32";
			const shim = join(bin, isWindows ? "ast-grep.cmd" : "ast-grep");
			writeFileSync(
				shim,
				isWindows
					? `@"${process.execPath}" "${script}" %*\r\n`
					: `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`,
			);
			chmodSync(shim, 0o755);
			const path = process.env.PATH ?? process.env.Path;
			vi.stubEnv("PATH", `${bin}${delimiter}${path}`);
			const { exitCode, envelope } = preflight(w);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(/Odin needs ast-grep .+panicked/);
			expect(accept(w).envelope.data?.decision).not.toBe("ready");
		},
		TIMEOUT,
	);
});

describe("an earlier slice's test in a file ast-grep cannot read", () => {
	itReal(
		"is no finding: it owes its green run, unless a Touches line acknowledges it",
		() => {
			const w = built(B1 + B2);
			const evidence = "\n## TDD Evidence (implement)\n\n";
			const s1 = `${PINNED}${evidence}- B1: red, then green.\n`;
			approved(w.dir, S1, s1, ["parse-v1"]);
			const text = sliceText({ contracts: ["next-v1"], ids: ["B8"] }).replace(
				"It works.\n",
				"It works.\n  - Test: `B8: new` in `tests/b.test.mjs`\n",
			);
			const run = () => {
				const args = ["--slice-file", S2, "--slice", "next-v1"];
				const range = ["--base", w.Y, "--candidate", Z];
				return odin(w.dir, ["preflight", ...args, ...range]).envelope.data;
			};
			approved(w.dir, S2, text, ["next-v1"]);
			commit(w.dir, "tests/b.test.mjs", 'it("B8: new", () => {});\n', "s2");
			const Z = commit(w.dir, "tests/a.test.mjs", B1 + B2 + UNREAD, "s2");
			const owed = run();
			expect(owed.findings).toEqual([]);
			expect(owed.outcome).toBe("partial");
			expect(owed.reprove_pin.join("\n")).toContain(
				"tests/a.test.mjs::B2: subtracts",
			);
			const line =
				"- Touches parse-v1: tests/a.test.mjs :: B2: subtracts \u2014 new syntax.";
			approved(w.dir, S2, `${text}${evidence}${line}\n`, ["next-v1"]);
			expect(git(w.dir, "status", "--porcelain")).toBe("");
			expect(run().reprove_pin.join("\n")).not.toContain("B2: subtracts");
		},
		TIMEOUT,
	);
});
