// tests/spike-marker.test.mjs — the throwaway-spike guard: the `spike-marker` rule of
// skills/_shared/secret-rules.mjs hits a comment-prefixed spike marker on one line;
// `odin scan` reports it as a blocking finding with its own fix text, and `odin
// preflight` reports one the slice's diff adds outside `.odin/`. Either respects
// `.odin/config.json` `secrets.allow`. The marker is built at run time from parts, so
// no file in the repository holds it after a comment prefix.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { lineRuleIds } from "../skills/_shared/secret-rules.mjs";
import { runCli } from "../src/cli.ts";
import {
	cleanup,
	commitAll,
	newRepo,
	put,
	ROOT,
} from "./fixtures/reprove-red-harness.mjs";
import { runOdin } from "./helpers/odin.ts";
import { scaled } from "./helpers/timeout.mjs";

afterEach(cleanup);

const TIMEOUT = scaled(120_000);
const M = ["ODIN", "SPIKE"].join("-");
const RULE = "spike-marker";

describe("B1: the spike-marker rule", () => {
	it.each([
		`// ${M} try`,
		`# ${M}`,
		`/* ${M} */`,
		`<!-- ${M} -->`,
		`-- ${M}`,
		` * ${M}`,
		`const x = 1; // ${M}`,
		`#${M}`,
	])("B1: %s is a spike marker", (line) => {
		expect(lineRuleIds(line)).toEqual([RULE]);
	});

	it.each([
		`the \`${M}\` marker in prose`,
		`- ${M} item`,
		`see ${M}`,
		`http://x/${M}`,
		`// ${M}X is another word`,
	])("B1: %s is no spike marker", (line) => {
		expect(lineRuleIds(line)).toEqual([]);
	});

	it("B1: a markdown heading and a `*` bullet naming the marker do match (accepted)", () => {
		expect(lineRuleIds(`## ${M}`)).toEqual([RULE]);
		expect(lineRuleIds(`* ${M}`)).toEqual([RULE]);
	});

	it("B1: no file of the Odin repository (tracked or new) holds a spike marker", () => {
		const files = execFileSync(
			"git",
			["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
			{ cwd: ROOT, encoding: "utf-8" },
		)
			.split("\0")
			.filter(Boolean);
		expect(files).toContain("skills/_shared/secret-rules.mjs");
		expect(files).toContain("tests/spike-marker.test.mjs");
		const hits = files.flatMap((file) => {
			let text;
			try {
				text = readFileSync(join(ROOT, file), "utf-8");
			} catch {
				return [];
			}
			return text
				.split(/\r?\n/)
				.flatMap((line, at) =>
					lineRuleIds(line).includes(RULE) ? [`${file}:${at + 1}`] : [],
				);
		});
		expect(hits).toEqual([]);
	});
});

const allowConfig = (allow) =>
	JSON.stringify({ version: 1, secrets: { allow } });

const scan = (dir, ...args) => {
	const { text, exitCode } = runCli(["scan", ...args], { cwd: dir });
	return { text, exitCode, envelope: JSON.parse(text) };
};

describe("B2: odin scan on a spike marker", () => {
	it(
		"B2: a spike marker is a blocking finding with its own fix, and its line is never printed",
		() => {
			const repo = newRepo();
			put(repo, "src/a.js", `const a = 1;\n// ${M} try the cache\n`);
			commitAll(repo, "spike");
			const result = scan(repo, "--all");
			expect(result.exitCode).toBe(1);
			expect(result.envelope.verdict).toBe("changes-required");
			expect(result.envelope.data.findings).toEqual([
				{ file: "src/a.js", line: 2, rule_id: RULE, suppressed: false },
			]);
			expect(result.envelope.data.fixes).toEqual([
				{
					file: "src/a.js",
					rule_id: RULE,
					fix: "remove the spike code or the marker",
					allow: {
						path: "src/a.js",
						rule_id: RULE,
						reason: "<why this is safe to commit>",
					},
				},
			]);
			expect(result.text).not.toContain("try the cache");
			expect(result.text).not.toContain(M);
		},
		TIMEOUT,
	);

	it(
		"B2: an allowed spike marker is suppressed and reads acceptable",
		() => {
			const repo = newRepo();
			put(repo, "fixtures/spike.js", `// ${M}\n`);
			put(
				repo,
				".odin/config.json",
				allowConfig([
					{ path: "fixtures/**", rule_id: RULE, reason: "a guard fixture" },
				]),
			);
			commitAll(repo, "fixture");
			const result = scan(repo, "--all");
			expect(result.exitCode).toBe(0);
			expect(result.envelope.verdict).toBe("acceptable");
			expect(result.envelope.data.findings).toEqual([
				{ file: "fixtures/spike.js", line: 1, rule_id: RULE, suppressed: true },
			]);
			expect(result.envelope.data.fixes).toEqual([]);
		},
		TIMEOUT,
	);
});

const SLICE = ".odin/artifacts/features/a/slices/01-s1.md";

/** A base commit with `files`, then the candidate: `change` written and committed.
    The slice file is a docs-only contract, so only the spike guard can find anything. */
const slice = (files, change) => {
	const repo = newRepo();
	put(repo, "README.md", "base\n");
	put(repo, SLICE, "### Test Contract: s1\n\n- **TDD-exempt**: docs only.\n");
	for (const [path, text] of Object.entries(files)) put(repo, path, text);
	const base = commitAll(repo, "base");
	for (const [path, text] of Object.entries(change)) put(repo, path, text);
	return { repo, base, candidate: commitAll(repo, "candidate") };
};

const preflightOf = ({ repo, base, candidate }) => {
	const res = runOdin(
		[
			"preflight",
			"--slice-file",
			SLICE,
			"--base",
			base,
			"--candidate",
			candidate,
		],
		repo,
	);
	return { status: res.status, env: res.json() };
};

describe("B3: odin preflight on a spike marker", () => {
	it(
		"B3: a spike marker the slice adds is a finding at its candidate line",
		() => {
			const s = slice(
				{ "src/a.js": "const a = 1;\nconst b = 2;\nconst c = 3;\n" },
				{
					"src/a.js": `const a = 1;\n// ${M} try\nconst b = 2;\nconst c = 3;\n# ${M}\n`,
					"src/b.py": `x = 1\n#${M}\n`,
				},
			);
			const { status, env } = preflightOf(s);
			expect(status).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(env.data.findings).toEqual([
				"spike-marker: src/a.js:2",
				"spike-marker: src/a.js:5",
				"spike-marker: src/b.py:2",
			]);
			expect(JSON.stringify(env)).not.toContain("try");
		},
		TIMEOUT,
	);

	it(
		"B3: a marker already at the base, or one inside .odin/, is no finding",
		() => {
			const s = slice(
				{ "src/old.js": `// ${M}\n` },
				{
					"src/old.js": `// ${M}\nconst more = 1;\n`,
					".odin/evidence/notes.md": `# ${M}\n`,
				},
			);
			const { status, env } = preflightOf(s);
			expect(env.data.findings).toEqual([]);
			expect(status).toBe(0);
			expect(env.verdict).toBe("acceptable");
		},
		TIMEOUT,
	);

	it(
		"B3: a spike-marker allow entry in .odin/config.json lets the fixture pass",
		() => {
			const s = slice(
				{
					".odin/config.json": allowConfig([
						{ path: "fixtures/**", rule_id: RULE, reason: "a guard fixture" },
					]),
				},
				{ "fixtures/spike.js": `// ${M}\n`, "src/a.js": `// ${M}\n` },
			);
			const { status, env } = preflightOf(s);
			expect(status).toBe(1);
			expect(env.data.findings).toEqual(["spike-marker: src/a.js:1"]);
		},
		TIMEOUT,
	);

	it(
		"B3: an allow entry for another rule suppresses no spike marker",
		() => {
			const s = slice(
				{
					".odin/config.json": allowConfig([
						{ path: "fixtures/**", rule_id: "private-key", reason: "x" },
					]),
				},
				{ "fixtures/spike.js": `// ${M}\n` },
			);
			expect(preflightOf(s).env.data.findings).toEqual([
				"spike-marker: fixtures/spike.js:1",
			]);
		},
		TIMEOUT,
	);

	it(
		"B3: a broken .odin/config.json makes the preflight broken",
		() => {
			const s = slice(
				{
					".odin/config.json": allowConfig([
						{ path: "fixtures/**", rule_id: RULE, reason: "  " },
					]),
				},
				{ "src/a.js": `// ${M}\n` },
			);
			const { status, env } = preflightOf(s);
			expect(status).toBe(2);
			expect(env).toMatchObject({ verdict: "broken", data: null });
		},
		TIMEOUT,
	);
});
