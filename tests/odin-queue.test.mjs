// tests/odin-queue.test.mjs: `odin queue`, the machine-wide queue for heavy commands. The
// first part drives the queue's folder (src/queue-slots.ts) and sets the times of its
// files, so nothing waits; the second part runs the real bin/odin. Every test has its own queue
// folder through ODIN_QUEUE_DIR, never the developer's.

import { spawn, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultLabel } from "../src/queue-command.ts";
import { nightLimit, shortLimitOf, timeLimitOf } from "../src/queue-limit.ts";
import {
	isHolding,
	Queue,
	releaseSlot,
	runsBeside,
	shortLane,
} from "../src/queue-slots.ts";
import { nightRules } from "../src/run-night.ts";
import { nightOn } from "./helpers/run-window.mjs";
import { ignoredOdinRepo, put } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ODIN = fileURLToPath(new URL("../bin/odin", import.meta.url));
const NODE = process.execPath;
const TIMEOUT = scaled(60_000);
const DEAD = 2 ** 31 - 2;

const dirs = [];
const children = [];
afterEach(() => {
	for (const child of children.splice(0)) child.kill("SIGKILL");
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true, maxRetries: 20 });
});
const temp = () => {
	const dir = mkdtempSync(join(tmpdir(), "odin queue-"));
	dirs.push(dir);
	return dir;
};

/** A queue folder of its own, and callers for it. */
const world = (slots = 1) => {
	const root = join(temp(), "queue");
	const open = (count = slots) => new Queue({ root, slots: count });
	return { root, open };
};
const who = (label) => ({ label, folder: `/work/${label}` });

/** Rewrites the claim of the turn `held` with `fields`. */
const reclaim = (held, fields) => {
	const file = `${held}.json`;
	const claim = JSON.parse(readFileSync(file, "utf-8"));
	writeFileSync(file, JSON.stringify({ ...claim, ...fields }));
};

/** Sets the last sign of life of `file` to `at` (ms since 1970). */
const lastSeen = (file, at) => utimesSync(file, at / 1000, at / 1000);
const twoMinutesAgo = () => Date.now() - 120_000;

/** One look at the queue of `w` by a new caller. */
const look = (w) => {
	const queue = w.open();
	const ticket = queue.join(who("next"));
	const turn = queue.tryTake(ticket);
	rmSync(ticket, { force: true });
	return turn;
};

