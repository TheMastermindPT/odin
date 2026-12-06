// semantic.mjs — OPTIONAL ts-morph-backed semantic signals for the architectural-review skill.
//
//   node "${CLAUDE_PLUGIN_ROOT}/skills/architectural-review/_helpers/semantic.mjs" "<target>"
//
// Emits TYPE-RESOLVED supersets of three regex signals from metrics.mjs, for the lenses
// where the TypeScript type system sees what regex cannot:
//   ---write-sites-semantic---   (S)  table/RPC writers, resolving IMPORTED/aliased table
//                                     names via the type checker (metrics.mjs only does
//                                     same-file `const TABLE = "x"`).
//   ---feature-envy-semantic---  (Fe) per-symbol behavioral-vs-data split of the most-
//                                     envied internal module (behavioralRefs=0 => data-
//                                     only => NOT envy — the per-symbol call regex can't make).
//   ---dead-exports-semantic---  (A)  exports with zero EXTERNAL `findReferences` (type-
//                                     resolved dead, stronger than the export-usage stem).
//   ---projection-shapes-semantic--- (M/D) near-identical object-literal projections
//                                     (same record built at >=2 sites with a field of
//                                     drift) — expression-level duplication that neither
//                                     type declarations nor literal-text clone tools see.
//
// Read-only (navigates the AST; never mutates). Always exits 0. ts-morph is the ONLY
// dependency and it is OPTIONAL: if ts-morph is unresolvable or there is no tsconfig, this
// emits `---semantic-status--- unavailable: <reason>` and the review falls back to the
// regex signals in metrics.mjs. metrics.mjs stays dependency-free — this helper is additive.
//
// The full tsconfig program is loaded (cross-file findReferences needs it) but OUTPUT is
// restricted to declarations/files under <target>. Bounded by SEMANTIC_MAX_FILES (skip a
// too-large program) and SEMANTIC_REF_EXAMINE_CAP (cap the findReferences hot path).

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { findProjectRoot } from "../../_shared/project-root.mjs";
import { realArg, useRealCwd } from "../../_shared/real-path.mjs";
import {
	ENVY_MIN_BEH,
	ENVY_MIN_RATIO,
	ENVY_MIN_REFS,
	isFixture,
	isTest,
} from "./source-set.mjs";
import { safeGit, toPosix } from "./target-context.mjs";

const SEMANTIC_MAX_FILES = 4000; // skip programs larger than this (degrade to regex)
const SEMANTIC_REF_EXAMINE_CAP = 1200; // cap exports examined for dead-code (findReferences is the hot path)
const TYPE_MIN_PROPS = 3; // C: ignore trivial shapes (< 3 props, e.g. {id:string}) — FP guard
const TYPE_EXAMINE_CAP = 2000; // C: bound the type-shape scan (AST-only, cheap)
const PROJ_MIN_PROPS = 8; // M/D: object-literal projections below this are config-object noise
const PROJ_MIN_SIM = 0.8; // M/D: pairwise Jaccard on property-name sets
// M/D: bound the literal scan. 1500 capped mid-scan on a 259-file target, so coverage was
// partial exactly where the lens is most useful; the O(n^2) link pass runs over QUALIFYING
// literals (>= PROJ_MIN_PROPS named props), a far smaller set than the scan count.
const PROJ_EXAMINE_CAP = 6000;
const PROJ_MAX_ROWS = 20; // M/D: emit only the strongest clusters

// Canonical cwd first (real-path.mjs): git prints the long form of a Windows 8.3 path.
useRealCwd();
const root =
	toPosix(safeGit(["rev-parse", "--show-toplevel"])) || toPosix(process.cwd());
// Emitted finding paths are relative to the invocation cwd — the base the skill's
// lens agents and `store --root .` consume. Identical to the git toplevel on a
// normal repo (cwd === toplevel); correct when the project is nested under the repo.
const cwd = toPosix(process.cwd());
const targetArgs = process.argv
	.slice(2)
	.filter((a) => a && !a.startsWith("--"));
