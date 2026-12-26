// tests/secret-rules.test.mjs — skills/_shared/secret-rules.mjs, the one owner of the
// rules `odin scan` checks a line or a path against. Every fake token is built at run
// time from parts, so no file in the repository holds one literally.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { privateTermPattern } from "../skills/_shared/odin-issue.mjs";
import {
	lineRuleIds,
	pathRuleIds,
	SECRET_RULE_IDS,
	UNCHECKED_RULE_IDS,
} from "../skills/_shared/secret-rules.mjs";

const fake = (...parts) => parts.join("");

/** One fake value per content rule, and the rule it must hit alone. */
const SAMPLES = {
	"private-key": [
		fake("-----BEGIN ", "RSA PRIVATE", " KEY-----"),
		fake("-----BEGIN ", "PRIVATE", " KEY-----"),
		fake("-----BEGIN ", "OPENSSH PRIVATE", " KEY-----"),
	],
	"aws-access-key-id": [
		fake("AK", "IA", "ABCDEFGHIJKLMNOP"),
		fake("AS", "IA", "0123456789ABCDEF"),
	],
	"github-token": [
		fake("gh", "p_", "x".repeat(36)),
		fake("gh", "s_", "Y".repeat(40)),
		fake("github", "_pat_", "e_".repeat(11)),
	],
	"slack-token": [fake("xo", "xb-", "1234567890-abc")],
	"stripe-secret-key": [
		fake("sk", "_live_", "c".repeat(24)),
		fake("rk", "_live_", "C".repeat(30)),
	],
	"anthropic-key": [
		fake("sk-", "ant-", "api03-", "a".repeat(24)),
		fake("sk-", "ant-", "admin01-", "Z_-".repeat(8)),
	],
	"openai-key": [
		fake("sk-", "a".repeat(48)),
		fake("sk-", "proj-", "b".repeat(24)),
	],
	"google-api-key": [fake("AI", "za", "d".repeat(35))],
	"npm-auth-token": [
		fake("//registry.npmjs.org/:_auth", "Token=", "q1w2e3".repeat(4)),
		fake("np", "m_", "A1b2C3".repeat(6)),
	],
};

describe("lineRuleIds on code that only describes a rule", () => {
	it("the rules module's own source matches no rule (a regex is not a token)", () => {
		const own = readFileSync(
			new URL("../skills/_shared/secret-rules.mjs", import.meta.url),
			"utf8",
		);
		const hits = own
			.split(/\r?\n/)
			.flatMap((line, at) => lineRuleIds(line).map((id) => `${at + 1}:${id}`));
		expect(hits).toEqual([]);
	});

	it("an _authToken assignment needs a token-like value", () => {
		expect(lineRuleIds(String.raw`:_authToken=(?!\$\{)[^\s"']+`)).toEqual([]);
		expect(lineRuleIds(":_authToken=${NPM_TOKEN}")).toEqual([]);
		expect(lineRuleIds(':_authToken="${NPM_TOKEN}"')).toEqual([]);
		expect(lineRuleIds(':_authToken=""')).toEqual([]);
		expect(
			lineRuleIds(fake(":_auth", 'Token="', "q1w2e3".repeat(4), '"')),
		).toEqual(["npm-auth-token"]);
	});

	it("an .npmrc _authToken line with spaces or tabs around = still matches", () => {
		const token = "q1w2e3".repeat(4);
		for (const eq of [" = ", "\t=\t", " =", "= "])
			expect(
				lineRuleIds(fake("//registry.npmjs.org/:_auth", "Token", eq, token)),
				JSON.stringify(eq),
			).toEqual(["npm-auth-token"]);
		expect(
			lineRuleIds(fake("//registry.npmjs.org/:_auth", "Token = ${NPM_TOKEN}")),
		).toEqual([]);
	});
});

