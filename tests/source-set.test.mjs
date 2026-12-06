// tests/source-set.test.mjs — contract tests for the shared source/test vocabulary
// (skills/architectural-review/_helpers/source-set.mjs). Pins the 18-extension UNION
// (the drift fix: mutation.mjs's copy had silently dropped cts/mts) and the
// isSource/isTest classification the AR helpers share.

import { describe, expect, it } from "vitest";
import {
	isFixture,
	isSource,
	isTest,
	isTestTree,
	SOURCE_EXT,
} from "../skills/architectural-review/_helpers/source-set.mjs";

describe("SOURCE_EXT is the 18-extension union", () => {
	it("contains the cts/mts members mutation.mjs had dropped", () => {
		expect(SOURCE_EXT.has("cts")).toBe(true);
		expect(SOURCE_EXT.has("mts")).toBe(true);
	});

	it("is exactly the 18-element union, in declaration order", () => {
		expect(SOURCE_EXT.size).toBe(18);
		expect([...SOURCE_EXT]).toEqual([
			"ts",
			"tsx",
			"js",
			"jsx",
			"mjs",
			"cjs",
			"cts",
			"mts",
			"py",
			"go",
			"rs",
			"java",
			"kt",
			"cs",
			"rb",
			"php",
			"swift",
			"scala",
		]);
	});
});

describe("isSource and isTest classification", () => {
	it("classifies by extension", () => {
		expect(isSource("a/b.tsx")).toBe(true);
		expect(isSource("a/b.py")).toBe(true);
		expect(isSource("dir.v2/README")).toBe(false);
	});

	it("classifies test files by suffix and __tests__ dirs", () => {
		expect(isTest("x/y.test.mjs")).toBe(true);
		expect(isTest("x/__tests__/y.mjs")).toBe(true);
		expect(isTest("x/y.mjs")).toBe(false);
	});
});

describe("isFixture names test-SUPPORT trees, separately from isTest", () => {
	it("matches e2e/fixture/mock directory segments", () => {
		expect(isFixture("lib/e2e/scenarios.ts")).toBe(true);
		expect(isFixture("src/fixtures/user.ts")).toBe(true);
		expect(isFixture("src/__mocks__/db.ts")).toBe(true);
		expect(isFixture("test/testing/harness.ts")).toBe(true);
	});

	it("does not match production paths that merely contain the word", () => {
		expect(isFixture("lib/db/e2eSettings.ts")).toBe(false);
		expect(isFixture("lib/mocking-bird.ts")).toBe(false);
		expect(isFixture("lib/domain/profile.ts")).toBe(false);
	});

	// The split is deliberate: isTest drives metrics' test-theater counts, mutation
	// eligibility and the generated dependency-cruiser exclude. Folding fixture trees into
	// isTest would silently move all three, so the e2e case that motivated isFixture must
	// stay OUTSIDE isTest.
	it("is disjoint from isTest for support trees that no runner executes", () => {
		expect(isTest("lib/e2e/scenarios.ts")).toBe(false);
		expect(isFixture("lib/e2e/scenarios.ts")).toBe(true);
	});
});

describe("isTestTree: anything that exists for tests, for clone classification", () => {
	// slopstop keeps test support as apps/harness/tests/integration/*-fixture.ts: neither
	// isTest nor isFixture sees it, so a production block copied into it ranked as an
	// architecture duplication instead of a test re-implementing production code.
	it("covers test and spec directories and fixture-named files", () => {
		expect(
			isTestTree(
				"apps/harness/tests/integration/project-storage-create-fixture.ts",
			),
		).toBe(true);
		expect(isTestTree("test/helpers/build-user.ts")).toBe(true);
		expect(isTestTree("spec/support/db.rb")).toBe(true);
		expect(isTestTree("src/users.fixture.ts")).toBe(true);
		expect(isTestTree("src/user-fixtures.ts")).toBe(true);
	});

	it("includes everything isTest and isFixture already match", () => {
		expect(isTestTree("x/y.test.mjs")).toBe(true);
		expect(isTestTree("lib/e2e/scenarios.ts")).toBe(true);
	});

	it("does not match production paths that merely contain the word", () => {
		expect(isTestTree("lib/testimonials/card.tsx")).toBe(false);
		expect(isTestTree("src/attest/verify.ts")).toBe(false);
		expect(isTestTree("src/fixtured-layout.ts")).toBe(false);
		expect(isTestTree("lib/domain/profile.ts")).toBe(false);
	});

	// Broader than isTest ON PURPOSE and kept separate: folding `tests/` dirs into isTest
	// would move metrics' test-theater counts, mutation eligibility and the depcruise exclude.
	it("leaves isTest itself unchanged", () => {
		expect(isTest("test/helpers/build-user.ts")).toBe(false);
	});
});
