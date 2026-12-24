// tests/accept-unread.test.mjs: "cannot tell" never ends in "ready to accept". A pin or an
// earlier slice's test in a JS/TS file that ast-grep cannot read owes a recorded green run
// of that named test: `odin next` names the command and `odin accept` waits for it. A test
// missing from a file ast-grep did read is a finding, and an ast-grep that crashes stops
// the run.

import {
	appendFileSync,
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
import { put, status } from "./helpers/status.mjs";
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
const pinned = (options) =>
	sliceText(options).replace(
		"- **Behavior B2**: It works.\n",
		"- **Behavior B2**: It works.\n  - Test: `B2: subtracts` in `tests/a.test.mjs`\n  - Expected red: none - pin\n",
	);
const PINNED = pinned();

/** `world` with B2 a plain pin, `text` its built test file and a runner that finds both
    B1 and B2 red on the base, which has no src/a.mjs. */
const built = (text, lane = "normal") => {
	const w = world(tempDir(), { build: false, intent: { lane } });
	withRunner(w.dir);
	writeFileSync(join(w.dir, "node_modules/vitest/vitest.mjs"), VITEST);
	approved(w.dir, S1, pinned({ lane }), ["parse-v1"]);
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
		"in a file ast-grep cannot read is ready once its green run on the candidate is recorded",
		() => {
			const w = built(B1 + B2 + UNREAD);
			expect(preflight(w).envelope.verdict).toBe("uncertain");
			expect(accept(w).envelope.data.decision).not.toBe("ready");
			// The base has no src/a.mjs, so both tests fail there.
			const pin = walk(w).find((line) => line.includes("--expect green"));
			const words = shellWords(pin);
			expect(words).toContain("tests/a.test.mjs::B2: subtracts");
			expect(words[words.indexOf("--base") + 1]).toBe(w.Y);
			expect(accept(w).envelope.data.decision).toBe("ready");
		},
		TIMEOUT,
	);

	itReal(
		"that is not there holds the slice, and the text names both ways out",
		() => {
			const w = built(B1 + UNREAD);
			preflight(w);
			walk(w);
			const { envelope } = accept(w);
			expect(envelope.data.decision).not.toBe("ready");
			expect(JSON.stringify(envelope)).toMatch(
				/fix the test or the code, or move the test to a file of its own/,
			);
			expect(JSON.stringify(next(w.dir).envelope)).toMatch(
				/fix the test or the code, or move the test to a file of its own/,
			);
		},
		TIMEOUT,
	);

	itReal(
		"whose title only a describe has is a finding: only a test counts",
		() => {
			const group =
				'describe("B2: subtracts", () => {\n\tit("other", () => {});\n});\n';
			const { data } = preflight(built(B1 + group)).envelope;
			expect(data.findings).toEqual([
				"missing-test-title: B2 tests/a.test.mjs :: B2: subtracts",
			]);
		},
		TIMEOUT,
	);

	itReal(
		"whose title stands in a call Odin does not know owes its run: only that can tell",
		() => {
			const w = built(`${B1}itSlow("B2: subtracts", () => {});\n`);
			expect(preflight(w).envelope.data.findings).toEqual([]);
			expect(accept(w).envelope.data.decision).not.toBe("ready");
			expect(walk(w).join("\n")).toMatch(/--expect green .*B2: subtracts/);
			expect(accept(w).envelope.data.decision).toBe("ready");
		},
		TIMEOUT,
	);

	itReal(
		"in the fast lane holds status on its slice until that run is green, as odin next does",
		() => {
			const w = built(B1 + B2 + UNREAD, "fast");
			const s2 = { contracts: ["next-v1"], ids: ["B8"], lane: "fast" };
			approved(w.dir, S2, sliceText({ ...s2, buildBranch: "" }), ["next-v1"]);
			const inTurn = () => [
				status(w.dir, ["--resolve"]).envelope.data.resolved.slice,
				odin(w.dir, ["status"]).envelope.next,
			];
			const onFirst = ["s1", `/odin:implement ${S1}`];
			preflight(w);
			// A slice waits for its acceptance once its preflight log is kept.
			put(w.dir, ".odin/evidence/features/alpha/s1-preflight.log", "{}");
			// B1's red, then the green run of B2, failed first.
			perform(w.dir, next(w.dir).envelope.next);
			expect(inTurn()).toEqual(onFirst);
			const green = next(w.dir).envelope.next;
			expect(green).toContain("--expect green");
			const runner = join(w.dir, "node_modules/vitest/vitest.mjs");
			writeFileSync(runner, VITEST.replace("src/a.mjs", "src/none.mjs"));
			perform(w.dir, green);
			expect(next(w.dir).envelope.data.state).toBe("proof-failed");
			expect(inTurn()).toEqual(onFirst);
			writeFileSync(runner, VITEST);
			perform(w.dir, green);
			expect(next(w.dir).envelope.next).toContain("s2");
			expect(inTurn()).toEqual(["s2", `/odin:implement ${S2}`]);
		},
		TIMEOUT,
	);

	itReal(
		"never owes such a run in a file ast-grep reads",
		() => {
			const w = built(B1 + B2);
			preflight(w);
			expect(walk(w).join("\n")).not.toContain("--expect green");
			expect(accept(w).envelope.data.decision).toBe("ready");
		},
		TIMEOUT,
	);

	itReal(
		"of a fix round owes that run on the candidate too, never on the commit before the fix",
		() => {
			const w = built(B1 + B2);
			preflight(w);
			walk(w);
			const review = ".odin/artifacts/reviews/r.md";
			appendFileSync(
				w.s1,
				`- 2026-11-25: fix1 agreed.\n\n#### Test Contract: fix1\n\nReview: \`${review}\`\n\n- **Behavior F1**: It rejects.\n  - Test: \`F1: rejects\` in \`tests/a.test.mjs\`\n  - Expected red: none - pin\n`,
			);
			const F = commit(
				w.dir,
				"tests/a.test.mjs",
				`${B1}${B2}it("F1: rejects", () => {});\n${UNREAD}`,
				"fix",
				`Review: ${review}`,
			);
			const fixed = { ...w, Y: F };
			const ran = [];
			for (let i = 0; i < 8; i++) {
				const [owed] = accept(fixed).envelope.data.owed ?? [];
				if (owed === undefined || ran.includes(owed.run)) break;
				ran.push(owed.run);
				perform(w.dir, owed.run);
			}
			expect(accept(fixed).envelope.data.decision).toBe("ready");
			const green = ran.filter((run) => run.includes("--expect green"));
			expect(green.join("\n")).toContain("tests/a.test.mjs::F1: rejects");
			for (const run of green)
				expect(run).toContain(`--commit ${F} --base ${F}`);
		},
		TIMEOUT,
	);
});

