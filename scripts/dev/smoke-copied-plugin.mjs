// smoke-copied-plugin.mjs — does Odin work the way a stranger gets it? Claude Code installs
// a plugin from GitHub by copying the repository into its plugin cache and installs NO
// node_modules (it never reads pnpm-lock.yaml). This copies the tracked files into a fresh
// temp folder with no node_modules in any folder above it (Node resolves packages by
// walking up, so one there would make a missing package pass), then:
//   1. scans every shipped module (skills/, hooks/, bin/ with the extension-less bin/odin,
//      src/, scripts/ outside scripts/dev and scripts/git-hooks) for imports: each must be
//      a Node built-in, a relative file, or an OPTIONAL package the module loads inside
//      try/catch and degrades without;
//   2. runs every hook command in hooks/hooks.json from the copy, with a minimal event;
//   3. runs structural.mjs and reprove-red.mjs from the copy;
//   4. runs `bin/odin --help` from the copy, then `bin/odin <command> --schema` for every
//      command it lists (preflight, reprove-red, doctor, stats and status among them): each must
//      exit 0 and print one JSON value.
// A run that hits ERR_MODULE_NOT_FOUND / "Cannot find package" fails.
//
//   node scripts/dev/smoke-copied-plugin.mjs [--in <parent folder>]
// Exit 0 ok, 1 problems, 2 broken run. --in picks where the copy goes (default: the OS
// temp folder), for when that has a node_modules above it, as a home folder often does.
//
// Importable: bareImports, OPTIONAL_PACKAGES, nodeModulesAbove, REQUIRED_COMMANDS,
// missingCommands, isShippedPath.

import { execFileSync, spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, parse } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Packages a shipped module may load optionally (inside try/catch, degrading without):
    the reason each one is not a dependency. */
export const OPTIONAL_PACKAGES = {
	"ts-morph":
		"semantic.mjs and tool-probe.mjs report the type-aware lenses unavailable without it",
};

const SHIPPED = /^(skills|hooks|bin|src)\/|^scripts\/(?!dev\/|git-hooks\/)/;
/** True when a repo-relative path is plugin code a copied install ships: under skills/,
    hooks/, bin/, src/, or scripts/ outside scripts/dev/ and scripts/git-hooks/. */
export const isShippedPath = (f) => SHIPPED.test(f);
const CODE = /\.(mjs|cjs|js|ts|mts|cts)$/;
/** A shipped module: code by its extension, or an extension-less command in bin/. */
const isShippedCode = (f) =>
	SHIPPED.test(f) && (CODE.test(f) || /^bin\/[^/.]+$/.test(f));
// A specifier never spans a line; a side-effect import starts its line, so the word
// "import" inside a string or comment is not read as one.
const IMPORT_FORMS = [
	/^\s*(?:import|export)\s[^"'`;]*?\bfrom\s*["']([^"'\n]+)["']/gm,
	/^\s*import\s*["']([^"'\n]+)["']/gm,
	/\bimport\(\s*["']([^"'\n]+)["']\s*\)/g,
	/\brequire\(\s*["']([^"'\n]+)["']\s*\)/g,
];
const BUILTINS = new Set(builtinModules);
/** A relative or absolute path, or a `node:` built-in: nothing to install. */
const isNotPackage = (spec) => /^(\.|\/|node:)/.test(spec);
/** The package a specifier names: `@scope/name` or `name`, without a subpath. */
const packageName = (spec) =>
	spec
		.split("/")
		.slice(0, spec.startsWith("@") ? 2 : 1)
		.join("/");
/** A package not yet listed and not a Node built-in imported without `node:`. */
const isNewPackage = (name, names) =>
	!BUILTINS.has(name) && !names.includes(name);

/** The package names `source` imports that are neither Node built-ins nor relative or
    absolute paths, in order of first appearance. */
export function bareImports(source) {
	const names = [];
	for (const form of IMPORT_FORMS)
		for (const [, spec] of source.matchAll(form)) {
			if (isNotPackage(spec)) continue;
			const name = packageName(spec);
			if (isNewPackage(name, names)) names.push(name);
		}
	return names;
}

/** The first folder at or above `dir` that holds a node_modules folder, or null. */
export function nodeModulesAbove(dir) {
	for (let at = dir; ; at = dirname(at)) {
		if (existsSync(join(at, "node_modules"))) return at;
		if (at === parse(at).root) return null;
	}
}

