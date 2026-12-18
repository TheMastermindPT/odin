// module-paths.mjs — the repository paths a module uses, read from its syntax tree, for
// test-graph.mjs.
//
// A path is anchored when it starts from import.meta.url, process.cwd() (in a test), or a
// constant built from them, here or in an imported module. Each anchored expression gives:
//   - the file or folder it names, when it is built of literals (`join(ROOT, "agents")`);
//   - an OPEN path when a part is not known: everything under the folder it does know
//     (`join(ROOT, "skills", name)` is all of skills/), ending in `tail` when its last
//     part is a literal (`join(ROOT, "skills", name, "SKILL.md")`).
// Names are resolved without scopes, so two constants of one name count as both.
//
// Importable: isCode, isTestCode, EVERY_COMMAND, moduleFacts.

import { existsSync, readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { ts } from "ts-morph";

const K = ts.SyntaxKind;
const CODE = /\.(?:mjs|cjs|js|ts|mts|cts)$/;
export const isTestCode = (file) => file.startsWith("tests/");
export const isCode = (file) => CODE.test(file) || /^bin\/[^/.]+$/.test(file);

/** Calls that give back the path they are handed. */
const SAME_PATH = new Set([
	"fileURLToPath",
	"pathToFileURL",
	"realPath",
	"realpathSync",
	"native",
	"normalize",
	"String",
]);
/** Methods that give back the path they are called on, respelled. */
const SAME_RECEIVER = new Set(["replace", "replaceAll", "toString", "trim"]);
const EXISTENCE = new Set(["existsSync", "statSync", "accessSync"]);
const FILE_READS = new Set(["readFileSync", "readFile"]);
/** Calls that compare a path with a text, or cut it out of one, and open nothing. */
const TEXT_CALLS = new Set([
	"includes",
	"indexOf",
	"relative",
	"replace",
	"replaceAll",
	"split",
	"startsWith",
]);
const SPAWNS = /^(?:spawn|spawnSync|exec|execSync|execFile|execFileSync)$/;
const READS = /^(?:readFileSync|readFile|readdirSync|readdir|openSync)$/;
const RUNS_CLI = /^run(?:Cli|Odin)$/;
const ABSOLUTE = /^(?:[/\\]|[A-Za-z]:)/;

/** `[{ path, open, tail }]`: `path` is repo-relative ("" is the root). [] when it is
    outside the repository. */
const at = (path, open = false, tail = null) => {
	const clean = posix.normalize(path || ".").replace(/\/$/, "");
	if (clean.startsWith("..")) return [];
	return [{ path: clean === "." ? "" : clean, open, tail }];
};

/** `base` followed by `parts`: string literals, or null for one that is not known. */
const extend = (base, parts) => {
	const unknown = base.open ? 0 : parts.indexOf(null);
	const known = unknown < 0 ? parts : parts.slice(0, unknown);
	const path = posix.join(
		base.path || ".",
		...known.map((part) => part.replaceAll("\\", "/")),
	);
	if (unknown < 0) return at(path);
	const last = parts.at(-1);
	return at(path, true, last?.includes(".") ? posix.basename(last) : null);
};

const textOf = (node) =>
	node && ts.isStringLiteralLike(node) ? node.text : null;

/** The parts of a relative reference: a literal whole, a template up to its last known
    folder, then unknown, then its ending. */
const referenceParts = (node) => {
	if (!ts.isTemplateExpression(node)) return [textOf(node)];
	const head = node.head.text;
	if (head.includes("?")) return [head.split("?")[0]];
	return [folderPart(head), null, node.templateSpans.at(-1).literal.text];
};
const folderPart = (text) => text.slice(0, text.lastIndexOf("/") + 1);

const calleeName = (node) =>
	ts.isPropertyAccessExpression(node.expression)
		? node.expression.name.text
		: node.expression.getText();

const NAMED_PARENTS = new Set([
	K.VariableDeclaration,
	K.PropertyAccessExpression,
	K.PropertyAssignment,
]);
/** True when the identifier `node` names something instead of reading its value. */
const isNameOnly = (node) =>
	ts.isIdentifier(node) &&
	(ts.isExportSpecifier(node.parent) ||
		(NAMED_PARENTS.has(node.parent.kind) && node.parent.name === node));

const isConstantValue = (node) =>
	ts.isVariableDeclaration(node.parent) && node.parent.initializer === node;

/** The closest call around `node`, or undefined. */
const callAround = (node) => {
	let up = node.parent;
	while (up && !ts.isCallExpression(up)) up = up.parent;
	return up;
};

/** The name of the call `node` is handed to, through fileURLToPath and the like, or "". */
const takenBy = (node) => {
	let call = node.parent;
	while (ts.isCallExpression(call) && SAME_PATH.has(calleeName(call)))
		call = call.parent;
	return ts.isCallExpression(call) ? calleeName(call) : "";
};

/** True when `node` is only text here: handed to a TEXT_CALLS call, or measured. */
const isOnlyText = (node) => {
	const { parent } = node;
	if (ts.isPropertyAccessExpression(parent))
		return parent.name.text === "length";
	return (
		ts.isCallExpression(parent) &&
		parent.arguments.includes(node) &&
		TEXT_CALLS.has(calleeName(parent))
	);
};

const isImportCall = (node) => node.expression.kind === K.ImportKeyword;

/** How each kind of expression gives anchored paths. */
const READERS = new Map([
	[K.Identifier, (reader, node) => reader.named(node.text)],
	[K.PropertyAccessExpression, (reader, node) => reader.property(node)],
	[K.NewExpression, (reader, node) => reader.url(node)],
	[K.CallExpression, (reader, node) => reader.call(node)],
	[K.TemplateExpression, (reader, node) => reader.template(node)],
	[K.BinaryExpression, (reader, node) => reader.binary(node)],
	[
		K.ConditionalExpression,
		(reader, node) => reader.all([node.whenTrue, node.whenFalse]),
	],
	[K.ParenthesizedExpression, (reader, node) => reader.paths(node.expression)],
	[K.AsExpression, (reader, node) => reader.paths(node.expression)],
	[K.NonNullExpression, (reader, node) => reader.paths(node.expression)],
]);

/** Resolves the anchored paths of one module. `lookup(spec, name)` gives the paths an
    imported name holds. */
class PathReader {
	constructor(file, source, lookup) {
		this.file = file;
		this.source = source;
		this.lookup = lookup;
		this.constants = new Map();
		this.imports = new Map();
		this.resolving = new Set();
		this.index(source);
	}

	index(node) {
		if (ts.isVariableDeclaration(node) && node.initializer) {
			const name = node.name.getText();
			const known = this.constants.get(name) ?? [];
			this.constants.set(name, [...known, node.initializer]);
		}
		if (ts.isImportDeclaration(node)) this.indexImport(node);
		ts.forEachChild(node, (child) => this.index(child));
	}

	indexImport(node) {
		const named = node.importClause?.namedBindings;
		if (!named || !ts.isNamedImports(named)) return;
		for (const item of named.elements)
			this.imports.set(item.name.text, {
				spec: node.moduleSpecifier.text,
				name: (item.propertyName ?? item.name).text,
			});
	}

	/** The paths the constant `name` can hold. */
	named(name) {
		if (this.resolving.has(name)) return [];
		this.resolving.add(name);
		try {
			const from = this.imports.get(name);
			if (from) return this.lookup(from.spec, from.name);
			return this.all(this.constants.get(name) ?? []);
		} finally {
			this.resolving.delete(name);
		}
	}

	all(nodes) {
		return nodes.flatMap((node) => this.paths(node));
	}

	/** The anchored paths `node` can evaluate to; [] when it is not one. */
	paths(node) {
		return READERS.get(node.kind)?.(this, node) ?? [];
	}

	property(node) {
		const name = node.name.text;
		if (ts.isMetaProperty(node.expression))
			return at(name === "dirname" ? posix.dirname(this.file) : this.file);
		return name === "href" || name === "pathname"
			? this.paths(node.expression)
			: [];
	}

	url(node) {
		if (node.expression.getText() !== "URL" || node.arguments?.length !== 2)
			return [];
		const [to, from] = node.arguments;
		return this.paths(from).flatMap((base) => {
			const path = isCode(base.path) ? posix.dirname(base.path) : base.path;
			return extend({ ...base, path }, referenceParts(to));
		});
	}

	call(node) {
		const name = calleeName(node);
		const args = [...node.arguments];
		if (node.getText() === "process.cwd()") return this.workingFolder();
		if (name === "join" || name === "resolve") return this.joined(args);
		if (name === "dirname") return this.parents(args.slice(0, 1));
		if (SAME_PATH.has(name)) return this.all(args.slice(0, 1));
		const { expression: receiver } = node.expression;
		return SAME_RECEIVER.has(name) && receiver ? this.paths(receiver) : [];
	}

	parents(nodes) {
		return this.all(nodes).flatMap((p) =>
			p.open ? [p] : at(posix.dirname(p.path || ".")),
		);
	}

	/** Vitest runs tests at the root; fixtures and product code run in other folders. */
	workingFolder() {
		return isTestCode(this.file) && !this.file.startsWith("tests/fixtures/")
			? at("")
			: [];
	}

	joined(args) {
		const start = args.findIndex((arg) => this.paths(arg).length > 0);
		if (start < 0) return [];
		const rest = args.slice(start + 1).map(textOf);
		return this.paths(args[start]).flatMap((base) =>
			rest.length > 0 ? extend(base, rest) : [base],
		);
	}

	/** `${ROOT}/skills/x.mjs`: each anchored part with the literal text right after it. */
	template(node) {
		return node.templateSpans.flatMap((span) => {
			const { literal } = span;
			const [tail] = literal.text.split(/[\s"'`;|&]/);
			const isCut = tail.length < literal.text.length;
			const parts =
				isCut || ts.isTemplateTail(literal) ? [tail] : [folderPart(tail), null];
			return this.paths(span.expression).flatMap((base) => extend(base, parts));
		});
	}

	binary(node) {
		const kind = node.operatorToken.kind;
		if (kind === K.PlusToken)
			return this.paths(node.left).flatMap((base) =>
				extend(base, [textOf(node.right)]),
			);
		const isEither = kind === K.QuestionQuestionToken || kind === K.BarBarToken;
		return isEither ? this.all([node.left, node.right]) : [];
	}

	/** The paths a call reaches with no anchor in it: an import() of a template, and, in
	    a test, what it reaches through the working directory. */
	implicit(node) {
		if (isImportCall(node)) return this.loaded(node.arguments[0]);
		return this.workingFolder().length > 0 ? this.fromRoot(node) : [];
	}

	/** The paths a template given to import() stands for, when it is a relative one. */
	loaded(node) {
		return node?.head?.text.startsWith(".")
			? extend({ path: posix.dirname(this.file) }, referenceParts(node))
			: [];
	}

	/** A relative literal a test reads, or git it runs without naming a folder. */
	fromRoot(node) {
		const name = calleeName(node);
		const literal = textOf(node.arguments[0]);
		if (READS.test(name) && literal)
			return ABSOLUTE.test(literal) ? [] : at(literal);
		const isGit = SPAWNS.test(name) && literal === "git";
		const hasFolder = /\bcwd\b|"-C"|\boptions\b|\bopts\b/;
		return isGit && !hasFolder.test(node.getText()) ? at("") : [];
	}

	/** True when `node` is the `cwd` of a call that runs a script this can follow: that
	    is where the script runs, not what it reads. */
	isScriptFolder(node) {
		const { parent } = node;
		if (!ts.isPropertyAssignment(parent) || parent.name.getText() !== "cwd")
			return false;
		const call = callAround(node);
		return Boolean(call) && this.runsScript(call);
	}

	runsScript(call) {
		const items = (arg) =>
			ts.isArrayLiteralExpression(arg) ? [...arg.elements] : [arg];
		return (
			RUNS_CLI.test(calleeName(call)) ||
			this.all(call.arguments.flatMap(items)).some((p) => isCode(p.path))
		);
	}

	/** The uses `node` itself is, or null when they are in its children. */
	usesAt(node) {
		const paths = isNameOnly(node) ? [] : this.paths(node);
		if (paths.length === 0) return null;
		const isUnused = [isConstantValue, isOnlyText].some((is) => is(node));
		if (isUnused || this.isScriptFolder(node)) return [];
		const taker = takenBy(node);
		const how = { exists: EXISTENCE.has(taker), isFile: FILE_READS.has(taker) };
		return paths.map((path) => ({ ...path, ...how }));
	}

	/** Every path this module uses: `exists` when it is only tested for existence,
	    `isFile` when it is read as a file. A constant's own value is not a use; naming
	    the constant is. */
	uses() {
		const found = [];
		const visit = (node) => {
			if (ts.isImportDeclaration(node) || ts.isTypeNode(node)) return;
			const isCall = ts.isCallExpression(node);
			if (isCall && calleeName(node) === "isMain") return;
			if (isCall) found.push(...this.implicit(node));
			const uses = this.usesAt(node);
			if (uses) found.push(...uses);
			else ts.forEachChild(node, visit);
		};
		ts.forEachChild(this.source, visit);
		return found;
	}
}

const isRequireMaker = (node) =>
	node !== undefined &&
	ts.isCallExpression(node) &&
	calleeName(node) === "createRequire";

/** The names `source` loads modules with: `require`, and each `const x = createRequire(...)`. */
function loaderNames(source) {
	const names = new Set(["require"]);
	const visit = (node) => {
		if (ts.isVariableDeclaration(node) && isRequireMaker(node.initializer))
			names.add(node.name.getText());
		ts.forEachChild(node, visit);
	};
	visit(source);
	return names;
}

/** The specifier node of an import, export-from, import(), createRequire(...)() or a call
    of one of the `loaders`. */
const specifierOf = (node, loaders) => {
	if (ts.isImportDeclaration(node))
		return node.importClause?.isTypeOnly ? null : node.moduleSpecifier;
	if (ts.isExportDeclaration(node)) return node.moduleSpecifier;
	if (!ts.isCallExpression(node)) return null;
	const isLoad =
		isImportCall(node) ||
		isRequireMaker(node.expression) ||
		loaders.has(node.expression.getText());
	return isLoad ? node.arguments[0] : null;
};

/** The word standing for a --help or --schema asked of a value, not of a named command. */
export const EVERY_COMMAND = "odin --help";
/** True for the "--schema" of `[name, "--schema"]` or the "--help" of `[ODIN, "--help"]`,
    which can show every command; false for `["packet", "--help"]`, which shows packet's,
    and for a lone "--help", which says nothing about the command it looks up. */
const asksEveryCommand = (node) => {
	const text = textOf(node);
	if (text !== "--help" && text !== "--schema") return false;
	const list = node.parent.elements ?? node.parent.arguments;
	const before = list?.[list.indexOf(node) - 1];
	return before !== undefined && textOf(before) === null;
};

/** What the syntax tree of `file` says: the relative modules it imports and the words of
    its strings. */
function scanSource(file, source) {
	const imports = [];
	const strings = new Set();
	const loaders = loaderNames(source);
	const visit = (node) => {
		const spec = textOf(specifierOf(node, loaders));
		if (spec?.startsWith("."))
			imports.push(posix.join(posix.dirname(file), spec));
		if (asksEveryCommand(node)) strings.add(EVERY_COMMAND);
		if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node))
			for (const word of node.text.split(/\s+/)) strings.add(word);
		ts.forEachChild(node, visit);
	};
	visit(source);
	return { imports, strings };
}

/** The syntax tree of the repository's module `file`, or null when there is none. */
function parse(cwd, file) {
	const full = join(cwd, file);
	if (!isCode(file) || file.includes("node_modules/")) return null;
	if (!existsSync(full) || !statSync(full).isFile()) return null;
	const name = CODE.test(file) ? file : `${file}.mjs`;
	const text = readFileSync(full, "utf-8");
	return ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
}

/** `make(key)`, kept after the first call for that key. */
const remembered = (make) => {
	const kept = new Map();
	return (key) => {
		if (!kept.has(key)) kept.set(key, make(key));
		return kept.get(key);
	};
};

/** A reader of the modules under `cwd`: `facts(file)` is `{ imports, uses, strings,
    text }`, each module parsed once, or null when it is not a module that is there. */
export function moduleFacts(cwd) {
	const reader = remembered((file) => {
		const source = parse(cwd, file);
		const lookup = (spec, name) =>
			spec.startsWith(".")
				? (reader(posix.join(posix.dirname(file), spec))?.named(name) ?? [])
				: [];
		return source && new PathReader(file, source, lookup);
	});
	return remembered((file) => {
		const found = reader(file);
		if (!found) return null;
		const { source } = found;
		return {
			...scanSource(file, source),
			uses: found.uses(),
			text: source.text,
		};
	});
}
