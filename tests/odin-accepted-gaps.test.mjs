// tests/odin-accepted-gaps.test.mjs: the proofs an accepted slice stands without are said by
// `odin status`, by `odin next` once the slices are done and by the Evidence Card
// (src/accepted-gaps.ts): how many, which and why, from the acceptance record or else the
// proof record. It is told, never asked, and nothing is said where neither record can tell.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recordAcceptance } from "../skills/_shared/acceptance.mjs";
import {
	commit,
	next,
	odin,
	passedAt,
	preflightAt,
	redAt,
	review,
	S1,
	short,
	world,
	writtenWorld,
} from "./helpers/next-fixtures.mjs";
import { commonDirOf, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-accepted-gaps-");
afterEach(clean);

const WHY = "the test database is not installed";
const UNPROVEN = { proofs: ["parse-v1 B2 (red)"], reason: WHY };

/** Slice s1 accepted at `at` after `proofs(w)`, its deep-review clear. */
const accepted = (w, at, proofs, unproven) => {
	proofs({ ...w, on: { base: w.X } });
	recordAcceptance(join(w.dir, S1), at, w.dir, { unproven });
	review(w.dir, "r", { branch: "feat/s1", commit: at });
	return w;
};

const slicesLine = (dir) =>
	odin(dir, ["status"]).envelope.data.lines.find((l) =>
		l.startsWith("slices:"),
	);
const cardOf = (dir) =>
	odin(dir, [
		"evidence",
		...["--base", "main", "--head", "HEAD", "--feature", "alpha"],
	]).envelope.data.markdown;

/** What each of the three says of the slice; the next step and its question stay as they
    would be without a gap. */
const says = ({ dir }, gap) => {
	expect(slicesLine(dir)).toContain(gap.status);
	const { envelope, exitCode } = next(dir);
	expect(exitCode).toBe(0);
	expect(envelope.data.state).toBe("validate-owed");
	expect(envelope.data.decision_notes).toEqual([]);
	expect(envelope.diagnostics).toContain(`accepted: s1 ${gap.text}`);
	expect(cardOf(dir)).toContain(`\naccepted: s1 ${gap.text}\n`);
};

const saysNothing = ({ dir }) => {
	expect(slicesLine(dir)).toMatch(/accepted @ [0-9a-f]{7}$/);
	expect(next(dir).envelope.diagnostics.join("\n")).not.toContain("accepted: ");
	expect(cardOf(dir)).not.toContain("\naccepted: ");
};

describe("a slice accepted without a proof", () => {
	it(
		"that the acceptance record names: how many, which and why",
		() => {
			const w = world(temp());
			accepted(
				w,
				w.Y,
				({ dir, Y, on }) => {
					preflightAt(dir, Y, "acceptable", on);
					redAt(dir, Y, "B1", on);
				},
				UNPROVEN,
			);
			says(w, {
				status: `accepted @ ${short(w.Y)} without proof of parse-v1 B2 (red): ${WHY} (1 proof)`,
				text: `without proof of parse-v1 B2 (red): ${WHY} (1 proof)`,
			});
		},
		TIMEOUT,
	);

	it(
		"that only the proof record tells: a test never seen failing, and one with no run",
		() => {
			const w = world(temp());
			accepted(w, w.Y, ({ dir, Y, on }) => {
				preflightAt(dir, Y, "acceptable", on);
				redAt(dir, Y, "B1", { ...on, bucket: "passed" });
			});
			const text =
				"with 2 proofs not on record: parse-v1 B1 (red: not-red (passed)), parse-v1 B2 (red: no run)";
			says(w, { status: `accepted @ ${short(w.Y)} ${text}`, text });
		},
		TIMEOUT,
	);

	it(
		"is said of no slice whose proofs are on record, at this commit or an earlier one",
		() => {
			const w = world(temp());
			const later = commit(w.dir, "docs/n.md", "n\n", "docs");
			saysNothing(accepted(w, later, ({ dir, Y, on }) => passedAt(dir, Y, on)));
		},
		TIMEOUT,
	);

	it(
		"is not guessed for an old acceptance of which no proof was ever recorded",
		() => {
			const w = world(temp());
			saysNothing(accepted(w, w.Y, () => {}));
		},
		TIMEOUT,
	);

	it(
		"a test named by a Test line counts for its behaviour, a whole file is not judged",
		() => {
			const w = writtenWorld(temp(), [
				["Test: `adds up` in `tests/a.test.mjs`"],
				["Test: `tests/b.test.mjs`"],
			]);
			const Y = commit(w.dir, "src/a.mjs", "a\n", "s1");
			saysNothing(
				accepted(w, Y, ({ dir, on }) => {
					preflightAt(dir, Y, "acceptable", on);
					redAt(dir, Y, "unmapped", {
						...on,
						test: "tests/a.test.mjs::adds up",
					});
				}),
			);
		},
		TIMEOUT,
	);

	it(
		"a proof record that cannot be read is told by status, which still answers",
		() => {
			const w = world(temp());
			const torn = join(commonDirOf(w.dir), "odin", "proof", "torn.jsonl");
			accepted(w, w.Y, ({ dir, Y, on }) => {
				preflightAt(dir, Y, "acceptable", on);
				redAt(dir, Y, "B1", on);
				writeFileSync(torn, "{torn\n");
			});
			const { exitCode, envelope } = odin(w.dir, ["status"]);
			expect(exitCode).toBe(0);
			expect(slicesLine(w.dir)).not.toContain("not on record");
			expect(envelope.diagnostics.join("\n")).toMatch(
				/cannot tell which proofs the accepted slice s1 stands without: /,
			);
			// The proof is there, whatever the torn line holds.
			redAt(w.dir, w.Y, "B2", { base: w.X });
			saysNothing(w);
		},
		TIMEOUT,
	);
});
