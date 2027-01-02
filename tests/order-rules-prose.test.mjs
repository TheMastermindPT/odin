// order-rules-prose.test.mjs: wording pins for the rules about the order of events: the
// cue and the section in test-contract-authoring.md, the pointer in implement, and the
// state family in the coverage reviewer's situation sweep. They guard the shipped text,
// not model compliance.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) =>
	readFileSync(join(ROOT, path), "utf-8").replace(/\s+/g, " ");
const AUTHORING = read("skills/_shared/test-contract-authoring.md");

describe("rules about the order of events", () => {
	it("are written only where independent actors change one state", () => {
		expect(AUTHORING).toContain(
			"6. Order of events. Only when two or more things that run on their own",
		);
		expect(AUTHORING).toContain(
			"A slice of texts, layout or plain conversion has no such rules: write none.",
		);
	});

	it("are each a Behavior of their own, taken from what the user should see", () => {
		expect(AUTHORING).toContain("as a Behavior of its own");
		expect(AUTHORING).toContain("not from the code");
	});

	it("are tested with a repeatable random order, and no dependency comes unasked", () => {
		expect(AUTHORING).toContain("It uses a fixed seed");
		expect(AUTHORING).toContain("a new dependency is the developer's choice");
		expect(AUTHORING).toContain("never bend the rule to the code");
	});

	it("may go without the random test, but never silently", () => {
		expect(AUTHORING).toContain(
			"Leave the random test out where the fake would be as large as the code it tests, and say so in the TDD evidence.",
		);
	});

	it("are named where the code is built and where the brief is reviewed", () => {
		expect(read("skills/implement/SKILL.md")).toContain(
			"tested as **Order rules** in `${CLAUDE_PLUGIN_ROOT}/skills/_shared/test-contract-authoring.md` says",
		);
		expect(read("agents/artifact-coverage-reviewer.md")).toContain(
			"an answer that comes late, twice, or after the next action",
		);
	});
});