const MODULE_MISSING = /ERR_MODULE_NOT_FOUND|Cannot find (package|module)/;

const gitFiles = (...args) =>
	execFileSync("git", ["ls-files", "-z", ...args], {
		cwd: ROOT,
		encoding: "utf-8",
	})
		.split("\0")
		.filter(Boolean);

/** Tracked files still on disk: one deleted in the worktree but not yet staged has
    nothing to copy, and is gone from the plugin once that deletion lands. */
const tracked = () => {
	const deleted = new Set(gitFiles("--deleted"));
	return gitFiles().filter((file) => !deleted.has(file));
};

function copyPlugin(files, parent) {
	const dest = mkdtempSync(join(parent, "odin-copied-"));
	for (const file of files) {
		const to = join(dest, file);
		mkdirSync(dirname(to), { recursive: true });
		copyFileSync(join(ROOT, file), to);
	}
	return dest;
}

/** Problems with the imports of the shipped modules in `files` under `dir`. */
function importProblems(dir, files) {
	return files.filter(isShippedCode).flatMap((f) =>
		bareImports(readFileSync(join(dir, f), "utf-8"))
			.filter((name) => !Object.hasOwn(OPTIONAL_PACKAGES, name))
			.map(
				(name) =>
					`${f}: imports "${name}", which a copied plugin does not have`,
			),
	);
}

const scratchRepo = () => {
	const repo = mkdtempSync(join(tmpdir(), "odin-copied-repo-"));
	execFileSync("git", ["init", "-q"], { cwd: repo });
	writeFileSync(join(repo, "a.ts"), "export const f = () => fetch(1);\n");
	return repo;
};

const cleanEnv = (plugin, repo) => {
	const env = {
		...process.env,
		CLAUDE_PLUGIN_ROOT: plugin,
		CLAUDE_PROJECT_DIR: repo,
	};
	delete env.NODE_PATH;
	return env;
};

/** Every hook command of hooks.json, as `{ event, file }` (the script it runs). */
function hookScripts(plugin) {
	const { hooks } = JSON.parse(
		readFileSync(join(plugin, "hooks", "hooks.json"), "utf-8"),
	);
	return Object.entries(hooks).flatMap(([event, entries]) =>
		entries.flatMap((entry) =>
			entry.hooks.map((hook) => {
				const m = /"\$\{CLAUDE_PLUGIN_ROOT\}\/([^"]+)"/.exec(hook.command);
				return { event, file: m?.[1], command: hook.command };
			}),
		),
	);
}

/** Problems running `args` with node from the copy: a missing module, or a crash. */
function runProblem(label, args, opts, okStatus = [0]) {
	const res = spawnSync(process.execPath, args, {
		encoding: "utf-8",
		timeout: 60_000,
		...opts,
	});
	const out = `${res.stdout ?? ""}${res.stderr ?? ""}`;
	if (res.error) return `${label}: could not run (${res.error.message})`;
	if (MODULE_MISSING.test(out))
		return `${label}: ${out.match(MODULE_MISSING)[0]}: ${out.split("\n").find((l) => MODULE_MISSING.test(l))}`;
	if (!okStatus.includes(res.status))
		return `${label}: exit ${res.status}: ${out.trim().split("\n")[0] ?? ""}`;
	return null;
}

/** The problem with `bin/odin ...args` run from the copy (it must exit 0 with one JSON
    value on stdout), else its parsed output: `{ problem }` or `{ value }`. */
function odinCall(plugin, args, opts) {
	const label = `bin/odin ${args.join(" ")}`;
	const res = spawnSync(
		process.execPath,
		[join(plugin, "bin", "odin"), ...args],
		{
			encoding: "utf-8",
			timeout: 60_000,
			...opts,
		},
	);
	const out = `${res.stdout ?? ""}${res.stderr ?? ""}`;
	if (res.error)
		return { problem: `${label}: could not run (${res.error.message})` };
	if (MODULE_MISSING.test(out))
		return { problem: `${label}: ${out.match(MODULE_MISSING)[0]}` };
	if (res.status !== 0)
		return {
			problem: `${label}: exit ${res.status}: ${out.trim().split("\n")[0] ?? ""}`,
		};
	try {
		return { value: JSON.parse(res.stdout) };
	} catch {
		return { problem: `${label}: stdout is not one JSON value` };
	}
}

