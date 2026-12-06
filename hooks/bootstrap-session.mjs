// bootstrap-session.mjs — SessionStart hook for odin.
//
// Runs git-context.mjs and now.mjs once at session start so skills don't
// need to inline this boilerplate, and warns when the rpiv plugin (Odin's
// predecessor) is enabled here too. Output goes to stdout for Claude to see.
// Always exits 0 — failures are non-blocking.
//
// It also warns when Node.js is older than the version Odin is tested on.
//
// The project folder is the hook input's `cwd` (SessionStart JSON on stdin), else
// CLAUDE_PROJECT_DIR, else this process's cwd: git-context.mjs runs there and its
// .claude settings are read for the co-install check.
//
// ODIN_CLAUDE_HOME overrides the user's Claude folder (default: CLAUDE_CONFIG_DIR,
// else ~/.claude) whose settings.json is read for the co-install check.
// ODIN_NODE_VERSION overrides the Node.js version the check reads (for tests).

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	MIN_NODE_MAJOR,
	meetsNodeFloor,
	nodeMajor,
} from "../skills/_shared/node-floor.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const shared = join(__dirname, "..", "skills", "_shared");

const RPIV_PLUGIN_KEY = /^rpiv@/;
const RPIV_CO_INSTALL_WARNING =
	"[odin] The rpiv plugin is also enabled here. Both plugins' hooks will run (duplicate read-only checks and approval prompts). Enable only one per project.";

/** The hook input's `cwd`; none when stdin is empty, not JSON or has no cwd. */
function inputCwd() {
	try {
		const cwd = JSON.parse(readFileSync(0, "utf-8"))?.cwd;
		return typeof cwd === "string" && cwd !== "" ? cwd : undefined;
	} catch {
		return undefined;
	}
}

const projectDir =
	inputCwd() || process.env.CLAUDE_PROJECT_DIR || process.cwd();

/** A helper's output, run by the node running this hook (not whichever `node` PATH
    finds first, or none) in the project folder. */
function run(script) {
	try {
		return execFileSync(process.execPath, [script], {
			cwd: projectDir,
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "pipe"],
			timeout: 5000,
		}).trim();
	} catch {
		return `[odin] ${script} unavailable`;
	}
}

/** The Claude Code settings files that can enable a plugin: user, project, local. */
function settingsFiles(env, project) {
	const userDir =
		env.ODIN_CLAUDE_HOME || env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
	return [
		join(userDir, "settings.json"),
		join(project, ".claude", "settings.json"),
		join(project, ".claude", "settings.local.json"),
	];
}

/** A settings file's `enabledPlugins` map. A missing or unreadable file, or one
    that is not valid JSON, contributes nothing: this check only advises. */
function enabledPluginsOf(path) {
	try {
		const plugins = JSON.parse(readFileSync(path, "utf-8"))?.enabledPlugins;
		return typeof plugins === "object" && plugins !== null ? plugins : {};
	} catch {
		return {};
	}
}

/** The co-install warning when the rpiv plugin ends up enabled, else nothing. Settings merge
    like Claude Code's: user, then project, then local; per plugin key the last
    boolean wins, so a project can switch off a plugin the user enabled. */
function coInstallWarning(env = process.env, project = projectDir) {
	const merged = {};
	for (const path of settingsFiles(env, project))
		for (const [key, on] of Object.entries(enabledPluginsOf(path)))
			if (typeof on === "boolean") merged[key] = on;
	const coInstalled = Object.entries(merged).some(
		([key, on]) => RPIV_PLUGIN_KEY.test(key) && on,
	);
	return coInstalled ? RPIV_CO_INSTALL_WARNING : undefined;
}

/** A warning when Node.js is older than MIN_NODE_MAJOR (or its version cannot be
    read), else nothing. Advisory: the session goes on either way. */
function nodeWarning(
	version = process.env.ODIN_NODE_VERSION || process.versions.node,
) {
	if (meetsNodeFloor(version)) return undefined;
	const seen = Number.isInteger(nodeMajor(version))
		? `Node.js ${version}`
		: `an unreadable Node.js version (${version})`;
	return `[odin] Odin needs Node.js ${MIN_NODE_MAJOR} or newer; this session runs ${seen}. Some Odin helpers may fail until Node.js is updated.`;
}

const now = run(join(shared, "now.mjs"));
const git = run(join(shared, "git-context.mjs"));
const warnings = [nodeWarning(), coInstallWarning()].filter(Boolean);

process.stdout.write(
	`${now}\n${git}\n${warnings.map((w) => `${w}\n`).join("")}`,
);
process.exit(0);
