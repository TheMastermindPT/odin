// tests/odin-run-no.test.mjs: what the night does after the developer said no to the result of
// a slice (src/run-said.ts, run-shift.ts). The rules behind every case: a no stands until a
// later yes, and the night works on the change that they named and never past it. A no to a
// contract is in odin-run-no-contract.test.mjs, work that they cut off in
// odin-run-cut-off.test.mjs. The real `claude` is never called.

import { afterEach, expect, it } from "vitest";
import { accept } from "./helpers/accept-fixtures.mjs";
import { commit, S1 } from "./helpers/next-fixtures.mjs";
import { pick, s1Proven, waitingWorld } from "./helpers/night-fixtures.mjs";
import { atCall, nightOn, run, turn } from "./helpers/run-window.mjs";
import { temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-no-");
afterEach(clean);

const NO = "2. Request changes";
const evening = () => waitingWorld(temp(), { night: false });
const prompts = (w) => w.claude.calls().map(({ prompt }) => prompt);

it(
	"without words of what to change, the night starts nothing and builds nothing on it",
	() => {
		const w = evening();
		pick(w, run(w), NO);
		nightOn(w.main);
		const stop = run(w);
		expect(prompts(w)).toEqual([]);
		expect(stop.data.state).toBe("accept-owed");
	},
	TIMEOUT,
);

it(
	"with them, the night makes that change, once, and stops there",
	() => {
		const w = evening();
		pick(w, run(w), NO, `${NO}: the sum must round down`);
		nightOn(w.main);
		const changes = atCall(w, 1, () => {
			s1Proven(w, commit(w.dir, "src/a.mjs", "export const a = 2;\n", "s1"));
			w.claude.end();
		});
		const stop = run(w, [], { during: [changes] });
		expect(prompts(w)).toEqual([`/odin:implement ${w.main}/${S1}`]);
		expect(w.claude.calls()[0].system).toContain("the sum must round down");
		expect(stop.data.state).toBe("accept-owed");
		run(w);
		expect(prompts(w)).toHaveLength(1);
	},
	TIMEOUT,
);

it(
	"without words they are asked for at once, and the words given after it count",
	() => {
		const w = evening();
		const stop = run(w);
		const kept = pick(w, stop, NO);
		const { id } = stop.data;
		expect(kept.text).toMatch(/NEEDS WORDS: .*what must be different/);
		expect(kept.text).toContain(
			`odin run --answer-to=${id} --answer="${NO}: <their words>"`,
		);
		const words = `${NO}: the sum must round down`;
		const told = run(w, [`--answer-to=${id}`, `--answer=${words}`]);
		expect(told.text).not.toContain("NEEDS WORDS");
		nightOn(w.main);
		run(w, ["--max-steps", "1"], { during: turn(w, 1) });
		expect(w.claude.calls()[0].system).toContain("the sum must round down");
	},
	TIMEOUT,
);

it(
	"a change that they made and proved themselves since is made again by no session",
	() => {
		const w = evening();
		pick(w, run(w), NO, `${NO}: the sum must round down`);
		s1Proven(w, commit(w.dir, "src/a.mjs", "export const a = 2;\n", "mine"));
		nightOn(w.main);
		const stop = run(w, [], { most: 30_000 });
		expect(prompts(w)).toEqual([]);
		expect(stop.data.state).toBe("accept-owed");
	},
	TIMEOUT,
);

it(
	"a commit that touches no file of the slice is not taken for it: it is told, and the change is made",
	() => {
		const w = evening();
		pick(w, run(w), NO, `${NO}: the sum must round down`);
		const D = commit(w.dir, "docs/notes.md", "notes\n", "docs: notes");
		s1Proven(w, D);
		const { asked } = run(w).data;
		expect(asked).toMatch(
			/This commit came since you said .* none of the slice's files: [0-9a-f]+ docs: notes\. Is it the change you asked for\?/,
		);
		nightOn(w.main);
		run(w, ["--max-steps", "1"], { during: turn(w, 1) });
		expect(prompts(w)).toEqual([`/odin:implement ${w.main}/${S1}`]);
		expect(w.claude.calls()[0].system).toContain("the sum must round down");
	},
	TIMEOUT,
);

it(
	"it is over once they accept the slice",
	() => {
		const w = evening();
		pick(w, run(w), NO);
		// On what they said themselves, with no answer of a fixture in its place.
		const accepted = () =>
			accept(w.main, S1, "--commit", w.Y).envelope.data.decision;
		expect(accepted()).toBe("refused");
		w.Y = commit(w.dir, "src/a.mjs", "export const a = 2;\n", "s1");
		s1Proven(w, w.Y);
		pick(w, run(w), "1. Accept");
		expect(accepted()).toBe("recorded");
		nightOn(w.main);
		run(w, ["--max-steps", "1"], { during: turn(w, 1) });
		expect(prompts(w)[0]).toMatch(/^\/odin:design .* s2$/);
	},
	TIMEOUT,
);