/** The judging commands the skills call (`odin scan` the pr skill's secrets gate
    among them), `odin doctor` a stranger runs first, `odin stats` over the logs and
    `odin status`, the resume card, `odin seam-fit` design runs first, `odin
    glossary` the architectural review reads, `odin evidence` the pr skill and CI
    build the Evidence Card with, and `odin decide` the candidate workflow records
    decisions with, `odin config` an editor's config schema comes from, `odin init`
    the /odin:init skill sets a repository up with, `odin clean` that sweeps
    orphaned Odin clutter, `odin surface` the Evidence Card's public surface comes
    from, `odin ratchet` that keeps configured counts from rising, and `odin
    migrations` that checks added migrations for destructive DDL and a rollback, and
    `odin lessons` that checks the Defect Memory lessons and their guidance notes, and
    `odin queue` that makes heavy commands take turns: `odin --help` must list each, so its `--schema` is run from the copy. */
export const REQUIRED_COMMANDS = [
	"preflight",
	"reprove-red",
	"doctor",
	"stats",
	"status",
	"scan",
	"seam-fit",
	"cross",
	"glossary",
	"evidence",
	"decide",
	"map",
	"import-map",
	"board",
	"config",
	"init",
	"clean",
	"surface",
	"ratchet",
	"migrations",
	"lessons",
	"proof",
	"queue",
];

/** The REQUIRED_COMMANDS that `names` (the commands `odin --help` lists) lacks. */
export const missingCommands = (names) =>
	REQUIRED_COMMANDS.filter((name) => !names.includes(name));

/** Problems running bin/odin from the copy: `--help`, then `--schema` of every command it
    lists, each of REQUIRED_COMMANDS among them. */
function odinProblems(plugin, opts) {
	const help = odinCall(plugin, ["--help"], opts);
	if (help.problem) return [help.problem];
	const names = (help.value?.data?.commands ?? []).map((c) => c.name);
	if (names.length === 0) return ["bin/odin --help: lists no commands"];
	return [
		...missingCommands(names).map(
			(name) => `bin/odin --help: does not list ${name}`,
		),
		...names.map((name) => odinCall(plugin, [name, "--schema"], opts).problem),
	];
}

function main(argv) {
	const at = argv.indexOf("--in");
	const parent = at >= 0 ? argv[at + 1] : tmpdir();
	if (!parent || !existsSync(parent)) {
		process.stderr.write(
			`smoke-copied-plugin: broken: --in folder does not exist: ${parent}\n`,
		);
		return 2;
	}
	const files = tracked();
	const plugin = copyPlugin(files, parent);
	const repo = scratchRepo();
	try {
		const above = nodeModulesAbove(plugin);
		if (above) {
			process.stderr.write(
				`smoke-copied-plugin: broken: ${above}/node_modules is above the copy, so missing packages would still resolve (pass --in <a folder with no node_modules above it>)\n`,
			);
			return 2;
		}
		const env = cleanEnv(plugin, repo);
		const opts = { cwd: repo, env };
		const problems = [...importProblems(plugin, files)];
		for (const { event, file, command } of hookScripts(plugin)) {
			if (!file) {
				problems.push(`${event}: hook command not understood: ${command}`);
				continue;
			}
			const input = JSON.stringify({
				hook_event_name: event,
				cwd: repo,
				session_id: "smoke",
				tool_name: "Bash",
				tool_input: { command: "echo hi" },
				tool_response: {},
			});
			problems.push(
				runProblem(`hook ${event} ${file}`, [join(plugin, file)], {
					...opts,
					input,
				}),
			);
		}
		problems.push(
			runProblem(
				"structural.mjs",
				[
					join(plugin, "skills/_shared/structural.mjs"),
					"--tool",
					"rg",
					"--pattern",
					"fetch",
					".",
				],
				opts,
			),
			// No arguments: a usage error (exit 2) proves it loaded; a missing module would not.
			runProblem(
				"reprove-red.mjs",
				[join(plugin, "skills/_shared/reprove-red.mjs")],
				opts,
				[2],
			),
			...odinProblems(plugin, opts),
		);
		const found = problems.filter(Boolean);
		for (const line of found) process.stdout.write(`problem: ${line}\n`);
		process.stdout.write(
			`smoke-copied-plugin: ${found.length ? "problems" : "ok"} (${files.length} files copied)\n`,
		);
		return found.length ? 1 : 0;
	} finally {
		rmSync(plugin, { recursive: true, force: true });
		rmSync(repo, { recursive: true, force: true });
	}
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	process.exitCode = main(process.argv.slice(2));
}