const targetsAbs = (targetArgs.length ? targetArgs : ["."]).map((a) =>
	toPosix(realArg(a)),
);
// tsconfig + project-root discovery anchor on the FIRST target: in-project unions (the
// dogfooding use case) share one tsconfig; the emitted `target:` line lists every target
// and the targets_note below makes the anchor visible.
const targetAbs = targetsAbs[0];

// Status contract (degrade-distinguishes-broken):
//   unavailable: <reason>  — absence (ts-morph not installed, no tsconfig, program over the cap);
//                            the review falls back to the regex signals.
//   broken: <reason>       — the tool is there and FAILED (load error, project load error);
//                            the review reports it and never reads it as "no semantic findings".
const status = (msg) => {
	process.stdout.write(`---semantic-status---\n${msg}\n`);
	process.exit(0);
};
const firstLine = (text) =>
	String(text ?? "")
		.split("\n")
		.map((l) => l.trim())
		.find(Boolean) ?? "";
// Output is written in one go at the end, so a crash mid-analysis would leave stdout empty
// and read as "semantic never ran". Report it as a failed run instead.
process.on("uncaughtException", (e) =>
	status(`broken: semantic analysis crashed (${firstLine(e?.message)})`),
);
// A target that does not exist (a typo) is a failed call, not "nothing to measure".
const missingTargets = targetsAbs.filter((t) => !existsSync(t));
if (missingTargets.length)
	status(
		`broken: target does not exist (${missingTargets.map((t) => toPosix(relative(cwd, t))).join(", ")})`,
	);

// --- Optional dependency: ts-morph (resolved relative to THIS helper) --------
const require = createRequire(import.meta.url);
let tsmorph;
try {
	tsmorph = require("ts-morph");
} catch (e) {
	// Absent (not installed) degrades; an installed ts-morph that THROWS on load (corrupt
	// install, incompatible Node) is broken and must not read as "not installed".
	const absent =
		e?.code === "MODULE_NOT_FOUND" && String(e.message).includes("'ts-morph'");
	if (absent)
		status(
			"unavailable: ts-morph not resolvable from the helper location — it is not available to the installed plugin, so the type-aware lenses (S/Fe/A) run without it (a development checkout of Odin gets it from pnpm install)",
		);
	status(
		`broken: ts-morph is installed but failed to load (${firstLine(e?.message)})`,
	);
}
const { Project, SyntaxKind } = tsmorph;
if (typeof Project !== "function")
	status(
		"broken: ts-morph loaded but exports no Project class (corrupt or incompatible install)",
	);

