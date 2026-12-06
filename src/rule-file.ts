// rule-file.ts: the zero-dep reader of one ratchet rule file, `.odin/rules/<id>.yml`
// (Graduate-to-Rule, R3-J). A rule file is JSON-formatted YAML: ast-grep reads it as
// YAML, Odin reads it with JSON.parse (a leading byte order mark stripped) and a
// closed-shape walker that fails closed. Each problem throws an Error whose message
// starts with the file's path:
//   - text that is not JSON: "rule files must be JSON-formatted YAML";
//   - a `regex` key anywhere in the file (D3), checked first;
//   - a raw `ignores` or `files` (R2): suppressions go through `metadata.odin.allow`,
//     scope through the ratchet's `paths`;
//   - an unknown key at the top, in a rule object, or in `metadata.odin`;
//   - an `id` that is not the ratchet's (R3);
//   - a missing or bad `metadata.odin` header: `why` one line, `source` a commit SHA or
//     a finding fingerprint in hex, `created` a date; `allow` entries `{ path, reason }`.
// A language outside TypeScript, Tsx, JavaScript and Python is no error: `language` is
// null and the ratchet is uncertain (UNSUPPORTED_NOTE), never counted.
//
// `compiledRule` writes the copy ast-grep runs: the file as read, scoped to an exact list
// of flat export names (`f<n>.<ext>`, no glob character) and ignores, or unscoped for a
// selftest.
//
// Importable: parseRuleFile, compiledRule, UNSUPPORTED_NOTE, and RuleFile.

import { isGlob } from "../skills/_shared/odin-config.mjs";

/** A language a rule may target: its ast-grep name and the extensions it reads. */
type RuleLanguage = {
	readonly name: string;
	readonly exts: readonly string[];
};

const TYPESCRIPT = { name: "TypeScript", exts: ["ts", "mts", "cts"] };
const TSX = { name: "Tsx", exts: ["tsx"] };
const JAVASCRIPT = { name: "JavaScript", exts: ["js", "mjs", "cjs", "jsx"] };
const PYTHON = { name: "Python", exts: ["py", "py3", "pyi", "bzl"] };

/** Each supported language by the names ast-grep accepts for it, lower case. */
const LANGUAGES: ReadonlyMap<string, RuleLanguage> = new Map([
	["typescript", TYPESCRIPT],
	["ts", TYPESCRIPT],
	["tsx", TSX],
	["javascript", JAVASCRIPT],
	["js", JAVASCRIPT],
	["jsx", JAVASCRIPT],
	["python", PYTHON],
	["py", PYTHON],
]);

export const UNSUPPORTED_NOTE = (language: string): string =>
	`unsupported language ${language}: no mechanical rule possible (contributions welcome)`;

type RuleAllow = { readonly path: string; readonly reason: string };

/** One rule file, checked. */
export type RuleFile = {
	readonly id: string;
	/** null: a language Odin cannot run, so the ratchet is uncertain. */
	readonly language: RuleLanguage | null;
	/** The language as the file names it. */
	readonly languageName: string;
	readonly allow: readonly RuleAllow[];
	/** The file's JSON object, as read. */
	readonly body: Readonly<Record<string, unknown>>;
};

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isLine = (value: unknown): value is string =>
	typeof value === "string" && value.trim() !== "" && !/\p{Cc}/u.test(value);

/** A problem in one rule file; the caller prefixes its path. */
class RuleProblem extends Error {}

function fail(problem: string): never {
	throw new RuleProblem(problem);
}

const REGEX = "regex rules are not allowed: use a pattern or kind";

/** Throws when any object in `value` has a `regex` key, at any depth. */
const rejectRegex = (value: unknown): void => {
	if (Array.isArray(value)) {
		for (const item of value) rejectRegex(item);
		return;
	}
	if (!isObject(value)) return;
	if (Object.hasOwn(value, "regex")) fail(REGEX);
	for (const item of Object.values(value)) rejectRegex(item);
};

/** Throws on the first key of `value` not in `known`, the message led by `prefix`. */
const rejectUnknown = (
	prefix: string,
	value: Json,
	known: readonly string[],
) => {
	const extra = Object.keys(value).find((key) => !known.includes(key));
	if (extra !== undefined)
		fail(`${prefix}unknown key ${JSON.stringify(extra)}`);
};

