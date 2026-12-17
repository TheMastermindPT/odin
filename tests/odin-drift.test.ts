// odin-drift.test.ts: `odin drift --slice-file <path> --base <rev> --candidate <rev>`
// says whether a candidate review round must run slice-verifier. It runs the verifier
// when the patch touches a file outside the slice's write-set, a file an earlier slice's
// write-set owns, or an exported name a module had at the base. When it cannot decide,
// it is broken (exit 2) and its summary says to run the verifier, never to skip it.
// Seams: runCli in-process on fixture repositories.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { runCli } from "../src/cli.ts";
import { envelopeSchema } from "../src/contract.ts";
import { driftCommand } from "../src/drift.ts";
import { validate } from "./helpers/json-schema.ts";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);
const SLICES = ".odin/artifacts/features/alpha/slices";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

/** A slice file whose write-set lists `paths` and whose contract names `test`. */
const sliceText = (id: string, paths: readonly string[], test: string) =>
	`# Slice ${id}

- **Write set**: ${paths.map((p) => `\`${p}\``).join(", ")}

### Test Contract: ${id}

- **Behavior B1**: it works.
  - Example: 1 -> 1.
  - Test: \`B1: works\` -> \`${test}\`
`;

const repo = () => {
	const dir = realPosix(mkdtempSync(join(tmpdir(), "odin-drift-")));
	dirs.push(dir);
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: dir, encoding: "utf-8" }).trim();
	const put = (files: Record<string, string>) => {
		for (const [rel, text] of Object.entries(files)) {
			const path = join(dir, ...rel.split("/"));
			mkdirSync(dirname(path), { recursive: true });
			writeFileSync(path, text);
		}
	};
	const commit = (files: Record<string, string>) => {
		put(files);
		git("add", "-A");
		git("commit", "-q", "-m", "step");
		return git("rev-parse", "HEAD");
	};
	git("init", "-q", "-b", "main");
	git("config", "user.email", "p@example.invalid");
	git("config", "user.name", "p");
	git("config", "core.autocrlf", "false");
	const drift = (slice: string, base: string, candidate: string) => {
		const out = runCli(
			[
				"drift",
				"--slice-file",
				`${SLICES}/${slice}`,
				"--base",
				base,
				"--candidate",
				candidate,
			],
			{ cwd: dir },
		);
		const env = JSON.parse(out.text);
		expect(validate(env, envelopeSchema(driftCommand))).toEqual([]);
		return { exitCode: out.exitCode, env };
	};
	return { dir, commit, put, drift };
};

/** A repository where slice s1 owns `src/store.py` and its test, and slice s2 (the one
    under review) owns `src/step.py` and its test; returns the base revision. */
const twoSlices = (s2Paths?: readonly string[]) => {
	const r = repo();
	const base = r.commit({
		"src/store.py": "def save(row):\n    return row\n",
		"src/step.py": "def run(x):\n    return x\n",
		"tests/test_store.py": "def test_save():\n    pass\n",
		"tests/test_step.py": "def test_run():\n    pass\n",
		[`${SLICES}/01-s1.md`]: sliceText(
			"s1",
			["src/store.py", "tests/test_store.py"],
			"tests/test_store.py",
		),
		[`${SLICES}/02-s2.md`]: sliceText(
			"s2",
			s2Paths ?? ["src/step.py", "tests/test_step.py"],
			"tests/test_step.py",
		),
	});
	return { ...r, base };
};

describe("odin drift: when slice-verifier can be skipped", () => {
	it(
		"skips the verifier when the patch stays in the slice's own files and keeps every exported name",
		() => {
			const r = twoSlices();
			const candidate = r.commit({
				"src/step.py":
					"def run(x):\n    return x + 1\n\n\ndef extra():\n    return 2\n",
				"tests/test_step.py": "def test_run():\n    assert True\n",
				[`${SLICES}/02-s2.md`]: `${sliceText("s2", ["src/step.py", "tests/test_step.py"], "tests/test_step.py")}\n## Developer Context\n\n- note.\n`,
			});
			const { exitCode, env } = r.drift("02-s2.md", r.base, candidate);
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(env.data.verifier).toBe("skip");
			expect(env.data.reasons).toEqual([]);
			expect(env.data.changed).toEqual(["src/step.py", "tests/test_step.py"]);
		},
		TIMEOUT,
	);
});