// --- Locate the tsconfig that governs the target ----------------------------
const isDir = (p) => existsSync(p) && statSync(p).isDirectory();
const findTsconfig = () => {
	let dir = isDir(targetAbs) ? targetAbs : dirname(targetAbs);
	for (let guard = 0; guard < 100; guard += 1) {
		const candidate = join(dir, "tsconfig.json");
		if (existsSync(candidate)) return toPosix(candidate);
		if (toPosix(dir) === root) break;
		const parent = dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	const atRoot = join(root, "tsconfig.json");
	return existsSync(atRoot) ? toPosix(atRoot) : "";
};
const tsConfigFilePath = findTsconfig();
if (!tsConfigFilePath)
	status("unavailable: no tsconfig.json found at or above the target");

// Project root = nearest package.json or pyproject.toml at/above the target (bounded by
// the git toplevel; findProjectRoot, _shared/project-root.mjs), so knip / node_modules /
// package.json detection works when the project is nested under the repo (our odin/, a
// monorepo package). tsconfig discovery already walks up via findTsconfig; this covers
// the other configs.
const projectRoot = findProjectRoot(
	isDir(targetAbs) ? targetAbs : dirname(targetAbs),
	root,
);

// --- Load the program (bounded) ---------------------------------------------
let project;
try {
	project = new Project({
		tsConfigFilePath,
		skipAddingFilesFromTsConfig: false,
	});
} catch (e) {
	// The tool and a tsconfig are both present, so a load failure is a broken run, not absence.
	status(
		`broken: ts-morph failed to load the project ${tsConfigFilePath} (${firstLine(e?.message)})`,
	);
}
const allFiles = project
	.getSourceFiles()
	.filter((sf) => !sf.isInNodeModules() && !sf.isDeclarationFile());
if (allFiles.length > SEMANTIC_MAX_FILES) {
	status(
		`unavailable: project too large (${allFiles.length} files > SEMANTIC_MAX_FILES=${SEMANTIC_MAX_FILES})`,
	);
}

const rel = (sf) => toPosix(relative(cwd, sf.getFilePath()));
const underTarget = (sf) => {
	const p = toPosix(sf.getFilePath());
	return targetsAbs.some((t) => p === t || p.startsWith(`${t}/`));
};
const targetFiles = allFiles.filter(underTarget);

// A target outside the tsconfig program (a solution-style tsconfig with `references`, or a
// folder outside `include`) would emit empty blocks that read as "ran clean" and supersede
// the regex seeds. With TypeScript files on disk that is a failed measurement; without any,
// there is nothing to measure.
// With `allowJs` the program analyses JavaScript too, so a JS-only target counts as source.
const SRC_EXT = project.getCompilerOptions().allowJs
	? /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/
	: /\.(ts|tsx|mts|cts)$/;
const SKIP_DIRS = new Set(["node_modules", ".git"]);
const hasSourceFiles = (p, depth = 0) => {
	if (!existsSync(p)) return false;
	if (!statSync(p).isDirectory())
		return SRC_EXT.test(p) && !p.endsWith(".d.ts");
	if (depth > 12) return false;
	return readdirSync(p, { withFileTypes: true }).some(
		(e) =>
			!(e.isDirectory() && SKIP_DIRS.has(e.name)) &&
			hasSourceFiles(join(p, e.name), depth + 1),
	);
};
const inProgram = (t) =>
	allFiles.some((sf) => {
		const p = toPosix(sf.getFilePath());
		return p === t || p.startsWith(`${t}/`);
	});
// Checked PER TARGET: in a multi-target run the tsconfig is anchored on the first target,
// so a later target outside that program would otherwise vanish while the run reads clean.
const unmeasuredTargets = targetsAbs.filter(
	(t) => !inProgram(t) && hasSourceFiles(t),
);
const where = `tsconfig ${toPosix(relative(cwd, tsConfigFilePath))}, files_in_program=${allFiles.length}`;
if (targetFiles.length === 0) {
	if (unmeasuredTargets.length)
		status(
			`broken: the target has source files but none are in the program (${where}; a solution-style tsconfig with references, or the target is outside include)`,
		);
	status(
		`unavailable: no source files the program can analyse under the target (${where})`,
	);
}

// --- Block 1: write-sites-semantic (S) --------------------------------------
// `.from(<arg>).insert|update|upsert|delete` and `.rpc("fn")`, counting distinct
// writing modules per RESOLVED table/RPC name. getType().getLiteralValue() resolves
// an imported/aliased `const TABLE = "x"` the same as a string literal.
const WRITE_METHODS = new Set(["insert", "update", "upsert", "delete"]);
const writeSites = new Map(); // "table:x" | "rpc:y" -> Set<relfile>
let writeResolved = 0;
let writeUnresolved = 0;
const addWrite = (key, f) => {
	if (!writeSites.has(key)) writeSites.set(key, new Set());
	writeSites.get(key).add(f);
};
const literalString = (node) => {
	if (!node) return null;
	const lit = node.getType().getLiteralValue?.();
	return typeof lit === "string" ? lit : null;
};
const findFromArg = (receiver) => {
	let cur = receiver;
	for (let guard = 0; cur && guard < 50; guard += 1) {
		const kind = cur.getKind();
		if (kind === SyntaxKind.CallExpression) {
			const ce = cur.getExpression();
			if (
				ce.getKind() === SyntaxKind.PropertyAccessExpression &&
				ce.getName() === "from"
			) {
				return cur.getArguments()[0] ?? null;
			}
			cur =
				ce.getKind() === SyntaxKind.PropertyAccessExpression
					? ce.getExpression()
					: null;
		} else if (kind === SyntaxKind.PropertyAccessExpression) {
			cur = cur.getExpression();
		} else {
			return null;
		}
	}
	return null;
};
for (const sf of targetFiles) {
	const f = rel(sf);
	for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
		const expr = call.getExpression();
		if (expr.getKind() !== SyntaxKind.PropertyAccessExpression) continue;
		const method = expr.getName();
		if (method === "rpc") {
			const name = literalString(call.getArguments()[0]);
			if (name) {
				addWrite(`rpc:${name}`, f);
				writeResolved += 1;
			} else writeUnresolved += 1;
			continue;
		}
		if (!WRITE_METHODS.has(method)) continue;
		const fromArg = findFromArg(expr.getExpression());
		if (!fromArg) continue; // not a `.from(...)` chain -> not a db write (e.g. crypto.update)
		const table = literalString(fromArg);
		if (table) {
			addWrite(`table:${table}`, f);
			writeResolved += 1;
		} else writeUnresolved += 1;
	}
}
const writeRows = [...writeSites.entries()]
	.map(([key, set]) => ({ key, writers: set.size, files: [...set].sort() }))
	.sort((a, b) => b.writers - a.writers || a.key.localeCompare(b.key));

