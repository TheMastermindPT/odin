// tests/zero-path-prose.test.mjs — the pre-public slice Q1 B prose, each piece pinned
// exactly once, between its neighbours: the shared no-path paragraph at the end of
// skills/_shared/candidate-workflow.md's **Intent And Brief**, and the one pointer line
// that /odin:implement, /odin:validate, /odin:revise and /odin:pr each add to their
// Input section, worded the same in all four.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path) =>
	readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(
		/\r\n/g,
		"\n",
	);

/** `text` holds `piece` exactly once, and that once is inside `context`. */
const pinned = (path, piece, context) => {
	const text = read(path);
	expect(text.split(piece)).toHaveLength(2);
	expect(text).toContain(context);
};

const SHARED =
	"When `$ARGUMENTS` names no artifact path, a skill that points here runs `odin status --resolve`, with the slice token when one was given (`odin status --resolve s2`). When `data.resolved` names a feature, say in one line which feature and slice it picked, and use its `slice_file`, else its `intent`; /odin:pr always uses its `intent`, since a PR's design is the feature's `intent.md`. When `data.resolved` is null, show `data.why` and ask for the path; never pick one yourself. The command resolves only when exactly one feature names the current branch, in its `intent.md` or in a slice's `build_branch`, and no reconcile is pending, and a slice token must match exactly one slice file: an exact slice id, else `s<N>` or `<N>` for the `<NN>-` file prefix, never a partial match. It never chooses by file time.";

const POINTER =
	"With no artifact path in `$ARGUMENTS`, resolve one through `odin status --resolve` (shared **Intent And Brief**).";

/** PR24 CR5: /odin:pr's design is the feature's intent.md, never a resolved slice. */
const PR_DESIGN =
	"When the path came from `odin status --resolve`, pass `data.resolved.intent` as `design=`, never the `slice_file`: the PR summary reads the feature's lane from `intent.md`, and a slice file has none.";

describe("Q1 B: the shared no-path paragraph", () => {
	it("candidate-workflow.md: it closes Intent And Brief, before Workspace And Authority", () => {
		pinned(
			"skills/_shared/candidate-workflow.md",
			SHARED,
			`A next-slice approval never authorizes deferred work.\n\n${SHARED}\n\n## Workspace And Authority`,
		);
	});

	it("it is plain: no em dash", () => {
		expect(SHARED).not.toContain("—");
		expect(POINTER).not.toContain("—");
	});
});

describe("Q1 B: each core skill points to it once, in its Input section", () => {
	const SKILLS = {
		implement: {
			before:
				"agree and record its short behavioral contract through the shared workflow before source edits.",
			after: "A fast-lane research artifact",
		},
		validate: {
			before: "session history does not establish identity.",
			after: "```!",
		},
		revise: {
			before: "rather than requiring a new planning chain.",
			after: "```!",
		},
		pr: {
			before: "The branch is the one checked out where the skill runs.",
			after: PR_DESIGN,
		},
	};

	it("/odin:pr passes the resolved intent as design=, right before step 1 (PR24 CR5)", () => {
		pinned(
			"skills/pr/SKILL.md",
			PR_DESIGN,
			`${POINTER}\n\n${PR_DESIGN}\n\n## 1. Check the Gate`,
		);
		expect(PR_DESIGN).not.toContain("—");
	});

	for (const [skill, { before, after }] of Object.entries(SKILLS))
		it(`/odin:${skill}`, () => {
			pinned(
				`skills/${skill}/SKILL.md`,
				POINTER,
				`${before}\n\n${POINTER}\n\n${after}`,
			);
		});
});
