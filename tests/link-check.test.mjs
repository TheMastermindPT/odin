// tests/link-check.test.mjs: refuseLinks (skills/_shared/link-check.mjs), the one walk
// that refuses a link on the way to a repo-relative path: used by `odin ratchet
// --selftest` (rule and test files) and `odin lessons` (lesson and guidance files).

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { refuseLinks } from "../skills/_shared/link-check.mjs";
import { link } from "./helpers/clean-fixtures.mjs";

const made = [];
afterEach(() => {
	for (const dir of made.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const tree = () => {
	const root = mkdtempSync(join(tmpdir(), "odin-link-check-"));
	made.push(root);
	mkdirSync(join(root, "real", "deep"), { recursive: true });
	writeFileSync(join(root, "real", "deep", "f.md"), "x");
	return root;
};

describe("refuseLinks", () => {
	it("passes a plain path and one that is not there", () => {
		const root = tree();
		expect(() => refuseLinks(root, "real/deep/f.md")).not.toThrow();
		expect(() => refuseLinks(root, "real/gone/f.md")).not.toThrow();
	});

	it("refuses a linked folder on the way, naming it", (ctx) => {
		const root = tree();
		link(ctx, join(root, "real"), join(root, "alias"));
		expect(() => refuseLinks(root, "alias/deep/f.md")).toThrow(
			/alias is a link, never followed/,
		);
	});

	it("refuses the path itself when it is a link", (ctx) => {
		const root = tree();
		link(ctx, join(root, "real", "deep"), join(root, "real", "linked"));
		expect(() => refuseLinks(root, "real/linked")).toThrow(
			/linked is a link, never followed/,
		);
	});
});