// --- Block 2: feature-envy-semantic (Fe) ------------------------------------
// For each target file, find the internal module it leans on most BEHAVIORALLY
// (excluding import-line identifiers), splitting references into behavioral (function/
// method/class / arrow-or-function const) vs data (const-value/type/interface/enum).
// Only files with a real behavioral lean are emitted — a file that references a module
// only for its TYPES (behavioralRefs=0) is not feature-envy and is filtered out here,
// which the coarse call/member-count regex in metrics.mjs cannot do.
const isBehavioralDecl = (decl) => {
	const k = decl.getKindName();
	if (
		k === "FunctionDeclaration" ||
		k === "MethodDeclaration" ||
		k === "ClassDeclaration"
	)
		return true;
	if (k === "VariableDeclaration") {
		const init = decl.getInitializer?.();
		const ik = init?.getKind();
		return (
			ik === SyntaxKind.ArrowFunction || ik === SyntaxKind.FunctionExpression
		);
	}
	return false; // type alias / interface / enum / const value
};
// A same-file declaration is "own" only when it is a top-level symbol (mirrors the
// metrics.mjs envyOf `own` count) — not a local/param — so the ratio gate matches.
const isTopLevel = (decl) => {
	if (decl.getKind() === SyntaxKind.VariableDeclaration) {
		const stmt = decl.getFirstAncestorByKind(SyntaxKind.VariableStatement);
		return (
			Boolean(stmt) && stmt.getParent()?.getKind() === SyntaxKind.SourceFile
		);
	}
	return decl.getParent()?.getKind() === SyntaxKind.SourceFile;
};
const envyRows = [];
for (const sf of targetFiles) {
	const byModule = new Map(); // targetRelFile -> { beh, data }
	let own = 0; // references to this file's OWN top-level symbols
	for (const id of sf.getDescendantsOfKind(SyntaxKind.Identifier)) {
		if (id.getFirstAncestorByKind(SyntaxKind.ImportDeclaration)) continue; // skip the binding itself
		const sym = id.getSymbol();
		if (!sym) continue;
		const aliased = sym.getAliasedSymbol?.();
		const decls = (aliased ?? sym).getDeclarations?.() ?? [];
		if (!decls.length) continue;
		const decl = decls[0];
		const declSf = decl.getSourceFile();
		if (declSf === sf) {
			if (isTopLevel(decl)) own += 1;
			continue;
		}
		if (declSf.isInNodeModules() || declSf.isDeclarationFile()) continue;
		const modKey = rel(declSf);
		if (!byModule.has(modKey)) byModule.set(modKey, { beh: 0, data: 0 });
		const bucket = byModule.get(modKey);
		if (isBehavioralDecl(decl)) bucket.beh += 1;
		else bucket.data += 1;
	}
	let best = null;
	for (const [mod, { beh, data }] of byModule) {
		// rank by BEHAVIORAL lean (envy is about misplaced behavior, not shared types)
		if (
			!best ||
			beh > best.beh ||
			(beh === best.beh && beh + data > best.ext)
		) {
			best = { mod, beh, data, ext: beh + data };
		}
	}
	// Same gates as metrics.mjs envyOf (ext >= MIN_REFS, ratio >= MIN_RATIO) PLUS a real
	// behavioral lean (beh >= MIN_BEH) — type-only leans (beh=0) never reach here.
	if (best && best.beh >= ENVY_MIN_BEH && best.ext >= ENVY_MIN_REFS) {
		const ratio = best.ext / (best.ext + own || 1);
		if (ratio >= ENVY_MIN_RATIO) {
			envyRows.push({
				f: rel(sf),
				module: best.mod,
				ext: best.ext,
				own,
				ratio,
				beh: best.beh,
				data: best.data,
			});
		}
	}
}
envyRows.sort(
	(a, b) => b.beh - a.beh || b.ext - a.ext || a.f.localeCompare(b.f),
);

