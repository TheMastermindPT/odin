// tests/cross-env-isolation.test.mjs — no test can reach the host's real `agy`. Two layers:
//
//   runtime  tests/helpers/cross.ts builds every cross environment from scratch (a few
//            named OS keys, never a spread of process.env, never the host's LOCALAPPDATA),
//            and `assertNoRealAgy` resolves agy through the driver's own `resolveAgy`: any
//            agy that is not the fixture's fake shim throws, before `callCross` spawns.
//   static   every test file that drives the cross-model driver (imports src/cross*.ts or
//            tests/helpers/cross.ts, or runs `odin cross`) goes through those helpers: each
//            `callCross` / `runOdin(["cross", ...])` passes a fixture `.env(...)`, no file
//            reads process.env, no raw spawn of `cross`, no unmocked driver call, and an
//            in-process `crossCommand.run` sits in a test that stubs the fixture env and
//            mocks `resolve`.

import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveAgy } from "../src/cross-drivers.ts";
import {
	assertNoRealAgy,
	callCross,
	cleanupCrossFixtures,
	crossRepo,
} from "./helpers/cross.ts";
import { scaled } from "./helpers/timeout.mjs";

// crossRepo builds a git repository: slow on a loaded machine or under WSL.
const TEST_TIMEOUT = scaled(60_000);
const TESTS = fileURLToPath(new URL(".", import.meta.url));
const SELF = "cross-env-isolation.test.mjs";

const dirs = [];
afterEach(() => {
	cleanupCrossFixtures();
	vi.unstubAllEnvs();
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

/** Every source file under tests/, as `relative path -> text`. */
const testSources = () => {
	const out = new Map();
	const walk = (dir) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const path = join(dir, entry.name);
			if (entry.isDirectory()) walk(path);
			else if (/\.(?:[cm]?[jt]s)$/.test(entry.name))
				out.set(
					relative(TESTS, path).replaceAll("\\", "/"),
					readFileSync(path, "utf8"),
				);
		}
	};
	walk(TESTS);
	return out;
};