describe("lineRuleIds", () => {
	it.each(
		Object.entries(SAMPLES).flatMap(([rule, values]) =>
			values.map((value) => [rule, value]),
		),
	)("%s matches its own sample, and nothing else does", (rule, value) => {
		expect(lineRuleIds(`const k = "${value}";`)).toEqual([rule]);
	});

	it("an Anthropic key and a project key never also read as a legacy OpenAI key", () => {
		expect(lineRuleIds(fake("sk-", "ant-", "api03-", "a".repeat(48)))).toEqual([
			"anthropic-key",
		]);
		expect(lineRuleIds(fake("sk-", "proj-", "a".repeat(48)))).toEqual([
			"openai-key",
		]);
	});

	it.each([
		["a token inside a longer word", fake("x", "gh", "p_", "x".repeat(36))],
		["a short GitHub token", fake("gh", "p_", "x".repeat(35))],
		["an AWS id inside a longer id", fake("XAK", "IA", "ABCDEFGHIJKLMNOP")],
		["a test-mode Stripe key", fake("sk", "_test_", "c".repeat(24))],
		["a public key header", fake("-----BEGIN ", "PUBLIC", " KEY-----")],
		["a Google key one character short", fake("AI", "za", "d".repeat(34))],
		["plain prose", "the quick brown fox"],
		[
			"an npm token read from the environment",
			fake("//registry.npmjs.org/:_auth", "Token=${NPM_TOKEN}"),
		],
		["an npm token one character short", fake("np", "m_", "a".repeat(35))],
	])("%s is no finding", (_, line) => {
		expect(lineRuleIds(line)).toEqual([]);
	});

	it("one line with a GitHub token and an AWS key hits both rules", () => {
		const line = `${fake("gh", "p_", "x".repeat(36))} ${fake("AK", "IA", "ABCDEFGHIJKLMNOP")}`;
		expect(lineRuleIds(line).toSorted()).toEqual([
			"aws-access-key-id",
			"github-token",
		]);
	});

	it("a path into a person's home folder is personal-path; a neutral name is not", () => {
		expect(
			lineRuleIds(["see C:", "Users", "alice", "notes"].join("\\")),
		).toEqual(["personal-path"]);
		expect(lineRuleIds(`at ${["", "home", "bob", "x"].join("/")}`)).toEqual([
			"personal-path",
		]);
		expect(lineRuleIds(["C:", "Users", "runneradmin", "x"].join("\\"))).toEqual(
			[],
		);
		expect(lineRuleIds(["", "home", "dev", "x"].join("/"))).toEqual([]);
	});

	// Each path from its parts: this file names no home folder.
	const at = (separator, ...parts) => `see ${parts.join(separator)}`;

	it.each([
		at("/", "C:", "Users", "..."),
		at("\\", "C:", "Users", "...", " and more"),
		`${at("/", "", "home", "...")}, or \`${at("/", "", "home", "..")}\``,
		at("/", "", "home", "runner"),
		`${at("/", "", "home", "runner")}.`,
		`${at("/", "", "home", "runner")}. Then it ends.`,
		at("/", "", "home", "runner", "work", "app"),
		at("/", "", "Users", "runner", "work"),
	])("names no person: %s", (line) => {
		expect(lineRuleIds(line)).toEqual([]);
	});

	it.each([
		at("/", "C:", "Users", "..", "Users", "alice", "x"),
		at("/", "", "home", ".", "alice", "x"),
		at("/", "", "home", "...", "alice"),
		at("\\", "C:", "Users", "...", "alice"),
		at("\\\\", "C:", "Users", "...", "alice"),
		at("\\", "C:", "Users", "X. Lee", "x"),
		at("\\", "C:", "Users", "Runner Smith", "x"),
		at("\\", "C:", "Users", "Runner Smith"),
		at("\\", "C:", "Users", "runner"),
		at("/", "/c", "Users", "runner Smith"),
		at("/", "", "Users", "Runner"),
		at("/", "", "Users", "runner smith", "x"),
		at("/", "", "home", "runner", "..", "alice"),
		at("/", "", "home", "runner", "work", "..", "..", "alice"),
		at("/", "", "home", "runner.", "x"),
		at("/", "", "home", "runner.lee"),
		at("/", "", "home", "runners"),
		at("/", "", "home", "bob."),
	])("still names a person: %s", (line) => {
		expect(lineRuleIds(line)).toEqual(["personal-path"]);
	});

	it("a private term matches in any case, its regex characters taken literally", () => {
		const terms = [privateTermPattern("Acme.Corp+")];
		expect(lineRuleIds("ship to acme.corp+ today", terms)).toEqual([
			"private-term",
		]);
		expect(lineRuleIds("ship to acmeXcorp+ today", terms)).toEqual([]);
		// a global pattern never skips a later line (no lastIndex carried over)
		expect(lineRuleIds("ACME.CORP+", terms)).toEqual(["private-term"]);
		expect(lineRuleIds("ACME.CORP+", terms)).toEqual(["private-term"]);
	});
});

describe("pathRuleIds", () => {
	it.each([".env", ".env.local", "config/app.env", "deep/.env.production"])(
		"%s is a tracked env file",
		(path) => {
			expect(pathRuleIds(path)).toEqual(["tracked-env-file"]);
		},
	);

	it.each([
		".env.example",
		".env.dist",
		".env.local.dist",
		"app.env.example",
		"app.env.dist",
		"src/environment.ts",
	])("%s is not", (path) => {
		expect(pathRuleIds(path)).toEqual([]);
	});
});

describe("rule ids", () => {
	it("lists every built-in rule once; unreadable and too-large are kept apart", () => {
		expect(SECRET_RULE_IDS.toSorted()).toEqual(
			[
				...Object.keys(SAMPLES),
				"tracked-env-file",
				"personal-path",
				"private-term",
				"spike-marker",
				"lockfile-drift",
				"vulnerable-dependency",
			].toSorted(),
		);
		expect(UNCHECKED_RULE_IDS).toEqual(["unreadable", "too-large"]);
		expect(SECRET_RULE_IDS.some((id) => UNCHECKED_RULE_IDS.includes(id))).toBe(
			false,
		);
	});
});
