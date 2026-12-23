// tests/odin-config-encoding.test.mjs: `.odin/config.json` in the encodings Windows
// PowerShell saves: UTF-8 with a byte order mark is read, by the loader and by `odin
// doctor`; UTF-16 is refused, saying how to save it.

import { afterEach, describe, expect, it } from "vitest";
import {
	loadOdinConfig,
	parseOdinConfig,
} from "../skills/_shared/odin-config.mjs";
import { readConfig } from "../src/doctor-checks.ts";
import { put, temps } from "./helpers/status.mjs";

const { temp, clean } = temps("odin-config-encoding-");
afterEach(clean);

const TEXT = '{"version":1,"maturity":"production"}';

/** A folder whose config file holds `saved`. */
const folderWith = (saved) => {
	const root = temp();
	put(root, ".odin/config.json", saved);
	return root;
};

describe("a config as Windows PowerShell saves it", () => {
	it("UTF-8 with a byte order mark is read as without it", () => {
		const root = folderWith(`\uFEFF${TEXT}`);
		expect(loadOdinConfig(root).maturity).toBe("production");
		expect(readConfig(root)).toMatchObject({ kind: "valid", entries: [] });
	});

	it.each([
		["with its mark", `\uFEFF${TEXT}`],
		["without a mark", TEXT],
	])("UTF-16 %s is refused, naming the encoding to save it in", (_, saved) => {
		const root = folderWith(Buffer.from(saved, "utf16le"));
		expect(() => loadOdinConfig(root)).toThrow(
			".odin/config.json: not valid JSON (it holds NUL characters, as a UTF-16 file does: save it as UTF-8)",
		);
	});

	it("only one leading mark is skipped, and the error of any other text stays", () => {
		for (const text of [`\uFEFF\uFEFF${TEXT}`, "\uFEFF{"])
			expect(() => parseOdinConfig(text)).toThrow("not valid JSON");
	});
});