describe("the queue's slots", () => {
	it("one slot: the callers take turns in the order they came", () => {
		const w = world();
		const [a, b, c] = [w.open(), w.open(), w.open()];
		const tickets = [a.join(who("a")), b.join(who("b")), c.join(who("c"))];
		const first = a.tryTake(tickets[0]);
		expect(first.held).not.toBeNull();

		const blocked = b.tryTake(tickets[1]);
		expect(blocked).toMatchObject({
			held: null,
			ahead: 0,
			holders: [{ label: "a", folder: "/work/a" }],
		});
		expect(c.tryTake(tickets[2])).toMatchObject({ held: null, ahead: 1 });

		releaseSlot(first.held);
		expect(c.tryTake(tickets[2])).toMatchObject({ held: null, ahead: 1 });
		expect(b.tryTake(tickets[1]).held).not.toBeNull();
		expect(c.tryTake(tickets[2])).toMatchObject({
			held: null,
			holders: [{ label: "b" }],
		});
	});

	it("two slots run two, and the third waits", () => {
		const w = world(2);
		const turns = ["a", "b", "c"].map((label) => {
			const queue = w.open();
			return queue.tryTake(queue.join(who(label)));
		});
		expect(turns.map(({ held }) => held !== null)).toEqual([true, true, false]);
		expect(turns[2].holders.map(({ label }) => label)).toEqual(["a", "b"]);
	});

	it("a caller that asks for one slot runs beside a holder that asked for two", () => {
		const w = world(2);
		const [a, b] = [w.open(), w.open()];
		const first = a.tryTake(a.join(who("a")));
		b.tryTake(b.join(who("b")));
		releaseSlot(first.held);
		const c = w.open(1);
		expect(c.tryTake(c.join(who("c"))).held).not.toBeNull();
		const d = w.open(1);
		expect(d.tryTake(d.join(who("d")))).toMatchObject({
			held: null,
			ahead: 0,
			holders: [{ label: "c" }, { label: "b" }],
		});
	});

	it("a caller that asks for one slot first in line leaves no slot empty that a later one asked for", () => {
		const w = world();
		const [a, b, c] = [w.open(1), w.open(1), w.open(2)];
		a.tryTake(a.join(who("a")));
		const [second, third] = [b.join(who("b")), c.join(who("c"))];
		expect(c.tryTake(third)).toMatchObject({ held: null, ahead: 1 });
		expect(b.tryTake(second).held).not.toBeNull();
		expect(c.tryTake(third)).toMatchObject({
			held: null,
			ahead: 0,
			holders: [{ label: "a" }, { label: "b" }],
		});
	});

	it("callers that all ask for one slot still run one at a time", () => {
		const w = world();
		const [a, b] = [w.open(), w.open()];
		a.tryTake(a.join(who("a")));
		const ticket = b.join(who("b"));
		b.tryTake(ticket);
		expect(b.tryTake(ticket)).toMatchObject({
			held: null,
			holders: [{ label: "a" }],
		});
	});

	it("a caller that asked for two and died, waiting or running, gives no slot more", () => {
		const w = world();
		const [a, b, c] = [w.open(1), w.open(2), w.open(1)];
		const held = a.tryTake(a.join(who("a")));
		const other = b.tryTake(b.join(who("b")));
		reclaim(other.held, { pid: DEAD });
		const waiting = join(w.root, "waiting");
		writeFileSync(join(waiting, `000000000000001-${DEAD}-1`), "2");
		const quiet = join(waiting, `000000000000002-${process.ppid}-1`);
		writeFileSync(quiet, "2");
		lastSeen(quiet, twoMinutesAgo());
		expect(c.tryTake(c.join(who("c")))).toMatchObject({
			held: null,
			holders: [{ label: "a" }],
		});
		expect(held.held).not.toBeNull();
	});

	it("files of an older Odin, without the number of slots, count as one", () => {
		const w = world();
		const a = w.open(2);
		const first = a.tryTake(a.join(who("a")));
		reclaim(first.held, { slots: undefined });
		writeFileSync(
			join(w.root, "waiting", `999999999999999-${process.pid}-9`),
			"",
		);
		const b = w.open(1);
		expect(b.tryTake(b.join(who("b")))).toMatchObject({
			held: null,
			holders: [{ label: "a" }],
		});
	});

	it("a dead holder's slot is taken at once, and the caller learns whose it was", () => {
		const w = world();
		const a = w.open();
		reclaim(a.tryTake(a.join(who("a"))).held, { pid: DEAD });
		const turn = look(w);
		expect(turn.held).not.toBeNull();
		expect(turn.tookOver).toBe('"a" is gone');
	});

	it("a holder stays one while the process that stops its command still runs", () => {
		const w = world();
		const a = w.open();
		const { held } = a.tryTake(a.join(who("a")));
		reclaim(held, { pid: DEAD });
		writeFileSync(`${held}.run`, String(process.pid));
		expect(look(w).held).toBeNull();
	});

	it("silence alone takes no slot: the same process is still there", () => {
		const w = world();
		const a = w.open();
		const { held } = a.tryTake(a.join(who("a")));
		reclaim(held, { pid: DEAD });
		const sign = `${held}.run`;
		writeFileSync(sign, String(process.pid));
		// Two minutes off, and later than the start of this process, which is younger than
		// two minutes: so it lies ahead, which counts as silence too.
		lastSeen(sign, Date.now() + 120_000);
		expect(look(w).held).toBeNull();
		// The look that asked the system leaves a sign for the next one.
		expect(Math.abs(Date.now() - statSync(sign).mtimeMs)).toBeLessThan(60_000);
	});

	it("a reused pid: the process started after the last sign of life", () => {
		const w = world();
		const a = w.open();
		const { held } = a.tryTake(a.join(who("a")));
		const longAgo = performance.timeOrigin - 3600_000;
		reclaim(held, { since: new Date(longAgo).toISOString() });
		writeFileSync(`${held}.run`, String(process.pid));
		expect(look(w).held).toBeNull();
		lastSeen(`${held}.run`, longAgo);
		expect(look(w)).toMatchObject({ tookOver: '"a" is gone' });
	});

	it("a claim nobody can read holds the slot for a while, not for good", () => {
		const w = world();
		const a = w.open();
		const { held } = a.tryTake(a.join(who("a")));
		writeFileSync(`${held}.json`, '{"pid":');
		expect(look(w).held).toBeNull();
		lastSeen(`${held}.json`, twoMinutesAgo());
		expect(look(w).tookOver).toContain("nobody can tell");
	});

	it("a turn that a newer one replaced holds nothing", () => {
		const w = world();
		const a = w.open();
		const { held } = a.tryTake(a.join(who("a")));
		expect(isHolding(w.root, held)).toBe(true);
		const next = join(dirname(held), "2");
		writeFileSync(`${next}.json`, readFileSync(`${held}.json`));
		expect(isHolding(w.root, held)).toBe(false);
		expect(isHolding(w.root, next)).toBe(true);
	});

	it("a dead ticket that cannot be deleted is no error", () => {
		const w = world();
		const queue = w.open();
		const ticket = queue.join(who("b"));
		// A folder, which a plain delete refuses, as Windows does for a file in use.
		mkdirSync(join(dirname(ticket), `${"0".repeat(15)}-${DEAD}-1`));
		expect(queue.tryTake(ticket).held).not.toBeNull();
	});

	it("a waiting process that died, or whose pid is reused, holds nobody up", () => {
		const w = world();
		const queue = w.open();
		const ticket = queue.join(who("b"));
		const waiting = dirname(ticket);
		const early = (pid) => join(waiting, `${"0".repeat(15)}-${pid}-x`);
		writeFileSync(early(DEAD), "");
		writeFileSync(early(process.ppid), "");
		expect(queue.tryTake(ticket)).toMatchObject({ held: null, ahead: 1 });
		utimesSync(early(process.ppid), 1, 1);
		expect(queue.tryTake(ticket).held).not.toBeNull();
		expect(readdirSync(waiting)).not.toContain(basename(early(DEAD)));
	});

	it("a caller that comes late with an old claim gives way to the newer one", () => {
		const w = world();
		const a = w.open();
		const slot = dirname(a.tryTake(a.join(who("a"))).held);
		writeFileSync(join(slot, "7.json"), JSON.stringify({ pid: process.pid }));
		const b = w.open();
		expect(b.claim(slot, 2, who("b"))).toBeNull();
		expect(readdirSync(slot)).not.toContain("2.json");
	});
});

