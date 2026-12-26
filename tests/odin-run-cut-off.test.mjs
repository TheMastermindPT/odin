// tests/odin-run-cut-off.test.mjs: what the night does with work that the developer put off or
// cut off themselves (src/run-interrupted.ts, run-shift.ts). The rule behind every case: only
// a session that an error ended goes on by itself; what they stopped waits for them. The real
// `claude` is never called.

import { rmSync } from "node:fs";
import { afterEach, expect, it } from "vitest";
import { result, tool } from "./helpers/fake-claude.mjs";
import { S1 } from "./helpers/next-fixtures.mjs";
import { accept, pick, waitingWorld } from "./helpers/night-fixtures.mjs";
import { atCall, nightOn, run, turn } from "./helpers/run-window.mjs";
import { temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-cut-off-");
afterEach(clean);

const WRITES = tool("Write", { file_path: "src/a.mjs" });
const ERROR = { lines: [result("API Error: 500", { is_error: true })] };

/** A session by day that wrote something and then ended as `how` says. */
const brokenOff = (how) => {
	const w = waitingWorld(temp(), { night: false });
	accept(w, S1, w.Y);
	const lines = [WRITES, ...(how.lines ?? [])];
	run(w, [], {
		during: [atCall(w, 1, () => w.claude.stop({ ...how, lines }))],
	});
	return w;
};

it(
	"it is not started after Not now",
	() => {
		const w = brokenOff(ERROR);
		rmSync(w.claude.transcripts, { recursive: true });
		const stop = run(w);
		expect(stop.data.state).toBe("interrupted");
		pick(w, stop, "2. Not now");
		nightOn(w.main);
		expect(run(w).data.state).toBe("interrupted");
		expect(w.claude.calls()).toHaveLength(1);
	},
	TIMEOUT,
);

it.each([
	["with Ctrl+C", 130],
	// How Windows ends a program that Task Manager or taskkill stops.
	["with a kill that leaves no word", 1],
])(
	"it is not resumed when they stopped its session themselves, %s",
	(_, status) => {
		const w = brokenOff({ status });
		nightOn(w.main);
		expect(run(w).data.state).toBe("interrupted");
		expect(w.claude.calls()).toHaveLength(1);
	},
	TIMEOUT,
);

it(
	"one that an error ended by day is resumed at night",
	() => {
		const w = brokenOff(ERROR);
		nightOn(w.main);
		run(w, ["--max-steps", "1"], { during: turn(w, 2) });
		expect(w.claude.calls()[1].turn).toBe("--resume");
	},
	TIMEOUT,
);
