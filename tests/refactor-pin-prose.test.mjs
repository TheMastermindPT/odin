// tests/refactor-pin-prose.test.mjs — the authoring, validate, design and coverage-reviewer
// text for the pin-first refactor mode (`Expected red: none — refactor pin`), wired
// verbatim. The wording is the prose owner's.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path) =>
	readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(
		/\r\n/g,
		"\n",
	);

const AUTHORING =
	"For a pin-first refactor (characterization tests guarding existing behavior before restructuring code), state `Expected red: none — refactor pin`: unlike a plain pin, its test may be new or changed in the slice, and validate proves it green at base (`odin reprove-red --expect green`) and green at the candidate on the identical test.";

const VALIDATE =
	"For any `refactor pin` behavior (`Expected red: none — refactor pin`), run every `data.reprove_pin` call (`odin reprove-red --expect green ...`) to prove the characterization test already passes against the pre-refactor base, and confirm the same test passes green at the candidate. A failing, flaky, skipped, or missing pin run blocks validation (`verdict: fail`).";

const DESIGN =
	"If the developer chooses yes, author Slice 0 as a pin-first prep refactor whose behaviors use `Expected red: none — refactor pin`.";

const COVERAGE =
	"For a `refactor pin` (`Expected red: none — refactor pin`), check that the test is not vacuous: verify its assertion would fail under a plausible broken refactor of the target seam.";

describe("the refactor-pin prose", () => {
	it("test-contract authoring states it after the plain pin, on the same line", () => {
		expect(read("skills/_shared/test-contract-authoring.md")).toContain(
			`\nstates \`Expected red: none — pin\`; validate does not re-prove it. ${AUTHORING}\n`,
		);
	});

	it("validate states it as its own paragraph after the cross-slice one", () => {
		expect(read("skills/validate/SKILL.md")).toContain(
			`, never to a waiver.\n\n${VALIDATE}\n\nVerify the separate review/refactor gate`,
		);
	});

	it("design states it in the Step 2 seam-fit bullet, right after the scout sentence, on the same line", () => {
		expect(read("skills/design/SKILL.md")).toContain(
			`into the mechanism-scout brief when the scout runs. ${DESIGN} `,
		);
	});

	it("the coverage reviewer states it at the end of the red-proof bullet, on the same line", () => {
		expect(read("agents/artifact-coverage-reviewer.md")).toContain(
			`to watch a test fail. ${COVERAGE}\n`,
		);
	});
});