describe("the short runs, beside an older Odin that shares the folder", () => {
	/** The files that an Odin without `--short` leaves for a heavy run at work, and for one
	    that waits. */
	const olderRuns = (root) => {
		const pid = process.pid;
		const since = new Date().toISOString();
		mkdirSync(join(root, "slot-0"), { recursive: true });
		mkdirSync(join(root, "waiting"));
		const held = join(root, "slot-0", "1");
		writeFileSync(
			`${held}.json`,
			`{"pid":${pid},"label":"pnpm test","folder":"/work/old","slots":1,"since":"${since}"}`,
		);
		writeFileSync(`${held}.run`, String(pid));
		writeFileSync(join(root, "waiting", `000000000000001-${pid}-1`), "1");
		return held;
	};
	const shortTurn = (root, label) => {
		const queue = new Queue({ root: shortLane(root), slots: 1 });
		return queue.tryTake(queue.join(who(label)));
	};

	it("its heavy runs, at work and waiting, hold up no short run", () => {
		const { root } = world();
		const older = olderRuns(root);
		const { held } = shortTurn(root, "spec");
		expect(held).not.toBeNull();
		expect(isHolding(root, older)).toBe(true);
		expect(isHolding(root, held)).toBe(true);
		// So the processor, which the heavy run fills, is not looked at.
		expect(runsBeside(root, held)).toBe(true);
	});

	it("a short run, at work or waiting, leaves nothing where the older one looks", () => {
		const w = world();
		expect(shortTurn(w.root, "spec").held).not.toBeNull();
		expect(shortTurn(w.root, "next")).toMatchObject({
			held: null,
			holders: [{ label: "spec" }],
		});
		// An older one reads `waiting`, `slot-<n>` and the file short.json.
		expect(readdirSync(w.root)).toEqual(["short"]);
		expect(look(w)).toMatchObject({ slots: 1, tookOver: null });
	});

	it("a heavy run is still written as the older one reads it", () => {
		const w = world();
		const { held } = look(w);
		const claim = JSON.parse(readFileSync(`${held}.json`, "utf-8"));
		const fields = ["pid", "label", "folder", "slots", "since"];
		expect(Object.keys(claim)).toEqual(fields);
		expect(held).toBe(join(w.root, "slot-0", "1"));
	});

	it(
		"the launcher takes the call of an older one that waited while it was replaced",
		() => {
			const dir = temp();
			const base = join(dir, "call");
			const command = [NODE, "-e", "setInterval(() => {}, 1000)"];
			writeFileSync(
				`${base}.json`,
				JSON.stringify({
					...{ owner: process.pid, held: null, command },
					...{ timeLimit: 300, cwd: dir },
				}),
			);
			const launcher = new URL("../src/queue-launch.ts", import.meta.url);
			spawnSync(NODE, [fileURLToPath(launcher), base], { timeout: TIMEOUT });
			expect(JSON.parse(readFileSync(`${base}.end`, "utf-8"))).toEqual({
				kind: "stopped",
				message:
					"it ran longer than its limit of 0.005 min (--time-limit) and was ended",
			});
		},
		TIMEOUT,
	);
});