// ---- rule objects -----------------------------------------------------------

/** Where a value sits in the rule file, like `rule.all[0].has`. */
type Where = string;

/** How each rule key's value is walked. */
type Walk = (value: unknown, where: Where) => void;

const any: Walk = () => {};

const ruleList: Walk = (value, where) => {
	if (!Array.isArray(value)) return fail(`${where} must be a list of rules`);
	value.forEach((item, i) => {
		walkRule(item, `${where}[${i}]`);
	});
};

const stopBy: Walk = (value, where) => {
	if (typeof value !== "string") walkRule(value, where);
};

const nthChild: Walk = (value, where) => {
	if (isObject(value) && value.ofRule !== undefined)
		walkRule(value.ofRule, `${where}.ofRule`);
};

const RULE_KEYS: Readonly<Record<string, Walk>> = {
	pattern: any,
	kind: any,
	all: ruleList,
	any: ruleList,
	not: (value, where) => walkRule(value, where),
	has: (value, where) => walkRule(value, where),
	inside: (value, where) => walkRule(value, where),
	precedes: (value, where) => walkRule(value, where),
	follows: (value, where) => walkRule(value, where),
	matches: any,
	nthChild,
	range: any,
	stopBy,
	field: any,
};

/** Throws on a rule object at `where` that is not an object or holds a key ast-grep's
    rule grammar does not have; walks every nested rule. */
function walkRule(value: unknown, where: Where): void {
	if (!isObject(value)) fail(`${where} must be an object`);
	const extra = Object.keys(value).find(
		(key) => !Object.hasOwn(RULE_KEYS, key),
	);
	if (extra !== undefined)
		fail(`${where}: unknown rule key ${JSON.stringify(extra)}`);
	for (const [key, item] of Object.entries(value))
		RULE_KEYS[key]?.(item, `${where}.${key}`);
}

/** Throws unless `value` is an object of named rules. */
const ruleMap = (value: unknown, where: Where): void => {
	if (!isObject(value)) fail(`${where} must be an object`);
	for (const [name, rule] of Object.entries(value))
		walkRule(rule, `${where}.${name}`);
};

// ---- metadata.odin -----------------------------------------------------------

const HEADER_KEYS = ["why", "source", "created", "allow"];
const SOURCE = /^(?:fp:)?[0-9a-f]{7,64}$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

const isDate = (value: unknown): boolean => {
	const parts = typeof value === "string" ? DATE.exec(value) : null;
	if (parts === null) return false;
	const date = new Date(`${value}T00:00:00Z`);
	return (
		!Number.isNaN(date.getTime()) &&
		date.toISOString().startsWith(value as string)
	);
};

const HEADER_FIELDS: readonly (readonly [
	string,
	(v: unknown) => boolean,
	string,
])[] = [
	["why", isLine, "must be one non-empty line"],
	[
		"source",
		(v) => typeof v === "string" && SOURCE.test(v),
		"must be a commit SHA or a finding fingerprint (fp), in hex",
	],
	["created", isDate, "must be a date (YYYY-MM-DD)"],
];

const allowOf = (entry: unknown, i: number): RuleAllow => {
	const at = `metadata.odin.allow[${i}]`;
	if (!isObject(entry)) return fail(`${at} must be an object`);
	rejectUnknown(`${at}: `, entry, ["path", "reason"]);
	if (!isGlob(entry.path))
		fail(
			`${at}.path must be a glob from the repository root (*, ** and ? only)`,
		);
	if (!isLine(entry.reason)) fail(`${at}.reason must be a non-empty text`);
	return {
		path: entry.path as string,
		reason: (entry.reason as string).trim(),
	};
};

/** The checked `metadata.odin` header's allow entries. */
const headerAllow = (metadata: unknown): RuleAllow[] => {
	const odin = isObject(metadata) ? metadata.odin : undefined;
	if (!isObject(odin))
		return fail("metadata.odin must hold why, source and created");
	rejectUnknown("metadata.odin: ", odin, HEADER_KEYS);
	for (const [key, ok, needs] of HEADER_FIELDS)
		if (!ok(odin[key])) fail(`metadata.odin.${key} ${needs}`);
	if (odin.allow === undefined) return [];
	if (!Array.isArray(odin.allow))
		return fail("metadata.odin.allow must be a list");
	return odin.allow.map(allowOf);
};

