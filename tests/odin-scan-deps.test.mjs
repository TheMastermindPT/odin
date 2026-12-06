// tests/odin-scan-deps.test.mjs — `odin scan`'s dependency checks: lockfile drift in
// `--range` and `--staged` (a changed package.json dependency field with no change to
// the nearest npm-family lockfile at HEAD's side) and the opt-in `--audit`, which runs
// osv-scanner, else `pnpm audit --json` / `npm audit --json` for the root lockfile, over
// the working tree's current lockfiles. Every auditor here is a small fake executable on
// a PATH that holds only it and git, so no test touches the network; one opt-in case
// runs a real osv-scanner and is skipped, visibly, when none is installed.
// Verdict, first match wins: broken (exit 2) > an unsuppressed blocking finding
// (changes-required, exit 1) > an unchecked blob or `audit.status: "unknown"`
// (uncertain) > acceptable.

import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveCommand } from "../skills/_shared/spawn-tool.mjs";
import { runCli } from "../src/cli.ts";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { validate } from "./helpers/json-schema.ts";
import { runOdin } from "./helpers/odin.ts";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);

const fake = (...parts) => parts.join("");
const GH = fake("gh", "p_", "x".repeat(36));
const NO_AUDITOR =
	"no supported auditor for this repository's lockfiles (install osv-scanner)";

const dirs = [];
beforeEach(() => vi.stubEnv("ODIN_PRIVATE_TERMS", ""));
afterEach(() => {
	vi.unstubAllEnvs();
	// On Windows a timed-out fake is a grandchild of cmd.exe; its tree is killed, but
	// Windows may release its folders a moment later: retry.
	for (const dir of dirs.splice(0))
		rmSync(dir, {
			recursive: true,
			force: true,
			maxRetries: 20,
			retryDelay: 250,
		});
});

const tempDir = () => {
	const dir = mkdtempSync(join(tmpdir(), "odin-scan-deps-"));
	dirs.push(dir);
	return dir;
};

const repo = (options) => {
	const dir = initRepo(join(tempDir(), "repo"), options);
	git(dir, "config", "core.autocrlf", "false");
	return dir;
};

const put = (dir, files) => {
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), text);
	}
};

const commit = (dir, files = {}) => {
	put(dir, files);
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "--allow-empty", "-m", "change");
	return git(dir, "rev-parse", "HEAD");
};

const pkg = (fields) =>
	`${JSON.stringify({ name: "app", version: "1.0.0", ...fields }, null, 2)}\n`;

const scan = (dir, ...args) => {
	const { text, exitCode } = runCli(["scan", ...args], { cwd: dir });
	return { text, exitCode, envelope: JSON.parse(text) };
};
const findingsOf = (result) => result.envelope.data.findings;
const diagnosticsOf = (result) => result.envelope.diagnostics;
const drift = (file, suppressed = false) => ({
	file,
	line: null,
	rule_id: "lockfile-drift",
	suppressed,
});

/** A repository whose base commit holds `files`; returns it and the base commit. */
const based = (files) => {
	const dir = repo();
	return { dir, base: commit(dir, files) };
};
const range = (dir, base, ...more) =>
	scan(dir, "--range", `${base}..HEAD`, ...more);

// ---- fake auditors --------------------------------------------------------------------

const gitDir = () => {
	const bin =
		process.platform === "win32"
			? resolveCommand("git")
			: spawnSync("sh", ["-c", "command -v git"], {
					encoding: "utf-8",
				}).stdout.trim();
	return dirname(bin);
};

/** A folder of fake tools, each `{ name: js source }`, and a PATH of only it and git, so
    no real osv-scanner, pnpm or npm can run. */
const withTools = (tools) => {
	const dir = tempDir();
	for (const [name, source] of Object.entries(tools)) {
		const script = join(dir, `${name}.mjs`);
		writeFileSync(script, source);
		if (process.platform === "win32")
			writeFileSync(
				join(dir, `${name}.cmd`),
				`@"${process.execPath}" "${script}" %*\r\n`,
			);
		else
			writeFileSync(
				join(dir, name),
				`#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`,
				{ mode: 0o755 },
			);
	}
	vi.stubEnv("PATH", `${dir}${delimiter}${gitDir()}`);
	return dir;
};

/** The source of a fake tool that prints `report` (an object is JSON) and exits `code`;
    `--version` prints `version`. */
