// tests/smoke-copied-plugin.test.mjs — the pieces of scripts/dev/smoke-copied-plugin.mjs
// that decide what a copied plugin (no node_modules) can load. CI runs the whole check
// (`pnpm smoke:copied`); here it would need a folder with no node_modules above it.

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	bareImports,
	missingCommands,
	nodeModulesAbove,
	OPTIONAL_PACKAGES,
	REQUIRED_COMMANDS,
} from "../scripts/dev/smoke-copied-plugin.mjs";

describe("bareImports", () => {
	it("finds every package a module imports, in every form", () => {
		const source = [
			'import a from "cross-spawn";',
			'import { x } from "./y.mjs";',
			'import fs from "node:fs";',
			'import path from "path";',
			'export { b } from "@scope/pkg/sub";',
			'import "side-effect";',
			'const t = require("ts-morph");',
			'const u = await import("dyn-pkg");',
		].join("\n");
		expect(bareImports(source)).toEqual([
			"cross-spawn",
			"@scope/pkg",
			"side-effect",
			"dyn-pkg",
			"ts-morph",
		]);
	});

	it("does not read the word import inside a string as an import", () => {
		expect(bareImports('const s = "import";\nconst t = x === "y";\n')).toEqual(
			[],
		);
	});

	it("allows only documented optional packages", () => {
		expect(Object.keys(OPTIONAL_PACKAGES)).toEqual(["ts-morph"]);
	});
});

describe("nodeModulesAbove", () => {
	it("finds a node_modules folder at or above a folder, and null without one", () => {
		const top = mkdtempSync(join(tmpdir(), "odin-nm-above-"));
		try {
			const deep = join(top, "a", "b");
			mkdirSync(deep, { recursive: true });
			const found = nodeModulesAbove(deep);
			mkdirSync(join(top, "a", "node_modules"));
			expect(nodeModulesAbove(deep)).toBe(join(top, "a"));
			// Above the temp folder there may be one (a home folder often has it).
			expect(found === null || !found.startsWith(top)).toBe(true);
		} finally {
			rmSync(top, { recursive: true, force: true });
		}
	});
});

describe("missingCommands", () => {
	it("names each command the smoke must reach that odin --help does not list", () => {
		expect(REQUIRED_COMMANDS).toEqual(
			expect.arrayContaining([
				"preflight",
				"reprove-red",
				"doctor",
				"stats",
				"status",
				"scan",
				"cross",
				"glossary",
			]),
		);
		expect(REQUIRED_COMMANDS).not.toContain("peer");
		expect(missingCommands(["help", "preflight"])).toEqual(
			REQUIRED_COMMANDS.filter((name) => name !== "preflight"),
		);
		expect(missingCommands(REQUIRED_COMMANDS)).toEqual([]);
	});
});
