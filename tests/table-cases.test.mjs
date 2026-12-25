// tests/table-cases.test.mjs: a slice that adds a row to a test table (pytest's
// parametrize, Vitest's and Jest's `it.each`, a title made in a loop) is proven by the run
// of the whole test: the new row is red at the base, the older rows pass there, and every
// row passes on the commit (skills/_shared/reprove-cases.mjs). Nothing else that comes out
// `mixed` counts. A stand-in Vitest writes one report where `src/c.mjs` is missing (the
// base) and another where it exists (the commit); the pytest case runs real pytest and
// needs uv and a Python (fixtures/zoo/python.mjs).

import { appendFileSync, symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { envelopeSchema } from "../src/contract.ts";
import { reproveRedCommand } from "../src/reprove-red.ts";
import {
	pythonToolchain,
	sharedPytestVenv,
	venvPython,
} from "./fixtures/zoo/python.mjs";
import { validate } from "./helpers/json-schema.ts";
import {
	approved,
	commit,
	next,
	odin,
	perform,
	preflightAt,
	redAt,
	S1,
	world,
	writtenSlice,
} from "./helpers/next-fixtures.mjs";
import { records } from "./helpers/proof-fixtures.mjs";
import { git, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(180_000);
const { temp, clean } = temps("odin-table-cases-");
afterEach(clean);

const JS = "tests/a.test.mjs";
const PY = "tests/test_kinds.py";
const TITLE = "B1: takes %s";
const ID = `${JS}::${TITLE}`;
const takes = (row) => `B1: takes ${row}`;

const FAILED = '<failure message="expected a kind, got none">t</failure>';
const SKIPPED = "<skipped/>";
/** A Vitest JUnit report of `cases`, each `[name, body]`. */
const junit = (cases) =>
	`<?xml version="1.0"?><testsuites><testsuite name="t">${cases
		.map(
			([name, body = ""]) =>
				`<testcase classname="${JS}" name="${name.replaceAll(">", "&gt;")}">${body}</testcase>`,
		)
		.join("")}</testsuite></testsuites>`;

const RUNNER = `import { copyFileSync, existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const out = process.argv.find((a) => a.startsWith("--outputFile="))?.slice(13);
const side = existsSync("src/c.mjs") ? "commit" : "base";
const report = fileURLToPath(new URL(side + ".xml", import.meta.url));
if (out) copyFileSync(report, out);
process.exit(readFileSync(report, "utf-8").includes("<failure") ? 1 : 0);
`;

const table = (rows, title = TITLE) =>
	`it.each(${JSON.stringify(rows)})(${JSON.stringify(title)}, () => {});\n`;

/** Feature alpha whose approved s1 has the Test line `line`, its branch at a base (main
    too) that holds `files`. */
const baseWith = (line, files) => {
	const w = world(temp(), { build: false });
	approved(w.dir, S1, writtenSlice([[line]]), ["parse-v1"]);
	appendFileSync(
		join(w.dir, ".git", "info", "exclude"),
		"node_modules\n.venv\n",
	);
	for (const [path, text] of Object.entries(files)) put(w.dir, path, text);
	git(w.dir, "add", "-A");
	git(w.dir, "commit", "-q", "-m", "base");
	git(w.dir, "branch", "-q", "-f", "main", "HEAD");
	return { ...w, X: git(w.dir, "rev-parse", "HEAD") };
};

/** A built slice that adds the row `c` to a table of `a` and `b`, with what the runner
    reports at the base and on the commit. */
const jsSlice = (
	atBase,
	onCommit,
	{ source = table(["a", "b", "c"]), old = table(["a", "b"]) } = {},
) => {
	const w = baseWith(`Test: \`${TITLE}\` -> \`${JS}\``, { [JS]: old });
	put(w.dir, "node_modules/vitest/vitest.mjs", RUNNER);
	put(w.dir, "node_modules/vitest/base.xml", junit(atBase));
	put(w.dir, "node_modules/vitest/commit.xml", junit(onCommit));
	put(w.dir, JS, source);
	const Y = commit(w.dir, "src/c.mjs", "export const c = 1;\n", "s1");
	return { ...w, Y };
};

const ROWS = [[takes("a")], [takes("b")]];
const NEW_ROW_RED = [...ROWS, [takes("c"), FAILED]];
const ALL_PASS = [...ROWS, [takes("c")]];

const check = (w) =>
	odin(w.dir, ["accept", "--check", S1, "--commit", w.Y]).envelope.data;

/** Performs the preflight, then the one proof `odin next` asks for; its envelope. */
const proveNext = (w) => {
	const preflight = next(w.dir).envelope;
	expect(preflight.data.state).toBe("preflight-owed");
	expect(perform(w.dir, preflight.next).envelope.verdict).not.toBe("broken");
	const owed = next(w.dir).envelope;
	expect(owed.data.state).toBe("red-owed");
	const { envelope } = perform(w.dir, owed.next);
	expect(validate(envelope, envelopeSchema(reproveRedCommand))).toEqual([]);
	return envelope;
};

describe("a row added to a table that passed", () => {
	it(
		"is proven by the run of the whole test, and accept, next and proof show agree",
		() => {
			const w = jsSlice(NEW_ROW_RED, ALL_PASS);
			const proof = proveNext(w);
			expect(proof.verdict).toBe("acceptable");
			expect(proof.data.tests).toEqual([
				{
					id: ID,
					bucket: "mixed",
					reason: null,
					red_cases: [`${JS}::${takes("c")}`],
					green: "green",
					green_why: null,
				},
			]);
			expect(proof.diagnostics).toContain(
				`${ID}: 1 of its 3 cases is red at the base, the others passed: ${JS}::${takes("c")} (expected a kind, got none)`,
			);
			expect(check(w).decision).toBe("ready");
			expect(next(w.dir).envelope.data.state).toBe("review-or-accept");
			const { rows } = odin(w.dir, ["proof", "show"]).envelope.data;
			expect(rows.map((r) => [r.behaviour, r.state, r.green])).toEqual([
				["B1", "proven", "green"],
			]);
			const line = records(w.dir).find((r) => r.kind === "red");
			expect(line).toMatchObject({ base: w.X, commit: w.Y });
			expect(line.contract).toMatch(/\S/);
		},
		TIMEOUT,
	);

	it(
		"a proof of the row alone leaves the whole test owed, with its call",
		() => {
			const w = jsSlice(NEW_ROW_RED, ALL_PASS);
			preflightAt(w.dir, w.Y, "acceptable", { base: w.X });
			redAt(w.dir, w.Y, "B1", {
				base: w.X,
				test: `${JS}::${takes("c")}`,
			});
			const out = odin(w.dir, ["accept", "--check", S1, "--commit", w.Y]);
			const { owed } = out.envelope.data;
			expect(owed.map((o) => o.what)).toEqual([
				expect.stringContaining("B1: no red"),
			]);
			expect(owed[0].run).toContain(`'${ID}'`);
		},
		TIMEOUT,
	);

	it.each([
		[
			"an older row that fails on the commit",
			[[takes("a"), FAILED], [takes("b")], [takes("c")]],
			"changes-required",
			/^some of its cases fail on the commit/,
			/not-green/,
		],
		[
			"an older row skipped on the commit",
			[[takes("a"), SKIPPED], [takes("b")], [takes("c")]],
			"uncertain",
			/^some of its cases are skipped on the commit/,
			/unsure/,
		],
		[
			"a red row that the commit no longer has",
			ROWS,
			"changes-required",
			/^its case .*takes c, red at the base, is not among the cases that passed/,
			/not-green/,
		],
	])(
		"%s is not hidden by the red one",
		(...[, onCommit, verdict, why, state]) => {
			const w = jsSlice(NEW_ROW_RED, onCommit);
			const proof = proveNext(w);
			expect(proof.verdict).toBe(verdict);
			expect(proof.data.tests[0].green_why).toMatch(why);
			const { decision, owed } = check(w);
			expect(decision).not.toBe("ready");
			expect(owed.map((o) => o.what)).toEqual([expect.stringMatching(state)]);
		},
		TIMEOUT,
	);

	it.each([
		[
			"a case skipped at the base",
			[[takes("a"), SKIPPED], [takes("b")], [takes("c"), FAILED]],
			{},
			/skipped at the base: .*takes a/,
		],
		[
			"no red case at all",
			[[takes("a"), SKIPPED], [takes("b")], [takes("c")]],
			{},
			/none of its cases failed at the base/,
		],
		[
			"two tests of one title in two groups",
			[
				[`one > ${takes("a")}`],
				[`two > ${takes("b")}`],
				[`two > ${takes("c")}`, FAILED],
			],
			{},
			/different tests: .*two > B1: takes c/,
		],
		[
			"two results of one name",
			[[takes("a")], [takes("c")], [takes("c"), FAILED]],
			{},
			/more than one result named .*takes c/,
		],
		[
			"a red that is another test's, whose title is written out",
			NEW_ROW_RED,
			{ source: `${table(["a", "b"])}it("${takes("c")}", () => {});\n` },
			/takes c may be another test's/,
		],
		[
			"a red that is the case of another table",
			[...ROWS, [takes("c twice"), FAILED]],
			{
				source: `${table(["a", "b"])}${table(["c"], "B1: takes %s twice")}`,
			},
			/takes c twice may be another test's/,
		],
		[
			"a red that a wrapped call may have made",
			NEW_ROW_RED,
			{ source: `${table(["a", "b"])}itSlow("${takes("c")}", () => {});\n` },
			/takes c may be another test's/,
		],
		[
			"a table whose title the file holds twice",
			NEW_ROW_RED,
			{ source: table(["a", "b"]) + table(["c"]) },
			/holds its title more than once/,
		],
	])(
		"%s proves nothing, and the refusal says why",
		(_name, atBase, options, why) => {
			const w = jsSlice(atBase, ALL_PASS, options);
			preflightAt(w.dir, w.Y, "acceptable", { base: w.X });
			const owed = next(w.dir).envelope;
			const proof = perform(w.dir, owed.next).envelope;
			expect(proof.verdict).toBe("changes-required");
			expect(proof.data.tests[0].mixed_why).toMatch(why);
			const refused = check(w);
			expect(refused.decision).not.toBe("ready");
			expect(refused.owed.map((o) => o.what)).toEqual([
				expect.stringMatching(why),
			]);
			expect(refused.owed.map((o) => o.what)[0]).toContain("not-red (mixed: ");
			expect(next(w.dir).envelope.data.state).toBe("proof-failed");
		},
		TIMEOUT,
	);

	it(
		"a table the slice left unchanged is not its red",
		() => {
			const same = table(["a", "b", "c"]);
			const w = jsSlice(NEW_ROW_RED, ALL_PASS, {
				source: `${same}// a note\n`,
				old: same,
			});
			approved(w.dir, S1, writtenSlice([[]]), ["parse-v1"]);
			const { envelope } = perform(
				w.dir,
				`odin reprove-red --commit ${w.Y} --base ${w.X} --test '${ID}' -- node node_modules/vitest/vitest.mjs --outputFile={report} {tests}`.replace(
					" -- ",
					" --link node_modules -- ",
				),
			);
			expect(envelope.data?.outcome ?? envelope.summary).toBe("red");
			expect(envelope.verdict).toBe("uncertain");
			expect(envelope.data.unchanged_red).toEqual([ID]);
		},
		TIMEOUT,
	);

	it(
		"a mixed result from before the cases were read is asked for again, by the same call",
		() => {
			const w = jsSlice(NEW_ROW_RED, ALL_PASS);
			preflightAt(w.dir, w.Y, "acceptable", { base: w.X });
			redAt(w.dir, w.Y, "B1", { base: w.X, test: ID, bucket: "mixed" });
			const [owed] = check(w).owed;
			expect(owed.what).toContain("not-red (mixed)");
			expect(owed.run).toMatch(/^odin reprove-red /);
			const step = next(w.dir).envelope;
			expect(step.data.state).toBe("red-owed");
			expect(step.next).toBe(owed.run);
			expect(perform(w.dir, step.next).envelope.verdict).toBe("acceptable");
			expect(check(w).decision).toBe("ready");
		},
		TIMEOUT,
	);
});

const PY_ROWS = (rows) =>
	`import pytest\n\nfrom pkg.kinds import KINDS\n\n\n@pytest.mark.parametrize("kind", ${JSON.stringify(rows)})\ndef test_b1_takes(kind):\n    assert kind in KINDS\n`;

const TOOLCHAIN = pythonToolchain();
let venv;
beforeAll(() => {
	if (!TOOLCHAIN.unavailable) venv = sharedPytestVenv();
}, TIMEOUT);
afterAll(() => venv?.remove());

describe("real pytest", () => {
	it.skipIf(TOOLCHAIN.unavailable)(
		`a row added to a parametrized test is proven and accepted${TOOLCHAIN.unavailable ? ` (${TOOLCHAIN.unavailable})` : ""}`,
		() => {
			const w = baseWith(`Test: \`test_b1_takes\` -> \`${PY}\``, {
				"src/pkg/__init__.py": "",
				"src/pkg/kinds.py": 'KINDS = ["a", "b"]\n',
				"pyproject.toml": '[tool.pytest.ini_options]\npythonpath = ["src"]\n',
				[PY]: PY_ROWS(["a", "b"]),
			});
			const link = join(w.dir, ".venv");
			symlinkSync(join(venv.dir, ".venv"), link, "junction");
			try {
				expect(venvPython(w.dir)).toContain(".venv");
				put(w.dir, PY, PY_ROWS(["a", "b", "c"]));
				const Y = commit(
					w.dir,
					"src/pkg/kinds.py",
					'KINDS = ["a", "b", "c"]\n',
					"s1",
				);
				const built = { ...w, Y };
				perform(w.dir, next(w.dir).envelope.next);
				const whole = next(w.dir).envelope.next;
				const row = whole.replace("::test_b1_takes", "$&[c]");
				expect(perform(w.dir, row).envelope.verdict).toBe("acceptable");
				const after = odin(w.dir, ["accept", "--check", S1, "--commit", Y]);
				expect(after.envelope.data.owed.map((o) => o.run)).toEqual([whole]);
				expect(JSON.stringify(after.envelope)).toContain(
					`one case does not show the others, so prove ${PY}::test_b1_takes, whose run counts its red cases`,
				);

				const proof = perform(w.dir, whole).envelope;
				expect(proof.verdict, JSON.stringify(proof)).toBe("acceptable");
				expect(proof.data.tests[0]).toMatchObject({
					bucket: "mixed",
					red_cases: [`${PY}::test_b1_takes[c]`],
					green: "green",
				});
				expect(check(built).decision).toBe("ready");
				expect(next(w.dir).envelope.data.state).toBe("review-or-accept");
			} finally {
				// Removed as a link, so cleaning up never reaches the shared venv.
				unlinkSync(link);
			}
		},
		TIMEOUT,
	);
});
