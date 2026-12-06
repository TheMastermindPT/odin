// tests/lane.test.mjs — contract tests for the lane classifier core
// skills/_shared/lane.mjs (slice S4-classify-core, D16, of
// .odin/artifacts/designs/2026-10-04_19-05-47_risk-lanes-short-cycles.md).

import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	classifyLane,
	DEFAULT_LANE_THRESHOLDS,
	loadLaneThresholds,
	mergeLane,
} from "../skills/_shared/lane.mjs";

const CONFIG = ".odin-lanes.json";
// The file a repository set up for rpiv holds: read only where CONFIG is absent.
const RPIV_CONFIG = ".rpiv-lanes.json";
const roots = [];
afterEach(() => {
	for (const root of roots.splice(0))
		rmSync(root, { recursive: true, force: true });
});

/** Thresholds loaded from a throwaway repo root holding `config` (omit = no file). */
const loadWith = (config) => {
	const root = mkdtempSync(join(tmpdir(), "odin-lanes-"));
	roots.push(root);
	if (config === DIRECTORY) mkdirSync(join(root, CONFIG));
	else if (config !== undefined) writeFileSync(join(root, CONFIG), config);
	return loadLaneThresholds(root);
};
const DIRECTORY = Symbol("a directory named .odin-lanes.json");

/** Thresholds loaded from a throwaway repo root holding `files` ({ name: text }). */
const loadWithFiles = (files) => {
	const root = mkdtempSync(join(tmpdir(), "odin-lanes-"));
	roots.push(root);
	for (const [name, text] of Object.entries(files))
		writeFileSync(join(root, name), text);
	return loadLaneThresholds(root);
};

/** `count` plain source files `src/f1.ts`… at `+1/-0`. */
const srcFiles = (count, name = (i) => `src/f${i}.ts`) =>
	Array.from({ length: count }, (_, i) => ({
		path: name(i + 1),
		added: 1,
		deleted: 0,
	}));

/** The lane and reasons of a measured change (one slice, hubs measured). */
const classify = (files, extra = {}) => {
	const { lane, reasons } = classifyLane({
		files,
		slices: 1,
		hubs: [],
		...extra,
	});
	return { lane, reasons };
};