// ---- the top level ------------------------------------------------------------

const SEVERITIES = ["hint", "info", "warning", "error"];

const text: Walk = (value, where) => {
	if (typeof value !== "string") fail(`${where} must be a text`);
};

/** A language name: one non-empty line with no control character. A name Odin does
    not know is no error here (it reads as unsupported). */
const languageText: Walk = (value, where) => {
	if (!isLine(value)) fail(`${where} must be a non-empty text`);
};

const TOP_KEYS: Readonly<Record<string, Walk>> = {
	id: any,
	language: languageText,
	rule: (value, where) => walkRule(value, where),
	constraints: ruleMap,
	utils: ruleMap,
	message: text,
	note: text,
	severity: (value) => {
		if (!SEVERITIES.includes(value as string))
			fail(`severity must be one of ${SEVERITIES.join(", ")}`);
	},
	metadata: any,
};

/** Keys ast-grep reads that a rule file must not hold, and why. */
const BANNED: Readonly<Record<string, string>> = {
	ignores:
		"ignores is not allowed: suppress through metadata.odin.allow [{path, reason}]",
	files: "files is not allowed: scope the rule with the ratchet's paths",
};

const checkTop = (body: Json): void => {
	const banned = Object.keys(body).find((key) => Object.hasOwn(BANNED, key));
	if (banned !== undefined) fail(BANNED[banned] as string);
	rejectUnknown("", body, Object.keys(TOP_KEYS));
	TOP_KEYS.language?.(body.language, "language");
	if (body.rule === undefined) fail("rule must be an object");
	for (const [key, walk] of Object.entries(TOP_KEYS))
		if (body[key] !== undefined) walk(body[key], key);
};

/** The JSON value of `text`, a leading UTF-8 byte order mark (an editor's, which
    JSON.parse rejects and ast-grep reads past) stripped first. */
const jsonOf = (text: string): unknown => {
	try {
		return JSON.parse(text.startsWith("﻿") ? text.slice(1) : text);
	} catch {
		return fail("rule files must be JSON-formatted YAML");
	}
};

/** Checks `body` and reads it as a rule file for the ratchet `id`. */
const ruleOf = (body: unknown, id: string): RuleFile => {
	if (!isObject(body)) return fail("must be a JSON object");
	rejectRegex(body);
	checkTop(body);
	if (body.id !== id)
		fail(
			`id ${JSON.stringify(body.id)} does not match the ratchet id ${JSON.stringify(id)}`,
		);
	const allow = headerAllow(body.metadata);
	const languageName = body.language as string;
	return {
		id,
		language: LANGUAGES.get(languageName.toLowerCase()) ?? null,
		languageName,
		allow,
		body,
	};
};

/** The rule file `text` at `path`, read for the ratchet `id`; throws an Error naming
    the path and the first problem. */
export const parseRuleFile = (
	text: string,
	{ id, path }: { readonly id: string; readonly path: string },
): RuleFile => {
	try {
		return ruleOf(jsonOf(text), id);
	} catch (error) {
		if (error instanceof RuleProblem)
			throw new Error(`${path}: ${error.message}`);
		throw error;
	}
};

/** A file list that matches no file Odin ever exports: it has no extension. */
const NO_FILE = "[.]odin-no-file";

/** The copy of `rule` ast-grep runs, as JSON text: scoped to exactly `scope.files`
    less `scope.ignores` (no file at all when `files` is empty), or unscoped. */
export const compiledRule = (
	rule: RuleFile,
	scope?: {
		readonly files: readonly string[];
		readonly ignores: readonly string[];
	},
): string => {
	if (scope === undefined) return JSON.stringify(rule.body);
	const files = scope.files.length > 0 ? scope.files : [NO_FILE];
	return JSON.stringify({ ...rule.body, files, ignores: scope.ignores });
};
