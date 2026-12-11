// recon-manifests.mjs: the manifest and config-file facts behind recon.mjs. It reads
// package.json, pnpm-workspace.yaml, Cargo.toml, pyproject.toml and go.mod for a name,
// declared dependencies and workspace members, and names other known config files by
// kind without reading them. A manifest that does not parse comes back as
// `{ broken: <reason> }`, never as a manifest with no dependencies.
//
// Importable: readManifest, workspaceRows, configKind.

import { isTable, parseTomlSubset } from "./toml-subset.mjs";

const baseOf = (path) => path.slice(path.lastIndexOf("/") + 1);
const dirOf = (path) => {
	const cut = path.lastIndexOf("/");
	return cut < 0 ? "." : path.slice(0, cut);
};
const firstLine = (text) => String(text ?? "").split("\n")[0];
const withoutComment = (line, marker) => {
	const at = line.indexOf(marker);
	return (at < 0 ? line : line.slice(0, at)).trim();
};
const unquote = (text) => text.trim().replace(/^(["'])(.*)\1$/, "$2");

// --- package.json -----------------------------------------------------------

const NPM_SECTIONS = [
	"dependencies",
	"devDependencies",
	"peerDependencies",
	"optionalDependencies",
];

const isObject = (v) =>
	v !== null && typeof v === "object" && !Array.isArray(v);

const npmWorkspaces = (json) => {
	const ws = json.workspaces;
	if (ws === undefined) return undefined;
	const list = Array.isArray(ws) ? ws : ws?.packages;
	if (!Array.isArray(list) || list.some((p) => typeof p !== "string"))
		throw new Error("workspaces is not a list of folder patterns");
	return { patterns: list, memberKind: "npm" };
};

const parseJsonObject = (text) => {
	let json;
	try {
		json = JSON.parse(text);
	} catch (err) {
		throw new Error(`invalid JSON (${firstLine(err?.message)})`);
	}
	if (!isObject(json)) throw new Error("not a JSON object");
	return json;
};

const npmDependencies = (json) => {
	const dependencies = {};
	for (const section of NPM_SECTIONS.filter((s) => json[s] !== undefined)) {
		if (!isObject(json[section]))
			throw new Error(`${section} is not an object`);
		dependencies[section] = Object.keys(json[section]);
	}
	return dependencies;
};

const readPackageJson = (text) => {
	const json = parseJsonObject(text);
	const dependencies = npmDependencies(json);
	const name = typeof json.name === "string" ? json.name : undefined;
	return { kind: "npm", name, dependencies, workspace: npmWorkspaces(json) };
};

// --- pnpm-workspace.yaml ----------------------------------------------------

const flowList = (rest) => {
	const m = rest.match(/^\[(.*)\]$/);
	if (!m) throw new Error("packages: is not a list");
	return m[1].split(",").map(unquote).filter(Boolean);
};

/** The `- item` lines after `packages:`, indented or at column zero (both are valid
    YAML); the list ends at the next key at column zero. */
const blockList = (lines) => {
	const items = [];
	for (const line of lines) {
		const text = withoutComment(line, " #");
		if (!text || text.startsWith("#")) continue;
		const item = text.match(/^-\s+(.+)$/);
		if (item) items.push(unquote(item[1]));
		else if (/^\S/.test(line)) break;
		else throw new Error("packages: is not a list");
	}
	return items;
};

const readPnpmWorkspace = (text) => {
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	const at = lines.findIndex((line) => /^packages\s*:/.test(line));
	const base = { kind: "pnpm-workspace", dependencies: {} };
	if (at < 0) return base;
	const rest = withoutComment(lines[at].replace(/^packages\s*:/, ""), " #");
	const patterns = rest ? flowList(rest) : blockList(lines.slice(at + 1));
	if (patterns.length === 0) throw new Error("packages: has no entries");
	return { ...base, workspace: { patterns, memberKind: "npm" } };
};

// --- Cargo.toml and pyproject.toml ------------------------------------------

/** `value` as a table ({} when absent); anything else is broken. */
const tableAt = (value, label) => {
	if (value === undefined) return {};
	if (!isTable(value)) throw new Error(`${label} is not a table`);
	return value;
};

/** The strings of array `value` ([] when absent); a non-array is broken. */
const stringsAt = (value, label) => {
	if (value === undefined) return [];
	if (!Array.isArray(value)) throw new Error(`${label} is not an array`);
	return value.filter((v) => typeof v === "string");
};

const stringOf = (value) => (typeof value === "string" ? value : undefined);

const keysAt = (value, label) => Object.keys(tableAt(value, label));

/** A `members` / `exclude` workspace table as patterns, or undefined without members. */
const tomlWorkspace = (table, label, memberKind) => {
	const members = stringsAt(table.members, `${label}.members`);
	if (members.length === 0) return undefined;
	const excluded = stringsAt(table.exclude, `${label}.exclude`).map(
		(p) => `!${p}`,
	);
	return { patterns: [...members, ...excluded], memberKind };
};

const CARGO_SECTIONS = [
	"dependencies",
	"dev-dependencies",
	"build-dependencies",
];

/** A TOML key part as written in a dotted name: bare when it can be, else quoted. */
const keyPart = (key) => (/^[A-Za-z0-9_-]+$/.test(key) ? key : `'${key}'`);

/** The Cargo dependency tables: the plain ones, each `[target.<t>.<section>]`, and
    `[workspace.dependencies]`, each under its own dotted name. */
const cargoDependencies = (doc) => {
	const dependencies = {};
	for (const section of CARGO_SECTIONS)
		dependencies[section] = keysAt(doc[section], section);
	for (const [target, table] of Object.entries(tableAt(doc.target, "target")))
		for (const section of CARGO_SECTIONS) {
			const name = `target.${keyPart(target)}.${section}`;
			dependencies[name] = keysAt(tableAt(table, name)[section], name);
		}
	const workspace = tableAt(doc.workspace, "workspace");
	dependencies["workspace.dependencies"] = keysAt(
		workspace.dependencies,
		"workspace.dependencies",
	);
	return dependencies;
};

const readCargo = (text) => {
	const doc = parseTomlSubset(text);
	const dependencies = cargoDependencies(doc);
	return {
		kind: "cargo",
		name: stringOf(tableAt(doc.package, "package").name),
		dependencies,
		workspace: tomlWorkspace(
			tableAt(doc.workspace, "workspace"),
			"workspace",
			"cargo",
		),
	};
};

const requirementName = (spec) =>
	spec.match(/^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/)?.[1];

const requirementNames = (value, label) =>
	stringsAt(value, label).map(requirementName).filter(Boolean);

/** Each named list of requirement strings in a table, as `<label>.<name>`. */
const requirementGroups = (value, label, into) => {
	for (const [group, list] of Object.entries(tableAt(value, label))) {
		const name = `${label}.${keyPart(group)}`;
		into[name] = requirementNames(list, name);
	}
};

/** Poetry's dependency tables (`python` is the interpreter, not a dependency). */
const poetryDependencies = (poetry, into) => {
	const keys = (value, label) =>
		keysAt(value, label).filter((k) => k !== "python");
	for (const section of ["dependencies", "dev-dependencies"]) {
		const name = `tool.poetry.${section}`;
		into[name] = keys(poetry[section], name);
	}
	const groups = tableAt(poetry.group, "tool.poetry.group");
	for (const [group, table] of Object.entries(groups)) {
		const name = `tool.poetry.group.${keyPart(group)}.dependencies`;
		into[name] = keys(tableAt(table, name).dependencies, name);
	}
};

/** Every pyproject dependency list, each under its own dotted name. */
const pyprojectDependencies = (doc, project, poetry) => {
	const dependencies = {
		"project.dependencies": requirementNames(
			project.dependencies,
			"project.dependencies",
		),
	};
	requirementGroups(
		project["optional-dependencies"],
		"project.optional-dependencies",
		dependencies,
	);
	requirementGroups(
		doc["dependency-groups"],
		"dependency-groups",
		dependencies,
	);
	poetryDependencies(poetry, dependencies);
	return dependencies;
};

const readPyproject = (text) => {
	const doc = parseTomlSubset(text);
	const project = tableAt(doc.project, "project");
	const tool = tableAt(doc.tool, "tool");
	const poetry = tableAt(tool.poetry, "tool.poetry");
	const uv = tableAt(tool.uv, "tool.uv");
	return {
		kind: "pyproject",
		name: stringOf(project.name) ?? stringOf(poetry.name),
		dependencies: pyprojectDependencies(doc, project, poetry),
		workspace: tomlWorkspace(
			tableAt(uv.workspace, "tool.uv.workspace"),
			"tool.uv.workspace",
			"pyproject",
		),
	};
};

// --- go.mod -----------------------------------------------------------------

/** The module paths of every `require` line and `require ( ... )` block. */
const goRequires = (lines) => {
	const requires = [];
	let blockStart = -1;
	lines.forEach((line, i) => {
		if (blockStart < 0) {
			if (/^require\s*\($/.test(line)) blockStart = i;
			else if (/^require\s+\S/.test(line)) requires.push(line.split(/\s+/)[1]);
		} else if (line === ")") blockStart = -1;
		else if (line) requires.push(line.split(/\s+/)[0]);
	});
	if (blockStart >= 0)
		throw new Error(`unterminated require block from line ${blockStart + 1}`);
	return requires;
};

const readGoMod = (text) => {
	const lines = text
		.replace(/\r\n/g, "\n")
		.split("\n")
		.map((line) => withoutComment(line, "//"));
	const module = lines.find((line) => /^module\s+\S/.test(line));
	if (!module) throw new Error("no module line");
	const requires = goRequires(lines);
	return {
		kind: "go",
		name: unquote(module.replace(/^module\s+/, "")),
		dependencies: { require: requires },
	};
};

const READERS = {
	"package.json": readPackageJson,
	"pnpm-workspace.yaml": readPnpmWorkspace,
	"Cargo.toml": readCargo,
	"pyproject.toml": readPyproject,
	"go.mod": readGoMod,
};

/** The facts of the manifest at `path` (text from `load()`), `{ broken }` when it cannot
    be read or parsed, or null when `path` is not a manifest recon reads. */
export const readManifest = (path, load) => {
	const reader = READERS[baseOf(path)];
	if (!reader) return null;
	let text;
	try {
		text = load();
	} catch (err) {
		return { broken: `unreadable (${err?.code ?? firstLine(err?.message)})` };
	}
	try {
		return reader(text);
	} catch (err) {
		return { broken: firstLine(err?.message) };
	}
};

// --- workspaces -------------------------------------------------------------

const escapeRe = (text) => text.replace(/[.+^${}()|[\]\\]/g, "\\$&");
const GLOB_TOKENS = {
	"**/": "(?:.*/)?",
	"**": ".*",
	"*": "[^/]*",
	"?": "[^/]",
};

const globRe = (glob) => {
	const clean = glob.replace(/^\.\//, "").replace(/\/+$/, "");
	const body = clean
		.split(/(\*\*\/|\*\*|\*|\?)/)
		.map((part) => GLOB_TOKENS[part] ?? escapeRe(part))
		.join("");
	return new RegExp(`^${body}$`);
};

const relativeTo = (base, dir) => {
	if (base === ".") return dir;
	return dir.startsWith(`${base}/`) ? dir.slice(base.length + 1) : null;
};

const membersOf = (declaring, manifests) => {
	const base = dirOf(declaring.path);
	const { patterns, memberKind } = declaring.workspace;
	const include = patterns.filter((p) => !p.startsWith("!")).map(globRe);
	const exclude = patterns
		.filter((p) => p.startsWith("!"))
		.map((p) => globRe(p.slice(1)));
	return manifests.filter((m) => {
		const rel = m.kind === memberKind ? relativeTo(base, dirOf(m.path)) : null;
		return (
			rel !== null &&
			rel !== "." &&
			include.some((re) => re.test(rel)) &&
			!exclude.some((re) => re.test(rel))
		);
	});
};

/** One `<folder> \t name=<name> \t via=<declaring manifest>` row per workspace member,
    in folder order; a member two manifests declare is listed once. */
export const workspaceRows = (manifests) => {
	const rows = new Map();
	for (const declaring of manifests.filter((m) => m.workspace))
		for (const member of membersOf(declaring, manifests)) {
			const dir = dirOf(member.path);
			if (!rows.has(dir))
				rows.set(
					dir,
					`${dir}\tname=${member.name ?? "(none)"}\tvia=${declaring.path}`,
				);
		}
	return [...rows.keys()].sort().map((dir) => rows.get(dir));
};

// --- config files -----------------------------------------------------------

const CONFIG_KINDS = [
	["tsconfig", /^tsconfig(\..+)?\.json$/],
	["jsconfig", /^jsconfig(\..+)?\.json$/],
	["biome", /^biome\.jsonc?$/],
	["eslint", /^(\.eslintrc(\..+)?|eslint\.config\.[cm]?[jt]s)$/],
	["prettier", /^(\.prettierrc(\..+)?|prettier\.config\.[cm]?[jt]s)$/],
	["dependency-cruiser", /^\.dependency-cruiser(\..+)?\.(c?js|mjs|json)$/],
	["knip", /^\.?knip\.(jsonc?|[cm]?[jt]s)$/],
	["vitest", /^vitest\.(config|workspace)\.[cm]?[jt]s$/],
	["jest", /^jest\.config\.([cm]?[jt]s|json)$/],
	["playwright", /^playwright\.config\.[cm]?[jt]s$/],
	["stryker", /^stryker\.(conf|config)\.(json|[cm]?js)$/],
	["turbo", /^turbo\.json$/],
	["nx", /^nx\.json$/],
	["lerna", /^lerna\.json$/],
	["deno", /^deno\.jsonc?$/],
	["python-setup", /^(setup\.py|setup\.cfg)$/],
	["requirements", /^requirements.*\.txt$/],
	["pipfile", /^Pipfile$/],
	["tox", /^tox\.ini$/],
	["pytest", /^pytest\.ini$/],
	["mypy", /^mypy\.ini$/],
	["ruff", /^\.?ruff\.toml$/],
	["go-work", /^go\.work$/],
	["golangci-lint", /^\.golangci\.(ya?ml|toml|json)$/],
	["composer", /^composer\.json$/],
	["gemfile", /^Gemfile$/],
	["maven", /^pom\.xml$/],
	["gradle", /^(build|settings)\.gradle(\.kts)?$/],
	["cmake", /^CMakeLists\.txt$/],
];

/** The kind of known config file `path` is, or undefined. */
export const configKind = (path) => {
	const base = baseOf(path);
	return CONFIG_KINDS.find(([, re]) => re.test(base))?.[0];
};
