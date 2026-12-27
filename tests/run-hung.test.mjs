// tests/run-hung.test.mjs: when something that a session left running counts as hung
// (src/run-hung.ts), and that only the turn's own process is ended then (run-watch.ts). The
// clock is the test's own.

import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isPidAlive } from "../src/process-alive.ts";
import { Leftover } from "../src/run-hung.ts";
import { watchTurn } from "../src/run-watch.ts";
import { result, text } from "./helpers/fake-claude.mjs";
import { temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const MIN = 60_000;
const { temp, clean } = temps("run-hung-");
const children = [];
afterEach(() => {
	for (const child of children.splice(0)) child.kill("SIGKILL");
	clean();
});

const TREE = { pids: [1, 2], cpu: 100, hasQueue: false };

/** After how many minutes it counts as hung, looked at each minute, and why: `treeAt` gives
    the tree of a minute. Null when it does not within six hours. */
const hungAt = (treeAt, { limit = 30 * MIN, eventAt = () => 0 } = {}) => {
	let minute = 0;
	const leftover = new Leftover(0, () => treeAt(minute));
	for (minute = 1; minute <= 360; minute++) {
		const now = minute * MIN;
		const seen = { now, pid: 1, eventAt: eventAt(minute), limit };
		const why = leftover.hung(seen);
		if (why !== null) return [minute, why];
	}
	return null;
};

describe("what runs on after a turn", () => {
	it("hangs after half an hour without any sign", () => {
		expect(hungAt(() => TREE)).toEqual([30, "which gave no sign for 30 min"]);
	});

	it("does not while a line of it comes", () => {
		const eventAt = (minute) => (minute <= 60 ? minute * MIN : 60 * MIN);
		expect(hungAt(() => TREE, { eventAt })?.[0]).toBe(90);
	});

	it.each([
		["uses the processor", (minute) => ({ ...TREE, cpu: minute * 1000 })],
		[
			"starts and ends programs",
			(minute) => ({ ...TREE, pids: [1, 100 + minute] }),
		],
	])("does not while it %s, for three hours at most", (_, treeAt) => {
		expect(hungAt(treeAt)).toEqual([180, "which ran on for 180 min"]);
	});

	it("does when it uses no more than a process that waits", () => {
		const treeAt = (minute) => ({ ...TREE, cpu: minute * 100 });
		expect(hungAt(treeAt)?.[0]).toBe(30);
	});

	it("never does while an odin queue is in it, and is judged anew after that", () => {
		const queue = { ...TREE, hasQueue: true };
		expect(hungAt(() => queue)).toBe(null);
		const once = hungAt((minute) => (minute <= 200 ? queue : TREE));
		expect(once?.[0]).toBe(230);
	});

	it("never does by day, nor when the system does not say what runs", () => {
		const limit = Number.POSITIVE_INFINITY;
		expect(hungAt(() => TREE, { limit })).toBe(null);
		expect(hungAt(() => null)).toBe(null);
	});

	it("is not judged by the time in which the computer slept", () => {
		const leftover = new Leftover(0, () => TREE);
		const hung = (minute) =>
			leftover.hung({ now: minute * MIN, pid: 1, eventAt: 0, limit: 30 * MIN });
		for (let minute = 1; minute <= 10; minute++)
			expect(hung(minute)).toBe(null);
		for (let minute = 490; minute < 510; minute++)
			expect(hung(minute), String(minute)).toBe(null);
		for (let minute = 510; minute < 514; minute++) hung(minute);
		expect(hung(515)).toContain("no sign");
	});
});

describe("the process that is ended", () => {
	/** Follows a turn whose process says that it is `pid`, started at `at`; its session said
	    its result, and prints nothing more. */
	const follow = ({ pid, at }) => {
		const base = join(temp(), "turn.1");
		const start = { type: "odin_start", pid, at };
		const lines = [start, text("Tests run."), result("Done.")];
		writeFileSync(
			`${base}.jsonl`,
			lines.map((line) => `${JSON.stringify(line)}\n`).join(""),
		);
		const said = [];
		let skipped = 0;
		const now = () => Date.now() + skipped;
		const ended = watchTurn({
			host: { base: () => base, errors: () => "", isAtWork: () => false },
			...{ turn: { id: "t", turn: 1 }, since: Date.now(), goOn: "odin run" },
			...{ say: (line) => said.push(line), now },
			...{ onStarted: () => {}, onEvent: () => {}, onOver: () => {} },
			hungAfter: () => 30 * MIN,
			sleep: () => {
				skipped += 4 * MIN;
				if (skipped > 60 * MIN) throw new Error("it is followed on");
			},
		});
		return { ended, said: said.join("\n") };
	};
	const waiting = () => {
		const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 1e6)"]);
		children.push(child);
		return child;
	};

	it(
		"is that of the turn",
		async () => {
			const child = waiting();
			// Outside Windows an ended child keeps its pid until this process has seen it end.
			const seen = once(child, "exit");
			const { ended, said } = follow({ pid: child.pid, at: Date.now() });
			expect(ended).toMatchObject({ hung: expect.any(String) });
			expect(said).toContain("ended what it left running, which gave no sign");
			await seen;
			expect(isPidAlive(child.pid)).toBe(false);
		},
		scaled(90_000),
	);

	it(
		"is never another one that got the same pid later: the turn is over then",
		() => {
			const { pid } = waiting();
			const { ended, said } = follow({ pid, at: Date.now() - 60 * MIN });
			expect(isPidAlive(pid)).toBe(true);
			expect(ended).toMatchObject({ text: "Done.", hung: null });
			expect(said).not.toContain("ended what it left running");
		},
		scaled(90_000),
	);

	it(
		"is none when nobody can tell whose it is, and that is said",
		() => {
			const { pid } = waiting();
			expect(() => follow({ pid })).toThrow("it is followed on");
			expect(isPidAlive(pid)).toBe(true);
		},
		scaled(90_000),
	);
});