// --- Block 3: dead-exports-semantic (A) — FALLBACK ONLY ---------------------
// A (dead exports) is knip's job: knip is dead-export aware AND understands entry
// points / dynamic patterns (Next.js routes, string-keyed registries) that whole-
// program findReferences CANNOT see — so it has fewer false positives. Compute this
// only when knip is UNAVAILABLE; when knip is present, skip it (no redundant, weaker
// signal — and skip the expensive findReferences pass). Functions/classes rank first.
const knipAvailable = (() => {
	for (const c of [
		"knip.json",
		"knip.jsonc",
		"knip.ts",
		"knip.config.ts",
		"knip.config.js",
	]) {
		if (existsSync(join(projectRoot, c))) return true;
	}
	if (
		existsSync(join(projectRoot, "node_modules/.bin/knip")) ||
		existsSync(join(projectRoot, "node_modules/.bin/knip.cmd"))
	)
		return true;
	try {
		const pkg = JSON.parse(
			readFileSync(join(projectRoot, "package.json"), "utf-8"),
		);
		if (pkg.knip) return true;
		const deps = {
			...(pkg.dependencies ?? {}),
			...(pkg.devDependencies ?? {}),
		};
		if (deps.knip) return true;
		const scripts = pkg.scripts ?? {};
		if (
			Object.keys(scripts).some(
				(k) => /knip/.test(k) || /knip/.test(String(scripts[k])),
			)
		)
			return true;
	} catch {
		/* no package.json */
	}
	return false;
})();
const deadRows = [];
let examined = 0;
let capped = false;
let skippedOnError = 0;
if (!knipAvailable) {
	const kindRank = (k) =>
		k === "FunctionDeclaration" || k === "ClassDeclaration" ? 0 : 1;
	outer: for (const sf of targetFiles) {
		for (const [name, decls] of sf.getExportedDeclarations()) {
			for (const decl of decls) {
				if (decl.getSourceFile() !== sf) continue; // re-export: owned elsewhere, skip
				if (examined >= SEMANTIC_REF_EXAMINE_CAP) {
					capped = true;
					break outer;
				}
				examined += 1;
				const nameNode = decl.getNameNode?.() ?? decl;
				let extRefs = 0;
				try {
					for (const refNode of nameNode.findReferencesAsNodes()) {
						if (refNode.getSourceFile() !== sf) extRefs += 1;
					}
				} catch {
					skippedOnError += 1; // counted: an emptied block must be distinguishable from clean (M2)
					continue; // overloads / unsupported nodes -> skip rather than crash
				}
				if (extRefs === 0)
					deadRows.push({ f: rel(sf), name, kind: decl.getKindName() });
			}
		}
	}
	deadRows.sort(
		(a, b) =>
			kindRank(a.kind) - kindRank(b.kind) ||
			a.f.localeCompare(b.f) ||
			a.name.localeCompare(b.name),
	);
}