const printer = (report, code, version = "osv-scanner version: 2.2.4") => {
	const text = typeof report === "string" ? report : JSON.stringify(report);
	return [
		`if (process.argv.includes("--version")) { console.log(${JSON.stringify(version)}); process.exit(0); }`,
		// @TOP@ is the folder the auditor runs in, escaped for a JSON string
		`const text = ${JSON.stringify(text)}.replaceAll("@TOP@", JSON.stringify(process.cwd()).slice(1, -1));`,
		"process.stdout.write(text);",
		`process.exitCode = ${code};`,
	].join("\n");
};

/** A fake osv-scanner that answers `--version` and then sleeps past a 1 s timeout. */
const SLEEPER = [
	'if (process.argv.includes("--version")) { console.log("osv-scanner version: 2.2.4"); process.exit(0); }',
	"setTimeout(() => {}, 3000);",
].join("\n");

const osvReport = (groups) => ({
	results: [
		{
			source: { path: "@TOP@/pnpm-lock.yaml", type: "lockfile" },
			packages: [
				{
					package: { name: "lib", version: "1.0.0", ecosystem: "npm" },
					vulnerabilities: groups.map(([id, severity]) => ({
						id,
						database_specific: { severity },
					})),
					groups: groups.map(([id, , max]) => ({
						ids: [id],
						max_severity: max,
					})),
				},
			],
		},
	],
});

/** A repository with a package.json and `lockfiles` committed (a root pnpm-lock.yaml by
    default). */
const auditDir = (
	lockfiles = { "pnpm-lock.yaml": "lockfileVersion: '9.0'\n" },
) => {
	const dir = repo();
	commit(dir, { "package.json": pkg({}), ...lockfiles });
	return dir;
};

// ---- B1: lockfile drift -----------------------------------------------------------------

