// odin-preflight.test.ts — `odin preflight` (docs/design/w1-cli-and-slices.md section 3)
// and slice-preflight.mjs's runPreflight: clean -> acceptable (exit 0), partial ->
// uncertain (exit 0), findings -> changes-required (exit 1), broken -> verdict broken,
// data null, exit 2. The slice id defaults to the slice file's one Test Contract.
// runPreflight is the same result the slice-preflight CLI prints.

import { execFileSync, spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { realPath } from "../skills/_shared/real-path.mjs";
import { runPreflight } from "../skills/_shared/slice-preflight.mjs";
import { validate } from "./helpers/json-schema.ts";
import { runOdin } from "./helpers/odin.ts";
import { scaled } from "./helpers/timeout.mjs";

const HELPER = fileURLToPath(
	new URL("../skills/_shared/slice-preflight.mjs", import.meta.url),
);
const TEST_TIMEOUT = scaled(120_000);

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const SLICE_FILE = ".odin/artifacts/features/alpha/slices/01-s1.md";

const CLEAN = `### Test Contract: s1

- **Behavior B1**: Any git push asks.
  - Test: \`asks before any git push\` -> \`tests/hook.test.mjs\`
`;
const MISSING_TITLE = CLEAN.replace("any git push`", "any git pull`");
const PARTIAL = `${CLEAN}- **Behavior B2**: The old suite still passes.
  - Test: every existing title in \`tests/hook.test.mjs\`, run unchanged.
  - Expected red: none — pin
`;

/** A repository with a base commit and a candidate adding tests/hook.test.mjs. */
const repo = () => {
	const dir = realPath(mkdtempSync(join(tmpdir(), "odin-preflight-")));
	dirs.push(dir);
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: dir, encoding: "utf-8" }).trim();
	const put = (rel: string, text: string) => {
		const path = join(dir, ...rel.split("/"));
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, text);
		return path;
	};
	git("init", "-q", "-b", "main");
	git("config", "user.email", "p@example.invalid");
	git("config", "user.name", "p");
	put("README.md", "base\n");
	git("add", "-A");
	git("commit", "-q", "-m", "base");
	const base = git("rev-parse", "HEAD");
	put("tests/hook.test.mjs", 'it("asks before any git push", () => {});\n');
	git("add", "-A");
	git("commit", "-q", "-m", "candidate");
	const candidate = git("rev-parse", "HEAD");
	const odin = (...args: string[]) => {
		const res = runOdin(["preflight", ...args], dir);
		const env = res.json();
		return {
			status: res.status,
			env,
			data: env.data as Record<string, unknown>,
		};
	};
	/** `odin preflight` on a slice file holding `text`. */
	const preflight = (text: string, ...extra: string[]) =>
		odin(
			"--slice-file",
			put(SLICE_FILE, text),
			"--base",
			base,
			"--candidate",
			candidate,
			...extra,
		);
	return { dir, base, candidate, put, odin, preflight };
};

const schemaOf = (cwd: string) =>
	runOdin(["preflight", "--schema"], cwd).json();

