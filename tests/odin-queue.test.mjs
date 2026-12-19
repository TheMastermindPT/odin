// tests/odin-queue.test.mjs: `odin queue`, the machine-wide queue for heavy commands. The
// first part drives the queue's folder (src/queue-slots.ts) with a clock of its own, so
// nothing waits; the second part runs the real bin/odin. Every test has its own queue
// folder through ODIN_QUEUE_DIR, never the developer's.

import { spawn, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { defaultLabel } from "../src/queue.ts";
import { Queue, releaseSlot } from "../src/queue-slots.ts";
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

/** A queue folder with a clock the test moves. */
const world = (slots = 1) => {
	const root = join(temp(), "queue");
	const clock = { now: 0 };
	const open = (count = slots) =>
		new Queue({ root, slots: count, now: () => clock.now });
	return { root, clock, open };
};
const who = (label) => ({ label, folder: `/work/${label}` });

/** Looks `times` times, two seconds apart, and returns the last answer. */
const lookFor = ({ clock }, queue, ticket, times) => {
	let turn;
	for (let at = 0; at < times; at++) {
		clock.now += 2000;
		turn = queue.tryTake(ticket);
		if (turn.held !== null) return turn;
	}
	return turn;
};

/** Rewrites who holds `held` as the process `pid`. */
const heldBy = (held, pid) => {
	const file = `${held}.json`;
	const claim = JSON.parse(readFileSync(file, "utf-8"));
	writeFileSync(file, JSON.stringify({ ...claim, pid }));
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

	it("a caller that wants one slot waits for a holder of any slot", () => {
		const w = world(2);
		const [a, b] = [w.open(), w.open()];
		const first = a.tryTake(a.join(who("a")));
		b.tryTake(b.join(who("b")));
		releaseSlot(first.held);
		const c = w.open(1);
		expect(c.tryTake(c.join(who("c")))).toMatchObject({
			held: null,
			holders: [{ label: "b" }],
		});
	});

	it("a dead holder's slot is taken at once, and the caller learns whose it was", () => {
		const w = world();
		const a = w.open();
		heldBy(a.tryTake(a.join(who("a"))).held, DEAD);
		const b = w.open();
		const turn = b.tryTake(b.join(who("b")));
		expect(turn.held).not.toBeNull();
		expect(turn.tookOver).toBe("a");
	});

	it("a holder stays one while the process that stops its command still runs", () => {
		const w = world();
		const a = w.open();
		const { held } = a.tryTake(a.join(who("a")));
		heldBy(held, DEAD);
		writeFileSync(`${held}.run`, String(process.pid));
		const b = w.open();
		expect(b.tryTake(b.join(who("b"))).held).toBeNull();
	});

	it("a reused pid: alive but without a sign of life, it loses the slot", () => {
		const w = world();
		const a = w.open();
		const { held } = a.tryTake(a.join(who("a")));
		heldBy(held, process.ppid);
		const b = w.open();
		const ticket = b.join(who("b"));
		expect(lookFor(w, b, ticket, 10).held).toBeNull();
		expect(lookFor(w, b, ticket, 60)).toMatchObject({ tookOver: "a" });
	});

	it("a long run that shows signs of life keeps the slot", () => {
		const w = world();
		const a = w.open();
		const { held } = a.tryTake(a.join(who("a")));
		writeFileSync(`${held}.run`, String(process.pid));
		const b = w.open();
		const ticket = b.join(who("b"));
		for (let beat = 1; beat < 20; beat++) {
			utimesSync(`${held}.run`, beat, beat);
			expect(lookFor(w, b, ticket, 10).held).toBeNull();
		}
	});

	it("one long pause of the waiting process is not read as a holder gone silent", () => {
		const w = world();
		const a = w.open();
		a.tryTake(a.join(who("a")));
		const b = w.open();
		const ticket = b.join(who("b"));
		b.tryTake(ticket);
		w.clock.now += 8 * 3600 * 1000;
		expect(b.tryTake(ticket).held).toBeNull();
	});

	it("a claim nobody can read holds the slot for a while, not for good", () => {
		const w = world();
		const a = w.open();
		const { held } = a.tryTake(a.join(who("a")));
		writeFileSync(`${held}.json`, '{"pid":');
		const b = w.open();
		const ticket = b.join(who("b"));
		expect(lookFor(w, b, ticket, 10).held).toBeNull();
		expect(lookFor(w, b, ticket, 60).held).not.toBeNull();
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