describe("the label of a command without one", () => {
	it.each([
		[["pnpm", "test"], "pnpm test"],
		[["/usr/bin/npx", "stryker", "run", "x"], "npx stryker run"],
		[["tool", "--token", "secret"], "tool"],
	])("%j is %s", (command, label) => {
		expect(defaultLabel(command)).toBe(label);
	});
});

const envOf = (root, extra = {}) => {
	const env = { ...process.env, ODIN_QUEUE_DIR: root, ...extra };
	for (const name of ["ODIN_QUEUE_HELD", "ODIN_QUEUE_SLOTS"])
		if (!(name in extra)) delete env[name];
	return env;
};

const run = (root, args, { env, ...options } = {}) =>
	spawnSync(NODE, [ODIN, "queue", ...args], {
		cwd: dirname(root),
		encoding: "utf-8",
		env: envOf(root, env),
		timeout: TIMEOUT,
		...options,
	});

/** Starts `odin queue` without waiting for it; `ended` has its exit code and stderr. */
const start = (root, args) => {
	const child = spawn(NODE, [ODIN, "queue", ...args], {
		cwd: dirname(root),
		env: envOf(root),
		stdio: ["ignore", "ignore", "pipe"],
	});
	children.push(child);
	let stderr = "";
	child.stderr.on("data", (chunk) => {
		stderr += chunk;
	});
	const ended = new Promise((done) => {
		child.on("exit", (code) => done({ code, stderr }));
	});
	return { child, ended, errors: () => stderr };
};

const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const until = async (what, isTrue) => {
	const end = Date.now() + scaled(30_000);
	while (!isTrue()) {
		if (Date.now() > end) throw new Error(`waited too long for ${what}`);
		await pause(50);
	}
};

const script = (dir, name, lines) => {
	const file = join(dir, name);
	writeFileSync(file, lines.join("\n"));
	return file;
};

/** A command that runs until `stop` exists, with a grandchild that writes a tick into
    `ticks` as long as it lives. The middle process keeps the grandchild out of Node's
    own clean-up on Windows. */
const longCommand = (dir) => {
	const [ticks, stop] = [join(dir, "ticks"), join(dir, "stop")];
	const child = script(dir, "child.cjs", [
		'const { appendFileSync, existsSync } = require("node:fs");',
		`const beat = () => appendFileSync(${JSON.stringify(ticks)}, ".");`,
		"beat(); setInterval(beat, 100);",
		`setInterval(() => existsSync(${JSON.stringify(stop)}) && process.exit(), 50);`,
	]);
	const parent = script(dir, "parent.cjs", [
		'const { spawn } = require("node:child_process");',
		'const isWindows = process.platform === "win32";',
		`const call = [process.execPath, ${JSON.stringify(child)}];`,
		"const it = isWindows",
		'	? spawn("cmd.exe", ["/d", "/s", "/c", `"${call.map((p) => `"${p}"`).join(" ")}"`], { windowsVerbatimArguments: true, stdio: "ignore" })',
		'	: spawn(call[0], [call[1]], { stdio: "ignore" });',
		'it.on("exit", () => process.exit(0));',
	]);
	return { ticks, stop, args: ["--", NODE, parent] };
};
const sizeOf = (file) => readFileSync(file).length;

