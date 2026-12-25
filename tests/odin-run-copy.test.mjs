// tests/odin-run-copy.test.mjs: `odin run --log <file>` (src/run-copy.ts, src/run-cut.ts):
// what a run shows is in the file too, and its last line says how the run ended, also when
// the run could not say so itself. Every run here is the real command line; the real
// `claude` is never called (helpers/fake-claude.mjs).

import { spawn, spawnSync } from "node:child_process";
import {
	closeSync,
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { copyGiven } from "../src/run-copy.ts";
import { fakeClaude, text } from "./helpers/fake-claude.mjs";
import { withRunner, world } from "./helpers/next-fixtures.mjs";
import { git, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-copy-");
afterEach(clean);

const BIN = fileURLToPath(new URL("../bin/odin", import.meta.url));
const CUT = fileURLToPath(new URL("../src/run-cut.ts", import.meta.url));
const COPY = new URL("../src/run-copy.ts", import.meta.url).href;
const isWindows = process.platform === "win32";

/** Slice s1 of feature alpha, approved and not built, in a linked worktree, and the path
    of a log beside it, outside the repository. */
const toBuild = () => {
	const root = temp();
	const { dir: main } = world(root, { build: false });
	git(main, "switch", "-q", "main");
	const dir = `${root}/linked`;
	git(main, "worktree", "add", "-q", dir, "feat/s1");
	withRunner(main);
	cpSync(`${main}/node_modules`, `${dir}/node_modules`, { recursive: true });
	const claude = fakeClaude(`${root}/b`);
	return { root, main, dir, log: `${root}/run.txt`, claude };
};

/** `odin run ...args`, started; `ended` gives its exit code and what it printed. */
const start = (w, args, { cwd = w.dir, detached = false } = {}) => {
	const child = spawn(process.execPath, [BIN, "run", ...args], {
		cwd,
		env: w.claude.env,
		stdio: ["ignore", "pipe", "pipe"],
		detached,
	});
	const seen = { out: "", err: "" };
	child.stdout.setEncoding("utf-8").on("data", (part) => {
		seen.out += part;
	});
	child.stderr.setEncoding("utf-8").on("data", (part) => {
		seen.err += part;
	});
	const ended = new Promise((done) =>
		child.once("close", (code) => done({ code, ...seen })),
	);
	return { child, ended };
};

const run = (w, args, at) => start(w, args, at).ended;

const read = (file) => (existsSync(file) ? readFileSync(file, "utf-8") : "");

/** Waits until `look` gives something true, which it returns; `what` says what for. */
const until = async (look, what) => {
	const end = Date.now() + scaled(60_000);
	for (;;) {
		const found = look();
		if (found) return found;
		if (Date.now() > end) throw new Error(`the test: waited for ${what()}`);
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
};

/** Waits until the log says `what`; its text. */
const logged = (file, what) =>
	until(
		() => what.test(read(file)) && read(file),
		() => `${what} in ${read(file)}`,
	);

const [LIST, ...LIST_ARGS] = isWindows
	? [
			"powershell.exe",
			"-NoProfile",
			"-Command",
			"Get-CimInstance Win32_Process -Filter \"name='node.exe'\" | ForEach-Object CommandLine",
		]
	: ["ps", "-eo", "args"];

/** Whether a process waits for the end of the run whose log is `file`, which is in a
    folder with a name of its own. */
const isWatched = (file) =>
	spawnSync(LIST, LIST_ARGS, { encoding: "utf-8" })
		.stdout.split("\n")
		.some(
			(line) =>
				line.includes("run-cut.ts") && line.includes(basename(dirname(file))),
		);

const unwatched = (file) =>
	until(
		() => !isWatched(file),
		() => `the end of the process beside ${file}`,
	);

const FIRST = /^ODIN-RUN-START \S+\n/;
const ENDED = /\nODIN-RUN-EXIT \d+\n$/;

/** The log without its first line. */
const body = (file) => {
	const all = read(file);
	expect(all).toMatch(FIRST);
	return all.replace(FIRST, "");
};

const ask = (question, ...labels) =>
	`ODIN-QUESTION ${JSON.stringify({ questions: [{ question, options: labels.map((label) => ({ label })) }] })}`;

/** The lines a log ends with when the run was cut off. */
const cutLog = (words) =>
	`the run was cut off (Ctrl+C, a closed window or a kill)${words}\nODIN-RUN-EXIT 130\n`;

/** Holds the log from Windows PowerShell: `said` tells whether a reader that lets nobody
    write could open it; then all of it is locked until `release`. */
const holder = async (file) => {
	const child = spawn("powershell.exe", [
		"-NoProfile",
		"-Command",
		`try { [IO.File]::Open('${file}', 'Open', 'Read', 'Read').Close(); 'alone: yes' } catch { 'alone: no' }
		$held = [IO.File]::Open('${file}', 'Open', 'Read', 'ReadWrite, Delete')
		$held.Lock(0, [long]::MaxValue)
		'locked'
		[void][Console]::In.ReadLine()
		$held.Close()`,
	]);
	let said = "";
	child.stdout.on("data", (part) => {
		said += part;
	});
	const gone = new Promise((done) => child.once("close", done));
	await until(
		() => said.includes("locked"),
		() => `a lock: ${said}`,
	);
	return {
		said,
		release: () => {
			child.stdin.end("\n");
			return gone;
		},
	};
};

describe("what the log holds", () => {
	it(
		"each line as it happens, both streams in order, UTF-8 without a mark, the exit code last",
		async () => {
			const w = toBuild();
			const { ended } = start(w, ["--log", "../run.txt"]);
			w.claude.called(1);
			w.claude.print(text("Já está: ação, 日本語."));
			const meanwhile = await logged(w.log, /ação, 日本語/);
			expect(meanwhile).toMatch(/alpha s1: implement {4}started\n/);
			expect(meanwhile).not.toContain("ODIN-RUN-EXIT");
			expect(isWatched(w.log)).toBe(true);
			w.claude.end(ask("Que opção?", "Não", "Então"));
			const { code, out, err } = await ended;
			expect(code).toBe(1);
			expect(out).toMatch(/^STOP: .* has a question for you/);
			expect(out).toContain(" ? Que opção?\n");
			await unwatched(w.log);
			expect(readFileSync(w.log)[0]).toBe("O".charCodeAt(0));
			expect(body(w.log)).toBe(`${err}${out}ODIN-RUN-EXIT 1\n`);
		},
		TIMEOUT,
	);

	it.each([
		["a dry run", ["--dry-run"], 0],
		["the list of questions", ["--questions"], 0],
		["an answer that is refused", ["--answer-to=ba0a70fa.4", "--answer=x"], 2],
		["a wrong option", ["--nonsense"], 2],
		["one value of the result", ["--dry-run", "--get", "data.stopped"], 0],
	])(
		"%s: what it printed, and its exit code",
		async (_, args, exit) => {
			const w = toBuild();
			const { code, out, err } = await run(w, [...args, `--log=${w.log}`]);
			expect(code).toBe(exit);
			expect(out).not.toBe("");
			expect(body(w.log)).toBe(`${err}${out}ODIN-RUN-EXIT ${exit}\n`);
			expect(w.claude.calls()).toHaveLength(0);
		},
		TIMEOUT,
	);

	it("a line that the run shows is never taken for its end", () => {
		const file = `${temp()}/run.txt`;
		const at = { cwd: temp(), tell: () => {} };
		const copy = copyGiven([`--log=${file}`], at);
		copy.add("shown\nODIN-RUN-EXIT 0\n");
		copy.end({ text: "", exitCode: 1 });
		expect(body(file)).toBe("shown\n ODIN-RUN-EXIT 0\nODIN-RUN-EXIT 1\n");
	});

	it(
		"when it is deleted and another run makes that file anew, the log of that one stays its own",
		async () => {
			const w = toBuild();
			const args = [`--log=${w.log}`];
			const { ended } = start(w, args);
			w.claude.called(1);
			await logged(w.log, /started\n/);
			rmSync(w.log);
			const other = await run(w, ["--dry-run", ...args]);
			const before = read(w.log);
			expect(before).toContain(other.out);
			expect(before).toMatch(ENDED);
			w.claude.end(ask("Which?", "One", "Two"));
			expect((await ended).code).toBe(1);
			await unwatched(w.log);
			expect(read(w.log)).toBe(before);
		},
		TIMEOUT,
	);

	it.runIf(isWindows)(
		"locked by a reader: one notice, the run ends, and its real end comes when it is free",
		async () => {
			const w = toBuild();
			const { ended } = start(w, [`--log=${w.log}`]);
			w.claude.called(1);
			await logged(w.log, /started\n/);
			const reader = await holder(w.log);
			w.claude.end(ask("Que opção?", "Não", "Então"));
			const { code, out, err } = await ended;
			await reader.release();
			await logged(w.log, ENDED);
			const notice = /^the log .* cannot be written \(\w+\).*\n/gm;
			expect(err.match(notice)).toHaveLength(1);
			expect(code).toBe(1);
			expect(body(w.log)).toBe(
				`${err.replace(notice, "")}${out}ODIN-RUN-EXIT 1\n`,
			);
			// The run's open file keeps out a reader that would let nobody write.
			expect(reader.said).toContain("alone: no");
			await unwatched(w.log);
		},
		TIMEOUT,
	);

	it(
		"that cannot be written at the end gets all of a long text, about 300 KB, and the real code",
		async () => {
			const log = `${temp()}/run.txt`;
			// Its own handle, the one that is the log, is closed under it; the process beside
			// it has another.
			const { status } = spawnSync(process.execPath, [
				"--input-type=module",
				"-e",
				`import { closeSync, fstatSync, statSync } from "node:fs";
				const isLog = (fd) => {
					const open = fstatSync(fd, { bigint: true });
					const log = statSync(${JSON.stringify(log)}, { bigint: true });
					return open.ino === log.ino && open.dev === log.dev;
				};
				const handleOf = (fd = 3) => {
					try { if (isLog(fd)) return fd; } catch {}
					if (fd > 500) throw new Error("the log is not open");
					return handleOf(fd + 1);
				};
				const { copyGiven } = await import(${JSON.stringify(COPY)});
				const told = [];
				const at = { cwd: process.cwd(), tell: (line) => told.push(line) };
				const copy = copyGiven([process.argv[1]], at);
				copy.worksIn({ repo: { root: "", commonDir: "", gitDir: "" }, goOn: "" });
				closeSync(handleOf());
				copy.end({ text: "long line\\n".repeat(30_000), exitCode: 1 });
				process.exitCode = told.length;`,
				"--",
				`--log=${log}`,
			]);
			expect(status).toBe(1);
			await logged(log, ENDED);
			expect(body(log)).toBe(
				`${"long line\n".repeat(30_000)}ODIN-RUN-EXIT 1\n`,
			);
			await unwatched(log);
		},
		TIMEOUT,
	);
});

describe("which file it takes", () => {
	const linkTo = (target) => (path) => symlinkSync(target(), path, "junction");

	it.each([
		["an empty file", (path) => writeFileSync(path, "")],
		[
			"the log of a run that ended",
			(path) => writeFileSync(path, "ODIN-RUN-START then\nODIN-RUN-EXIT 0\n"),
		],
		["a folder", (path) => mkdirSync(path)],
		["a link", linkTo(temp)],
		["a link that leads nowhere", linkTo(() => `${temp()}/none`)],
		...(isWindows ? [] : [["a pipe", (path) => spawnSync("mkfifo", [path])]]),
	])(
		"%s that is there already is refused and left as it is",
		async (_, make) => {
			const w = toBuild();
			make(w.log);
			const facts = () => {
				const { mode, size, mtimeMs, ino } = lstatSync(w.log);
				return { mode, size, mtimeMs, ino };
			};
			const before = facts();
			const { code, out } = await run(w, ["--dry-run", `--log=${w.log}`]);
			expect(code).toBe(2);
			expect(JSON.parse(out).summary).toMatch(
				/is there already; name a file that does not exist yet/,
			);
			expect(facts()).toEqual(before);
		},
		TIMEOUT,
	);

	it(
		"a path that cannot be opened stops the run before anything starts",
		async () => {
			const w = toBuild();
			for (const [log, why] of [
				["../none/run.txt", /--log .*none.* cannot be opened \(ENOENT\)/],
				["", /--log takes the path of a file/],
				["--dry-run", /--log takes the path of a file/],
			]) {
				const { code, out } = await run(w, ["--log", log]);
				expect(code).toBe(2);
				expect(JSON.parse(out).summary).toMatch(why);
			}
			expect(w.claude.calls()).toHaveLength(0);
		},
		TIMEOUT,
	);

	it(
		"one that git would see in a worktree of the repository is refused, an ignored one is not",
		async () => {
			const w = toBuild();
			const inRepo = /--log .* is in the working tree .* not ignore/;
			symlinkSync(w.main, `${w.root}/link`, "junction");
			for (const folder of [w.dir, w.main, `${w.root}/link`]) {
				const log = `${folder}/run.txt`;
				const { code, out } = await run(w, ["--dry-run", `--log=${log}`]);
				expect(code).toBe(2);
				expect(JSON.parse(out).summary).toMatch(inRepo);
				expect(existsSync(log)).toBe(false);
			}
			const ignored = `${w.main}/.odin/run.txt`;
			const { code } = await run(w, ["--dry-run", `--log=${ignored}`]);
			expect(code).toBe(0);
			expect(read(ignored)).toMatch(ENDED);
		},
		TIMEOUT,
	);
});

describe("a run that is cut off", () => {
	it(
		"while its session works: the log says that it goes on, and the next run follows it",
		async () => {
			const w = toBuild();
			const from = { cwd: w.main };
			const args = [`--worktree=${w.dir}`];
			const { child, ended } = start(w, [...args, `--log=${w.log}`], from);
			w.claude.called(1);
			await logged(w.log, /started\n/);
			// Windows has no SIGINT for another process: there it is a kill.
			child.kill("SIGINT");
			await ended;
			const goOn = `odin run --worktree="${w.dir}"`;
			expect(await logged(w.log, ENDED)).toContain(
				cutLog(
					`; the session of alpha s1 implement goes on. Run ${goOn} again to follow it`,
				),
			);
			const log = `${w.root}/second.txt`;
			const second = start(w, [...args, `--log=${log}`], from);
			await logged(log, /following it again\n/);
			w.claude.end(ask("Which?", "One", "Two"));
			expect((await second.ended).code).toBe(1);
			expect(read(log)).toMatch(/\nODIN-RUN-EXIT 1\n$/);
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"with its whole process tree, as a closing window does: the log still ends",
		async () => {
			const w = toBuild();
			const args = [`--log=${w.log}`];
			const { child, ended } = start(w, args, { detached: !isWindows });
			w.claude.called(1);
			if (isWindows)
				spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)]);
			else process.kill(-child.pid, "SIGKILL");
			await ended;
			expect(await logged(w.log, ENDED)).toContain("goes on. Run odin run");
			w.claude.end();
			await unwatched(w.log);
		},
		TIMEOUT,
	);

	/** What the process beside a run leaves in the log that held `before`, once the run is
	    gone and had told it `told`. */
	const afterwards = (before, ...told) => {
		const log = `${temp()}/run.txt`;
		writeFileSync(log, before);
		const file = openSync(log, "a+");
		const { status } = spawnSync(process.execPath, [CUT, "wait", log], {
			input: told.map((one) => `${JSON.stringify(one)}\n`).join(""),
			stdio: ["pipe", "ignore", "inherit", file],
		});
		closeSync(file);
		expect(status).toBe(0);
		return read(log);
	};

	it("before its first line", () => {
		expect(afterwards("")).toBe(cutLog("; give the same command again"));
	});

	it("before any session started, in the middle of a line", () => {
		const dir = temp();
		const repo = { root: dir, commonDir: dir, gitDir: dir };
		expect(
			afterwards("ODIN-RUN-START then\nhalf a li", { repo, goOn: "odin run" }),
		).toBe(
			`ODIN-RUN-START then\nhalf a li\n${cutLog("; run odin run again to go on")}`,
		);
	});

	it("after its end: nothing is added", () => {
		const ended = "ODIN-RUN-START then\nx\nODIN-RUN-EXIT 0\n";
		expect(afterwards(ended)).toBe(ended);
	});

	it("after an end that it could not write: that comes, with its own code", () => {
		const owed = Buffer.from("ção\nODIN-RUN-EXIT 1\n").toString("base64");
		expect(
			afterwards("ODIN-RUN-START then\na", { exitCode: 1 }, { owed }),
		).toBe("ODIN-RUN-START then\nação\nODIN-RUN-EXIT 1\n");
	});

	it("after an end of which only the code arrived: the log says that text is missing", () => {
		expect(afterwards("ODIN-RUN-START then\na", { exitCode: 1 })).toBe(
			"ODIN-RUN-START then\na\nthe last text of the run is missing here: it could not be written\nODIN-RUN-EXIT 1\n",
		);
	});
});
