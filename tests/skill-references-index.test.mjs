// tests/skill-references-index.test.mjs: W4-T2 T7. Each skill W4-T2 split keeps a
// References index in SKILL.md that names every file of its references/ and
// templates/ folders, so a file moved out of SKILL.md is never left unlisted. The
// architectural-review index (references only; its template is read by full path at
// Step 4) is checked in architectural-review-pointers.test.mjs.

import { describe, expect, it } from "vitest";
import { skillFile, skillMdNames } from "./helpers/skill-refs.mjs";

const indexLine = (skill) =>
	skillFile(skill, "SKILL.md")
		.split(/\r?\n/)
		.find((l) => /^(?:- )?\*\*References\b.*progressive disclosure/.test(l));

describe("the References index names every reference and template file (W4-T2 T7)", () => {
	it.each(["research", "discover"])("%s", (skill) => {
		const index = indexLine(skill);
		expect(index).toBeDefined();
		const files = ["references", "templates"].flatMap((folder) =>
			skillMdNames(skill, folder).map((name) => `${folder}/${name}`),
		);
		expect(files.length).toBeGreaterThan(1);
		for (const file of files) expect(index).toContain(`\`${file}\``);
	});
});
