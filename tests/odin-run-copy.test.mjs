// tests/odin-run-copy.test.mjs: `odin run --log <file>` (src/run-copy.ts, src/run-cut.ts):
// what a run shows is in the file too, and its last line says how the run ended, also when
// the run could not say so itself. Every run here is the real command line; the real
// `claude` is never called (helpers/fake-claude.mjs).

import { spawn, spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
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
	return { main, dir, log: `${root}/run.txt`, claude: fakeClaude(`${root}/b`) };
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

/** Waits until the log says `what`; its text. */
const logged = async (file, what) => {
	const end = Date.now() + scaled(60_000);
	for (;;) {
		const now = read(file);
		if (what.test(now)) return now;
		if (Date.now() > end) throw new Error(`the test: not in the log: ${now}`);
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
};

const FIRST = /^ODIN-RUN-START \S+ \S+\n/;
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
			w.claude.end(ask("Que opção?", "Não", "Então"));
			const { code, out, err } = await ended;
			expect(code).toBe(1);
			expect(out).toMatch(/^STOP: .* has a question for you/);
			expect(out).toContain(" ? Que opção?\n");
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
		"a log that can no longer be written: one notice, and the run goes on to its end",
		async () => {
			const w = toBuild();
			const { ended } = start(w, [`--log=${w.log}`]);
			w.claude.called(1);
			await logged(w.log, /started\n/);
			rmSync(w.log);
			mkdirSync(w.log);
			w.claude.end(ask("Which?", "One", "Two"));
			const { code, out, err } = await ended;
			expect(code).toBe(1);
			expect(out).toContain(" ? Which?\n");
			expect(err.match(/the log .* cannot be written/g)).toHaveLength(1);
			expect(err).toContain("alpha s1: implement    asked, ");
		},
		TIMEOUT,
	);
});

describe("which file it takes", () => {
	it(
		"its own log of an ended run starts anew, so no old end line is left",
		async () => {
			const w = toBuild();
			writeFileSync(w.log, "");
			await run(w, ["--nonsense", `--log=${w.log}`]);
			expect(read(w.log)).toMatch(/\nODIN-RUN-EXIT 2\n$/);
			await run(w, ["--dry-run", `--log=${w.log}`]);
			expect(read(w.log).match(/ODIN-RUN-(START|EXIT 0)/g)).toHaveLength(2);
			expect(read(w.log)).not.toContain("ODIN-RUN-EXIT 2");
		},
		TIMEOUT,
	);

	it.each([
		["any other file", "my notes\n", /is not a log of odin run/],
		[
			"the log of a run that has not ended",
			"ODIN-RUN-START then other\nworks\n",
			/another run still writes it, or was killed/,
		],
	])(
		"%s is refused and left as it is, and nothing starts",
		async (_, before, why) => {
			const w = toBuild();
			writeFileSync(w.log, before);
			const { code, out } = await run(w, [`--log=${w.log}`]);
			expect(code).toBe(2);
			expect(JSON.parse(out).summary).toMatch(why);
			expect(read(w.log)).toBe(before);
			expect(w.claude.calls()).toHaveLength(0);
		},
		TIMEOUT,
	);

	it(
		"a path that cannot be opened stops the run before anything starts",
		async () => {
			const w = toBuild();
			for (const [log, why] of [
				["../none/run.txt", /--log .*none.* cannot be opened \(ENOENT\)/],
				["..", /--log .* cannot be opened \(EISDIR\)/],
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
			for (const log of [`${w.dir}/run.txt`, `${w.main}/run.txt`]) {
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
			const args = [`--worktree=${w.dir}`, `--log=${w.log}`];
			const { child, ended } = start(w, args, from);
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
			const second = start(w, args, from);
			await logged(w.log, /following it again\n/);
			w.claude.end(ask("Which?", "One", "Two"));
			expect((await second.ended).code).toBe(1);
			expect(read(w.log)).toMatch(/\nODIN-RUN-EXIT 1\n$/);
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
		},
		TIMEOUT,
	);

	/** What the process that waits for the end of the run `id` does once that is gone. */
	const afterCut = (file, id, input = "") =>
		spawnSync(process.execPath, [CUT, file, id], { input }).status;

	it.each([
		["it knew its worktree", () => "", "give the same command again"],
		[
			"any session started",
			(dir) => {
				const repo = { root: dir, commonDir: dir, gitDir: dir };
				return JSON.stringify({ repo, goOn: "odin run" });
			},
			"run odin run again to go on",
		],
	])("before %s, in the middle of a line", (_, told, words) => {
		const dir = temp();
		const log = `${dir}/run.txt`;
		writeFileSync(log, "ODIN-RUN-START then mine\nhalf a li");
		expect(afterCut(log, "mine", told(dir))).toBe(0);
		expect(read(log)).toBe(
			`ODIN-RUN-START then mine\nhalf a li\n${cutLog(`; ${words}`)}`,
		);
	});

	it.each([
		["a run that ended", "ODIN-RUN-START then mine\nx\nODIN-RUN-EXIT 0\n"],
		["another run that writes there now", "ODIN-RUN-START then other\nx\n"],
	])("the log of %s is left as it is", (_, before) => {
		const log = `${temp()}/run.txt`;
		writeFileSync(log, before);
		expect(afterCut(log, "mine")).toBe(0);
		expect(read(log)).toBe(before);
	});
});
