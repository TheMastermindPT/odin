// fake-agy.mjs — a stand-in for the agy CLI in the `odin cross` tests: never a model.
// tests/helpers/cross.ts puts a shim named `agy` (agy.cmd on Windows) that runs this
// file first on a test PATH.
//
//   agy --version                     prints a version, exit 0
//   agy -p <prompt> ...               logs what it got, then acts by FAKE_AGY_MODE
//
// It logs `{ argv, cwd, prompt, packetPath, packetRead, packet, patch, stdinNull }` as
// JSON to FAKE_AGY_LOG, where `packetPath` is the path the one-line prompt names,
// resolved from the cwd as agy would, `packetRead` whether that file could be read and
// `packet` its text (null when it could not): the packet reaches the model by its path,
// never on argv. `patch` is the text of `../in/diff.patch`
// from the cwd, or null when there is none. `stdinNull` is true when stdin is the null
// device (spawned with stdin "ignore"), false for a pipe.
//
// FAKE_AGY_MODE:
//   answer  print agy 1.5.18's `--output-format json` success wrapper, `{ status:
//           "SUCCESS", response, num_turns, structured_output }`, the FAKE_AGY_ANSWER
//           file's JSON as `structured_output` (the default)
//   replay  print the FAKE_AGY_REPLAY file's `{ stdout, stderr, exit }` as is: a
//           trimmed capture a test builds
//   write   write a file into the worktree (cwd), then answer
//   commit  commit in the worktree, keeping its status clean, then answer
//   lock    `git worktree lock` the worktree, so removing it fails, then answer
//   auth    a captured-style sign-in failure on stderr, exit 1
//   fail    an unknown failure on stderr, exit 1
//   sleep   never answer (the caller's timeout must end it)
//   garbage print text that is no JSON

import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	fstatSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

const argv = process.argv.slice(2);
// Every launch, `--version` included, adds a line to FAKE_AGY_SEEN: "nothing spawned"
// means the file was never made.
if (process.env.FAKE_AGY_SEEN)
	appendFileSync(process.env.FAKE_AGY_SEEN, `${argv[0] ?? ""}\n`);
if (argv[0] === "--version") {
	process.stdout.write("1.5.18-fake\n");
	process.exit(0);
}

const valueAfter = (flag) => {
	const i = argv.indexOf(flag);
	return i === -1 ? undefined : argv[i + 1];
};
const prompt = valueAfter("-p") ?? "";
const named = /packet file (\S+\.md)/.exec(prompt)?.[1];
const packetPath = named === undefined ? null : resolve(process.cwd(), named);
let packet = null;
try {
	packet = packetPath === null ? null : readFileSync(packetPath, "utf-8");
} catch {
	packet = null;
}
const packetRead = packet !== null && packet !== "";
let patch = null;
try {
	patch = readFileSync(resolve(process.cwd(), "../in/diff.patch"), "utf-8");
} catch {
	patch = null;
}
let stdinNull = false;
try {
	stdinNull = fstatSync(0).isCharacterDevice();
} catch {
	stdinNull = false;
}
if (process.env.FAKE_AGY_LOG)
	writeFileSync(
		process.env.FAKE_AGY_LOG,
		JSON.stringify({
			argv,
			cwd: process.cwd(),
			prompt,
			packetPath,
			packetRead,
			packet,
			patch,
			stdinNull,
		}),
	);

const git = (...args) =>
	spawnSync("git", args, { cwd: process.cwd(), encoding: "utf-8" });

const answer = () => {
	const text = readFileSync(process.env.FAKE_AGY_ANSWER ?? "", "utf-8");
	process.stdout.write(
		`${JSON.stringify({
			status: "SUCCESS",
			response: `${text}\n`,
			num_turns: 1,
			structured_output: JSON.parse(text),
		})}\n`,
	);
};

const MODES = {
	answer,
	replay: () => {
		const { stdout, stderr, exit } = JSON.parse(
			readFileSync(process.env.FAKE_AGY_REPLAY ?? "", "utf-8"),
		);
		process.stdout.write(stdout ?? "");
		process.stderr.write(stderr ?? "");
		process.exitCode = exit ?? 0;
	},
	write: () => {
		writeFileSync(join(process.cwd(), "planted.txt"), "x\n");
		answer();
	},
	commit: () => {
		git(
			"-c",
			"user.email=f@example.invalid",
			"-c",
			"user.name=f",
			"commit",
			"-q",
			"--allow-empty",
			"-m",
			"cross commit",
		);
		answer();
	},
	lock: () => {
		git("worktree", "lock", process.cwd());
		answer();
	},
	auth: () => {
		process.stderr.write(
			"Error: not signed in. Run `agy login` to authenticate.\n",
		);
		process.exit(1);
	},
	fail: () => {
		process.stderr.write("panic: something unexpected happened\n");
		process.exit(1);
	},
	sleep: () => setTimeout(() => {}, 120_000),
	garbage: () => process.stdout.write("I looked at the code and it is fine.\n"),
};

(MODES[process.env.FAKE_AGY_MODE ?? "answer"] ?? MODES.fail)();
