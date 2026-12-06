// tests/fixture-zoo-approvals.test.mjs — fixture zoo: approvals in a fresh clone.
// The approved copies are committed evidence, so a teammate, a CI runner or a second
// worktree reads them from its own clone. Two lessons from real projects:
//   - git keeps no file times: in a clone every file is as new as the checkout, in any
//     order. "The latest approval" must come from what was recorded (the sidecar's
//     recorded_at, else the commit that added the copy), never from a file time.
//   - with core.autocrlf=true (the Windows default) every text file arrives CRLF. The
//     approval must hold across that, and an edit after approval must still be caught.
// Each case runs `odin approve check` in the clone, as the developer does.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	APPROVED_SLICE,
	approve,
	approvedTwice,
	cloneOf,
	FIRST,
	SECOND,
	scrambleTimes,
} from "./fixtures/zoo/approvals.mjs";
import { cleanupZoo, ZOO_TIMEOUT } from "./fixtures/zoo/repo.mjs";

afterEach(cleanupZoo);

/** The approved copy `rel` of `clone` as `odin approve` names it. */
const copyIn = (clone, rel) => join(clone.dir, ...rel.split("/"));

describe("fixture zoo: the latest approval in a fresh clone with scrambled file times", () => {
	it.each([
		{ by: "the sidecars' recorded_at", sidecars: true },
		{ by: "the commits that added the copies (no sidecars)", sidecars: false },
	])(
		"is ordered by $by, never by file time",
		({ sidecars }) => {
			const { repo, first, second } = approvedTwice({ sidecars });
			const clone = cloneOf(repo);
			scrambleTimes(clone, { older: first, newer: second });

			const { status, envelope } = approve(clone.dir, "check");

			expect.soft(envelope.data).toMatchObject({
				decision: "keep",
				copy: copyIn(clone, second),
			});
			expect.soft(status).toBe(0);
		},
		ZOO_TIMEOUT,
	);
});

describe("fixture zoo: an approved slice in a core.autocrlf=true clone", () => {
	/** A CRLF clone of a slice approved twice; its slice file, read back. */
	const crlfClone = () => {
		const { repo, first, second } = approvedTwice();
		const clone = cloneOf(repo, { autocrlf: true });
		const text = clone.read(APPROVED_SLICE);
		expect(text).toContain("\r\n");
		expect(clone.read(second)).toContain("\r\n");
		return { clone, first, second, text };
	};

	it(
		"keeps its approval",
		() => {
			const { clone, second } = crlfClone();

			const { status, envelope } = approve(clone.dir, "check");

			expect.soft(envelope.data).toMatchObject({
				decision: "keep",
				copy: copyIn(clone, second),
			});
			expect.soft(status).toBe(0);
		},
		ZOO_TIMEOUT,
	);

	it(
		"still asks about a behavior edited after the approval",
		() => {
			const { clone, text } = crlfClone();
			clone.put(APPROVED_SLICE, text.replace(`-> ${SECOND};`, "-> queued;"));

			const { status, envelope } = approve(clone.dir, "check");

			expect.soft(status).toBe(1);
			expect.soft(envelope.data).toMatchObject({
				decision: "ask",
				changes: [
					`removed approved:16:   - Example: capacity 2, [A, B], add C -> ${SECOND}; [A, B] kept.`,
					"added artifact:16:   - Example: capacity 2, [A, B], add C -> queued; [A, B] kept.",
				],
			});
		},
		ZOO_TIMEOUT,
	);

	it(
		"is broken, never a verdict, when the approved copy was edited after it was recorded",
		() => {
			const { clone, second } = crlfClone();
			const copy = copyIn(clone, second);
			writeFileSync(
				copy,
				clone.read(second).replace(`-> ${SECOND};`, `-> ${FIRST};`),
			);

			const { status, envelope } = approve(clone.dir, "check");

			expect.soft(status).toBe(2);
			expect.soft(envelope.status).toBe("broken");
			expect.soft(envelope.summary).toContain("file_sha256 mismatch");
		},
		ZOO_TIMEOUT,
	);
});