describe("odin queue, run for real", () => {
	it(
		"passes arguments, stdin, output and the exit code through unchanged",
		() => {
			const dir = temp();
			const echo = script(dir, "echo.cjs", [
				'const { readFileSync } = require("node:fs");',
				'process.stdout.write(JSON.stringify([process.argv.slice(2), readFileSync(0, "utf-8")]));',
				'process.stderr.write("from stderr\\n");',
				"process.exit(7);",
			]);
			const args = ["two words", 'a "quote"', "%PATH%", "a&b>c", "--help", "é"];
			const res = run(join(dir, "queue"), ["--", NODE, echo, ...args], {
				input: "typed",
			});
			expect(JSON.parse(res.stdout)).toEqual([args, "typed"]);
			expect(res.status).toBe(7);
			expect(res.stderr).toContain("from stderr");
			expect(res.stderr).toContain("the command itself ended with exit 7");
			expect(res.stderr).not.toContain("broken");
		},
		TIMEOUT,
	);

	it(
		"four callers at once never run at the same time",
		async () => {
			const dir = temp();
			const log = join(dir, "log");
			const work = script(dir, "work.cjs", [
				'const { appendFileSync } = require("node:fs");',
				`const note = (what) => appendFileSync(${JSON.stringify(log)}, what);`,
				'note("<"); setTimeout(() => note(">"), 100);',
			]);
			const runs = [1, 2, 3, 4].map(() =>
				start(join(dir, "queue"), ["--", NODE, work]),
			);
			const codes = await Promise.all(runs.map(({ ended }) => ended));
			expect(codes.map(({ code }) => code)).toEqual([0, 0, 0, 0]);
			expect(readFileSync(log, "utf-8")).toBe("<><><><>");
		},
		TIMEOUT,
	);

	it(
		"a caller that waits says who holds the slot, and --max-wait gives up with exit 124",
		async () => {
			const dir = temp();
			const root = join(dir, "queue");
			const { ticks, stop, args } = longCommand(dir);
			const holder = start(root, ["--label", "big suite", ...args]);
			await until("the command", () => existsSync(ticks));

			const ran = join(dir, "ran");
			const late = run(root, [
				...["--max-wait", "0", "--"],
				...[NODE, "-e", `fs.writeFileSync(${JSON.stringify(ran)}, "")`],
			]);
			expect(late.status).toBe(124);
			expect(late.stderr).toMatch(/waiting: "big suite" in .* since \d\d:\d\d/);
			expect(late.stderr).toContain("the command did not run");
			expect(JSON.parse(late.stdout)).toMatchObject({
				command: "queue",
				status: "broken",
				data: null,
			});
			expect(existsSync(ran)).toBe(false);
			expect(readdirSync(join(root, "waiting"))).toEqual([]);

			writeFileSync(stop, "");
			expect((await holder.ended).code).toBe(0);
		},
		TIMEOUT,
	);

	it(
		"a killed holder: its whole tree ends, and then the next caller runs",
		async () => {
			const dir = temp();
			const root = join(dir, "queue");
			const { ticks, args } = longCommand(dir);
			const holder = start(root, args);
			await until("the command", () => existsSync(ticks));
			const next = start(root, [
				"--",
				NODE,
				"-e",
				`fs.writeFileSync(${JSON.stringify(join(dir, "seen"))}, String(fs.statSync(${JSON.stringify(ticks)}).size))`,
			]);
			await until("the wait line", () => next.errors().includes("waiting"));

			holder.child.kill("SIGKILL");
			expect((await next.ended).code).toBe(0);
			// No tick after the next one started: the grandchild was gone by then.
			await pause(400);
			expect(String(sizeOf(ticks))).toBe(
				readFileSync(join(dir, "seen"), "utf-8"),
			);
		},
		TIMEOUT,
	);

	it(
		"a killed launcher: the command is stopped before the slot is free, and the call is broken",
		async () => {
			const dir = temp();
			const root = join(dir, "queue");
			const ticks = join(dir, "ticks");
			const holder = start(root, [
				...["--", NODE, "-e"],
				`const beat = () => fs.appendFileSync(${JSON.stringify(ticks)}, "."); beat(); setInterval(beat, 50);`,
			]);
			await until("the command", () => existsSync(ticks));
			const launcher = readFileSync(join(root, "slot-0", "1.run"), "utf-8");
			process.kill(Number(launcher), "SIGKILL");
			const { code, stderr } = await holder.ended;
			expect(code).toBe(125);
			expect(stderr).toContain("did not come to its end");
			const size = sizeOf(ticks);
			await pause(300);
			expect(sizeOf(ticks)).toBe(size);
		},
		TIMEOUT,
	);

	it.each([0, 3])(
		"exit %i survives a reader of stderr that is gone",
		async (code) => {
			const dir = temp();
			// A dead turn, so that the queue has something to say before the command too.
			mkdirSync(join(dir, "queue", "slot-0"), { recursive: true });
			writeFileSync(
				join(dir, "queue", "slot-0", "1.json"),
				JSON.stringify({ pid: DEAD, label: "dead" }),
			);
			const child = spawn(
				NODE,
				[ODIN, "queue", "--", NODE, "-e", `process.exit(${code})`],
				{
					cwd: dir,
					env: envOf(join(dir, "queue")),
					stdio: ["ignore", "ignore", "pipe"],
				},
			);
			child.stderr.destroy();
			const ended = await new Promise((done) => child.on("exit", done));
			expect(ended).toBe(code);
		},
		TIMEOUT,
	);

	it.runIf(process.platform === "win32")(
		"a network folder: a program runs in it, and a script for cmd.exe is refused",
		() => {
			// The long name: a temp folder may be given by its short one (RUNNER~1).
			const dir = realpathSync.native(temp());
			const root = join(dir, "queue");
			const unc = `\\\\localhost\\${dir[0]}$${dir.slice(2)}`;
			const where = run(root, ["--", NODE, "-p", "process.cwd()"], {
				cwd: unc,
			});
			expect(where.stdout.trim().toLowerCase()).toBe(unc.toLowerCase());
			const shim = script(dir, "suite.cmd", ["@echo ran"]);
			const refused = run(root, ["--", shim], { cwd: unc });
			expect(refused.status).toBe(126);
			expect(refused.stdout).not.toContain("ran\r\n");
			expect(refused.stderr).toContain("network folder");
		},
		TIMEOUT,
	);

	it(
		"a caller killed while it waits leaves the queue to the next one",
		async () => {
			const dir = temp();
			const root = join(dir, "queue");
			const { ticks, stop, args } = longCommand(dir);
			const holder = start(root, args);
			await until("the command", () => existsSync(ticks));
			const waiter = start(root, ["--", NODE, "-e", ""]);
			await until("the wait line", () => waiter.errors().includes("waiting"));
			waiter.child.kill("SIGKILL");
			await waiter.ended;
			writeFileSync(stop, "");
			await holder.ended;
			expect(run(root, ["--", NODE, "-e", ""]).status).toBe(0);
		},
		TIMEOUT,
	);

	it(
		"a queue inside a queue runs at once, with its own exit code",
		() => {
			const root = join(temp(), "queue");
			const inner = [NODE, ODIN, "queue", "--max-wait", "0", "--"];
			const res = run(root, ["--", ...inner, NODE, "-e", "process.exit(5)"]);
			expect(res.status).toBe(5);
			expect(res.stderr).not.toContain("waiting");
		},
		TIMEOUT,
	);

	it(
		"a slot named by the environment that nobody holds any more is no pass",
		async () => {
			const dir = temp();
			const root = join(dir, "queue");
			run(root, ["--", NODE, "-e", ""]);
			const { ticks, stop, args } = longCommand(dir);
			const holder = start(root, args);
			await until("the command", () => existsSync(ticks));
			const env = { ODIN_QUEUE_HELD: join(root, "slot-0", "1") };
			const res = run(root, ["--max-wait", "0", "--", NODE, "-e", ""], { env });
			expect(res.status).toBe(124);
			writeFileSync(stop, "");
			await holder.ended;
		},
		TIMEOUT,
	);

	it(
		"a command that does not exist is exit 127, at once",
		() => {
			const res = run(join(temp(), "queue"), ["--", "no-such-command-odin"]);
			expect(res.status).toBe(127);
			expect(res.stderr).toContain("odin queue: broken: ");
			expect(JSON.parse(res.stdout).summary).toContain("no-such-command-odin");
		},
		TIMEOUT,
	);

	it(
		"a command that is there but cannot start is exit 126",
		() => {
			const dir = temp();
			const isWindows = process.platform === "win32";
			const file = join(dir, isWindows ? "bad.exe" : "bad");
			writeFileSync(file, "#!/no/such/interpreter\n", { mode: 0o755 });
			const res = run(join(dir, "queue"), ["--", file]);
			expect(res.status).toBe(126);
			expect(res.stderr).toContain("odin queue: broken: ");
		},
		TIMEOUT,
	);

	it.runIf(process.platform === "win32")(
		"a line too long for cmd.exe is exit 126, never the command's own failure",
		() => {
			const dir = temp();
			const file = script(dir, "tool.cmd", ["@echo ran"]);
			const res = run(join(dir, "queue"), ["--", file, "a".repeat(9000)]);
			expect(res.status).toBe(126);
			expect(res.stderr).toContain("8191");
			expect(res.stderr).not.toContain("the command itself");
		},
		TIMEOUT,
	);

	it(
		"a command over its --time-limit is ended with all it started, and the slot is free",
		async () => {
			const dir = temp();
			const { ticks, args } = longCommand(dir);
			const root = join(dir, "queue");
			const res = run(root, ["--time-limit", "0.05", ...args]);
			expect(res.status).toBe(125);
			expect(res.stderr).toContain("ran longer than its limit of 0.05 min");
			const size = sizeOf(ticks);
			await pause(500);
			expect(sizeOf(ticks)).toBe(size);
			const quick = ["--max-wait", "0", "--", NODE, "-e", ""];
			expect(run(root, quick).status).toBe(0);
		},
		TIMEOUT,
	);

	it(
		"a --short run passes a heavy one at work and one that waits, also with a queue inside it",
		async () => {
			const dir = temp();
			const root = join(dir, "queue");
			const { ticks, stop, args } = longCommand(dir);
			const holder = start(root, args);
			await until("the command", () => existsSync(ticks));
			const waiter = start(root, ["--", NODE, "-e", ""]);
			await until("the wait line", () => waiter.errors().includes("waiting"));

			const quick = ["--max-wait", "0", "--", NODE, "-e", "process.exit(5)"];
			const short = run(root, ["--short", ...quick], {
				env: { ODIN_QUEUE_SLOTS: "2" },
			});
			expect(short.status, short.stderr).toBe(5);
			expect(short.stderr).not.toContain("waiting");
			const inner = ["--", NODE, ODIN, "queue", ...quick];
			const outer = run(root, ["--short", ...inner]);
			expect(outer.status, outer.stderr).toBe(5);

			expect(holder.child.exitCode).toBeNull();
			expect(waiter.child.exitCode).toBeNull();
			writeFileSync(stop, "");
			expect((await holder.ended).code).toBe(0);
			expect((await waiter.ended).code).toBe(0);
		},
		TIMEOUT,
	);

	it(
		"--short runs never run at the same time",
		async () => {
			const dir = temp();
			const log = join(dir, "log");
			const work = script(dir, "work.cjs", [
				'const { appendFileSync } = require("node:fs");',
				`const note = (what) => appendFileSync(${JSON.stringify(log)}, what);`,
				'note("<"); setTimeout(() => note(">"), 100);',
			]);
			const runs = [1, 2, 3].map(() =>
				start(join(dir, "queue"), ["--short", "--", NODE, work]),
			);
			const codes = await Promise.all(runs.map(({ ended }) => ended));
			expect(codes.map(({ code }) => code)).toEqual([0, 0, 0]);
			expect(readFileSync(log, "utf-8")).toBe("<><><>");
		},
		TIMEOUT,
	);

	it(
		"a --short run over its limit is ended with all it started, and told to run without --short",
		async () => {
			const dir = temp();
			const { ticks, args } = longCommand(dir);
			const root = join(dir, "queue");
			const res = run(root, ["--short", "--time-limit", "0.05", ...args]);
			expect(res.status).toBe(125);
			expect(res.stderr).toContain(
				"ran longer than its limit of 0.05 min (--short)",
			);
			expect(res.stderr).toContain("run it again without --short");
			const size = sizeOf(ticks);
			await pause(500);
			expect(sizeOf(ticks)).toBe(size);
		},
		TIMEOUT,
	);

	it(
		"a killed --short run does not hold up the next one",
		async () => {
			const dir = temp();
			const root = join(dir, "queue");
			const { ticks, args } = longCommand(dir);
			const holder = start(root, ["--short", ...args]);
			await until("the command", () => existsSync(ticks));
			const quick = ["--", NODE, "-e", ""];
			const blocked = run(root, ["--short", "--max-wait", "0", ...quick]);
			expect(blocked.status).toBe(124);
			holder.child.kill("SIGKILL");
			await holder.ended;
			expect(run(root, ["--short", ...quick]).status).toBe(0);
		},
		TIMEOUT,
	);

	it(
		"a --short run is in the record of runs",
		() => {
			const repo = ignoredOdinRepo(temp());
			const command = [NODE, "-e", "process.exit(3)"];
			const root = join(temp(), "queue");
			const res = run(root, ["--short", "--", ...command], { cwd: repo });
			expect(res.status, res.stderr).toBe(3);
			const record = join(repo, ".git", "odin", "suite", "runs.jsonl");
			const lines = readFileSync(record, "utf-8").trim().split("\n");
			expect(lines.map((line) => JSON.parse(line))).toMatchObject([
				{ command, exit: 3 },
			]);
		},
		TIMEOUT,
	);

	it("a --short run has two minutes by day and at night, and may ask for less only", () => {
		const dir = temp();
		for (const night of ["", "1"]) {
			vi.stubEnv("ODIN_RUN", night);
			vi.stubEnv("ODIN_RUN_NIGHT", night);
			expect(shortLimitOf(undefined, dir)).toBe(2 * 60_000);
		}
		vi.unstubAllEnvs();
		expect(shortLimitOf("0.5", dir)).toBe(30_000);
		expect(shortLimitOf("2", dir)).toBe(2 * 60_000);
		for (const text of ["2.1", "0"])
			expect(() => shortLimitOf(text, dir)).toThrow("2 minutes at most");
	});

	it("a command has two hours in a session of the night, and no limit by day", () => {
		const dir = temp();
		// The suite itself may run in a session of the night.
		vi.stubEnv("ODIN_RUN", "");
		expect(timeLimitOf(undefined, dir)).toBe(null);
		vi.stubEnv("ODIN_RUN", "1");
		vi.stubEnv("ODIN_RUN_NIGHT", "1");
		expect(timeLimitOf(undefined, dir)).toBe(120 * 60_000);
		expect(timeLimitOf("0", dir)).toBe(null);
		expect(timeLimitOf("5", dir)).toBe(5 * 60_000);
		vi.unstubAllEnvs();
	});

	it("the suite that odin run starts has two hours while the night is on, and no limit by day", () => {
		const repo = ignoredOdinRepo(temp());
		expect(nightLimit(repo)).toEqual([]);
		nightOn(repo);
		expect(nightLimit(repo)).toEqual(["--time-limit", "120"]);
	});

	it("night.command_minutes sets another limit, for both, and the session is told it", () => {
		const repo = ignoredOdinRepo(temp());
		const night = { command_minutes: 300 };
		const config = JSON.stringify({ version: 1, night });
		put(repo, ".odin/config.json", config);
		nightOn(repo);
		expect(nightLimit(repo)).toEqual(["--time-limit", "300"]);
		vi.stubEnv("ODIN_RUN", "1");
		expect(timeLimitOf(undefined, repo)).toBe(300 * 60_000);
		vi.unstubAllEnvs();
		const at = { until: new Date(), cross: false };
		expect(nightRules(at, [], 300)).toContain("ended after 300 minutes");
		put(repo, ".odin/config.json", config.replace("300", "0"));
		expect(() => nightLimit(repo)).toThrow("night.command_minutes");
	});

	it(
		"a queue folder that cannot be used is exit 125, and names the folder",
		() => {
			const root = join(temp(), "file");
			writeFileSync(root, "");
			const res = run(root, ["--", NODE, "-e", ""]);
			expect(res.status).toBe(125);
			expect(res.stderr).toContain("queue folder");
			expect(res.stderr).toContain("ODIN_QUEUE_DIR");
		},
		TIMEOUT,
	);

	it.each([
		[["--slots", "0", "--", NODE], {}, "--slots"],
		[["--max-wait", "soon", "--", NODE], {}, "--max-wait"],
		[["--time-limit", "soon", "--", NODE], {}, "--time-limit"],
		[["--short", "--time-limit", "3", "--", NODE], {}, "2 minutes at most"],
		[["--short", "--slots", "2", "--", NODE], {}, "leave out --slots 2"],
		[["--short", "--mutation", "main"], {}, "no option for a mutation run"],
		[["pnpm", "test"], {}, "--"],
		[["--"], {}, "command"],
		[["--nope", "--", NODE], {}, "--nope"],
		[["--", NODE], { ODIN_QUEUE_SLOTS: "many" }, "ODIN_QUEUE_SLOTS"],
	])(
		"the wrong call %j is exit 125 and says why",
		(args, env, named) => {
			const res = run(join(temp(), "queue"), args, { env });
			expect(res.status).toBe(125);
			expect(JSON.parse(res.stdout).summary).toContain(named);
		},
		TIMEOUT,
	);

	it(
		"ODIN_QUEUE_SLOTS sets the number of slots, and --slots wins over it",
		async () => {
			const dir = temp();
			const root = join(dir, "queue");
			const { ticks, stop, args } = longCommand(dir);
			const holder = start(root, args);
			await until("the command", () => existsSync(ticks));
			const env = { ODIN_QUEUE_SLOTS: "2" };
			const quick = ["--max-wait", "0", "--", NODE, "-e", ""];
			expect(run(root, quick, { env }).status).toBe(0);
			expect(run(root, ["--slots", "1", ...quick], { env }).status).toBe(124);
			writeFileSync(stop, "");
			await holder.ended;
		},
		TIMEOUT,
	);

	it.skipIf(process.platform === "win32")(
		"a command ended by a signal is exit 128 + the signal",
		() => {
			const res = run(join(temp(), "queue"), [
				...["--", NODE, "-e", 'process.kill(process.pid, "SIGKILL")'],
			]);
			expect(res.status).toBe(137);
			expect(res.stderr).toContain("SIGKILL");
		},
		TIMEOUT,
	);

	it(
		"leaves no file of the call behind",
		() => {
			const root = join(temp(), "queue");
			run(root, ["--", NODE, "-e", ""]);
			expect(readdirSync(join(root, "calls"))).toEqual([]);
		},
		TIMEOUT,
	);
});