// --- Block 4: type-fragmentation-semantic (C) -------------------------------
// Structural fragmentation the NAME-based C agent cannot see: the SAME shape under
// DIFFERENT names (a missing shared type), and the SAME name DECLARED with DIFFERENT
// shapes (drift). Signature = sorted `name[?]:typeText` of own AST members
// (deterministic, no type-checker expansion). FP guards: object-like types only,
// >= TYPE_MIN_PROPS members, bounded by TYPE_EXAMINE_CAP. No external tool covers C.
const typeDecls = [];
let typesExamined = 0;
outerType: for (const sf of targetFiles) {
	const f = rel(sf);
	const collect = (name, line, members) => {
		const props = members.map(
			(m) =>
				`${m.getName()}${m.hasQuestionToken?.() ? "?" : ""}:${m.getTypeNode?.()?.getText() ?? "any"}`,
		);
		if (props.length < TYPE_MIN_PROPS) return;
		typeDecls.push({ name, f, line, sig: props.sort().join(";") });
	};
	for (const iface of sf.getInterfaces()) {
		if (typesExamined >= TYPE_EXAMINE_CAP) break outerType;
		typesExamined += 1;
		collect(iface.getName(), iface.getStartLineNumber(), iface.getProperties());
	}
	for (const ta of sf.getTypeAliases()) {
		if (typesExamined >= TYPE_EXAMINE_CAP) break outerType;
		typesExamined += 1;
		const node = ta.getTypeNode();
		if (node && node.getKind() === SyntaxKind.TypeLiteral)
			collect(ta.getName(), ta.getStartLineNumber(), node.getProperties());
	}
}
const pushTo = (map, key, val) => {
	if (!map.has(key)) map.set(key, []);
	map.get(key).push(val);
};
const byName = new Map();
const bySig = new Map();
for (const d of typeDecls) {
	pushTo(byName, d.name, d);
	pushTo(bySig, d.sig, d);
}
const locOf = (d) => `${d.f}:${d.line}`;
const typeRows = [];
for (const [name, ds] of byName) {
	// drift: one name, >=2 declarations, >=2 distinct shapes (they DISAGREE).
	if (ds.length >= 2 && new Set(ds.map((d) => d.sig)).size > 1) {
		typeRows.push({
			kind: "drift",
			label: `name=${name}`,
			defs: ds.length,
			files: ds.map(locOf),
		});
	}
}
for (const ds of bySig.values()) {
	// same-shape: one shape, >=2 distinct names (a missing shared type).
	const names = [...new Set(ds.map((d) => d.name))];
	if (ds.length >= 2 && names.length > 1) {
		typeRows.push({
			kind: "same-shape",
			label: `names=${names.join(",")}`,
			defs: ds.length,
			files: ds.map(locOf),
		});
	}
}
typeRows.sort((a, b) => b.defs - a.defs || a.label.localeCompare(b.label));

// --- Block 5: projection-shapes-semantic (M/D) -------------------------------
// Near-identical object-literal PROJECTIONS — duplication that lives in EXPRESSIONS,
// so neither type-fragmentation (declarations) nor jscpd (literal text) reliably sees
// it: two inline literals building the same record with a field or two of drift
// (e.g. an exact vs family summary snapshot sharing 21/22 keys — the M3 class a
// human-validated review of a real project found and a later run missed). A deterministic pair
// seed lets the D/M lenses START from the projection instead of hoping to notice it.
// Emits one row per CLUSTER of co-similar sites, not one per PAIR. Pairwise emission
// cost N(N-1)/2 rows for N co-identical sites, so a single 9-site group produced 36 pairs
// and consumed the entire PROJ_MAX_ROWS budget: on a real 259-file target all 20 rows were
// one finding restated, and the genuine production projections ranked below it were
// truncated away unseen.
// FP guards: >= PROJ_MIN_PROPS own named props, literals with spreads skipped (their
// key set is partial), test files excluded (counted in the header, never silently),
// Jaccard >= PROJ_MIN_SIM to link, capped scan, strongest clusters only.
const projLits = [];
let projExamined = 0;
let projCapped = false;
let projTestSkipped = 0;
outerProj: for (const sf of targetFiles) {
	const f = rel(sf);
	// Near-identical records are what test and fixture files are FOR — duplication there
	// is not the defect this lens looks for. isTest alone misses the case that motivated
	// this: an e2e fixture tree (lib/e2e/*.ts) matches no .test./.spec./__tests__ pattern,
	// so it contributed the four largest clusters. isFixture covers the support trees.
	if (isTest(f) || isFixture(f)) {
		projTestSkipped += 1;
		continue;
	}
	for (const lit of sf.getDescendantsOfKind(
		SyntaxKind.ObjectLiteralExpression,
	)) {
		if (projExamined >= PROJ_EXAMINE_CAP) {
			projCapped = true;
			break outerProj;
		}
		projExamined += 1;
		const props = lit.getProperties();
		if (props.some((p) => p.getKind() === SyntaxKind.SpreadAssignment))
			continue;
		const names = new Set(
			props
				.map((p) => p.getName?.())
				.filter((n) => typeof n === "string" && n.length > 0),
		);
		if (names.size < PROJ_MIN_PROPS) continue;
		projLits.push({ f, line: lit.getStartLineNumber(), names });
	}
}