describe("odin preflight verdicts", () => {
	it(
		"clean is acceptable, exit 0, with the re-proof plan in data",
		() => {
			const r = repo();
			const { status, env, data } = r.preflight(CLEAN);
			expect(status).toBe(0);
			expect(env).toMatchObject({ status: "ok", verdict: "acceptable" });
			expect(data).toMatchObject({
				outcome: "clean",
				slice: "s1",
				base: r.base,
				candidate: r.candidate,
				findings: [],
				unchecked: [],
			});
			expect(data.reprove).toEqual([
				expect.stringMatching(
					new RegExp(
						`^--commit ${r.candidate} --base ${r.base} --test 'tests/hook.test.mjs::asks before any git push'`,
					),
				),
			]);
			expect(validate(env, schemaOf(r.dir))).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it(
		"partial is uncertain, exit 0, never acceptable",
		() => {
			const r = repo();
			const { status, env, data } = r.preflight(PARTIAL);
			expect(status).toBe(0);
			expect(env.verdict).toBe("uncertain");
			expect(data.outcome).toBe("partial");
			expect(data.unchecked).toEqual([
				expect.stringMatching(/^B2 line \d+: every existing title/),
			]);
			expect(validate(env, schemaOf(r.dir))).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it(
		"findings are changes-required, exit 1",
		() => {
			const r = repo();
			const { status, env, data } = r.preflight(MISSING_TITLE);
			expect(status).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(data.findings).toEqual([
				"missing-test-title: B1 tests/hook.test.mjs :: asks before any git pull",
			]);
			expect(validate(env, schemaOf(r.dir))).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a missing evidence log is a finding, named as given",
		() => {
			const r = repo();
			const { status, data } = r.preflight(
				CLEAN,
				"--evidence",
				"logs/absent.log",
			);
			expect(status).toBe(1);
			expect(data.findings).toEqual(["missing-evidence: logs/absent.log"]);
		},
		TEST_TIMEOUT,
	);

	it(
		"an absolute slice file through a link is read at its canonical path",
		() => {
			const r = repo();
			const real = r.put(SLICE_FILE, CLEAN);
			const link = `${r.dir}-link`;
			dirs.push(link);
			symlinkSync(r.dir, link, "junction");
			const { status, data } = r.odin(
				"--slice-file",
				join(link, ...SLICE_FILE.split("/")),
				"--base",
				r.base,
				"--candidate",
				r.candidate,
			);
			expect(status).toBe(0);
			expect(data.slice_file).toBe(realPath(real));
		},
		TEST_TIMEOUT,
	);
});

describe("odin preflight broken calls", () => {
	const TWO = `${CLEAN}\n### Test Contract: s2\n\n- **Behavior C1**: other.\n  - Test: \`asks before any git push\` -> \`tests/hook.test.mjs\`\n`;

	it.each([
		{
			name: "an unknown revision",
			text: CLEAN,
			extra: [],
			badBase: true,
			why: /--base no-such-rev does not name a commit/,
		},
		{
			name: "no Test Contract section",
			text: "# nothing\n",
			extra: [],
			why: /no `Test Contract` section .*pass --slice/,
		},
		{
			name: "two Test Contract sections",
			text: TWO,
			extra: [],
			why: /2 `Test Contract` sections .*\(s1, s2\): pass --slice/,
		},
		{
			name: "a --slice the file lacks",
			text: CLEAN,
			extra: ["--slice", "s9"],
			why: /no `### Test Contract: s9` section/,
		},
	])(
		"$name is broken: verdict broken, data null, exit 2",
		({ text, extra, badBase, why }) => {
			const r = repo();
			const base = badBase ? "no-such-rev" : r.base;
			const res = r.odin(
				"--slice-file",
				r.put(SLICE_FILE, text),
				"--base",
				base,
				"--candidate",
				r.candidate,
				...extra,
			);
			expect(res.status).toBe(2);
			expect(res.env).toMatchObject({
				status: "broken",
				verdict: "broken",
				data: null,
			});
			expect(String(res.env.summary)).toMatch(why);
			expect(validate(res.env, schemaOf(r.dir))).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it.each([
		// Outside a repository nothing can be worked out: the flag to pass is named.
		[
			["--base", "a", "--candidate", "b"],
			/^cannot work out --slice-file: .*; pass --slice-file <path>$/,
		],
		[
			["--slice-file", "x.md", "--candidate", "b"],
			/^cannot work out --base: .*; pass --base <rev>$/,
		],
		[
			["--slice-file", "x.md", "--base", "a", "--bogus", "1"],
			/Unknown option '--bogus'/,
		],
	])(
		"odin preflight %j is broken with the usage",
		(args, why) => {
			const res = runOdin(["preflight", ...args], tmpdir());
			const env = res.json();
			expect(res.status).toBe(2);
			expect(env).toMatchObject({ verdict: "broken", data: null });
			expect(String(env.summary)).toMatch(why);
			expect(env.diagnostics).toContainEqual(
				expect.stringMatching(/^usage: odin preflight /),
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"picks the named slice of a file with several",
		() => {
			const r = repo();
			const { status, data } = r.preflight(TWO, "--slice", "s2");
			expect(status).toBe(0);
			expect(data.slice).toBe("s2");
		},
		TEST_TIMEOUT,
	);
});

describe("runPreflight", () => {
	it(
		"is the same result the slice-preflight CLI prints, without the prefixes",
		() => {
			const r = repo();
			for (const text of [CLEAN, PARTIAL, MISSING_TITLE]) {
				const artifact = r.put(SLICE_FILE, text);
				const options = {
					artifact,
					slice: "s1",
					base: r.base,
					candidate: r.candidate,
				};
				const result = runPreflight({ ...options, cwd: r.dir });
				const cli = spawnSync(
					process.execPath,
					[
						HELPER,
						...Object.entries(options).flatMap(([k, v]) => [`--${k}`, v]),
					],
					{ cwd: r.dir, encoding: "utf-8" },
				);
				const lines = cli.stdout.trimEnd().split("\n");
				const has = (prefix: string, list: readonly string[]) =>
					expect
						.soft(lines.filter((l) => l.startsWith(`${prefix}: `)))
						.toEqual(list.map((item) => `${prefix}: ${item}`));
				expect.soft(lines[0]).toBe(`preflight: ${result.outcome}`);
				has("finding", result.findings);
				has("unchecked", result.unchecked);
				has("diagnostic", result.diagnostics);
				has("reprove", result.reprove);
			}
		},
		TEST_TIMEOUT,
	);

	it("throws, never returns a result, for a call missing an option", () => {
		expect(() =>
			runPreflight({
				artifact: "a.md",
				slice: "s1",
				base: "a",
				cwd: tmpdir(),
			} as never),
		).toThrow("runPreflight: candidate is required");
	});
});