const DRIVES_CROSS = [
	/from\s+["'][./]*src\/cross[\w-]*\.ts["']/,
	/from\s+["'][./]*helpers\/cross\.ts["']/,
	/runOdin\(\s*\[\s*["']cross["']/,
	/["']cross["']\s*,\s*\.\.\./,
];

/** The files that drive the cross-model driver (the helper itself and this file aside). */
const driverFiles = () =>
	[...testSources()].filter(
		([path, text]) =>
			path !== SELF &&
			path !== "helpers/cross.ts" &&
			DRIVES_CROSS.some((re) => re.test(text)),
	);

const depthStep = (ch) =>
	"([{".includes(ch) ? 1 : ")]}".includes(ch) ? -1 : 0;

/** The top-level arguments of the call whose `(` ends just before `from`. */
const argsFrom = (text, from) => {
	const args = [];
	let depth = 0;
	let start = from;
	let i = from;
	for (; i < text.length && depth >= 0; i++) {
		depth += depthStep(text[i]);
		if (text[i] === "," && depth === 0) {
			args.push(text.slice(start, i).trim());
			start = i + 1;
		}
	}
	args.push(text.slice(start, i - 1).trim());
	return args.filter((a) => a !== "");
};

/** Each `name(` call in `text` (its definition aside): where, and its arguments. */
const callsOf = (text, name) => {
	const re = new RegExp(`(?<![\\w.])${name.replace(".", "\\.")}\\(`, "g");
	return [...text.matchAll(re)]
		.filter((m) => !/(?:const|function)\s+$/.test(text.slice(0, m.index)))
		.map((m) => ({
			at: m.index,
			args: argsFrom(text, m.index + m[0].length),
		}));
};

const hasFixtureEnv = (arg) => /\.env\(/.test(arg ?? "");
const CROSS_ARGV = /^\[\s*["']cross["']/;
const SCHEMA_ARGV = /^\[\s*["']cross["']\s*,\s*["']--schema["']\s*\]$/;
const spawnsCross = (argv) =>
	CROSS_ARGV.test(argv ?? "") && !SCHEMA_ARGV.test(argv ?? "");

/** One rule per bypass; each returns its breaks in `text`. */
const RULES = [
	(text) => (/\bprocess\.env\b/.test(text) ? ["reads process.env"] : []),
	(text) =>
		callsOf(text, "callCross")
			.filter(({ args }) => !hasFixtureEnv(args[2]))
			.map(({ args }) => `callCross without a fixture env: ${args.join(", ")}`),
	(text) =>
		callsOf(text, "runOdin")
			.filter(({ args }) => spawnsCross(args[0]) && !hasFixtureEnv(args[2]))
			.map(
				({ args }) => `runOdin cross without a fixture env: ${args.join(", ")}`,
			),
	(text) =>
		/\b(?:spawn|spawnSync|execFile|execFileSync|fork)\([^)]*["']cross["']/.test(
			text,
		)
			? ["spawns `cross` outside the helpers"]
			: [],
	(text) =>
		/\b(?:DRIVERS(?:\.\w+|\[[^\]]+\])\??|AGY|agy)\.(?:run|probe)\(/.test(text)
			? ["calls a driver's run/probe directly"]
			: [],
	(text) =>
		callsOf(text, "resolveAgy")
			.filter(({ args }) => !/^\{/.test(args[0] ?? ""))
			.map(() => "resolveAgy without an explicit env literal"),
	(text) =>
		callsOf(text, "crossCommand.run").flatMap(({ at }) =>
			inProcessBreaches(text.slice(text.lastIndexOf("\tit(", at), at)),
		),
];

/** An in-process run's test body must mock `resolve` and stub the fixture env. */
const inProcessBreaches = (body) => {
	const out = [];
	if (!/vi\.spyOn\(\s*\w+\s*,\s*["']resolve["']\s*\)/.test(body))
		out.push("crossCommand.run without a mocked resolve");
	const stubbed = /vi\.stubEnv\(/.test(body) && /\.env\(\)/.test(body);
	if (!stubbed) out.push("crossCommand.run without the fixture env stubbed");
	return out;
};

/** The rule breaks of one driver file; empty when it only reaches the fake. */
const breaches = (text) => RULES.flatMap((rule) => rule(text));

describe("which tests drive the cross-model driver", () => {
	it("finds the known ones, so the rules below are never vacuous", () => {
		const found = driverFiles().map(([path]) => path);
		for (const known of [
			"cross-drivers.test.ts",
			"odin-cross.test.ts",
			"odin-cross-ingest.test.ts",
		])
			expect(found).toContain(known);
	});
});

describe("every cross-driving test reaches only the fake agy", () => {
	it.each(driverFiles().map(([path, text]) => [path, text]))(
		"%s goes through the fixture env",
		(_path, text) => {
			expect(breaches(text)).toEqual([]);
		},
	);

	it("the rules catch each bypass", () => {
		for (const bad of [
			"x(process.env.PATH)",
			"callCross(args, r.dir, process.env)",
			"callCross(args, r.dir)",
			'runOdin(["cross", "run"], r.dir)',
			'spawnSync(process.execPath, [ODIN, "cross", "run"])',
			"DRIVERS.agy?.run(bin, call, env)",
			"resolveAgy()",
			'\tit("x", () => {\n\t\tcrossCommand.run(args, { cwd });\n\t});',
		])
			expect(breaches(bad), bad).not.toEqual([]);
		expect(
			breaches(
				'runOdin(["cross", "--schema"], tmpdir());\ncallCross(a, r.dir, r.env({ X: "1" }));',
			),
		).toEqual([]);
	});
});

describe("the cross fixture env", () => {
	it("the helper never spreads process.env and guards both its env and callCross", () => {
		const helper = testSources().get("helpers/cross.ts") ?? "";
		expect(helper).not.toMatch(/\.\.\.\s*process\.env\b/);
		expect(helper).not.toMatch(/Object\.entries\(\s*process\.env\s*\)/);
		expect(helper).toMatch(/=>\s*assertNoRealAgy\(\{\s*\.\.\.hostBasics\(\),/);
		expect(helper).toMatch(
			/runOdin\(\["cross", \.\.\.args\], cwd, assertNoRealAgy\(env\)\)/,
		);
	});

	it(
		"is built from scratch: no host key leaks in, LOCALAPPDATA is the test's own",
		() => {
			vi.stubEnv("ODIN_HOST_ONLY_SENTINEL", "host");
			for (const r of [crossRepo(), crossRepo({ agy: false })]) {
				const env = r.env();
				expect(env).not.toHaveProperty("ODIN_HOST_ONLY_SENTINEL");
				expect(env.LOCALAPPDATA).not.toBe(process.env.LOCALAPPDATA);
				expect(
					Object.keys(env).filter((k) => k.toUpperCase() === "PATH"),
				).toEqual(["PATH"]);
			}
		},
		TEST_TIMEOUT,
	);

	it(
		"resolves agy to the fixture's fake shim, or to none",
		() => {
			const found = resolveAgy(crossRepo().env());
			expect(found).toMatch(/odin-cross-bin-[^\\/]+[\\/]agy(?:\.cmd)?$/i);
			expect(resolveAgy(crossRepo({ agy: false }).env())).toBeNull();
		},
		TEST_TIMEOUT,
	);
});

describe("assertNoRealAgy", () => {
	const rogueBin = () => {
		const dir = mkdtempSync(join(tmpdir(), "odin-rogue-agy-"));
		dirs.push(dir);
		// Executable, as a real agy is: the POSIX lookup skips a file it cannot run.
		writeFileSync(
			join(dir, process.platform === "win32" ? "agy.cmd" : "agy"),
			"",
			{ mode: 0o755 },
		);
		return dir;
	};

	it("throws on an agy on PATH that is not the fake", () => {
		expect(() => assertNoRealAgy({ PATH: rogueBin() })).toThrow(/real agy/);
	});

	it.runIf(process.platform === "win32")(
		"throws on an agy under LOCALAPPDATA",
		() => {
			const local = mkdtempSync(join(tmpdir(), "odin-rogue-local-"));
			dirs.push(local);
			mkdirSync(join(local, "agy", "bin"), { recursive: true });
			writeFileSync(join(local, "agy", "bin", "agy.exe"), "");
			const empty = mkdtempSync(join(tmpdir(), "odin-rogue-path-"));
			dirs.push(empty);
			expect(() =>
				assertNoRealAgy({ PATH: empty, LOCALAPPDATA: local }),
			).toThrow(/real agy/);
		},
	);

	it.runIf(resolveAgy(process.env) !== null)(
		"throws on the host's own environment, which can reach this machine's agy",
		() => {
			expect(() => assertNoRealAgy(process.env)).toThrow(/real agy/);
		},
	);

	it(
		"stops callCross before anything spawns, whatever env it is handed",
		() => {
			const r = crossRepo();
			r.answer({ findings: [] });
			const rogue = { ...r.env(), PATH: rogueBin() };
			expect(() =>
				callCross(
					[
						"run",
						"--role",
						"review",
						"--packet",
						r.files.packet,
						"--rev",
						r.rev,
					],
					r.dir,
					rogue,
				),
			).toThrow(/real agy/);
			expect(r.spawned()).toBe(false);
		},
		TEST_TIMEOUT,
	);
});