/** Jaccard overlap of two projections' property-name sets. */
const projSim = (a, b) => {
	let shared = 0;
	for (const n of a.names) if (b.names.has(n)) shared += 1;
	const uni = a.names.size + b.names.size - shared;
	return uni === 0 ? 0 : shared / uni;
};

// Union-find over the qualifying literals: any pair clearing PROJ_MIN_SIM joins the same
// group. Linking is transitive, so a group CAN chain two members that are not themselves
// similar — every row therefore carries its own cohesion (keys common to all members, and
// the min-max pairwise overlap inside the group) instead of asking the reader to assume
// the group is tight.
const projParent = projLits.map((_, i) => i);
const projFind = (i) => {
	let r = i;
	while (projParent[r] !== r) {
		projParent[r] = projParent[projParent[r]];
		r = projParent[r];
	}
	return r;
};
for (let i = 0; i < projLits.length; i += 1) {
	for (let j = i + 1; j < projLits.length; j += 1) {
		if (projSim(projLits[i], projLits[j]) < PROJ_MIN_SIM) continue;
		const ri = projFind(i);
		const rj = projFind(j);
		if (ri !== rj) projParent[rj] = ri;
	}
}

const projGroups = new Map();
for (let i = 0; i < projLits.length; i += 1) {
	const r = projFind(i);
	if (!projGroups.has(r)) projGroups.set(r, []);
	projGroups.get(r).push(projLits[i]);
}

const projRows = [];
for (const members of projGroups.values()) {
	if (members.length < 2) continue;
	const all = new Set();
	let common = new Set(members[0].names);
	for (const m of members) {
		for (const n of m.names) all.add(n);
		common = new Set([...common].filter((n) => m.names.has(n)));
	}
	let lo = 1;
	let hi = 0;
	for (let a = 0; a < members.length; a += 1) {
		for (let b = a + 1; b < members.length; b += 1) {
			const s = projSim(members[a], members[b]);
			if (s < lo) lo = s;
			if (s > hi) hi = s;
		}
	}
	projRows.push({
		sites: members.length,
		common: common.size,
		union: all.size,
		lo,
		hi,
		locs: members.map((m) => `${m.f}:${m.line}`),
	});
}
const projClusters = projRows.length;
projRows.sort(
	(x, y) => y.sites - x.sites || y.common - x.common || y.hi - x.hi,
);
projRows.length = Math.min(projRows.length, PROJ_MAX_ROWS);

// --- Parse errors -----------------------------------------------------------
// TypeScript recovers from syntax errors without throwing: a broken file just yields
// fewer declarations, so its signals would silently read as clean. Count the target
// files with syntactic diagnostics so a partial scan is always visible.
// A tsconfig error (missing `extends` base, bad option) also loads without throwing, but
// the program may then resolve paths/aliases wrongly — surfaced the same way.
const messageOf = (d) => {
	const m = d.getMessageText();
	return typeof m === "string" ? m : m.getMessageText();
};
const configErrors = project
	.getConfigFileParsingDiagnostics()
	.map((d) => firstLine(messageOf(d)));
