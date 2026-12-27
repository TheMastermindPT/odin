// tests/odin-run-intent.test.mjs: a session of the night that changed the approved intent
// (src/run-back.ts). The rule behind both cases: it is told once what it changed, and takes
// it back itself; when it does not, the feature waits for the developer. The real `claude`
// is never called.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { INTENT, S2, sliceText } from "./helpers/next-fixtures.mjs";
import { DOC, intentReviews, waitingWorld } from "./helpers/night-fixtures.mjs";
import { atCall, run, turn } from "./helpers/run-window.mjs";
import { put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-run-intent-");
afterEach(clean);

/** A night whose first session writes the contract of s2, and a decision into the intent. */
const reopened = () => {
	const w = waitingWorld(temp());
	const path = join(w.main, INTENT);
	const approved = readFileSync(path, "utf-8");
	const [head] = approved.split("## Developer Context");
	const design = atCall(w, 1, () => {
		put(w.main, S2, sliceText(DOC));
		intentReviews(w);
		const added = `${head}## Decisions\n\n- D9: new.\n\n`;
		writeFileSync(path, approved.replace(head, added));
		w.claude.end();
	});
	return { ...w, design, takeBack: () => writeFileSync(path, approved) };
};

it(
	"it is told what it changed, takes it back, and the night goes on",
	() => {
		const w = reopened();
		const takesBack = atCall(w, 2, () => {
			w.takeBack();
			w.claude.end();
		});
		const during = [w.design, takesBack, ...turn(w, 3)];
		run(w, ["--max-steps", "3"], { during });
		const [design, again, work] = w.claude.calls();
		expect(again).toMatchObject({ turn: "--resume", id: design.id });
		expect(again.prompt).toContain("intent.md");
		expect(again.prompt).toContain("D9: new.");
		expect(work.prompt).toBe(`/odin:implement ${w.main}/${S2}`);
	},
	TIMEOUT,
);

it(
	"when it leaves it so, the feature waits for the developer, also in the next run",
	() => {
		const w = reopened();
		const stop = run(w, [], { during: [w.design, ...turn(w, 2)] });
		expect(stop.data.state).toBe("re-approve");
		run(w);
		expect(w.claude.calls()).toHaveLength(2);
	},
	TIMEOUT,
);