describe("lane classifier (S4)", () => {
	it("editing .odin-lanes.json keeps a change out of fast", () => {
		expect(
			classifyLane({
				files: [{ path: ".odin-lanes.json", added: 1, deleted: 1 }],
				slices: 1,
				hubs: [],
			}),
		).toEqual({
			lane: "normal",
			reasons: ["lane config: .odin-lanes.json"],
			diagnostics: [],
		});
		for (const path of ["./.odin-lanes.json", ".\\.odin-lanes.json"]) {
			expect.soft(classify([{ path, added: 1, deleted: 0 }]), path).toEqual({
				lane: "normal",
				reasons: [`lane config: ${path}`],
			});
		}
		for (const path of [
			"sub/.odin-lanes.json",
			"odin-lanes.json",
			".odin-lanes.json.bak",
			"docs/.odin-lanes.json.md",
		]) {
			expect.soft(classify([{ path, added: 1, deleted: 0 }]), path).toEqual({
				lane: "fast",
				reasons: ["within fast limits"],
			});
		}
	});

	it("applies the default size limits at their edges", () => {
		expect(
			classifyLane({
				files: [{ path: "src/a.ts", added: 100, deleted: 50 }],
				slices: 1,
				hubs: [],
			}),
		).toEqual({
			lane: "fast",
			reasons: ["within fast limits"],
			diagnostics: [],
		});
		expect(classify([{ path: "src/a.ts", added: 100, deleted: 51 }])).toEqual({
			lane: "normal",
			reasons: ["lines: 151 > 150"],
		});
		expect(
			classify([{ path: "src/a.ts", added: 1, deleted: 0 }], { slices: 2 }),
		).toEqual({
			lane: "normal",
			reasons: ["slices: 2 > 1"],
		});
		expect(classify(srcFiles(5))).toEqual({
			lane: "fast",
			reasons: ["within fast limits"],
		});
		expect(classify(srcFiles(6))).toEqual({
			lane: "normal",
			reasons: ["files: 6 changed outside tests and fixtures > 5"],
		});
		expect(classify(srcFiles(60))).toEqual({
			lane: "normal",
			reasons: ["files: 60 changed outside tests and fixtures > 5"],
		});
		// No size makes a change more than normal: there is no third lane.
		expect(classify(srcFiles(61))).toEqual({
			lane: "normal",
			reasons: ["files: 61 changed outside tests and fixtures > 5"],
		});
		expect(
			classify([{ path: "src/a.ts", added: 200, deleted: 0 }, ...srcFiles(5)], {
				slices: 2,
			}),
		).toEqual({
			lane: "normal",
			reasons: [
				"slices: 2 > 1",
				"lines: 205 > 150",
				"files: 6 changed outside tests and fixtures > 5",
			],
		});
	});

	// W4a F (#9): the count leaves tests and fixtures out, so it is smaller than the
	// review manifest's; the reason says what it counts instead of reading as a mismatch.
	it("names what the files reason counts: changed files outside tests and fixtures", () => {
		expect(
			classify([...srcFiles(30), ...srcFiles(31, (i) => `src/f${i}.test.ts`)]),
		).toEqual({
			lane: "normal",
			reasons: ["files: 30 changed outside tests and fixtures > 5"],
		});
	});

	it("leaves test files out of the fast limits only", () => {
		const file = (path, added, deleted = 0) => ({ path, added, deleted });
		expect(
			classify([file("src/a.ts", 100), file("tests/a.test.ts", 200)]),
		).toEqual({
			lane: "fast",
			reasons: ["within fast limits"],
		});
		expect(
			classify([file("src/a.ts", 151), file("tests/a.test.ts", 1)]),
		).toEqual({
			lane: "normal",
			reasons: ["lines: 151 > 150"],
		});
		expect(
			classify([...srcFiles(5), ...srcFiles(3, (i) => `src/f${i}.test.ts`)])
				.lane,
		).toBe("fast");
		expect(
			classify([file("tests/fixtures/big.json", 5000), file("src/a.ts", 1)])
				.lane,
		).toBe("fast");
		expect(
			classify([...srcFiles(30), ...srcFiles(31, (i) => `src/f${i}.test.ts`)]),
		).toEqual({
			lane: "normal",
			reasons: ["files: 30 changed outside tests and fixtures > 5"],
		});

		expect(
			classifyLane({ files: [{ path: "src/a.ts" }], slices: 1, hubs: [] }),
		).toEqual({
			lane: "fast",
			reasons: ["within fast limits"],
			diagnostics: ["lines unknown"],
		});
		expect(
			classifyLane({
				files: [file("src/a.ts", 1), { path: "tests/a.test.ts" }],
				slices: 1,
				hubs: [],
			}),
		).toEqual({
			lane: "fast",
			reasons: ["within fast limits"],
			diagnostics: [],
		});
		expect(classifyLane({ files: [file("src/a.ts", 1)], hubs: [] })).toEqual({
			lane: "fast",
			reasons: ["within fast limits"],
			diagnostics: ["slices unknown"],
		});
		// A counted file needs both counts; one uncounted file makes lines unknown.
		for (const files of [
			[{ path: "src/a.ts", added: 200 }],
			[{ path: "src/a.ts", deleted: 200 }],
			[file("src/a.ts", 200), { path: "src/b.ts" }],
		]) {
			expect
				.soft(classifyLane({ files, slices: 1, hubs: [] }).diagnostics)
				.toEqual(["lines unknown"]);
		}
		// S4 revision 1: backslash test and fixture paths stay out of the fast limits.
		for (const path of [
			"tests\\fixtures\\big.json",
			"src\\test\\resources\\data.json",
		]) {
			expect
				.soft(classify([file(path, 5000), file("src/a.ts", 1)]).lane, path)
				.toBe("fast");
		}
	});

	it("keeps each certain file kind out of fast, and never reads words in a name", () => {
		const one = (path, extra) =>
			classify([{ path, added: 1, deleted: 0 }], extra);
		const cases = [
			["db/migrations/001.sql", "normal", ["migration: db/migrations/001.sql"]],
			[
				".github/workflows/ci.yml",
				"normal",
				["ci config: .github/workflows/ci.yml"],
			],
			["Dockerfile", "normal", ["container file: Dockerfile"]],
			[".env", "normal", ["env file: .env"]],
			["package.json", "normal", ["manifest: package.json"]],
			["pnpm-lock.yaml", "normal", ["manifest: pnpm-lock.yaml"]],
			// Words in a file name say nothing about the change: the developer
			// confirms whether a small change is really fast.
			["src/auth/login.ts", "fast", ["within fast limits"]],
			["src/authToken.ts", "fast", ["within fast limits"]],
			["src/payment/charge.ts", "fast", ["within fast limits"]],
			// W2a S5b: `.prisma` is an extension, not a word, so it now counts
			// (the schema-kinds test below); a word-only name still never does.
			["src/schema-utils.ts", "fast", ["within fast limits"]],
		];
		for (const [path, lane, reasons] of cases) {
			expect.soft(one(path), path).toEqual({ lane, reasons });
		}

		expect(one("src/core.ts", { hubs: ["src/core.ts"] })).toEqual({
			lane: "normal",
			reasons: ["hub: src/core.ts"],
		});
		expect(one("src\\core.ts", { hubs: ["src/core.ts"] }).lane).toBe("normal");
		expect(one("src/a.ts", { hubs: ["src/core.ts"] }).lane).toBe("fast");
		const plain = {
			files: [{ path: "src/a.ts", added: 1, deleted: 0 }],
			slices: 1,
		};
		expect(classifyLane(plain)).toEqual({
			lane: "fast",
			reasons: ["within fast limits"],
			diagnostics: ["hub signal unavailable"],
		});
		expect(classifyLane({ ...plain, hubs: [] }).diagnostics).toEqual([]);
		expect(
			classify([
				{ path: "src/a.ts", added: 200, deleted: 0 },
				{ path: "package.json", added: 1, deleted: 0 },
			]),
		).toEqual({
			lane: "normal",
			reasons: ["lines: 201 > 150", "manifest: package.json"],
		});

		// S4 revision 1 pins: reason order across files and kinds, and diagnostics order.
		const f1 = (path) => ({ path, added: 1, deleted: 0 });
		expect(classify([f1("src/auth/x.ts"), f1(".env")])).toEqual({
			lane: "normal",
			reasons: ["env file: .env"],
		});
		expect(classify([f1("auth/package.json")])).toEqual({
			lane: "normal",
			reasons: ["manifest: auth/package.json"],
		});
		expect(
			classify([f1("db/migrations/x.sql")], { hubs: ["db/migrations/x.sql"] })
				.reasons,
		).toEqual(["hub: db/migrations/x.sql", "migration: db/migrations/x.sql"]);
		const { diagnostics } = classifyLane(
			{ files: [{ path: "src/a.ts" }] },
			loadWith("{not json"),
		);
		expect(diagnostics).toHaveLength(4);
		expect(diagnostics[0]).toMatch(/^broken config: \.odin-lanes\.json: \S/);
		expect(diagnostics.slice(1)).toEqual([
			"slices unknown",
			"lines unknown",
			"hub signal unavailable",
		]);
	});

	// W2a S5b: schema and API-surface files a name or extension identifies for certain.
	it("keeps each certain schema or API-surface file out of fast, with its reason", () => {
		const one = (path) => classify([{ path, added: 1, deleted: 0 }]);
		const cases = [
			["openapi.yaml", "openapi spec"],
			["api/openapi.yml", "openapi spec"],
			["openapi.json", "openapi spec"],
			["swagger.yaml", "openapi spec"],
			["docs/swagger.yml", "openapi spec"],
			["swagger.json", "openapi spec"],
			["api/users.openapi.yaml", "openapi spec"],
			["api/users.openapi.yml", "openapi spec"],
			["api/users.openapi.json", "openapi spec"],
			["OpenAPI.YAML", "openapi spec"],
			["src/schema.graphql", "graphql schema"],
			["schema.graphql", "graphql schema"],
			["src/queries/user.gql", "graphql schema"],
			["proto/user/v1/user.proto", "protobuf schema"],
			["prisma/schema.prisma", "prisma schema"],
			["prisma/schema/user.prisma", "prisma schema"],
			["schemas/user.avsc", "avro schema"],
			["schemas/user.schema.json", "json schema"],
		];
		for (const [path, kind] of cases) {
			expect
				.soft(one(path), path)
				.toEqual({ lane: "normal", reasons: [`${kind}: ${path}`] });
		}
		// Words in a name are never a kind: only the name or extension above counts.
		for (const path of [
			"src/schema-utils.ts",
			"src/schema.ts",
			"src/openapi-client.ts",
			"src/openapi.ts",
			"docs/swagger-notes.md",
			"src/graphql.ts",
			"src/proto/user.ts",
			"src/prisma.ts",
			"schemas/user.json",
			"src/avsc.ts",
			"openapi.yaml.bak",
			"schema.json",
		]) {
			expect
				.soft(one(path), path)
				.toEqual({ lane: "fast", reasons: ["within fast limits"] });
		}
	});

	// W2a S5b: every `.sql` file is already a migration (source-vocab isMigration),
	// so a schema `.sql` gets that one reason, never a second one.
	it("keeps a .sql file a migration, with exactly one reason", () => {
		for (const path of [
			"db/migrations/001.sql",
			"db/schema.sql",
			"schema.sql",
		]) {
			expect
				.soft(classify([{ path, added: 1, deleted: 0 }]), path)
				.toEqual({ lane: "normal", reasons: [`migration: ${path}`] });
		}
	});

	it("loads lane thresholds and flags a broken config", () => {
		const missing = loadWith(undefined);
		expect(missing).toEqual(DEFAULT_LANE_THRESHOLDS);
		expect(missing).not.toHaveProperty("broken");
		missing.fast.maxLines = 1;
		expect(DEFAULT_LANE_THRESHOLDS.fast.maxLines).toBe(150);

		const longer = loadWith('{"fast":{"maxLines":300}}');
		expect(longer).toEqual({
			fast: { maxSlices: 1, maxLines: 300, maxFiles: 5 },
		});
		const big = {
			files: [{ path: "src/a.ts", added: 200, deleted: 0 }],
			slices: 1,
			hubs: [],
		};
		expect(classifyLane(big, longer).lane).toBe("fast");
		expect(classify(srcFiles(3)).lane).toBe("fast");
		// An older config's `rigorous` group is read and ignored, never broken.
		const legacy = loadWith(
			'{"fast":{"maxLines":300},"rigorous":{"minFiles":3}}',
		);
		expect(legacy).toEqual(longer);
		const three = { files: srcFiles(3), slices: 1, hubs: [] };
		expect(classifyLane(three, legacy).lane).toBe("fast");

		const broken = [
			["{not json", "JSON"],
			["[]", ""],
			['{"fast":5}', "fast"],
			['{"fast":{"maxLine":300}}', "fast.maxLine"],
			['{"speed":{}}', "speed"],
			['{"fast":{"maxLines":-1}}', "fast.maxLines"],
			['{"fast":{"maxLines":1.5}}', "fast.maxLines"],
			['{"fast":{"maxLines":"300"}}', "fast.maxLines"],
			[DIRECTORY, "cannot read"],
			// S4 revision 1 pins.
			["null", ""],
			['{"fast":null}', "fast"],
		];
		for (const [config, named] of broken) {
			const { broken: detail, ...thresholds } = loadWith(config);
			const label = String(config);
			expect.soft(thresholds, label).toEqual(DEFAULT_LANE_THRESHOLDS);
			expect.soft(typeof detail, label).toBe("string");
			expect.soft(detail, label).toContain(named);
		}

		// S4 revision 1: a wrong repository root is a caller bug, not a missing file.
		const root = mkdtempSync(join(tmpdir(), "odin-lanes-"));
		roots.push(root);
		writeFileSync(join(root, "plain.txt"), "x");
		for (const repoRoot of [
			join(root, "does-not-exist"),
			join(root, "plain.txt"),
			undefined,
		]) {
			expect
				.soft(() => loadLaneThresholds(repoRoot), String(repoRoot))
				.toThrow(TypeError);
			expect
				.soft(() => loadLaneThresholds(repoRoot), String(repoRoot))
				.toThrow("repoRoot");
		}

		const bad = loadWith("{not json");
		const fastSized = classifyLane(
			{
				files: [{ path: "src/a.ts", added: 1, deleted: 0 }],
				slices: 1,
				hubs: [],
			},
			bad,
		);
		expect(fastSized.lane).toBe("normal");
		expect(fastSized.reasons).toEqual([
			"within fast limits",
			"broken config: raised to normal",
		]);
		expect(fastSized.diagnostics).toHaveLength(1);
		expect(fastSized.diagnostics[0]).toMatch(
			/^broken config: \.odin-lanes\.json: \S/,
		);
		const six = classifyLane({ files: srcFiles(6), slices: 1, hubs: [] }, bad);
		expect(six).toEqual({
			lane: "normal",
			reasons: ["files: 6 changed outside tests and fixtures > 5"],
			diagnostics: fastSized.diagnostics,
		});
	});

	it("merges lanes without ever lowering, reading an older rigorous as normal", () => {
		expect(mergeLane("rigorous", "fast")).toBe("normal");
		expect(mergeLane("fast", "rigorous")).toBe("normal");
		expect(mergeLane(undefined, "rigorous")).toBe("normal");
		const lanes = ["fast", "normal"];
		for (const [i, previous] of lanes.entries()) {
			for (const [j, next] of lanes.entries()) {
				expect
					.soft(mergeLane(previous, next), `${previous}+${next}`)
					.toBe(lanes[Math.max(i, j)]);
			}
		}
		expect(mergeLane(undefined, "fast")).toBe("fast");
		for (const [previous, next] of [
			["fast", "slow"],
			["slow", "fast"],
			[null, "fast"],
			["normal", undefined],
		]) {
			expect
				.soft(() => mergeLane(previous, next), `${previous}+${next}`)
				.toThrow(TypeError);
		}
	});

	it("rejects malformed input and never calls an empty change fast", () => {
		const empty = {
			lane: "normal",
			reasons: ["no changed files"],
			diagnostics: ["no changed files"],
		};
		expect
			.soft(classifyLane({ files: [], slices: 1, hubs: [] }))
			.toEqual(empty);
		expect.soft(classifyLane({ files: [] })).toEqual(empty);

		const file = (fields) => ({ files: [{ path: "src/a.ts", ...fields }] });
		const malformed = [
			[undefined, "input"],
			[null, "input"],
			[{}, "files"],
			[{ files: "a.ts" }, "files"],
			[{ files: [{}] }, "path"],
			[{ files: [{ path: "" }] }, "path"],
			[file({ added: -1 }), "added"],
			[file({ added: 1.5 }), "added"],
			[file({ deleted: "2" }), "deleted"],
			[{ ...file({}), slices: 0 }, "slices"],
			[{ ...file({}), hubs: "src/a.ts" }, "hubs"],
			[{ ...file({}), hubs: [1] }, "hubs"],
			// S4 revision 1 pins.
			[{ files: ["a.ts"] }, "files"],
			[{ files: [null] }, "files"],
			[{ ...file({}), slices: 1.5 }, "slices"],
		];
		for (const [input, field] of malformed) {
			const label = JSON.stringify(input) ?? "undefined";
			expect.soft(() => classifyLane(input), label).toThrow(TypeError);
			expect.soft(() => classifyLane(input), label).toThrow(field);
		}

		// S4 revision 1 pin: an empty change still reports a broken config.
		const emptyBroken = classifyLane({ files: [] }, loadWith("{not json"));
		expect(emptyBroken.lane).toBe("normal");
		expect(emptyBroken.reasons).toEqual(["no changed files"]);
		expect(emptyBroken.diagnostics).toHaveLength(2);
		expect(emptyBroken.diagnostics[0]).toMatch(/^broken config: /);
		expect(emptyBroken.diagnostics[1]).toBe("no changed files");

		// S4 revision 1: thresholds are validated.
		const valid = {
			files: [{ path: "src/a.ts", added: 10000, deleted: 0 }],
			slices: 1,
			hubs: [],
		};
		const nan = structuredClone(DEFAULT_LANE_THRESHOLDS);
		nan.fast.maxLines = Number.NaN;
		for (const [thresholds, named] of [
			[null, "thresholds"],
			[{}, "thresholds"],
			[{ fast: { maxLines: 300 }, rigorous: { minFiles: 61 } }, "thresholds"],
			[nan, "thresholds.fast.maxLines"],
		]) {
			const label = JSON.stringify(thresholds);
			expect
				.soft(() => classifyLane(valid, thresholds), label)
				.toThrow(TypeError);
			expect.soft(() => classifyLane(valid, thresholds), label).toThrow(named);
		}
	});
	// S5 B41 (D17): the two S4 carry-overs.
	it("treats a dangling config link as broken and rejects a non-string broken", () => {
		const root = mkdtempSync(join(tmpdir(), "odin-lanes-"));
		roots.push(root);
		// A junction needs no privilege on Windows; Node ignores the type elsewhere.
		symlinkSync(join(root, "missing"), join(root, CONFIG), "junction");
		expect.soft(loadLaneThresholds(root)).toEqual({
			...structuredClone(DEFAULT_LANE_THRESHOLDS),
			broken: "dangling link",
		});

		const fastInput = {
			files: [{ path: "src/a.ts", added: 1, deleted: 0 }],
			slices: 1,
			hubs: [],
		};
		const withBroken = (broken) => ({ ...DEFAULT_LANE_THRESHOLDS, broken });
		expect
			.soft(() => classifyLane(fastInput, withBroken(5)))
			.toThrow(TypeError);
		expect
			.soft(() => classifyLane(fastInput, withBroken(5)))
			.toThrow("thresholds.broken");
		expect.soft(classifyLane(fastInput, withBroken("x")).lane).toBe("normal");
	});
});