const parseErrorFiles = [];
{
	const program = project.getProgram();
	for (const sf of targetFiles) {
		const n = program.getSyntacticDiagnostics(sf).length;
		if (n > 0) parseErrorFiles.push(`${rel(sf)} diags=${n}`);
	}
}

// --- Emit -------------------------------------------------------------------
const out = [];
out.push(
	`target:           ${targetsAbs.map((t) => toPosix(relative(cwd, t)) || ".").join(" ")}`,
);
// M2 — the anchor choice is never silent (gates on target COUNT: computing per-target
// tsconfig spans would require parameterizing the findTsconfig/findProjectRoot closures;
// count>1 is the cheap superset signal). Lands among headers (before the first ---block---).
if (targetsAbs.length > 1)
	out.push(
		`targets_note:     multi-target — tsconfig/project anchored on the first target`,
	);
out.push(`tsconfig:         ${toPosix(relative(cwd, tsConfigFilePath))}`);
out.push(
	`tsconfig_errors:  ${configErrors.length}${configErrors.length ? ` (program may be resolved wrongly; first: ${configErrors[0]})` : ""}`,
);
out.push(`files_in_program: ${allFiles.length}`);
out.push(`files_in_target:  ${targetFiles.length}`);
out.push(
	`targets_unmeasured: ${unmeasuredTargets.length}${unmeasuredTargets.length ? ` (source files outside the program; ${unmeasuredTargets.map((t) => toPosix(relative(cwd, t)) || ".").join(", ")})` : ""}`,
);
out.push(
	`parse_errors:     files=${parseErrorFiles.length}${parseErrorFiles.length ? ` (signals from these files are partial; first: ${parseErrorFiles.slice(0, 3).join(", ")})` : ""}`,
);
out.push(
	`write_resolution: resolved=${writeResolved} unresolved=${writeUnresolved}`,
);
out.push(
	`dead_export_scan: ${knipAvailable ? "skipped (knip present — A delegated to knip)" : `examined=${examined} capped=${capped} skipped_on_error=${skippedOnError}`}`,
);
out.push(`type_scan:        examined=${typesExamined}`);
// Every reduction is stated: a truncated scan, skipped test files, and clusters found but
// not shown each have a number here, so a short block is never mistaken for a clean one.
out.push(
	`proj_scan:        literals=${projExamined}${projCapped ? " capped" : ""} test_fixture_files_skipped=${projTestSkipped} clusters=${projClusters}${projClusters > projRows.length ? ` (showing strongest ${projRows.length})` : ""}`,
);

const block = (label, rows) => {
	out.push(`---${label}---`);
	for (const r of rows) out.push(r);
};
block(
	"write-sites-semantic",
	writeRows.map(
		(r) => `${r.key}\twriters=${r.writers}\tfiles=${r.files.join(", ")}`,
	),
);
block(
	"feature-envy-semantic",
	envyRows.map(
		(r) =>
			`${r.f}\tenvies=${r.module}\text=${r.ext}\town=${r.own}\tratio=${r.ratio.toFixed(2)}\tbehavioralRefs=${r.beh}\tdataRefs=${r.data}`,
	),
);
block(
	"dead-exports-semantic",
	deadRows.map((r) => `${r.f}:${r.name}\tkind=${r.kind}\textRefs=0`),
);
block(
	"type-fragmentation-semantic",
	typeRows.map(
		(r) =>
			`kind=${r.kind}\t${r.label}\tdefs=${r.defs}\tfiles=${r.files.join(", ")}`,
	),
);
block(
	"projection-shapes-semantic",
	projRows.map(
		(r) =>
			`sites=${r.sites}\tcommon=${r.common}/${r.union}\toverlap=${r.lo.toFixed(2)}-${r.hi.toFixed(2)}\t${r.locs.join(", ")}`,
	),
);

process.stdout.write(`${out.join("\n")}\n`);
process.exit(0);