describe("odin drift: when slice-verifier must run", () => {
	it(
		"runs the verifier for a file outside the slice's write-set",
		() => {
			const r = twoSlices();
			const candidate = r.commit({ "src/other.py": "VALUE = 1\n" });
			const { exitCode, env } = r.drift("02-s2.md", r.base, candidate);
			expect(exitCode).toBe(1);
			expect(env.verdict).toBe("uncertain");
			expect(env.data.verifier).toBe("run");
			expect(env.data.reasons).toContainEqual({
				kind: "outside-write-set",
				path: "src/other.py",
				detail: "no write-set entry of s2 allows it",
			});
		},
		TIMEOUT,
	);

	it(
		"runs the verifier when a later slice grows a test file an earlier slice wrote, even inside its own write-set",
		() => {
			const r = twoSlices([
				"src/step.py",
				"tests/test_step.py",
				"tests/test_store.py",
			]);
			const candidate = r.commit({
				"tests/test_store.py":
					"def test_save():\n    pass\n\n\ndef test_save_twice():\n    pass\n",
			});
			const { exitCode, env } = r.drift("02-s2.md", r.base, candidate);
			expect(exitCode).toBe(1);
			expect(env.data.verifier).toBe("run");
			expect(env.data.reasons).toEqual([
				{
					kind: "predecessor-owned",
					path: "tests/test_store.py",
					detail: "earlier slice s1 owns it",
				},
			]);
		},
		TIMEOUT,
	);

	it(
		"runs the verifier when an exported name the base had is removed",
		() => {
			const r = twoSlices();
			const candidate = r.commit({
				"src/step.py": "def walk(x):\n    return x\n",
			});
			const { env } = r.drift("02-s2.md", r.base, candidate);
			expect(env.data.verifier).toBe("run");
			expect(env.data.reasons).toContainEqual({
				kind: "export-changed",
				path: "src/step.py",
				detail: "removed: run",
			});
		},
		TIMEOUT,
	);

	it(
		"runs the verifier when the signature of a kept exported name changes",
		() => {
			const r = twoSlices();
			const candidate = r.commit({
				"src/step.py": "def run(x, zone):\n    return x\n",
			});
			const { env } = r.drift("02-s2.md", r.base, candidate);
			expect(env.data.verifier).toBe("run");
			expect(env.data.reasons).toEqual([
				{
					kind: "export-changed",
					path: "src/step.py",
					detail: "declaration changed: run",
				},
			]);
		},
		TIMEOUT,
	);

	it(
		"runs the verifier when a TypeScript export's signature changes",
		() => {
			const r = repo();
			const base = r.commit({
				"src/a.ts": "export function f(x: number) {\n\treturn x;\n}\n",
				"tests/a.test.ts": "it('B1: works', () => {});\n",
				[`${SLICES}/01-s1.md`]: sliceText(
					"s1",
					["src/a.ts", "tests/a.test.ts"],
					"tests/a.test.ts",
				),
			});
			const candidate = r.commit({
				"src/a.ts":
					"export function f(x: number, y = 0) {\n\treturn x + y;\n}\n",
			});
			const { env } = r.drift("01-s1.md", base, candidate);
			expect(env.data.reasons).toEqual([
				{
					kind: "export-changed",
					path: "src/a.ts",
					detail: "declaration changed: f",
				},
			]);
		},
		TIMEOUT,
	);
});

describe("odin drift: when it cannot decide", () => {
	it(
		"is broken and says to run the verifier when the slice's contract cannot be read",
		() => {
			const r = twoSlices();
			const candidate = r.commit({
				[`${SLICES}/02-s2.md`]:
					"# Slice s2\n\n- **Write set**: `src/step.py`\n",
				"src/step.py": "def run(x):\n    return x + 1\n",
			});
			const { exitCode, env } = r.drift("02-s2.md", r.base, candidate);
			expect(exitCode).toBe(2);
			expect(env.status).toBe("broken");
			expect(env.verdict).toBe("broken");
			expect(env.summary).toMatch(
				/^drift: cannot decide, run slice-verifier: /,
			);
			expect(env.summary).toContain("s2");
		},
		TIMEOUT,
	);

	it(
		"is broken and says to run the verifier when an earlier slice's write-set lists no file",
		() => {
			const r = twoSlices();
			r.put({ [`${SLICES}/01-s1.md`]: "# Slice s1\n\nNo files named.\n" });
			const candidate = r.commit({
				"src/step.py": "def run(x):\n    return x + 1\n",
			});
			const { exitCode, env } = r.drift("02-s2.md", r.base, candidate);
			expect(exitCode).toBe(2);
			expect(env.summary).toMatch(
				/^drift: cannot decide, run slice-verifier: /,
			);
			expect(env.summary).toContain("s1");
		},
		TIMEOUT,
	);

	it(
		"runs the verifier when a module's exported names can only be guessed",
		() => {
			const r = twoSlices();
			const candidate = r.commit({
				"src/step.py":
					"from helpers import *\n\n\ndef run(x):\n    return x + 1\n",
			});
			const { exitCode, env } = r.drift("02-s2.md", r.base, candidate);
			expect(exitCode).toBe(1);
			expect(env.data.verifier).toBe("run");
			expect(env.data.reasons).toEqual([
				{
					kind: "export-changed",
					path: "src/step.py",
					detail: "exported names could only be guessed",
				},
			]);
		},
		TIMEOUT,
	);

	it(
		"is broken when a revision names no commit",
		() => {
			const r = twoSlices();
			const { exitCode, env } = r.drift("02-s2.md", r.base, "no-such-rev");
			expect(exitCode).toBe(2);
			expect(env.summary).toMatch(
				/^drift: cannot decide, run slice-verifier: /,
			);
		},
		TIMEOUT,
	);
});