describe("the rpiv-named lane config fallback", () => {
	const fastInput = {
		files: [{ path: "src/a.ts", added: 1, deleted: 0 }],
		slices: 1,
		hubs: [],
	};
	const tighter = '{"fast":{"maxFiles":1}}';
	const looser = '{"fast":{"maxFiles":9}}';
	const limits = (maxFiles) => ({
		fast: { ...DEFAULT_LANE_THRESHOLDS.fast, maxFiles },
	});

	it("reads .odin-lanes.json alone", () => {
		expect(loadWithFiles({ [CONFIG]: tighter })).toEqual(limits(1));
	});

	it("reads .rpiv-lanes.json where .odin-lanes.json is absent", () => {
		expect(loadWithFiles({ [RPIV_CONFIG]: tighter })).toEqual(limits(1));
	});

	it("prefers .odin-lanes.json when both are present", () => {
		expect
			.soft(loadWithFiles({ [CONFIG]: looser, [RPIV_CONFIG]: tighter }))
			.toEqual(limits(9));
		expect
			.soft(loadWithFiles({ [CONFIG]: tighter, [RPIV_CONFIG]: looser }))
			.toEqual(limits(1));
	});

	it("reports a broken .rpiv-lanes.json as broken, naming it", () => {
		const thresholds = loadWithFiles({ [RPIV_CONFIG]: "{not json" });
		expect
			.soft(thresholds)
			.toMatchObject({ ...limits(5), configFile: RPIV_CONFIG });
		expect.soft(thresholds.broken).toMatch(/^invalid JSON \(.+\)$/);
		const { lane, reasons, diagnostics } = classifyLane(fastInput, thresholds);
		expect.soft(lane).toBe("normal");
		expect.soft(reasons).toContain("broken config: raised to normal");
		expect
			.soft(diagnostics[0])
			.toMatch(/^broken config: \.rpiv-lanes\.json: invalid JSON \(.+\)$/);
	});

	it("never skips a broken .odin-lanes.json for a good .rpiv-lanes.json", () => {
		const thresholds = loadWithFiles({
			[CONFIG]: "{not json",
			[RPIV_CONFIG]: tighter,
		});
		expect.soft(thresholds).not.toHaveProperty("configFile");
		expect.soft(thresholds.fast).toEqual(DEFAULT_LANE_THRESHOLDS.fast);
		expect
			.soft(classifyLane(fastInput, thresholds).diagnostics[0])
			.toMatch(/^broken config: \.odin-lanes\.json: invalid JSON/);
	});

	it("keeps an edit to the root .rpiv-lanes.json out of fast", () => {
		expect
			.soft(classify([{ path: RPIV_CONFIG, added: 1, deleted: 0 }]))
			.toEqual({
				lane: "normal",
				reasons: [`lane config: ${RPIV_CONFIG}`],
			});
		expect
			.soft(
				classify([{ path: `sub/${RPIV_CONFIG}`, added: 1, deleted: 0 }]).lane,
			)
			.toBe("fast");
	});

	it("rejects a configFile that names no lane config file", () => {
		expect(() =>
			classifyLane(fastInput, {
				...limits(5),
				broken: "x",
				configFile: "other.json",
			}),
		).toThrow("thresholds.configFile");
	});
});
