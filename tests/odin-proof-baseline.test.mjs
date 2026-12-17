// tests/odin-proof-baseline.test.mjs: proof-log-v1 B3 (refactor pin): the proof record
// is written beside today's files and changes none of their output. `odin preflight`'s
// clean, partial and broken runs match tests/fixtures/preflight-baseline.json byte for
// byte (the envelope, and for clean and partial the slice-preflight helper's text too),
// captured before any proof writer existed. The `verdicts.jsonl` keys keep their order.
// The four reprove-red scenarios match tests/fixtures/reprove-red-baseline.json too (also
// pinned, with `--repeat 1`, in reprove-red-repeat.test.mjs), each writing one line.
//
// To capture the fixture again (only on a revision with no proof writer), run this file
// with ODIN_CAPTURE_PREFLIGHT_BASELINE=1: it writes the fixture instead of comparing.

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, runHelper } from "./fixtures/reprove-red-harness.mjs";
import {
	jsBucket,
	jsWhole,
	noTests,
	pyUncertain,
} from "./fixtures/reprove-red-scenarios.mjs";
import { runOdin } from "./helpers/odin.ts";
import { records } from "./helpers/proof-fixtures.mjs";
import { normalizerFor as reproveNormalizer } from "./helpers/reprove-normalize.mjs";
import { git, gitDirOf, initRepo, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-proof-baseline-");
afterEach(() => {
	clean();
	cleanup();
});

const FIXTURE = fileURLToPath(
	new URL("./fixtures/preflight-baseline.json", import.meta.url),
);
const HELPER = fileURLToPath(
	new URL("../skills/_shared/slice-preflight.mjs", import.meta.url),
);
const CAPTURE = process.env.ODIN_CAPTURE_PREFLIGHT_BASELINE === "1";

const SLICE_FILE = ".odin/artifacts/features/alpha/slices/01-s1.md";
const CLEAN = `### Test Contract: s1

- **Behavior B1**: Any git push asks.
  - Test: \`asks before any git push\` -> \`tests/hook.test.mjs\`
`;
const PARTIAL = `${CLEAN}- **Behavior B2**: The old suite still passes.
  - Test: every existing title in \`tests/hook.test.mjs\`, run unchanged.
  - Expected red: none - pin
`;

/** A repository with a base commit and a candidate adding the contract's test and
    the slice file holding `contract`. */
const preflightRepo = (contract) => {
	const dir = initRepo(`${temp()}/repo`);
	const base = git(dir, "rev-parse", "HEAD");
	put(
		dir,
		"tests/hook.test.mjs",
		'it("asks before any git push", () => {});\n',
	);
	put(dir, SLICE_FILE, contract);
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", "candidate");
	return { dir, base, candidate: git(dir, "rev-parse", "HEAD") };
};

/** `value` (text or parsed JSON) with the run's folder and commits made fixed names. */
const normalizerFor = ({ dir, base, candidate }) => {
	const text = (value) =>
		value
			.replace(/\\/g, "/")
			.replace(
				new RegExp(dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"),
				"<repo>",
			)
			.replaceAll(candidate, "<candidate>")
			.replaceAll(base, "<base>")
			.replaceAll(candidate.slice(0, 12), "<candidate12>")
			.replaceAll(base.slice(0, 12), "<base12>")
			.replaceAll(candidate.slice(0, 7), "<candidate7>")
			.replaceAll(base.slice(0, 7), "<base7>");
	const deep = (value) => {
		if (typeof value === "string") return text(value);
		if (Array.isArray(value)) return value.map(deep);
		if (value && typeof value === "object")
			return Object.fromEntries(
				Object.entries(value).map(([key, item]) => [key, deep(item)]),
			);
		return value;
	};
	return deep;
};

/** The helper's own text for the slice of `r`. */
const helperText = (r) =>
	spawnSync(
		process.execPath,
		[
			HELPER,
			"--artifact",
			SLICE_FILE,
			"--slice",
			"s1",
			"--base",
			r.base,
			"--candidate",
			r.candidate,
		],
		{ cwd: r.dir, encoding: "utf-8" },
	).stdout;

const SCENARIOS = {
	clean: { contract: CLEAN, sliceFile: SLICE_FILE, helper: true },
	partial: { contract: PARTIAL, sliceFile: SLICE_FILE, helper: true },
	// The commit resolves, so the run is judged (and recorded) broken.
	broken: { contract: CLEAN, sliceFile: "no/such.md", helper: false },
};

/** One scenario's outputs, normalized: `{ exit, odin, text? }`. */
const outputsOf = ({ contract, sliceFile, helper }) => {
	const r = preflightRepo(contract);
	const norm = normalizerFor(r);
	const run = runOdin(
		[
			"preflight",
			"--slice-file",
			sliceFile,
			"--base",
			r.base,
			"--candidate",
			r.candidate,
		],
		r.dir,
	);
	return {
		r,
		out: {
			exit: run.status,
			odin: norm(JSON.parse(run.stdout)),
			...(helper ? { text: norm(helperText(r)) } : {}),
		},
	};
};

describe("B3: odin preflight output stays byte-identical", () => {
	it.runIf(CAPTURE)(
		"captures the baseline fixture",
		() => {
			const all = Object.fromEntries(
				Object.entries(SCENARIOS).map(([name, s]) => [name, outputsOf(s).out]),
			);
			writeFileSync(FIXTURE, `${JSON.stringify(all, null, "\t")}\n`);
		},
		TIMEOUT,
	);

	it.skipIf(CAPTURE).each(Object.keys(SCENARIOS))(
		"%s: the envelope (and the helper's text) match the baseline byte for byte",
		(name) => {
			const baseline = JSON.parse(readFileSync(FIXTURE, "utf-8"))[name];
			const { r, out } = outputsOf(SCENARIOS[name]);
			expect(out.exit).toBe(baseline.exit);
			// Compared as text, so the keys' order counts too.
			expect(JSON.stringify(out.odin)).toBe(JSON.stringify(baseline.odin));
			expect(out.text).toBe(baseline.text);
			// Each judged run also writes its one proof line.
			expect(records(r.dir)).toEqual([
				expect.objectContaining({
					kind: "preflight",
					verdict: out.odin.verdict,
				}),
			]);
		},
		TIMEOUT,
	);

	it.skipIf(CAPTURE)(
		"the verdicts.jsonl keys stay at, command, verdict, slice, base, candidate, expect",
		() => {
			const { r } = outputsOf(SCENARIOS.clean);
			const [line] = readFileSync(
				join(gitDirOf(r.dir), "odin", "verdicts.jsonl"),
				"utf-8",
			)
				.trim()
				.split("\n");
			expect(Object.keys(JSON.parse(line))).toEqual([
				"at",
				"command",
				"verdict",
				"slice",
				"base",
				"candidate",
				"expect",
			]);
		},
		TIMEOUT,
	);
});

// The exit code each baseline verdict carries (reprove-red.ts header): the fixture
// holds no exit code of its own.
const EXIT = {
	acceptable: 0,
	uncertain: 0,
	"changes-required": 1,
	broken: 2,
};

const REPROVE_BASELINE = JSON.parse(
	readFileSync(
		new URL("./fixtures/reprove-red-baseline.json", import.meta.url),
		"utf-8",
	),
);

describe("B3: odin reprove-red output stays byte-identical", () => {
	it.skipIf(CAPTURE).each([
		["jsFailed", () => jsBucket("failed")],
		["jsWholeRed", () => jsWhole(1)],
		["noTests", noTests],
		["pyUncertain", pyUncertain],
	])(
		"%s: the helper text, exit code and odin JSON match the baseline byte for byte, and one proof line is written",
		(name, scenario) => {
			const s = scenario();
			const commit = s.args[s.args.indexOf("--commit") + 1];
			const norm = reproveNormalizer(s.repo, commit);
			const baseline = REPROVE_BASELINE[name];
			expect(norm(runHelper(s.args, s.repo).stdout)).toBe(baseline.text);
			const run = runOdin(["reprove-red", ...s.args], s.repo);
			expect(run.status).toBe(EXIT[baseline.odin.verdict]);
			expect(JSON.stringify(norm(JSON.parse(run.stdout)))).toBe(
				JSON.stringify(baseline.odin),
			);
			expect(records(s.repo)).toEqual([
				expect.objectContaining({ kind: "red", slice: null }),
			]);
		},
		TIMEOUT,
	);
});