// A runner that reports only the tests written in the file, green when src/a.mjs is there.
const VITEST = `import { existsSync, readFileSync, writeFileSync } from "node:fs";
const out = process.argv.find((a) => a.startsWith("--outputFile="))?.slice(13);
const pass = existsSync("src/a.mjs");
const text = readFileSync("tests/a.test.mjs", "utf-8");
const fail = pass ? "" : '<failure message="no src/a.mjs">t</failure>';
const cases = ["B1: adds", "B2: subtracts", "F1: rejects"]
	.filter((n) => text.includes(n))
	.map((n) => \`<testcase classname="tests/a.test.mjs" name="\${n}">\${fail}</testcase>\`)
	.join("");
if (out) writeFileSync(out, \`<?xml version="1.0"?><testsuites><testsuite name="t">\${cases}</testsuite></testsuites>\`);
process.exit(pass ? 0 : 1);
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
	const EVIDENCE = "\n## TDD Evidence (implement)\n\n";
	const touches = (to = "") =>
		`- Touches parse-v1: tests/a.test.mjs :: B2: subtracts${to} \u2014 new syntax.\n`;
	/** `laterOn` for one text of the file, on the base text `B1 + B2`. */
	const later = (text, to) => laterOn(B1 + B2)(text, to);
	/** With tests/a.test.mjs as `base` at the base of slice s2: the preflight of s2 when it
	    leaves the file as `text`, without and with a Touches line for B2 that names its new
	    title `to`, if any: `{ findings, owes (the title that owes a green run), said }`
	    each. */
	const laterOn = (base) => {
		const w = built(base);
		const s1 = `${PINNED}${EVIDENCE}- B1: red, then green.\n`;
		approved(w.dir, S1, s1, ["parse-v1"]);
		const s2 = sliceText({ contracts: ["next-v1"], ids: ["B8"] }).replace(
			"It works.\n",
			"It works.\n  - Test: `B8: new` in `tests/b.test.mjs`\n",
		);
		commit(w.dir, "tests/b.test.mjs", 'it("B8: new", () => {});\n', "s2");
		return (text, to) => {
			const Z = commit(w.dir, "tests/a.test.mjs", text, "s2");
			const named = touches(to === undefined ? "" : ` -> ${to}`);
			return ["", EVIDENCE + named].map((lines) => {
				approved(w.dir, S2, s2 + lines, ["next-v1"]);
				const args = ["--slice-file", S2, "--slice", "next-v1"];
				const range = ["--base", w.Y, "--candidate", Z];
				const { envelope } = odin(w.dir, ["preflight", ...args, ...range]);
				const owed = envelope.data.reprove_pin.find((call) =>
					call.includes("tests/a.test.mjs::B2:"),
				);
				if (owed) expect(owed).toContain(`--commit ${Z} --base ${Z}`);
				return {
					findings: envelope.data.findings.filter((f) => f.includes("B2")),
					owes: /::(B2: [\w ]+)/.exec(owed ?? "")?.[1],
					said: envelope.diagnostics.find((d) =>
						d.includes("cannot be scanned"),
					),
				};
			});
		};
	};

	// What s2 leaves of B2, each a change of its text.
	const LEFT = {
		there: B2.replace("{}", "{ go(); }"),
		skipped: B2.replace("it(", "it.skip("),
		conditional: B2.replace("it(", "it.skipIf(x)("),
		"unknown call": B2.replace("it(", "itSlow("),
		"describe only": B2.replace("it(", "describe("),
		commented: `// ${B2}`,
		gone: "",
	};
	const lost = ["lost", "lost"];
	const run = ["run", "run"];
	const UNREAD_NOW = {
		there: run,
		skipped: run,
		conditional: run,
		"unknown call": run,
		"describe only": run,
		commented: run,
		gone: lost,
	};
	/** `lost` or `touched` for a finding, `run` for a green run owed, `nothing`. */
	const told = ({ findings, owes }) =>
		[
			...findings.map((f) => /^earlier-proof-(\w+)/.exec(f)?.[1] ?? f),
			...(owes ? ["run"] : []),
		].join(" + ") || "nothing";

	// Each cell: without a Touches line, with one.
	const TABLE = [
		{
			base: "read",
			candidate: "read",
			cells: {
				there: ["touched", "nothing"],
				skipped: lost,
				conditional: lost,
				"unknown call": ["touched + run", "run"],
				"describe only": lost,
				commented: lost,
				gone: lost,
			},
		},
		{ base: "read", candidate: "unread", cells: UNREAD_NOW },
		{
			base: "unread",
			candidate: "read",
			cells: {
				there: ["run", "nothing"],
				skipped: lost,
				conditional: run,
				"unknown call": run,
				"describe only": lost,
				commented: lost,
				gone: lost,
			},
		},
		{ base: "unread", candidate: "unread", cells: UNREAD_NOW },
		{
			base: "unknown call",
			candidate: "read",
			cells: {
				there: ["run", "nothing"],
				skipped: lost,
				conditional: run,
				"unknown call": run,
				"describe only": lost,
				commented: lost,
				gone: lost,
			},
		},
	];
	const BASES = {
		read: B1 + B2,
		unread: B1 + B2 + UNREAD,
		"unknown call": `${B1}itSlow("B2: subtracts", () => { old(); });\n`,
	};
	for (const { base, candidate, cells } of TABLE)
		itReal(
			`in every case, base ${base} and candidate ${candidate}`,
			() => {
				const leave = laterOn(BASES[base]);
				const end = candidate === "unread" ? `${UNREAD}// s2\n` : "";
				const got = Object.entries(LEFT).map(([name, text]) => [
					name,
					leave(B1 + text + end).map(told),
				]);
				expect(Object.fromEntries(got)).toEqual(cells);
			},
			TIMEOUT,
		);

	itReal(
		"is no finding: it owes its green run, with a Touches line or not",
		() => {
			for (const text of [
				B1 + B2,
				`${B1}// ${B2}`,
				`${B1}if (false) ${B2}`,
				B1 + B2.replace("it(", "it.skip("),
			])
				for (const { findings, owes, said } of later(text + UNREAD)) {
					expect(findings).toEqual([]);
					expect(owes).toBe("B2: subtracts");
					expect(said).toContain("owes a recorded green run");
					expect(said).toContain("`<old> -> <new>`");
				}
		},
		TIMEOUT,
	);

	itReal(
		"renamed there is settled by its Touches line and the green run of the new title",
		() => {
			const text = `${B1}it("B2: takes away", () => {});\n${UNREAD}`;
			const [plain, touched] = later(text, "B2: takes away");
			expect(plain.findings).toHaveLength(1);
			expect(touched).toMatchObject({ findings: [], owes: "B2: takes away" });
		},
		TIMEOUT,
	);

	itReal(
		"is lost when its title is nowhere in the text, with a Touches line or not",
		() => {
			for (const { findings, owes } of later(B1 + UNREAD)) {
				expect(findings).toEqual([
					expect.stringMatching(/^earlier-proof-lost: .*B2: subtracts/),
				]);
				expect(owes).toBeUndefined();
			}
		},
		TIMEOUT,
	);
});
