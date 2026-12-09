// citation-grammar.mjs — single source for the citation grammar shared by the
// citation-path gate (check-citations.mjs), the eval grader (grade-artifact.mjs),
// and the findings store (store.mjs).
//
// The gate and the grader each carried a private copy of CITE_RE / EXEMPT_RE and
// they drifted twice (range-end capture; the `check-citations` exempt token).
// This module is the reconciled UNION: CITE_RE captures the range end (group 3 —
// consumers that ignore it are unaffected), EXEMPT_RE carries every exempt token
// either copy had, plus the store-era helpers (store, citation-grammar) that
// artifacts cite as tool provenance, not as code.
//
// Shadowing risk (documented, accepted for the pilot): a TARGET repo that has
// its own store.mjs would have bare-basename cites to it skipped by gate and
// grader alike — revisit token scoping (plugin-path-qualified exemption) when
// the grader field-assert migration lands.
//
// CITE_RE is /g — consume it via String.prototype.matchAll (never mutates
// lastIndex) or citesIn(); never bare .exec(), which would leak lastIndex state
// between consumers sharing this one regex object.

import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { CITE_EXT } from "./source-vocab.mjs";

/** `path/to/file.ext:line-end` — group 1 token, group 2 line, group 3 range end.
 * Extension alternation is built from the OWNED language-open vocabulary
 * (source-vocab.mjs CITE_EXT) — the old inline JS/web-only whitelist made the
 * ambiguity gates silently no-op on Python/Go/etc. cites. Longest-first ordering
 * is load-bearing: with `ts` before `tsx` the alternation would capture
 * `file.tsx` as `file.ts`. */
const CITE_EXT_ALT = [...CITE_EXT]
	.sort((a, b) => b.length - a.length || a.localeCompare(b))
	.join("|");
export const CITE_RE = new RegExp(
	`([\\w@$()./\\\\-]+\\.(?:${CITE_EXT_ALT}))(?::(\\d+)(?:-(\\d+))?)?`,
	"g",
);

/** Tokens that are never codebase citations: artifact self-paths, URLs, glob and
 * template fragments, and the plugin's own helper scripts cited as tool provenance. */
export const EXEMPT_RE =
	/(^|\/)\.odin\/|^https?:|node_modules|\{|\}|^-|\*|^(metrics|semantic|mutation|coverage|fingerprint|warrant|now|review-range|validate-artifact|check-citations|git-context|store|citation-grammar)\.mjs$/;

/** Number of leading `(` characters in `tok` with no matching `)` inside `tok`. */
function unmatchedLeadingParenCount(tok) {
	let lead = 0;
	while (lead < tok.length && tok[lead] === "(") lead += 1;
	if (lead === 0) return 0;
	let unmatchedLead = lead;
	let innerDepth = 0;
	for (let i = lead; i < tok.length && unmatchedLead > 0; i++) {
		const ch = tok[i];
		if (ch === "(") innerDepth += 1;
		else if (ch === ")") {
			if (innerDepth > 0) innerDepth -= 1;
			else unmatchedLead -= 1;
		}
	}
	return unmatchedLead;
}

/** Every non-exempt citation in a text chunk: { raw, tok, line, end }. */
export function citesIn(chunk) {
	const out = [];
	for (const m of chunk.matchAll(CITE_RE)) {
		let raw = m[0];
		let tok = m[1];
		const cut = unmatchedLeadingParenCount(tok);
		if (cut > 0) {
			tok = tok.slice(cut);
			raw = raw.slice(cut);
		}
		if (EXEMPT_RE.test(tok)) continue;
		out.push({
			raw,
			tok,
			line: m[2] ? Number(m[2]) : null,
			end: m[3] ? Number(m[3]) : null,
		});
	}
	return out;
}

// Dirs that are never citation targets — dependency/build/report output. Kept
// here (not in the consumers) so the gate's and the store's ambiguity walks can
// never diverge.
const SKIP = new Set([
	"node_modules",
	"coverage",
	"reports",
	"playwright-report",
	"dist",
	"build",
	"out",
	".stryker-tmp",
]);