describe("lockfile drift (--range)", () => {
	const START = {
		"package.json": pkg({ dependencies: { a: "^1.0.0" } }),
		"pnpm-lock.yaml": "lock 1\n",
	};

	it(
		"pin 1: a dependency added with no lockfile change is lockfile-drift, changes-required",
		() => {
			const { dir, base } = based(START);
			commit(dir, {
				"package.json": pkg({ dependencies: { a: "^1.0.0", b: "^2.0.0" } }),
			});
			const result = range(dir, base);
			expect(result.exitCode).toBe(1);
			expect(result.envelope.verdict).toBe("changes-required");
			expect(findingsOf(result)).toEqual([drift("package.json")]);
		},
		TIMEOUT,
	);

	it(
		"pin 2: the same change with pnpm-lock.yaml updated is nothing",
		() => {
			const { dir, base } = based(START);
			commit(dir, {
				"package.json": pkg({ dependencies: { a: "^1.0.0", b: "^2.0.0" } }),
				"pnpm-lock.yaml": "lock 2\n",
			});
			const result = range(dir, base);
			expect(result.envelope.verdict).toBe("acceptable");
			expect(findingsOf(result)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"pin 3: a change to scripts or version only is nothing",
		() => {
			const { dir, base } = based(START);
			commit(dir, {
				"package.json": pkg({
					version: "1.1.0",
					scripts: { test: "vitest" },
					dependencies: { a: "^1.0.0" },
				}),
			});
			expect(findingsOf(range(dir, base))).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"pin 4: a nested package.json whose nearest lockfile is the root one, which changed, is nothing",
		() => {
			const { dir, base } = based({
				...START,
				"packages/a/package.json": pkg({ dependencies: { x: "1" } }),
			});
			commit(dir, {
				"packages/a/package.json": pkg({ dependencies: { x: "2" } }),
				"pnpm-lock.yaml": "lock 2\n",
			});
			expect(findingsOf(range(dir, base))).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"pin 5: with no lockfile anywhere there is no check and no finding",
		() => {
			const { dir, base } = based({
				"package.json": pkg({ dependencies: { a: "1" } }),
			});
			commit(dir, { "package.json": pkg({ dependencies: { a: "2" } }) });
			const result = range(dir, base);
			expect(result.envelope.verdict).toBe("acceptable");
			expect(findingsOf(result)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"pin 6: a malformed package.json at head is unreadable and uncertain, its text never echoed",
		() => {
			const { dir, base } = based(START);
			commit(dir, { "package.json": '{ "dependencies": { "zzleaked-name": ' });
			const result = range(dir, base);
			expect(result.exitCode).toBe(0);
			expect(result.envelope.verdict).toBe("uncertain");
			expect(findingsOf(result)).toEqual([
				{
					file: "package.json",
					line: null,
					rule_id: "unreadable",
					suppressed: false,
				},
			]);
			expect(result.text).not.toContain("zzleaked");
		},
		TIMEOUT,
	);

	it(
		"a package.json whose root is not an object is unreadable",
		() => {
			const { dir, base } = based(START);
			commit(dir, { "package.json": "[1, 2]\n" });
			expect(findingsOf(range(dir, base))).toEqual([
				{
					file: "package.json",
					line: null,
					rule_id: "unreadable",
					suppressed: false,
				},
			]);
		},
		TIMEOUT,
	);

	it(
		"pin 7: a changed pyproject.toml gets the not-checked diagnostic and no finding",
		() => {
			const { dir, base } = based({
				"pyproject.toml": "[project]\nname = 'a'\n",
			});
			commit(dir, {
				"pyproject.toml": "[project]\nname = 'a'\ndependencies = ['b']\n",
				"requirements-dev.txt": "pytest\n",
			});
			const result = range(dir, base);
			expect(findingsOf(result)).toEqual([]);
			expect(diagnosticsOf(result)).toEqual(
				expect.arrayContaining([
					"lockfile drift not checked: pyproject.toml (Python manifests are not read yet)",
					"lockfile drift not checked: requirements-dev.txt (Python manifests are not read yet)",
				]),
			);
		},
		TIMEOUT,
	);

	it(
		"pin 13: lockfile-drift covered by an allow entry with a reason is suppressed and acceptable",
		() => {
			const { dir, base } = based(START);
			commit(dir, {
				"package.json": pkg({ dependencies: { a: "^1.0.0", b: "^2.0.0" } }),
			});
			put(dir, {
				".odin/config.json": JSON.stringify({
					version: 1,
					secrets: {
						allow: [
							{
								path: "package.json",
								rule_id: "lockfile-drift",
								reason: "lockfile lands in the next PR",
							},
						],
					},
				}),
			});
			const result = range(dir, base);
			expect(result.exitCode).toBe(0);
			expect(result.envelope.verdict).toBe("acceptable");
			expect(findingsOf(result)).toEqual([drift("package.json", true)]);
		},
		TIMEOUT,
	);

	it(
		"pin 14: an added packages/b/package.json with a dependency and the root lockfile unchanged is lockfile-drift",
		() => {
			const { dir, base } = based(START);
			commit(dir, {
				"packages/b/package.json": pkg({ dependencies: { y: "1" } }),
			});
			expect(findingsOf(range(dir, base))).toEqual([
				drift("packages/b/package.json"),
			]);
		},
		TIMEOUT,
	);

	it(
		"pin 15: a key reorder, a reformat or a removed empty dependencies is nothing",
		() => {
			const { dir, base } = based({
				"package.json": `${JSON.stringify({
					name: "app",
					dependencies: { a: "1", b: "2" },
					devDependencies: {},
					pnpm: { overrides: { c: "3" } },
				})}\n`,
				"pnpm-lock.yaml": "lock 1\n",
			});
			commit(dir, {
				"package.json": `${JSON.stringify(
					{
						pnpm: { overrides: { c: "3" } },
						dependencies: { b: "2", a: "1" },
						name: "app",
					},
					null,
					4,
				)}\n`,
			});
			expect(findingsOf(range(dir, base))).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"each dependency field counts, pnpm.overrides included",
		() => {
			const { dir, base } = based({
				"package.json": pkg({ pnpm: { overrides: { c: "3" } } }),
				"pnpm-lock.yaml": "lock 1\n",
			});
			commit(dir, { "package.json": pkg({ pnpm: { overrides: { c: "4" } } }) });
			expect(findingsOf(range(dir, base))).toEqual([drift("package.json")]);
		},
		TIMEOUT,
	);

	it(
		"pin 21: a symlinked package.json is never parsed and gets a diagnostic",
		() => {
			const { dir, base } = based(START);
			const target = spawnSync("git", ["hash-object", "-w", "--stdin"], {
				cwd: dir,
				encoding: "utf-8",
				input: "elsewhere/package.json",
			}).stdout.trim();
			git(dir, "rm", "-q", "--cached", "package.json");
			git(
				dir,
				"update-index",
				"--add",
				"--cacheinfo",
				`120000,${target},package.json`,
			);
			git(dir, "commit", "-q", "-m", "link");
			const result = range(dir, base);
			expect(findingsOf(result)).toEqual([]);
			expect(diagnosticsOf(result)).toContain(
				"lockfile drift not checked: package.json (a symbolic link is never read)",
			);
		},
		TIMEOUT,
	);

	it(
		"pin 22: two lockfiles in the nearest folder and only one changed is nothing",
		() => {
			const { dir, base } = based({
				...START,
				"package-lock.json": "{}\n",
			});
			commit(dir, {
				"package.json": pkg({ dependencies: { a: "^1.0.0", b: "^2.0.0" } }),
				"package-lock.json": '{"lockfileVersion": 3}\n',
			});
			expect(findingsOf(range(dir, base))).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"the nearest lockfile wins: a nested lockfile that did not change is drift even when the root one did",
		() => {
			const { dir, base } = based({
				...START,
				"packages/a/package.json": pkg({ dependencies: { x: "1" } }),
				"packages/a/package-lock.json": "{}\n",
			});
			commit(dir, {
				"packages/a/package.json": pkg({ dependencies: { x: "2" } }),
				"pnpm-lock.yaml": "lock 2\n",
			});
			expect(findingsOf(range(dir, base))).toEqual([
				drift("packages/a/package.json"),
			]);
		},
		TIMEOUT,
	);
});

describe("lockfile drift (--staged and --all)", () => {
	it(
		"--staged compares HEAD with the index, never the working tree",
		() => {
			const dir = repo();
			commit(dir, {
				"package.json": pkg({ dependencies: { a: "1" } }),
				"yarn.lock": "lock 1\n",
			});
			put(dir, { "package.json": pkg({ dependencies: { a: "2" } }) });
			git(dir, "add", "package.json");
			put(dir, { "yarn.lock": "lock 2 (on disk only)\n" });
			expect(findingsOf(scan(dir, "--staged"))).toEqual([
				drift("package.json"),
			]);
		},
		TIMEOUT,
	);

	it(
		"pin 19: --staged on an unborn HEAD does no drift check and says so",
		() => {
			const dir = repo({ unborn: true });
			put(dir, {
				"package.json": pkg({ dependencies: { a: "1" } }),
				"sub/pnpm-lock.yaml": "x\n",
				"sub/package.json": pkg({ dependencies: { a: "1" } }),
			});
			git(dir, "add", "package.json", "sub/package.json");
			const result = scan(dir, "--staged");
			expect(findingsOf(result)).toEqual([]);
			expect(diagnosticsOf(result)).toContain(
				"lockfile drift not checked: unborn HEAD",
			);
		},
		TIMEOUT,
	);

	it(
		"pin 8: --all does no drift check and says so",
		() => {
			const dir = repo();
			commit(dir, {
				"package.json": pkg({ dependencies: { a: "1" } }),
				"pnpm-lock.yaml": "x\n",
			});
			const result = scan(dir, "--all");
			expect(findingsOf(result)).toEqual([]);
			expect(diagnosticsOf(result)).toContain(
				"lockfile drift not checked: --all reads files, not changes",
			);
		},
		TIMEOUT,
	);
});

// ---- B2: --audit -----------------------------------------------------------------------

/** An unsuppressed advisory finding. */
const vuln = (file, advisory, severity, blocking) => ({
	file,
	line: null,
	rule_id: "vulnerable-dependency",
	suppressed: false,
	advisory,
	severity,
	blocking,
});

describe("--audit", () => {
	it(
		"pin 9: a fake osv-scanner with 1 critical and 1 low is 1 blocking + 1 non-blocking, changes-required",
		() => {
			const dir = auditDir();
			withTools({
				"osv-scanner": printer(
					osvReport([
						["GHSA-aaaa-bbbb-cccc", "CRITICAL", "9.8"],
						["GHSA-dddd-eeee-ffff", "LOW", "2.1"],
					]),
					1,
				),
			});
			const result = scan(dir, "--all", "--audit");
			expect(result.exitCode).toBe(1);
			expect(result.envelope.verdict).toBe("changes-required");
			expect(findingsOf(result)).toEqual([
				vuln("pnpm-lock.yaml", "GHSA-aaaa-bbbb-cccc", "critical", true),
				vuln("pnpm-lock.yaml", "GHSA-dddd-eeee-ffff", "low", false),
			]);
			expect(result.envelope.data.audit).toEqual({
				status: "ok",
				auditor: "osv-scanner",
				network: true,
				reason: null,
			});
			expect(result.envelope.data.counts).toEqual({
				findings: 2,
				suppressed: 0,
				unchecked: 0,
				non_blocking: 1,
			});
			expect(result.envelope.summary).toContain("1 non-blocking");
			const schema = runOdin(["scan", "--schema"]).json();
			expect(validate(result.envelope, schema)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"pin 10: with no osv-scanner and no root pnpm or npm lockfile the audit is unknown and uncertain",
		() => {
			const dir = auditDir({ "yarn.lock": "x\n", "web/pnpm-lock.yaml": "x\n" });
			withTools({});
			const result = scan(dir, "--all", "--audit");
			expect(result.exitCode).toBe(0);
			expect(result.envelope.verdict).toBe("uncertain");
			expect(result.envelope.data.audit).toEqual({
				status: "unknown",
				auditor: null,
				network: false,
				reason: NO_AUDITOR,
			});
		},
		TIMEOUT,
	);

	it(
		"pin 11: an auditor that times out is unknown and uncertain",
		() => {
			const dir = auditDir();
			withTools({ "osv-scanner": SLEEPER });
			const result = scan(dir, "--all", "--audit", "--audit-timeout", "1");
			expect(result.exitCode).toBe(0);
			expect(result.envelope.verdict).toBe("uncertain");
			expect(result.envelope.data.audit).toMatchObject({
				status: "unknown",
				auditor: "osv-scanner",
				network: true,
			});
			expect(result.envelope.data.audit.reason).toMatch(/timed out after 1 s/);
		},
		TIMEOUT,
	);

	it(
		"pin 12: a clean audit is ok with network true, acceptable",
		() => {
			const dir = auditDir();
			withTools({ "osv-scanner": printer({ results: [] }, 0) });
			const result = scan(dir, "--all", "--audit");
			expect(result.exitCode).toBe(0);
			expect(result.envelope.verdict).toBe("acceptable");
			expect(result.envelope.data.audit).toEqual({
				status: "ok",
				auditor: "osv-scanner",
				network: true,
				reason: null,
			});
		},
		TIMEOUT,
	);

	it(
		"without --audit the audit is off and nothing runs",
		() => {
			const dir = auditDir();
			withTools({ "osv-scanner": SLEEPER });
			const result = scan(dir, "--all");
			expect(result.envelope.verdict).toBe("acceptable");
			expect(result.envelope.data.audit).toEqual({
				status: "off",
				auditor: null,
				network: false,
				reason: null,
			});
		},
		TIMEOUT,
	);

	it.each([
		["pnpm", "pnpm-lock.yaml", "pnpm audit"],
		["npm", "package-lock.json", "npm audit"],
	])(
		"pin 16: a fake %s audit that prints {error} with exit 1 is unknown, never ok",
		(tool, lockfile, auditor) => {
			const dir = auditDir({ [lockfile]: "x\n" });
			withTools({
				[tool]: printer(
					{ error: { code: "ENOTFOUND", summary: "", detail: "" } },
					1,
				),
			});
			const result = scan(dir, "--all", "--audit");
			expect(result.exitCode).toBe(0);
			expect(result.envelope.verdict).toBe("uncertain");
			expect(result.envelope.data.audit).toMatchObject({
				status: "unknown",
				auditor,
				network: true,
			});
			expect(result.text).not.toContain("ENOTFOUND");
		},
		TIMEOUT,
	);

	it(
		"a report with no advisories field is unknown, never ok",
		() => {
			const dir = auditDir();
			withTools({ pnpm: printer({ metadata: {} }, 0) });
			const result = scan(dir, "--all", "--audit");
			expect(result.envelope.data.audit.status).toBe("unknown");
			expect(result.envelope.data.audit.reason).toMatch(/advisories/);
		},
		TIMEOUT,
	);

	it(
		"pin 17: a real secret plus an audit that times out is changes-required, never downgraded",
		() => {
			const dir = auditDir();
			const base = git(dir, "rev-parse", "HEAD");
			commit(dir, { "src/app.js": `const t = "${GH}";\n` });
			withTools({ "osv-scanner": SLEEPER });
			const result = scan(
				dir,
				"--range",
				`${base}..HEAD`,
				"--audit",
				"--audit-timeout",
				"1",
			);
			expect(result.exitCode).toBe(1);
			expect(result.envelope.verdict).toBe("changes-required");
			expect(result.envelope.data.audit.status).toBe("unknown");
		},
		TIMEOUT,
	);

	it(
		"pin 18: two advisories on one lockfile are both reported (pnpm 12 shape)",
		() => {
			const dir = auditDir();
			const advisory = (id, ghsa, severity) => ({
				findings: [{ version: "0.0.8", paths: [".>minimist"], dev: false }],
				id,
				title: "Prototype Pollution in minimist",
				module_name: "minimist",
				severity,
				github_advisory_id: ghsa,
				url: `https://github.com/advisories/${ghsa}`,
			});
			withTools({
				pnpm: printer(
					{
						advisories: {
							1096466: advisory(1096466, "GHSA-vh95-rmgr-6w4m", "moderate"),
							1097677: advisory(1097677, "GHSA-xvch-5gv4-984h", "critical"),
						},
						metadata: { vulnerabilities: { moderate: 1, critical: 1 } },
					},
					1,
				),
			});
			const result = scan(dir, "--all", "--audit");
			expect(result.envelope.verdict).toBe("changes-required");
			expect(findingsOf(result)).toEqual([
				vuln("pnpm-lock.yaml", "GHSA-vh95-rmgr-6w4m", "moderate", false),
				vuln("pnpm-lock.yaml", "GHSA-xvch-5gv4-984h", "critical", true),
			]);
			expect(result.envelope.data.audit.auditor).toBe("pnpm audit");
			expect(result.text).not.toContain("Prototype Pollution");
		},
		TIMEOUT,
	);

	it(
		"npm audit's real shape: advisories come from each package's via objects, once each",
		() => {
			const dir = auditDir({ "package-lock.json": "{}\n" });
			const via = (source, ghsa, severity) => ({
				source,
				name: "minimist",
				dependency: "minimist",
				title: "Prototype Pollution in minimist",
				url: `https://github.com/advisories/${ghsa}`,
				severity,
				range: "<0.2.4",
			});
			withTools({
				npm: printer(
					{
						auditReportVersion: 2,
						vulnerabilities: {
							minimist: {
								name: "minimist",
								severity: "critical",
								via: [
									via(1096466, "GHSA-vh95-rmgr-6w4m", "moderate"),
									via(1097677, "GHSA-xvch-5gv4-984h", "critical"),
								],
							},
							mkdirp: {
								name: "mkdirp",
								severity: "critical",
								via: ["minimist"],
							},
						},
						metadata: { vulnerabilities: { total: 2 } },
					},
					1,
				),
			});
			const result = scan(dir, "--all", "--audit");
			expect(findingsOf(result)).toEqual([
				vuln("package-lock.json", "GHSA-vh95-rmgr-6w4m", "moderate", false),
				vuln("package-lock.json", "GHSA-xvch-5gv4-984h", "critical", true),
			]);
			expect(result.envelope.data.audit).toMatchObject({
				status: "ok",
				auditor: "npm audit",
			});
		},
		TIMEOUT,
	);

	it(
		"pin 23: an advisory with an unmapped severity makes the audit unknown, naming it",
		() => {
			const dir = auditDir();
			withTools({
				pnpm: printer(
					{
						advisories: {
							7: {
								id: 7,
								github_advisory_id: "GHSA-gggg-hhhh-jjjj",
								severity: "severe",
							},
						},
					},
					1,
				),
			});
			const result = scan(dir, "--all", "--audit");
			expect(result.envelope.verdict).toBe("uncertain");
			expect(result.envelope.data.audit.status).toBe("unknown");
			expect(result.envelope.data.audit.reason).toContain(
				"GHSA-gggg-hhhh-jjjj",
			);
		},
		TIMEOUT,
	);

	it(
		"a whitespace-only CVSS score is no score, never 0 (info): the audit is unknown",
		() => {
			const dir = auditDir();
			withTools({
				"osv-scanner": printer(
					osvReport([["GHSA-kkkk-llll-mmmm", undefined, "   "]]),
					1,
				),
			});
			const result = scan(dir, "--all", "--audit");
			expect(result.envelope.verdict).toBe("uncertain");
			expect(result.envelope.data.audit.status).toBe("unknown");
		},
		TIMEOUT,
	);

	it(
		"a v1 osv-scanner is called without the scan source subcommand",
		() => {
			const dir = auditDir();
			const log = join(tempDir(), "argv.json");
			withTools({
				"osv-scanner": [
					'import { writeFileSync } from "node:fs";',
					'if (process.argv.includes("--version")) { console.log("osv-scanner version: 1.9.2"); process.exit(0); }',
					`writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)));`,
					"process.stdout.write(JSON.stringify({ results: [] }));",
				].join("\n"),
			});
			expect(scan(dir, "--all", "--audit").envelope.data.audit.status).toBe(
				"ok",
			);
			const argv = JSON.parse(readFileSync(log, "utf-8"));
			expect(argv).not.toContain("scan");
			expect(argv).toEqual(expect.arrayContaining(["--format", "json"]));
		},
		TIMEOUT,
	);

	it.each([
		["--audit-timeout without --audit", ["--all", "--audit-timeout", "5"]],
		["--audit-timeout 0", ["--all", "--audit", "--audit-timeout", "0"]],
		["--audit-timeout -1", ["--all", "--audit", "--audit-timeout=-1"]],
		["--audit-timeout 1.5", ["--all", "--audit", "--audit-timeout", "1.5"]],
		[
			"a repeated --audit-timeout",
			["--all", "--audit", "--audit-timeout", "5", "--audit-timeout", "6"],
		],
		["a repeated --audit", ["--all", "--audit", "--audit"]],
	])(
		"pin 20: %s is broken, exit 2",
		(_, args) => {
			const result = scan(repo(), ...args);
			expect(result.exitCode).toBe(2);
			expect(result.envelope).toMatchObject({
				status: "broken",
				verdict: "broken",
				data: null,
			});
		},
		TIMEOUT,
	);
});

// ---- data.fixes for dependency findings ---------------------------------------------

const fixesOf = (result) => result.envelope.data.fixes;
const depFix = (file, rule_id, fix, advisory) => ({
	file,
	rule_id,
	...(advisory === undefined ? {} : { advisory }),
	fix,
	allow: { path: file, rule_id, reason: "<why this is safe to commit>" },
});

describe("data.fixes (dependencies)", () => {
	it.each([
		["pnpm-lock.yaml", "pnpm"],
		["package-lock.json", "npm"],
		["yarn.lock", "yarn"],
		["bun.lock", "bun"],
		["bun.lockb", "bun"],
	])(
		"lockfile drift with a root %s says to run %s install and commit it",
		(lockfile, pm) => {
			const { dir, base } = based({
				"package.json": pkg({ dependencies: { a: "1" } }),
				[lockfile]: "lock 1\n",
			});
			commit(dir, { "package.json": pkg({ dependencies: { a: "2" } }) });
			expect(fixesOf(range(dir, base))).toEqual([
				depFix(
					"package.json",
					"lockfile-drift",
					`run ${pm} install and commit ${lockfile}`,
				),
			]);
		},
		TIMEOUT,
	);

	it(
		"lockfile drift with a nested lockfile names its folder",
		() => {
			const { dir, base } = based({
				"web/app/package.json": pkg({ dependencies: { a: "1" } }),
				"web/package-lock.json": "lock 1\n",
			});
			commit(dir, {
				"web/app/package.json": pkg({ dependencies: { a: "2" } }),
			});
			expect(fixesOf(range(dir, base))).toEqual([
				depFix(
					"web/app/package.json",
					"lockfile-drift",
					"run npm install in web and commit web/package-lock.json",
				),
			]);
		},
		TIMEOUT,
	);

	it(
		"a blocking advisory with a named package and a fixed version says to upgrade it (pnpm)",
		() => {
			const dir = auditDir();
			const advisory = (id, ghsa, severity, patched) => ({
				id,
				module_name: "minimist",
				severity,
				github_advisory_id: ghsa,
				patched_versions: patched,
			});
			withTools({
				pnpm: printer(
					{
						advisories: {
							1: advisory(1, "GHSA-xvch-5gv4-984h", "critical", ">=1.2.6"),
							2: advisory(2, "GHSA-vh95-rmgr-6w4m", "high", "<0.0.0"),
							3: advisory(3, "GHSA-aaaa-bbbb-cccc", "low", ">=1.0.0"),
						},
					},
					1,
				),
			});
			const result = scan(dir, "--all", "--audit");
			expect(fixesOf(result)).toEqual([
				depFix(
					"pnpm-lock.yaml",
					"vulnerable-dependency",
					"see GHSA-vh95-rmgr-6w4m",
					"GHSA-vh95-rmgr-6w4m",
				),
				depFix(
					"pnpm-lock.yaml",
					"vulnerable-dependency",
					"upgrade minimist past GHSA-xvch-5gv4-984h",
					"GHSA-xvch-5gv4-984h",
				),
			]);
			const schema = runOdin(["scan", "--schema"]).json();
			expect(validate(result.envelope, schema)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"npm audit: upgrade when fixAvailable, else see the advisory",
		() => {
			const dir = auditDir({ "package-lock.json": "{}\n" });
			const via = (source, name, ghsa) => ({
				source,
				name,
				url: `https://github.com/advisories/${ghsa}`,
				severity: "critical",
			});
			withTools({
				npm: printer(
					{
						vulnerabilities: {
							minimist: {
								name: "minimist",
								via: [via(1, "minimist", "GHSA-xvch-5gv4-984h")],
								fixAvailable: true,
							},
							qs: {
								name: "qs",
								via: [via(2, "qs", "GHSA-dddd-eeee-ffff")],
								fixAvailable: false,
							},
						},
					},
					1,
				),
			});
			expect(fixesOf(scan(dir, "--all", "--audit")).map((f) => f.fix)).toEqual([
				"see GHSA-dddd-eeee-ffff",
				"upgrade minimist past GHSA-xvch-5gv4-984h",
			]);
		},
		TIMEOUT,
	);

	it(
		"osv-scanner: upgrade when a range has a fixed event, else see the advisory",
		() => {
			const dir = auditDir();
			const report = osvReport([
				["GHSA-aaaa-bbbb-cccc", "CRITICAL", "9.8"],
				["GHSA-dddd-eeee-ffff", "HIGH", "7.5"],
			]);
			report.results[0].packages[0].vulnerabilities[0].affected = [
				{ ranges: [{ events: [{ introduced: "0" }, { fixed: "1.2.6" }] }] },
			];
			withTools({ "osv-scanner": printer(report, 1) });
			expect(fixesOf(scan(dir, "--all", "--audit")).map((f) => f.fix)).toEqual([
				"upgrade lib past GHSA-aaaa-bbbb-cccc",
				"see GHSA-dddd-eeee-ffff",
			]);
		},
		TIMEOUT,
	);

	it(
		"a package name that is not a package name is never echoed: see the advisory",
		() => {
			const dir = auditDir();
			withTools({
				pnpm: printer(
					{
						advisories: {
							1: {
								id: 1,
								module_name: "evil name; rm -rf /",
								severity: "critical",
								github_advisory_id: "GHSA-xvch-5gv4-984h",
								patched_versions: ">=1.2.6",
							},
						},
					},
					1,
				),
			});
			const result = scan(dir, "--all", "--audit");
			expect(fixesOf(result).map((f) => f.fix)).toEqual([
				"see GHSA-xvch-5gv4-984h",
			]);
			expect(result.text).not.toContain("evil name");
		},
		TIMEOUT,
	);
});

// ---- opt-in: a real osv-scanner -----------------------------------------------------

// It reaches the network, so it runs only when asked: ODIN_REAL_OSV=1 and an
// osv-scanner that answers `--version` within a few seconds.
const OSV_PROBE_TIMEOUT_MS = 5_000;
const realOsv =
	process.env.ODIN_REAL_OSV === "1" &&
	spawnSync(
		process.platform === "win32"
			? resolveCommand("osv-scanner") || "osv-scanner-absent"
			: "osv-scanner",
		["--version"],
		{ encoding: "utf-8", timeout: OSV_PROBE_TIMEOUT_MS },
	).status === 0;

describe.skipIf(!realOsv)(
	"--audit with a real osv-scanner (skipped unless ODIN_REAL_OSV=1 and osv-scanner is installed)",
	() => {
		it(
			"a vulnerable lockfile is reported with advisory ids and severities only",
			() => {
				const dir = repo();
				commit(dir, {
					"package.json": pkg({ dependencies: { minimist: "0.0.8" } }),
					"package-lock.json": `${JSON.stringify({
						name: "app",
						version: "1.0.0",
						lockfileVersion: 3,
						requires: true,
						packages: {
							"": {
								name: "app",
								version: "1.0.0",
								dependencies: { minimist: "0.0.8" },
							},
							"node_modules/minimist": { version: "0.0.8" },
						},
					})}\n`,
				});
				const result = scan(dir, "--all", "--audit");
				expect(result.envelope.data.audit).toMatchObject({
					auditor: "osv-scanner",
					network: true,
				});
				expect(
					findingsOf(result).some(
						(f) => f.rule_id === "vulnerable-dependency" && f.blocking,
					),
				).toBe(true);
			},
			TIMEOUT,
		);
	},
);
