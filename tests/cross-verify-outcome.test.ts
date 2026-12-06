// cross-verify-outcome.test.ts — the architectural review's Step 6 precedence: what a
// cross-model verify row means beside Claude's own claim-verifier tag. Pinned as the
// full 5x5 matrix, plus the rows that carry nothing (null, rejected by ingest).

import { describe, expect, it } from "vitest";
import {
	type CrossVerifyRow,
	crossVerifyOutcome,
} from "../src/cross-ingest-arch.ts";
import { VERIFY_TAGS, type VerifyTag } from "../src/cross-result.ts";

const BY = { provider: "agy", model: "m1" };

const row = (tag: VerifyTag): CrossVerifyRow => ({
	tag,
	justification: `because src/cart.ts:2 (${tag})`,
	ingest_status: "ok",
});

type Outcome = "agreed" | "disputed" | "none";

// MATRIX[claude][cross]
const MATRIX: Record<VerifyTag, Record<VerifyTag, Outcome>> = {
	Verified: {
		Verified: "agreed",
		Weakened: "agreed",
		Falsified: "disputed",
		Resolved: "disputed",
		Unverifiable: "none",
	},
	Weakened: {
		Verified: "agreed",
		Weakened: "agreed",
		Falsified: "disputed",
		Resolved: "disputed",
		Unverifiable: "none",
	},
	Falsified: {
		Verified: "disputed",
		Weakened: "disputed",
		Falsified: "agreed",
		Resolved: "agreed",
		Unverifiable: "none",
	},
	Resolved: {
		Verified: "disputed",
		Weakened: "disputed",
		Falsified: "agreed",
		Resolved: "agreed",
		Unverifiable: "none",
	},
	Unverifiable: {
		Verified: "none",
		Weakened: "none",
		Falsified: "disputed",
		Resolved: "disputed",
		Unverifiable: "none",
	},
};

const CELLS = VERIFY_TAGS.flatMap((claude) =>
	VERIFY_TAGS.map((cross) => [claude, cross, MATRIX[claude][cross]] as const),
);

describe("crossVerifyOutcome", () => {
	it("covers all 25 cells", () => {
		expect(CELLS).toHaveLength(25);
	});

	it.each(CELLS)("Claude %s, cross %s -> %s", (claude, cross, outcome) => {
		expect(crossVerifyOutcome(claude, row(cross), BY)).toEqual({
			outcome,
			note: `cross:agy/m1 said ${cross}: because src/cart.ts:2 (${cross})`,
		});
	});

	it.each(VERIFY_TAGS)(
		"Claude %s with no cross row, or one rejected by ingest, is none with no note",
		(claude) => {
			expect(crossVerifyOutcome(claude, null, BY)).toEqual({
				outcome: "none",
				note: null,
			});
			expect(
				crossVerifyOutcome(
					claude,
					{ ...row("Falsified"), ingest_status: "rejected-by-ingest" },
					BY,
				),
			).toEqual({ outcome: "none", note: null });
		},
	);
});
