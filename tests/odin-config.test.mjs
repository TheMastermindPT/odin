// tests/odin-config.test.mjs — skills/_shared/odin-config.mjs, the one strict reader of
// the optional `.odin/config.json` at the repository root. A missing file means the
// zero-config defaults; any other problem (bad JSON, a wrong version, an unknown key, a
// bad runner entry) is thrown naming it, never ignored. Its `runners` entries override
// runner detection (runners.mjs) and can only pick a known runner, never a command.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	isFolder,
	isRatchetId,
	isRootRelative,
	loadOdinConfig,
	matchesGlob,
	OdinConfigError,
	parseOdinConfig,
} from "../skills/_shared/odin-config.mjs";
import { danglingLink } from "./helpers/dangling-link.mjs";

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});
const folderWith = (files) => {
	const root = mkdtempSync(join(tmpdir(), "odin-config-"));
	dirs.push(root);
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	}
	return root;
};

const ENTRY = { match: "web/tests/e2e/**", runner: "playwright", root: "web" };
const json = (value) => JSON.stringify(value);
const DEFAULTS = {
	version: 1,
	runners: [],
	secrets: { allow: [], read_allow: [] },
	seam_fit: {
		max_areas: 3,
		max_modules: 6,
		max_layers: 2,
	},
	review: { cross: null },
	reprove: { shadow: null },
	guidance: { mode: "inline", stale_after: 20, root_stale_after: 5 },
	architecture: { postgres_stats_env: null },
	facts: { shadow: false },
	run: { max_features: 2 },
	ratchets: [],
	maturity: "standard",
	suite: { command: null },
	mutation: { command: null },
};
// The fixed, key-matched example a bad entry's error ends with (never the input).
const RUNNER_EXAMPLE =
	' — example: {"match":"e2e/**","runner":"playwright","root":"."}';
const ALLOW_EXAMPLE =
	' — example: {"path":"tests/fixtures/key.pem","rule_id":"private-key","reason":"<why this is safe>"}';
const READ_EXAMPLE =
	' — example: {"path":".env","reason":"<why reading it is safe>"}';
/** The OdinConfigError message `text` gives. */
const errorOf = (text) => {
	try {
		parseOdinConfig(text);
	} catch (error) {
		expect(error).toBeInstanceOf(OdinConfigError);
		return error.message;
	}
	throw new Error("parsed without an error");
};

describe("config errors say how to fix them", () => {
	it("each example parses as the entry it shows", () => {
		const entry = (example) => JSON.parse(example.replace(" — example: ", ""));
		expect(
			parseOdinConfig(json({ version: 1, runners: [entry(RUNNER_EXAMPLE)] }))
				.runners,
		).toEqual([{ match: "e2e/**", runner: "playwright", root: "" }]);
		expect(
			parseOdinConfig(
				json({
					version: 1,
					secrets: {
						allow: [entry(ALLOW_EXAMPLE)],
						read_allow: [entry(READ_EXAMPLE)],
					},
				}),
			).secrets,
		).toEqual({
			allow: [entry(ALLOW_EXAMPLE)],
			read_allow: [entry(READ_EXAMPLE)],
		});
	});

	it.each([
		[
			json({ version: 1, runner: [] }),
			'.odin/config.json: unknown key "runner"; did you mean "runners"?',
		],
		[
			json({ version: 1, secret: {} }),
			'.odin/config.json: unknown key "secret"; did you mean "secrets"?',
		],
		[
			json({
				version: 1,
				runners: [{ match: "x/**", runner: "vitest", roots: "." }],
			}),
			`.odin/config.json: runners[0]: unknown key "roots"; did you mean "root"?${RUNNER_EXAMPLE}`,
		],
	])(
		"outside secrets, a near-miss key %s is named with its fix",
		(text, message) => {
			expect(errorOf(text)).toBe(message);
		},
	);

	it.each([
		[
			{ alow: [] },
			'.odin/config.json: secrets: unknown key; did you mean "allow"?',
			"alow",
		],
		[
			{ read_alow: [] },
			'.odin/config.json: secrets: unknown key; did you mean "read_allow"?',
			"read_alow",
		],
		[
			{ allow: [{ path: "a", ruleid: "private-key", reason: "x" }] },
			`.odin/config.json: secrets.allow[0]: unknown key; did you mean "rule_id"?${ALLOW_EXAMPLE}`,
			"ruleid",
		],
		[
			{ read_allow: [{ paht: ".env", reason: "x" }] },
			`.odin/config.json: secrets.read_allow[0]: unknown key; did you mean "path"?${READ_EXAMPLE}`,
			"paht",
		],
	])(
		"inside secrets, a near-miss key %j is never quoted",
		(secrets, message, key) => {
			const problem = errorOf(json({ version: 1, secrets }));
			expect(problem).toBe(message);
			expect(problem).not.toContain(`"${key}"`);
		},
	);

	it("a key more than 2 edits from every known key gets no hint", () => {
		expect(errorOf(json({ version: 1, reviewers: {} }))).not.toContain(
			"did you mean",
		);
		expect(
			errorOf(json({ version: 1, secrets: { extra_rules: [] } })),
		).not.toContain("did you mean");
	});

	// OB2 B: the hint names one key or none.
	it("an equal-distance tie between two known keys gets no hint", () => {
		// "max__arers" is 2 edits from both max_areas and max_layers.
		expect(errorOf(json({ version: 1, seam_fit: { max__arers: 1 } }))).toMatch(
			/^\.odin\/config\.json: seam_fit: unknown key "max__arers": it may need a newer Odin /,
		);
	});

	it.each([
		[
			json({ version: 1, RUNNERS: [] }),
			'.odin/config.json: unknown key "RUNNERS"; did you mean "runners"?',
		],
		[
			json({ version: 1, review: { cross: { DRIVER: "agy" } } }),
			'.odin/config.json: review.cross: unknown key "DRIVER"; did you mean "driver"?',
		],
	])("a case-only difference %s is a near miss", (text, message) => {
		expect(errorOf(text).startsWith(message)).toBe(true);
	});

	it("a case-only difference inside secrets is hinted, never quoted", () => {
		const problem = errorOf(
			json({
				version: 1,
				secrets: {
					allow: [{ path: "a", RULE_ID: "private-key", reason: "x" }],
				},
			}),
		);
		expect(problem).toBe(
			`.odin/config.json: secrets.allow[0]: unknown key; did you mean "rule_id"?${ALLOW_EXAMPLE}`,
		);
		expect(problem).not.toContain("RULE_ID");
	});

	it("a key longer than 64 characters gets no hint, in or out of secrets", () => {
		const long = `runners${"s".repeat(58)}`;
		expect(long.length).toBe(65);
		expect(errorOf(json({ version: 1, [long]: [] }))).toBe(
			`.odin/config.json: unknown key ${JSON.stringify(long)}: it may need a newer Odin`,
		);
		const secretLong = `rule_id${"x".repeat(58)}`;
		expect(
			errorOf(
				json({
					version: 1,
					secrets: { allow: [{ path: "a", [secretLong]: 1, reason: "x" }] },
				}),
			),
		).toBe(
			`.odin/config.json: secrets.allow[0]: unknown key (only path, rule_id and reason are known)${ALLOW_EXAMPLE}`,
		);
	});
});