/** Single recursive walker: skips SKIP dirs and dot-DIRS except .github, tolerates
 * unreadable entries, and calls onFile(entryName, relPath) for every file. Dot-FILES
 * (.env.example, .gitignore, ...) are indexed — they are tracked, citable evidence
 * targets; only dot-directories (.git, .vscode, ...) are pruned (dogfooding: a
 * dot-blind walk made `store add` reject `.env.example` as "not a repo file"). */
const walkTree = (root, onFile) => {
	(function walk(dir, base) {
		let entries;
		try {
			entries = readdirSync(dir);
		} catch {
			return;
		}
		for (const e of entries) {
			if (SKIP.has(e)) continue;
			const p = join(dir, e);
			const rel = base ? `${base}/${e}` : e;
			let st;
			try {
				st = statSync(p);
			} catch {
				continue;
			}
			if (st.isDirectory()) {
				if (e.startsWith(".") && e !== ".github") continue;
				walk(p, rel);
			} else onFile(e, rel);
		}
	})(root, "");
};

/** Repo basename -> file count for the "ambiguous bare basename" rule. Skips
 * SKIP dirs and dot-dirs except .github (CI workflows are cited). */
export function basenameCounts(root) {
	const counts = new BasenameCounts();
	walkTree(root, (name, rel) => counts.add(name, rel));
	return counts;
}

/** basename -> file count, a Map, that also knows which names are files at the
 * repository root itself (`rootFiles`): a bare `README.md` there IS its repo-relative
 * path. */
class BasenameCounts extends Map {
	rootFiles = new Set();

	add(name, rel) {
		this.set(name, (this.get(name) ?? 0) + 1);
		if (rel === name) this.rootFiles.add(name);
	}
}

/** The gate's exact "ambiguous" definition: a bare basename (no path separator)
 * that resolves to >= 2 files is un-greppable — reject/flag it. A bare name of a
 * file at the repository root (P9) is repo-relative already, so never ambiguous; a
 * plain Map of counts (no root files known) keeps the bare rule. */
export function isAmbiguous(tok, counts) {
	if (tok.includes("/") || tok.includes("\\")) return false;
	if (counts.rootFiles?.has(tok)) return false;
	return (counts.get(tok) ?? 0) >= 2;
}

/** Full POSIX relative-path index of the repo, skipping SKIP dirs and dot-dirs
 * except .github — the resolvable-path universe for evidence grounding. */
export function fileIndex(root) {
	const files = [];
	walkTree(root, (_name, rel) => files.push(rel));
	return files;
}

const normCite = (path) => path.replace(/\\/g, "/").replace(/^\.\//, "");

/** Resolve a cited path against the index: exact match, else unique suffix match,
 * else null (missing or ambiguous). Mirrors the grader's resolveRel semantics. */
export function resolveInIndex(path, files) {
	const norm = normCite(path);
	if (files.includes(norm)) return norm;
	const suffix = files.filter((f) => f.endsWith(`/${norm}`));
	return suffix.length === 1 ? suffix[0] : null;
}

/** A full repo-relative path to a file the index walk prunes because it sits in a
 * dot-directory (`.odin/decisions/x.md`, `.claude/settings.json`, `.husky/pre-commit`):
 * the path itself if it names a regular file under root, else null. Exact paths only,
 * no suffix match; never `.git` internals, a SKIP dir, an absolute path or one that
 * leaves root. */
export function resolveExactFile(path, root) {
	const norm = normCite(path);
	if (/^([a-z]:|\/)/i.test(norm)) return null;
	const parts = norm.split("/");
	const refused = (part) =>
		part === "" ||
		part === "." ||
		part === ".." ||
		part === ".git" ||
		SKIP.has(part);
	if (parts.some(refused)) return null;
	try {
		return statSync(join(root, norm)).isFile() ? norm : null;
	} catch {
		return null;
	}
}
