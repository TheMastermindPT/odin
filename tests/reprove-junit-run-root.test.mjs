// tests/reprove-junit-run-root.test.mjs: the file a JUnit record names when the runner's
// root is a subfolder of the run folder (reprove-junit.mjs fromRunRoot). The real Vitest
// with such a root runs in tests/fixture-zoo-js-import-red.test.mjs.

import { describe, expect, it } from "vitest";
import { fromRunRoot } from "../skills/_shared/reprove-junit.mjs";

const FILE = "tests/a.test.ts";
const IN_APP = `app/${FILE}`;
const record = (classname, name = "adds") => ({ classname, name });
const nothing = () => false;

describe("fromRunRoot", () => {
	it("names the one file of the run that ends in the record's, in a load record's name too", () => {
		const records = [record(FILE), record(FILE, FILE), record("adds")];
		expect(fromRunRoot(records, [IN_APP, "b.test.ts"], nothing)).toEqual([
			record(IN_APP),
			record(IN_APP, IN_APP),
			record("adds"),
		]);
	});

	it.each([
		["two files of the run end in it", [IN_APP, `web/${FILE}`], nothing],
		["the run holds that file itself", [IN_APP, FILE], nothing],
		["it is a file of the run folder", [IN_APP], (path) => path === FILE],
		["only a longer name ends in it", [`app/more${FILE}`], nothing],
	])("leaves a record as it is when %s", (_name, selected, isFile) => {
		const records = [record(FILE)];
		expect(fromRunRoot(records, selected, isFile)).toEqual(records);
	});
});
