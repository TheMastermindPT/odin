// tests/odin-run-night-steps.test.mjs: how many steps `odin run` takes in a night
// (src/run-night.ts NIGHT_STEPS). One case, in a file of its own since it takes twelve
// steps. The real `claude` is never called.

import { afterEach, expect, it } from "vitest";
import { commit } from "./helpers/next-fixtures.mjs";
import {
	atCall,
	build,
	nightOn,
	run,
	twoWorktrees,
} from "./helpers/run-window.mjs";
import { temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const { temp, clean } = temps("odin-run-night-steps-");
afterEach(clean);

it(
	"more steps than a run by day takes are no end of the night",
	() => {
		const w = twoWorktrees(temp());
		nightOn(w.main);
		const session = (n, works) =>
			atCall(w, n, () => {
				works();
				w.claude.end();
			});
		const edits = (n) =>
			session(n, () =>
				commit(w.dir, "src/a.mjs", `export const a = ${n};\n`, "s1"),
			);
		const stop = run(w, [], {
			during: [session(1, () => build(w)), edits(2), edits(3), edits(4)],
			most: 540_000,
		});
		// Each new commit owes its preflight and its reds in one call; the third session that
		// changes the code and gets no review on record is the last.
		expect(stop.data.steps).toHaveLength(12);
		expect(stop.data).toMatchObject({
			stopped: "person",
			state: "review-or-accept",
		});
	},
	// Twelve steps in one test, on a computer that may be busy.
	scaled(600_000),
);