describe("parseOdinConfig", () => {
	it("reads version 1 with its runner entries; runners may be left out", () => {
		expect(parseOdinConfig(json({ version: 1, runners: [ENTRY] }))).toEqual({
			...DEFAULTS,
			runners: [ENTRY],
		});
		expect(parseOdinConfig(json({ version: 1 }))).toEqual(DEFAULTS);
		expect(
			parseOdinConfig(json({ version: 1, runners: [{ ...ENTRY, root: "." }] }))
				.runners[0].root,
		).toBe("");
		// W4f B: jest is a runner an entry may name.
		const jest = { ...ENTRY, runner: "jest" };
		expect(
			parseOdinConfig(json({ version: 1, runners: [jest] })).runners,
		).toEqual([jest]);
	});

	it.each([
		["{ not json", /^\.odin\/config\.json: not valid JSON \(/],
		["[1]", ".odin/config.json: must be a JSON object"],
		[json({}), '.odin/config.json: "version" is required (1)'],
		[json({ version: 2 }), '.odin/config.json: "version" must be 1, got 2'],
		[json({ version: "1" }), '.odin/config.json: "version" must be 1, got "1"'],
		[
			json({ version: 1, reviewers: {} }),
			'.odin/config.json: unknown key "reviewers": it may need a newer Odin',
		],
		[
			json({ version: 1, runners: {} }),
			'.odin/config.json: "runners" must be a list',
		],
		[
			json({ version: 1, runners: ["web"] }),
			`.odin/config.json: runners[0] must be an object${RUNNER_EXAMPLE}`,
		],
		[
			json({ version: 1, runners: [{ ...ENTRY, command: "rm -rf /" }] }),
			'.odin/config.json: runners[0]: unknown key "command": it may need a newer Odin' +
				RUNNER_EXAMPLE,
		],
		[
			json({ version: 1, runners: [{ ...ENTRY, runner: "cypress" }] }),
			'.odin/config.json: runners[0].runner must be one of vitest, playwright, pytest, jest, got "cypress"' +
				RUNNER_EXAMPLE,
		],
		[
			json({ version: 1, runners: [{ runner: "vitest", root: "." }] }),
			'.odin/config.json: runners[0].match must be a glob from the repository root (*, ** and ? only), like "web/tests/e2e/**"' +
				RUNNER_EXAMPLE,
		],
		[
			json({ version: 1, runners: [{ ...ENTRY, match: "/abs/**" }] }),
			'.odin/config.json: runners[0].match must be a glob from the repository root (*, ** and ? only), like "web/tests/e2e/**"' +
				RUNNER_EXAMPLE,
		],
		[
			json({ version: 1, runners: [{ ...ENTRY, match: "web/{a,b}/**" }] }),
			'.odin/config.json: runners[0].match must be a glob from the repository root (*, ** and ? only), like "web/tests/e2e/**"' +
				RUNNER_EXAMPLE,
		],
		[
			json({ version: 1, runners: [{ match: "x/**", runner: "vitest" }] }),
			'.odin/config.json: runners[0].root must be a folder from the repository root ("." for the root)' +
				RUNNER_EXAMPLE,
		],
		[
			json({ version: 1, runners: [{ ...ENTRY, root: "../web" }] }),
			'.odin/config.json: runners[0].root must be a folder from the repository root ("." for the root)' +
				RUNNER_EXAMPLE,
		],
	])("%s is an error naming the problem", (text, message) => {
		let thrown;
		try {
			parseOdinConfig(text);
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toBeInstanceOf(OdinConfigError);
		if (typeof message === "string") expect(thrown.message).toBe(message);
		else expect(thrown.message).toMatch(message);
	});
});

// OB2 A: an editor's `"$schema"` pointer is allowed at the top and ignored.
describe("parseOdinConfig $schema", () => {
	it("a string schema pointer at the top level is accepted and left out of the config", () => {
		expect(
			parseOdinConfig(json({ $schema: "./config.schema.json", version: 1 })),
		).toEqual(DEFAULTS);
	});

	it.each([1, null, true, {}, []])(
		"a schema pointer of %j is an error",
		(value) => {
			expect(errorOf(json({ $schema: value, version: 1 }))).toBe(
				`.odin/config.json: "$schema" must be a text, got ${JSON.stringify(value)}`,
			);
		},
	);

	it.each([
		[
			{ runners: [{ ...ENTRY, $schema: "x" }] },
			/^\.odin\/config\.json: runners\[0\]: unknown key "\$schema"/,
		],
		[
			{ seam_fit: { $schema: "x" } },
			/^\.odin\/config\.json: seam_fit: unknown key "\$schema"/,
		],
		[
			{ review: { $schema: "x" } },
			/^\.odin\/config\.json: review: unknown key "\$schema"/,
		],
		[
			{ review: { cross: { driver: "agy", $schema: "x" } } },
			/^\.odin\/config\.json: review\.cross: unknown key "\$schema"/,
		],
		[
			{ guidance: { $schema: "x" } },
			/^\.odin\/config\.json: guidance: unknown key "\$schema"/,
		],
		[
			{ secrets: { $schema: "x" } },
			/^\.odin\/config\.json: secrets: unknown key/,
		],
	])(
		"a schema pointer below the top level (%j) is an unknown key",
		(body, message) => {
			expect(errorOf(json({ version: 1, ...body }))).toMatch(message);
		},
	);
});

describe("parseOdinConfig secrets", () => {
	const ALLOW = { path: "fixtures/**", rule_id: "private-key", reason: "test" };
	const withAllow = (allow) => json({ version: 1, secrets: { allow } });
	const problemOf = (text) => {
		try {
			parseOdinConfig(text);
		} catch (error) {
			expect(error).toBeInstanceOf(OdinConfigError);
			return error.message;
		}
		throw new Error("parsed without an error");
	};

	it("reads the allow entries, each reason trimmed; allow may be left out", () => {
		expect(
			parseOdinConfig(withAllow([{ ...ALLOW, reason: "  test  " }])).secrets,
		).toEqual({ allow: [ALLOW], read_allow: [] });
		expect(parseOdinConfig(json({ version: 1, secrets: {} })).secrets).toEqual({
			allow: [],
			read_allow: [],
		});
	});

	it.each([
		[json({ version: 1, secrets: [] }), "secrets must be an object"],
		[
			json({ version: 1, secrets: { extra_rules: [] } }),
			"secrets: unknown key (only allow and read_allow are known)",
		],
		[
			json({ version: 1, secrets: { allow: {} } }),
			"secrets.allow must be a list",
		],
		[withAllow(["x"]), `secrets.allow[0] must be an object${ALLOW_EXAMPLE}`],
		[
			withAllow([{ ...ALLOW, note: "x" }]),
			"secrets.allow[0]: unknown key (only path, rule_id and reason are known)" +
				ALLOW_EXAMPLE,
		],
		[
			withAllow([{ ...ALLOW, path: "/abs/**" }]),
			"secrets.allow[0].path must be a glob from the repository root (*, ** and ? only)" +
				ALLOW_EXAMPLE,
		],
		[
			withAllow([{ ...ALLOW, rule_id: "privat-key" }]),
			"secrets.allow[0].rule_id must be a built-in rule that can be allowed (unreadable and too-large never can)" +
				ALLOW_EXAMPLE,
		],
		[
			withAllow([{ ...ALLOW, rule_id: "unreadable" }]),
			"secrets.allow[0].rule_id must be a built-in rule that can be allowed (unreadable and too-large never can)" +
				ALLOW_EXAMPLE,
		],
		[
			withAllow([{ ...ALLOW, rule_id: "too-large" }]),
			"secrets.allow[0].rule_id must be a built-in rule that can be allowed (unreadable and too-large never can)" +
				ALLOW_EXAMPLE,
		],
		[
			withAllow([{ ...ALLOW, reason: " \t " }]),
			`secrets.allow[0].reason must be a non-empty text${ALLOW_EXAMPLE}`,
		],
		[
			withAllow([{ path: "a", rule_id: "private-key" }]),
			`secrets.allow[0].reason must be a non-empty text${ALLOW_EXAMPLE}`,
		],
	])("%s is an error that echoes no value", (text, problem) => {
		expect(problemOf(text)).toBe(`.odin/config.json: ${problem}`);
	});

	it("a secret pasted into a bad entry, a key, or broken JSON is not echoed", () => {
		const token = ["gh", "p_", "q".repeat(36)].join("");
		for (const text of [
			withAllow([{ path: token, rule_id: token, reason: token }]),
			withAllow([{ ...ALLOW, [token]: 1 }]),
			json({ version: 1, secrets: { [token]: 1 } }),
			`{ "version": 1, "secrets": ${token} }`,
			`{ "version": 1, "secrets": "${token}`,
		])
			expect(problemOf(text)).not.toContain("qqqq");
	});
});

describe("parseOdinConfig secrets.read_allow", () => {
	const READ = { path: ".env", reason: "local dev values" };
	const withRead = (read_allow) =>
		json({ version: 1, secrets: { read_allow } });
	const problemOf = (text) => {
		try {
			parseOdinConfig(text);
		} catch (error) {
			expect(error).toBeInstanceOf(OdinConfigError);
			return error.message;
		}
		throw new Error("parsed without an error");
	};

	it("reads the read_allow entries next to allow, each reason trimmed", () => {
		expect(
			parseOdinConfig(
				json({
					version: 1,
					secrets: {
						allow: [],
						read_allow: [READ, { path: "config/**", reason: " x " }],
					},
				}),
			).secrets,
		).toEqual({
			allow: [],
			read_allow: [READ, { path: "config/**", reason: "x" }],
		});
	});

	it.each([
		[
			json({ version: 1, secrets: { read_allow: {} } }),
			"secrets.read_allow must be a list",
		],
		[withRead(["x"]), `secrets.read_allow[0] must be an object${READ_EXAMPLE}`],
		[
			withRead([{ ...READ, rule_id: "private-key" }]),
			"secrets.read_allow[0]: unknown key (only path and reason are known)" +
				READ_EXAMPLE,
		],
		[
			withRead([{ ...READ, path: "/abs/.env" }]),
			"secrets.read_allow[0].path must be a glob from the repository root (*, ** and ? only)" +
				READ_EXAMPLE,
		],
		[
			withRead([{ ...READ, path: "../.env" }]),
			"secrets.read_allow[0].path must be a glob from the repository root (*, ** and ? only)" +
				READ_EXAMPLE,
		],
		[
			withRead([{ ...READ, reason: "  " }]),
			`secrets.read_allow[0].reason must be a non-empty text${READ_EXAMPLE}`,
		],
		[
			withRead([{ path: ".env" }]),
			`secrets.read_allow[0].reason must be a non-empty text${READ_EXAMPLE}`,
		],
	])("%s is an error that echoes no value", (text, problem) => {
		expect(problemOf(text)).toBe(`.odin/config.json: ${problem}`);
	});

	it("a secret pasted into a read_allow entry is not echoed", () => {
		const token = ["gh", "p_", "q".repeat(36)].join("");
		for (const text of [
			withRead([{ path: token, reason: 3 }]),
			withRead([{ ...READ, [token]: 1 }]),
			withRead([{ path: `/${token}`, reason: token }]),
		])
			expect(problemOf(text)).not.toContain("qqqq");
	});
});

describe("parseOdinConfig seam_fit", () => {
	const SEAM_EXAMPLE =
		' — example: {"max_areas":3,"max_modules":6,"max_layers":2}';
	const withSeam = (seam_fit) => json({ version: 1, seam_fit });

	it("each key is optional, defaults 3, 6, 2, and 0 is a valid threshold", () => {
		expect(parseOdinConfig(json({ version: 1 })).seam_fit).toEqual(
			DEFAULTS.seam_fit,
		);
		expect(
			parseOdinConfig(withSeam({ max_modules: 0, max_layers: 7 })).seam_fit,
		).toEqual({
			max_areas: 3,
			max_modules: 0,
			max_layers: 7,
		});
		expect(
			parseOdinConfig(
				json({
					version: 1,
					seam_fit: JSON.parse(SEAM_EXAMPLE.replace(" — example: ", "")),
				}),
			).seam_fit,
		).toEqual(DEFAULTS.seam_fit);
	});

	it.each([
		[
			json({ version: 1, seam_fit: [] }),
			`seam_fit must be an object${SEAM_EXAMPLE}`,
		],
		[
			withSeam({ max_area: 3 }),
			`seam_fit: unknown key "max_area"; did you mean "max_areas"?${SEAM_EXAMPLE}`,
		],
		[
			withSeam({ colour: 3 }),
			`seam_fit: unknown key "colour": it may need a newer Odin${SEAM_EXAMPLE}`,
		],
		[
			withSeam({ max_ripple_misses: 2 }),
			`seam_fit: unknown key "max_ripple_misses": it may need a newer Odin${SEAM_EXAMPLE}`,
		],
		...[-1, 1.5, "2", null, true].map((value) => [
			withSeam({ max_layers: value }),
			`seam_fit.max_layers must be a non-negative integer, got ${JSON.stringify(value)}${SEAM_EXAMPLE}`,
		]),
	])("%s is an error with the fixed example", (text, problem) => {
		expect(errorOf(text)).toBe(`.odin/config.json: ${problem}`);
	});

	it("a near-miss top-level key is named with its fix", () => {
		expect(errorOf(json({ version: 1, seamfit: {} }))).toBe(
			'.odin/config.json: unknown key "seamfit"; did you mean "seam_fit"?',
		);
	});
});

// pin 11: `guidance` — how guidance files are written (mode) and when they read as
// stale (stale_after for a folder, root_stale_after for the root), each optional.
describe("parseOdinConfig guidance", () => {
	const GUIDANCE_EXAMPLE =
		' — example: {"mode":"inline","stale_after":20,"root_stale_after":5}';
	const withGuidance = (guidance) => json({ version: 1, guidance });

	it("each key is optional, defaults inline, 20 and 5; the example reads as the defaults", () => {
		expect(parseOdinConfig(json({ version: 1 })).guidance).toEqual(
			DEFAULTS.guidance,
		);
		expect(
			parseOdinConfig(withGuidance({ mode: "shadow", stale_after: 1 }))
				.guidance,
		).toEqual({ mode: "shadow", stale_after: 1, root_stale_after: 5 });
		expect(
			parseOdinConfig(
				withGuidance(JSON.parse(GUIDANCE_EXAMPLE.replace(" — example: ", ""))),
			).guidance,
		).toEqual(DEFAULTS.guidance);
	});

	it.each([
		[
			json({ version: 1, guidance: [] }),
			`guidance must be an object${GUIDANCE_EXAMPLE}`,
		],
		[
			withGuidance({ stale_afte: 3 }),
			`guidance: unknown key "stale_afte"; did you mean "stale_after"?${GUIDANCE_EXAMPLE}`,
		],
		[
			withGuidance({ colour: 3 }),
			`guidance: unknown key "colour": it may need a newer Odin${GUIDANCE_EXAMPLE}`,
		],
		[
			withGuidance({ mode: "both" }),
			`guidance.mode must be one of inline, shadow, got "both"${GUIDANCE_EXAMPLE}`,
		],
		...[0, -1, 1.5, "20", null].flatMap((value) =>
			["stale_after", "root_stale_after"].map((key) => [
				withGuidance({ [key]: value }),
				`guidance.${key} must be an integer of 1 or more, got ${JSON.stringify(value)}${GUIDANCE_EXAMPLE}`,
			]),
		),
	])("%s is an error with the fixed example", (text, problem) => {
		expect(errorOf(text)).toBe(`.odin/config.json: ${problem}`);
	});

	it("a near-miss top-level key is named with its fix", () => {
		expect(errorOf(json({ version: 1, guidence: {} }))).toBe(
			'.odin/config.json: unknown key "guidence"; did you mean "guidance"?',
		);
	});
});

describe("parseOdinConfig reprove", () => {
	const REPROVE_EXAMPLE = ' — example: {"shadow":"two-sided"}';
	const withReprove = (reprove) => json({ version: 1, reprove });

	it("reprove.shadow is off (null) when left out, and two-sided when given", () => {
		expect(parseOdinConfig(json({ version: 1 })).reprove).toEqual({
			shadow: null,
		});
		expect(parseOdinConfig(withReprove({})).reprove).toEqual({ shadow: null });
		expect(
			parseOdinConfig(withReprove({ shadow: "two-sided" })).reprove,
		).toEqual({ shadow: "two-sided" });
	});

	it.each([
		[withReprove([]), `reprove must be an object${REPROVE_EXAMPLE}`],
		[
			withReprove({ shadow: "on" }),
			`reprove.shadow must be two-sided, got "on"${REPROVE_EXAMPLE}`,
		],
		[
			withReprove({ shadow: true }),
			`reprove.shadow must be two-sided, got true${REPROVE_EXAMPLE}`,
		],
		[
			withReprove({ shadw: "two-sided" }),
			`reprove: unknown key "shadw"; did you mean "shadow"?${REPROVE_EXAMPLE}`,
		],
	])("%s is an error, never silently off", (text, problem) => {
		expect(errorOf(text)).toBe(`.odin/config.json: ${problem}`);
	});
});

describe("parseOdinConfig review", () => {
	const REVIEW_EXAMPLE =
		' — example: {"cross":{"driver":"auto","model":"<model>","effort":"high"}}';
	const withReview = (review) => json({ version: 1, review });

	it("review.cross is off (null) when left out, and read when given", () => {
		expect(parseOdinConfig(json({ version: 1 })).review).toEqual({
			cross: null,
		});
		expect(parseOdinConfig(withReview({})).review).toEqual({ cross: null });
		expect(
			parseOdinConfig(withReview({ cross: { driver: "agy" } })).review,
		).toEqual({ cross: { driver: "agy" } });
		expect(
			parseOdinConfig(
				withReview(JSON.parse(REVIEW_EXAMPLE.replace(" — example: ", ""))),
			).review,
		).toEqual({ cross: { driver: "auto", model: "<model>", effort: "high" } });
	});

	it("the old review.peer key is unknown, never read as review.cross", () => {
		expect(errorOf(withReview({ peer: { driver: "agy" } }))).toMatch(
			/^\.odin\/config\.json: review: unknown key "peer"/,
		);
	});

	it.each([
		[withReview([]), `review must be an object${REVIEW_EXAMPLE}`],
		[
			withReview({ crosss: {} }),
			`review: unknown key "crosss"; did you mean "cross"?${REVIEW_EXAMPLE}`,
		],
		[
			withReview({ cross: 1 }),
			`review.cross must be an object${REVIEW_EXAMPLE}`,
		],
		[
			withReview({ cross: { drivr: "agy" } }),
			`review.cross: unknown key "drivr"; did you mean "driver"?${REVIEW_EXAMPLE}`,
		],
		[
			withReview({ cross: {} }),
			`review.cross.driver must be one of auto, agy, got undefined${REVIEW_EXAMPLE}`,
		],
		[
			withReview({ cross: { driver: "codex" } }),
			`review.cross.driver must be one of auto, agy, got "codex"${REVIEW_EXAMPLE}`,
		],
		[
			withReview({ cross: { driver: "agy", model: "" } }),
			`review.cross.model must be a non-empty text${REVIEW_EXAMPLE}`,
		],
		[
			withReview({ cross: { driver: "agy", effort: "huge" } }),
			`review.cross.effort must be one of low, medium, high, xhigh, max, got "huge"${REVIEW_EXAMPLE}`,
		],
	])("%s is an error with the fixed example", (text, problem) => {
		expect(errorOf(text)).toBe(`.odin/config.json: ${problem}`);
	});

	it("a near-miss top-level key is named with its fix", () => {
		expect(errorOf(json({ version: 1, reviews: {} }))).toBe(
			'.odin/config.json: unknown key "reviews"; did you mean "review"?',
		);
	});
});

// AR A: `architecture.postgres_stats_env` names the environment variable that holds the
// Postgres URL for architectural-review's DB runtime evidence. It is a name, never a
// URL, so its errors never quote the value.
describe("parseOdinConfig architecture", () => {
	const ARCHITECTURE_EXAMPLE =
		' — example: {"postgres_stats_env":"DATABASE_URL"}';
	const withArchitecture = (architecture) => json({ version: 1, architecture });
	const NAME_RULE =
		"architecture.postgres_stats_env must be the name of an environment variable (capital letters, digits and _, like DATABASE_URL), never its value";

	it("postgres_stats_env is null when left out, and read when given", () => {
		expect(parseOdinConfig(json({ version: 1 })).architecture).toEqual({
			postgres_stats_env: null,
		});
		expect(parseOdinConfig(withArchitecture({})).architecture).toEqual({
			postgres_stats_env: null,
		});
		for (const name of ["DATABASE_URL", "_PG", "PG_STATS_2"])
			expect(
				parseOdinConfig(withArchitecture({ postgres_stats_env: name }))
					.architecture,
			).toEqual({ postgres_stats_env: name });
		expect(
			parseOdinConfig(
				withArchitecture(
					JSON.parse(ARCHITECTURE_EXAMPLE.replace(" — example: ", "")),
				),
			).architecture,
		).toEqual({ postgres_stats_env: "DATABASE_URL" });
	});

	it.each([
		[
			withArchitecture([]),
			`architecture must be an object${ARCHITECTURE_EXAMPLE}`,
		],
		[
			withArchitecture({ postgres_stat_env: "DB" }),
			`architecture: unknown key "postgres_stat_env"; did you mean "postgres_stats_env"?${ARCHITECTURE_EXAMPLE}`,
		],
		...["", "database_url", "2DB", "DB-URL", " DB", null, 3, true].map(
			(value) => [
				withArchitecture({ postgres_stats_env: value }),
				`${NAME_RULE}${ARCHITECTURE_EXAMPLE}`,
			],
		),
	])("%s is an error with the fixed example", (text, problem) => {
		expect(errorOf(text)).toBe(`.odin/config.json: ${problem}`);
	});

	it("a connection URL pasted in place of the name is rejected and never echoed", () => {
		const url = "postgres://admin:hunter2@db.example:5432/app";
		const message = errorOf(withArchitecture({ postgres_stats_env: url }));
		expect(message).toBe(
			`.odin/config.json: ${NAME_RULE}${ARCHITECTURE_EXAMPLE}`,
		);
		expect(message).not.toContain("hunter2");
	});

	it("a near-miss top-level key is named with its fix", () => {
		expect(errorOf(json({ version: 1, architectur: {} }))).toBe(
			'.odin/config.json: unknown key "architectur"; did you mean "architecture"?',
		);
	});
});

// `facts.shadow` runs the Python facts adapter beside the scanner (facts/shadow.mjs):
// off when left out, so the run and its output stay as they were.
describe("parseOdinConfig facts", () => {
	const FACTS_EXAMPLE = ' — example: {"shadow":true}';
	const withFacts = (facts) => json({ version: 1, facts });

	it("shadow is false when left out or null, and read when given", () => {
		expect(parseOdinConfig(json({ version: 1 })).facts).toEqual({
			shadow: false,
		});
		expect(parseOdinConfig(withFacts(null)).facts).toEqual({ shadow: false });
		expect(parseOdinConfig(withFacts({})).facts).toEqual({ shadow: false });
		expect(parseOdinConfig(withFacts({ shadow: true })).facts).toEqual({
			shadow: true,
		});
	});

	it.each([
		[withFacts([]), `facts must be an object${FACTS_EXAMPLE}`],
		[
			withFacts({ shadw: true }),
			`facts: unknown key "shadw"; did you mean "shadow"?${FACTS_EXAMPLE}`,
		],
		...["yes", 1, null].map((value) => [
			withFacts({ shadow: value }),
			`facts.shadow must be true or false, got ${JSON.stringify(value)}${FACTS_EXAMPLE}`,
		]),
	])("%s is an error with the fixed example", (text, problem) => {
		expect(errorOf(text)).toBe(`.odin/config.json: ${problem}`);
	});
});

// `run.max_features`: how many features `odin run` moves at once (src/run-limit.ts).
describe("parseOdinConfig run", () => {
	const RUN_EXAMPLE = ' — example: {"max_features":2}';
	const withRun = (run) => json({ version: 1, run });

	it("is 2 when left out, else a whole number from 1 to 4", () => {
		for (const text of [json({ version: 1 }), withRun(null), withRun({})])
			expect(parseOdinConfig(text).run).toEqual({ max_features: 2 });
		for (const max_features of [1, 4])
			expect(parseOdinConfig(withRun({ max_features })).run).toEqual({
				max_features,
			});
	});

	it.each([
		...[0, 5, 2.5, "2", null].map((value) => [
			withRun({ max_features: value }),
			`run.max_features must be a whole number from 1 to 4, got ${JSON.stringify(value)}`,
		]),
		[withRun([]), "run must be an object"],
		[withRun({ max: 2 }), 'run: unknown key "max"'],
	])("%s is an error that says so", (text, problem) => {
		expect(() => parseOdinConfig(text)).toThrow(problem);
		expect(() => parseOdinConfig(text)).toThrow(RUN_EXAMPLE);
	});
});

// W4h A: `maturity` sets the level for what only adds checks or informs (the
// migration checks, the Risk Rollup wording). No safety gate is relaxed by it.
describe("parseOdinConfig maturity (W4h A)", () => {
	const withMaturity = (maturity) => json({ version: 1, maturity });

	it("is standard when left out or null, and read when given", () => {
		expect(parseOdinConfig(json({ version: 1 })).maturity).toBe("standard");
		expect(parseOdinConfig(withMaturity(null)).maturity).toBe("standard");
		for (const level of ["prototype", "standard", "production"])
			expect(parseOdinConfig(withMaturity(level)).maturity).toBe(level);
	});

	it.each(["Production", "prod", "", 3, true, [], {}].map((value) => [value]))(
		"%j is an error naming the levels",
		(value) => {
			expect(errorOf(withMaturity(value))).toBe(
				`.odin/config.json: "maturity" must be one of prototype, standard, production, got ${JSON.stringify(value)}`,
			);
		},
	);

	it("a near-miss top-level key is named with its fix", () => {
		expect(errorOf(json({ version: 1, maturty: "production" }))).toBe(
			'.odin/config.json: unknown key "maturty"; did you mean "maturity"?',
		);
	});
});

describe("parseOdinConfig ratchets (W4g B)", () => {
	const RATCHET_EXAMPLE =
		' — example: {"id":"todo-count","pattern":"TODO","paths":["src/**"]}';
	const RATCHET = { id: "todo", pattern: "TODO", paths: ["src/**"] };
	const withRatchets = (ratchets) => json({ version: 1, ratchets });

	it("is empty when left out; each entry is read with direction down", () => {
		expect(parseOdinConfig(json({ version: 1 })).ratchets).toEqual([]);
		expect(
			parseOdinConfig(
				withRatchets([
					RATCHET,
					{
						id: "any-cast",
						pattern: "re:as\\s+any\\b",
						paths: ["src/**", "lib/*.ts"],
						direction: "down",
					},
				]),
			).ratchets,
		).toEqual([
			{ ...RATCHET, direction: "down" },
			{
				id: "any-cast",
				pattern: "re:as\\s+any\\b",
				paths: ["src/**", "lib/*.ts"],
				direction: "down",
			},
		]);
	});

	it.each([
		[withRatchets({}), '"ratchets" must be a list'],
		[withRatchets([3]), `ratchets[0] must be an object${RATCHET_EXAMPLE}`],
		[
			withRatchets([{ ...RATCHET, pattrn: "x" }]),
			`ratchets[0]: unknown key "pattrn"; did you mean "pattern"?${RATCHET_EXAMPLE}`,
		],
		...["", "has space", "-lead", "x".repeat(65), 3].map((id) => [
			withRatchets([{ ...RATCHET, id }]),
			`ratchets[0].id must be a short name (letters, digits, ., _ and -, at most 64, starting with a letter or digit)${RATCHET_EXAMPLE}`,
		]),
		...["", "re:", 3].map((pattern) => [
			withRatchets([{ ...RATCHET, pattern }]),
			`ratchets[0].pattern must be a non-empty text, or re:<regex>${RATCHET_EXAMPLE}`,
		]),
		[
			withRatchets([{ ...RATCHET, pattern: "re:(" }]),
			`ratchets[0].pattern is not a valid regular expression${RATCHET_EXAMPLE}`,
		],
		...[[], "src/**", ["../x"], ["src/[ab]"], [3]].map((paths) => [
			withRatchets([{ ...RATCHET, paths }]),
			`ratchets[0].paths must be a non-empty list of globs from the repository root (*, ** and ? only)${RATCHET_EXAMPLE}`,
		]),
		[
			withRatchets([{ ...RATCHET, direction: "up" }]),
			`ratchets[0].direction must be down, got "up"${RATCHET_EXAMPLE}`,
		],
		[
			withRatchets([RATCHET, { ...RATCHET, pattern: "FIXME" }]),
			`ratchets[1].id "todo" repeats ratchets[0].id${RATCHET_EXAMPLE}`,
		],
	])("%s is an error with the fixed example", (text, problem) => {
		expect(errorOf(text)).toBe(`.odin/config.json: ${problem}`);
	});

	it("an error never quotes the pattern, which may count a secret", () => {
		const secret = "re:sk_live_hunter2(";
		const message = errorOf(withRatchets([{ ...RATCHET, pattern: secret }]));
		expect(message).not.toContain("hunter2");
	});

	it("a near-miss top-level key is named with its fix", () => {
		expect(errorOf(json({ version: 1, ratchet: [] }))).toBe(
			'.odin/config.json: unknown key "ratchet"; did you mean "ratchets"?',
		);
	});
});

describe("parseOdinConfig rule ratchets (Graduate-to-Rule S1)", () => {
	const RULE_EXAMPLE =
		': example: {"id":"no-eval","rule":".odin/rules/no-eval.yml","paths":["src/**"]}';
	const RULE = { id: "no-eval", rule: ".odin/rules/no-eval.yml" };
	const withRatchets = (ratchets) => json({ version: 1, ratchets });
	const rules = (n) =>
		Array.from({ length: n }, (_, i) => ({
			id: `r${i}`,
			rule: `.odin/rules/r${i}.yml`,
		}));

	it("reads a rule entry, its paths every file when left out", () => {
		expect(
			parseOdinConfig(
				withRatchets([
					RULE,
					{ id: "b", rule: ".odin/rules/b.yaml", paths: ["src/**"] },
				]),
			).ratchets,
		).toEqual([
			{ ...RULE, paths: ["**"], direction: "down" },
			{
				id: "b",
				rule: ".odin/rules/b.yaml",
				paths: ["src/**"],
				direction: "down",
			},
		]);
	});

	it("case 4: fifteen rule entries are read, a sixteenth is rejected at parse", () => {
		expect(parseOdinConfig(withRatchets(rules(15))).ratchets).toHaveLength(15);
		expect(
			errorOf(
				withRatchets([
					...rules(16),
					{ id: "todo", pattern: "TODO", paths: ["src/**"] },
				]),
			),
		).toBe(
			'.odin/config.json: "ratchets" holds 16 rule entries; at most 15 are allowed',
		);
	});

	it.each([
		[
			"both pattern and rule",
			[{ ...RULE, pattern: "x", paths: ["src/**"] }],
			`ratchets[0] has both pattern and rule; give one${RULE_EXAMPLE}`,
		],
		...[
			"../x.yml",
			"/abs/.odin/rules/x.yml",
			"C:/x/.odin/rules/x.yml",
			".odin/rules/../config.json",
			".odin/rules/x.json",
			".odin/rules/tests/x-test.yml",
			".odin/x.yml",
			"src/.odin/rules/x.yml",
			".odin\\rules\\x.yml",
			"",
			3,
		].map((rule) => [
			`a rule path ${JSON.stringify(rule)}`,
			[{ ...RULE, rule }],
			`ratchets[0].rule must be a .yml or .yaml file under .odin/rules/ (not under .odin/rules/tests/)${RULE_EXAMPLE}`,
		]),
		[
			"an unknown key in a rule entry",
			[{ ...RULE, paht: ["x"] }],
			`ratchets[0]: unknown key "paht"; did you mean "paths"?${RULE_EXAMPLE}`,
		],
		[
			"empty rule paths",
			[{ ...RULE, paths: [] }],
			`ratchets[0].paths must be a non-empty list of globs from the repository root (*, ** and ? only)${RULE_EXAMPLE}`,
		],
		[
			"two ids that differ only in case",
			[RULE, { ...RULE, id: "No-Eval", rule: ".odin/rules/No-Eval.yml" }],
			'ratchets[1].id "No-Eval" repeats ratchets[0].id "no-eval" in all but case',
		],
		[
			"a repeated id across kinds",
			[{ id: "no-eval", pattern: "eval", paths: ["src/**"] }, RULE],
			`ratchets[1].id "no-eval" repeats ratchets[0].id — example: {"id":"todo-count","pattern":"TODO","paths":["src/**"]}`,
		],
	])("%s is an error", (_what, ratchets, problem) => {
		expect(errorOf(withRatchets(ratchets))).toBe(
			`.odin/config.json: ${problem}`,
		);
	});
});

describe("loadOdinConfig", () => {
	it("a missing file is the zero-config defaults", () => {
		expect(loadOdinConfig(folderWith({}))).toEqual(DEFAULTS);
	});

	it("reads the file at the root, and a root folder that does not exist is an error", () => {
		const config = json({ version: 1, runners: [ENTRY] });
		expect(
			loadOdinConfig(
				folderWith({ ".odin/config.json": config, "web/package.json": "{}" }),
			).runners,
		).toEqual([ENTRY]);
		expect(() =>
			loadOdinConfig(folderWith({ ".odin/config.json": config })),
		).toThrow(
			`.odin/config.json: runners[0].root web is not a folder${RUNNER_EXAMPLE}`,
		);
	});

	// degrade-distinguishes-broken: a link to a missing file (W2a S4b) or a `.odin` folder
	// link to a missing folder (S4c) is not "no file".
	it.each([
		[
			"a .odin/config.json that is a link to a missing file",
			".odin/config.json",
			"is a link to a missing file",
		],
		[
			"a .odin folder that is a link to a missing folder",
			".odin",
			"folder .odin is a link to a missing folder",
		],
	])("%s is an error, never the defaults", (_name, link, problem, ctx) => {
		const root = folderWith({});
		const why = danglingLink(join(root, ...link.split("/")));
		if (why) ctx.skip(why);
		let thrown;
		try {
			loadOdinConfig(root);
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toBeInstanceOf(OdinConfigError);
		expect(thrown?.message).toBe(`.odin/config.json: ${problem}`);
	});

	it("nothing at .odin is the defaults", () => {
		expect(loadOdinConfig(folderWith({}))).toEqual(DEFAULTS);
	});
});

describe("matchesGlob", () => {
	it.each([
		["web/tests/e2e/**", "web/tests/e2e/a.spec.ts", true],
		["web/tests/e2e/**", "web/tests/e2e/deep/a.spec.ts", true],
		["web/tests/e2e/**", "web/tests/e2ex/a.spec.ts", false],
		["web/**/*.spec.ts", "web/a.spec.ts", true],
		["web/**/*.spec.ts", "web/x/y/a.spec.ts", true],
		["web/*.spec.ts", "web/x/a.spec.ts", false],
		["web/?.spec.ts", "web/a.spec.ts", true],
		["web/a.spec.ts", "web/aXspec.ts", false],
	])("%s against %s is %s", (pattern, path, expected) => {
		expect(matchesGlob(pattern, path)).toBe(expected);
	});
});

describe("isRootRelative / isFolder (shared with odin lessons)", () => {
	it("isRootRelative: a /-separated path from the root that never climbs out", () => {
		for (const path of ["src", "src/a b", "a/.b", ".odin/lessons"])
			expect(isRootRelative(path), path).toBe(true);
		for (const path of [
			"",
			"/src",
			"src/",
			"a//b",
			"C:/x",
			"a\\b",
			"..",
			"a/../b",
			"a/..",
		])
			expect(isRootRelative(path), path).toBe(false);
	});

	it('isFolder: the root "." or a root-relative path, a text only', () => {
		expect(isFolder(".")).toBe(true);
		expect(isFolder("src/x")).toBe(true);
		for (const value of ["../x", "", 7, null])
			expect(isFolder(value), JSON.stringify(value)).toBe(false);
	});
});

describe("isRatchetId (shared with odin lessons)", () => {
	it("a short name: letters, digits, ., _ and -, at most 64, led by a letter or digit", () => {
		for (const id of ["a", "no-fs.in_handlers", "9x", "a".repeat(64)])
			expect(isRatchetId(id), id).toBe(true);
		for (const id of ["", "-a", ".a", "a b", "a/b", "a".repeat(65), 7])
			expect(isRatchetId(id), JSON.stringify(id)).toBe(false);
	});
});

// `suite.command` is the project's full test suite, word for word: only an `odin queue`
// run of exactly this command counts as a full-suite run (`odin suite-proof`).
describe("parseOdinConfig suite", () => {
	const withSuite = (suite) => json({ version: 1, suite });

	it("has no suite command when left out or null, and reads the words given", () => {
		expect(parseOdinConfig(json({ version: 1 })).suite).toEqual({
			command: null,
		});
		expect(parseOdinConfig(withSuite(null)).suite).toEqual({ command: null });
		expect(
			parseOdinConfig(withSuite({ command: ["pnpm", "test"] })).suite,
		).toEqual({ command: ["pnpm", "test"] });
	});

	it.each([
		[[], "suite must be an object"],
		[
			{ comand: ["pnpm"] },
			'suite: unknown key "comand"; did you mean "command"?',
		],
		[
			{ command: "pnpm test" },
			"suite.command must be a list of words — example",
		],
		[{ command: [] }, "suite.command must be a list of words — example"],
		[
			{ command: ["pnpm", ""] },
			"suite.command must be a list of words — example",
		],
		[
			{ command: ["pnpm", 1] },
			"suite.command must be a list of words — example",
		],
		[{ command: ["a", "&&", "b"] }, "suite.command[1] needs a shell"],
	])("%j is an error", (suite, problem) => {
		expect(errorOf(withSuite(suite))).toContain(
			`.odin/config.json: ${problem}`,
		);
	});

	it("a missing file has no suite command", () => {
		expect(loadOdinConfig(folderWith({})).suite).toEqual({ command: null });
	});
});
