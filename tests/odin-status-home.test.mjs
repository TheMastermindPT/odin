// tests/odin-status-home.test.mjs — where `odin status` reads `.odin/` from (W3c S3 T1).
// Home is the worktree's own top folder when its `.odin/artifacts` holds the branch's
// work (a dangling link is there, and broken, never absent); else, in a linked worktree,
// the main non-bare worktree. Files in both places: odin-next-home.test.mjs. The feature is still picked by `branch:`, the session
// state is still the worktree's own, and a pending handoff's artifact is looked for
// in the worktree first, then at home.

import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { contentHashOf } from "../skills/_shared/approval-match.mjs";
import { realPath } from "../skills/_shared/real-path.mjs";
import { danglingLink } from "./helpers/dangling-link.mjs";
import {
	FEATURES,
	featureFile,
	git,
	gitDirOf,
	ignoredOdinRepo,
	initRepo,
	put,
	status,
	temps,
} from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);
const { temp, clean } = temps("odin-status-home-");
afterEach(clean);

/** A main checkout with a gitignored `.odin/` holding feature `alpha` on `feat/b`, and
    a linked worktree `b` on `feat/b` (with no `.odin/` of its own). */
const linkedSetup = () => {
	const dir = temp();
	const main = ignoredOdinRepo(dir);
	const intent = featureFile(main, "alpha", "intent.md", {
		id: "intent",
		branch: "feat/b",
	});
	const b = `${dir}/b`;
	git(main, "worktree", "add", "-q", "-b", "feat/b", b);
	return { main, b, intent };
};

describe("odin status: home of .odin/", () => {
	it(
		"pin 1: a linked worktree with a gitignored .odin/ finds the feature at the main checkout",
		() => {
			const { b } = linkedSetup();
			const { exitCode, envelope } = status(b);
			expect(exitCode).toBe(0);
			const { data } = envelope;
			expect(data.root).toBe(realPath(b));
			expect(data.current_by).toBe("branch");
			expect(data.features.find((f) => f.current)).toMatchObject({
				slug: "alpha",
				path: `${FEATURES}/alpha`,
				branch: "feat/b",
			});
		},
		TIMEOUT,
	);

	it(
		"a worktree with its own .odin/artifacts reads its own, not the main checkout's",
		() => {
			const { b } = linkedSetup();
			featureFile(b, "beta", "intent.md", { id: "intent", branch: "feat/b" });
			const { data } = status(b).envelope;
			expect(data.features.map((f) => f.slug)).toEqual(["beta"]);
		},
		TIMEOUT,
	);

	it(
		"a pending handoff's artifact, absent from the worktree, is checked at home: as written, no drift",
		() => {
			const { b, intent } = linkedSetup();
			put(
				gitDirOf(b),
				"odin/handoff.json",
				JSON.stringify({
					v: 1,
					next: "/odin:design",
					time: "2026-11-20T10:00:00Z",
					branch: "feat/b",
					artifact: {
						path: `${FEATURES}/alpha/intent.md`,
						content_hash: contentHashOf(readFileSync(intent, "utf-8")),
					},
				}),
			);
			const { data } = status(b).envelope;
			expect(data.handoff).toMatchObject({ status: "pending", drift: null });
			expect(data.next.action).not.toBe("reconcile");
		},
		TIMEOUT,
	);

	it(
		"pin 15: a dangling .odin/artifacts is broken, never absent, in a linked worktree too",
		(ctx) => {
			const main = initRepo(`${temp()}/main`);
			const skip = danglingLink(`${main}/.odin/artifacts`);
			if (skip) return ctx.skip(skip);
			const { data, diagnostics } = status(main).envelope;
			expect(data.features).toEqual({
				status: "unavailable",
				reason: `cannot list ${FEATURES}`,
			});
			expect(data.next.action).toBe("reconcile");
			expect(diagnostics).toContain(
				".odin/artifacts: is a link to a missing folder",
			);

			const { b } = linkedSetup();
			danglingLink(`${b}/.odin/artifacts`);
			const linked = status(b).envelope;
			expect(linked.data.next.action).toBe("reconcile");
			expect(linked.diagnostics).toContain(
				".odin/artifacts: is a link to a missing folder",
			);
		},
		TIMEOUT,
	);
});
