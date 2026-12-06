// deps.mjs — `pnpm deps`: dependency-cruiser over the given folders, refusing a fake green.
//
// dependency-cruiser turns a file kind off when its parser is missing (TypeScript >= 7 has
// no JavaScript compiler API, so `.ts` support switches off) and then cruises nothing of
// that kind and still exits 0. This wrapper reads its JSON result and fails when:
//   - it cruised no modules at all, or
//   - the folders hold tracked .ts files but no .ts module was cruised.
// Those print `deps: broken: <detail>` and exit 2. Rule violations print one line each
// (`<severity> <rule>: <from> -> <to>`) and exit 1 when any is an error. Clean exits 0.
//
// Known violations: `.dependency-cruiser-known-violations.json` (made by
// `npx depcruise-baseline <folders>`) lists edges accepted for now; they print as
// `ignore ...` and do not fail. Each entry needs a tracked follow-up in
// docs/follow-ups.md. Its paths are exact, so a moved file or a bumped package version
// drops the exception and the error returns.
//
//   node scripts/dev/deps.mjs <folder>...

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DEPCRUISE = join(
	ROOT,
	"node_modules",
	"dependency-cruiser",
	"bin",
	"dependency-cruise.mjs",
);
const KNOWN = ".dependency-cruiser-known-violations.json";
const TS_FILE = /\.(c|m)?ts$/;

/** The verdict on one dependency-cruiser JSON result: `{ broken }` with a detail when the
    run checked nothing it should have, else `{ lines, errors }` for its violations.
    `trackedTs` is how many tracked .ts files the cruised folders hold. */
export function depsVerdict(result, trackedTs) {
	const modules = result.modules ?? [];
	if (modules.length === 0)
		return { broken: "dependency-cruiser cruised 0 modules" };
	const cruisedTs = modules.filter((m) => TS_FILE.test(m.source)).length;
	if (trackedTs > 0 && cruisedTs === 0) {
		return {
			broken: `${trackedTs} tracked .ts file(s) but no .ts module cruised (is TypeScript support off? run depcruise --info)`,
		};
	}
	const violations = result.summary?.violations ?? [];
	return {
		lines: violations.map(
			(v) => `${v.rule.severity} ${v.rule.name}: ${v.from} -> ${v.to}`,
		),
		errors: violations.filter((v) => v.rule.severity === "error").length,
	};
}

/** How many tracked TypeScript files (.ts, .mts, .cts, the kinds depsVerdict counts as
    cruised) the folders hold. */
const trackedTsIn = (folders) => {
	const res = spawnSync("git", ["ls-files", "-z", "--", ...folders], {
		cwd: ROOT,
		encoding: "utf-8",
	});
	if (res.status !== 0)
		throw new Error(`git ls-files failed: ${res.error ?? res.stderr.trim()}`);
	return res.stdout.split("\0").filter((path) => TS_FILE.test(path)).length;
};

function main(folders) {
	if (folders.length === 0) {
		process.stderr.write("deps: broken: no folders given\n");
		return 2;
	}
	const known = existsSync(join(ROOT, KNOWN)) ? ["--ignore-known", KNOWN] : [];
	const run = spawnSync(
		process.execPath,
		[DEPCRUISE, ...folders, "--output-type", "json", ...known],
		{
			cwd: ROOT,
			encoding: "utf-8",
			maxBuffer: 256 * 1024 * 1024,
		},
	);
	if (run.error) {
		process.stderr.write(
			`deps: broken: dependency-cruiser could not start: ${run.error.message}\n`,
		);
		return 2;
	}
	let result;
	try {
		result = JSON.parse(run.stdout);
	} catch {
		process.stderr.write(
			`deps: broken: dependency-cruiser gave no JSON (exit ${run.status}): ${run.stderr.trim().split("\n")[0] ?? ""}\n`,
		);
		return 2;
	}
	const verdict = depsVerdict(result, trackedTsIn(folders));
	if (verdict.broken) {
		process.stderr.write(`deps: broken: ${verdict.broken}\n`);
		return 2;
	}
	for (const line of verdict.lines) process.stdout.write(`${line}\n`);
	process.stdout.write(
		`deps: ${result.modules.length} modules cruised, ${verdict.errors} error(s)\n`,
	);
	return verdict.errors > 0 ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	process.exitCode = main(process.argv.slice(2));
}
