// tests/spike-marker-prose.test.mjs — the explore and design text for throwaway spikes
// (B4), wired verbatim. The wording is the prose owner's. Neither text may itself read
// as a spike marker, or the guard would block the skills that describe it.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { lineRuleIds } from "../skills/_shared/secret-rules.mjs";

const read = (path) =>
	readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(
		/\r\n/g,
		"\n",
	);

const EXPLORE =
	"**Throwaway spikes and prototypes (optional, time-boxed):** When an assumption about an API, tool, state model, or UI flow cannot be settled by reading alone, run a short throwaway spike — including a zero-polish standalone HTML/UI prototype when layout or interaction is in question — inside `<git-common-dir>/odin/spikes/<name>/` (outside the working tree). Never commit spike code; if any spike file must temporarily sit inside the working tree, put the marker `ODIN-SPIKE` in a leading comment (using the file's comment syntax, e.g. `//`, `#`, `/*`, `<!--`, or `--` before `ODIN-SPIKE`) so `odin preflight` and `odin scan` mechanically block it from landing.";

const DESIGN =
	"When an unproven seam, API, or UI/state question needs empirical proof before locking the brief, run a time-boxed throwaway spike or standalone HTML/UI prototype under `<git-common-dir>/odin/spikes/<name>/` (outside the working tree); any temporary in-tree spike must carry `ODIN-SPIKE` in a leading comment so `odin preflight` and `odin scan` mechanically reject it if left behind.";

describe("B4: the throwaway-spike prose", () => {
	it("B4: explore states it as its own paragraph after the coverage check", () => {
		expect(read("skills/explore/SKILL.md")).toContain(
			`re-run that candidate's agent.\n\n${EXPLORE}\n\n### Step 5: Synthesize and Recommend\n`,
		);
	});

	it("B4: design states it at the end of Ground The Request item 5, on the same line", () => {
		expect(read("skills/design/SKILL.md")).toContain(
			`Verify their findings against source. ${DESIGN}\n6. `,
		);
	});

	it("B4: neither text reads as a spike marker", () => {
		expect(lineRuleIds(EXPLORE)).toEqual([]);
		expect(lineRuleIds(DESIGN)).toEqual([]);
	});
});
