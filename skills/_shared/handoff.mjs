// handoff.mjs — the chain handoff writer (S17-chain-handoff, D37). A pipeline skill
// that ends its stage runs it so the next session, started fresh after `/clear`,
// sees the pending step: hooks/chain-handoff-restore.mjs reads the file once.
//
// CLI: `node handoff.mjs write [--if-absent] --next "<command>" [--artifact <path>]
// [--slice <id>] [--lane <lane>] [--decision "<text>"]...` writes `<git-dir>/odin/handoff.json` of
// the worktree it runs in (per worktree, never committed), replacing any earlier
// one, and prints `handoff: written <path>`. With `--if-absent` an earlier one still
// waiting is kept instead: the write itself refuses (broken, exit 2), so two sessions
// cannot overwrite each other. A bad call prints
// `handoff: broken: <detail>` on stderr and exits 2, writing nothing.
//
// It also owns how a written record is read back: parseHandoff (the shape a reader may
// trust, else HandoffUnreadable) and handoffDrift (has the artifact changed since?), used
// by the clear hook and by `odin status`.
//
// Importable: runCli, HANDOFF_FILE, parseHandoff, HandoffUnreadable, handoffDrift.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { contentHashOf } from "./approval-match.mjs";
import { isMain } from "./is-main.mjs";
import { laneOf } from "./lane.mjs";
import { foundPath } from "./main-checkout.mjs";
import { realArg, useRealCwd } from "./real-path.mjs";

const HEADS = "refs/heads/";

/** The pending handoff, relative to the worktree's git dir. */
export const HANDOFF_FILE = "odin/handoff.json";

/** A handoff file whose shape a reader cannot trust. */
export class HandoffUnreadable extends Error {}

const isRecord = (value) =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const hasText = (value) => typeof value === "string" && value !== "";
const textOrNull = (value) => value == null || typeof value === "string";
const isArtifact = (a) =>
	a == null ||
	(isRecord(a) && hasText(a.path) && typeof a.content_hash === "string");
const isDecisions = (d) =>
	d === undefined ||
	(Array.isArray(d) && d.every((x) => typeof x === "string"));
const malformed = (field) => [
	(rec) => textOrNull(rec[field]),
	() => `${field} is malformed`,
];

// What a record must hold before it is trusted, in order: [holds, why not]
// (S17 revision 1: every field the summary prints).
const RECORD_CHECKS = [
	[isRecord, () => "not an object"],
	[(rec) => rec.v === 1, (rec) => `unknown version ${rec.v}`],
	[(rec) => hasText(rec.next), () => "next is missing"],
	[(rec) => isArtifact(rec.artifact), () => "artifact is malformed"],
	[(rec) => isDecisions(rec.decisions), () => "decisions is malformed"],
	...["slice", "lane", "branch", "time"].map(malformed),
];

/** The handoff record in `text`; a shape a reader cannot trust throws HandoffUnreadable. */
export function parseHandoff(text) {
	let rec;
	try {
		rec = JSON.parse(text);
	} catch {
		throw new HandoffUnreadable("invalid JSON");
	}
	const failed = RECORD_CHECKS.find(([holds]) => !holds(rec));
	if (failed) throw new HandoffUnreadable(failed[1](rec));
	return rec;
}

/** How the handoff's artifact stands now: "changed", "missing", or null (as
    written, or no artifact). Paths are relative to the worktree's top level; a `.odin/`
    one that is only in the main checkout is read there (main-checkout.mjs foundPath). */
export function handoffDrift(rec, top) {
	if (!rec.artifact) return null;
	const path = realArg(foundPath(join(top, rec.artifact.path), top), top);
	if (!existsSync(path)) return "missing";
	return contentHashOf(readFileSync(path, "utf-8")) ===
		rec.artifact.content_hash
		? null
		: "changed";
}

/** git's trimmed stdout in `cwd` when its exit status is one of `ok` (0 by
    default) — `{ status, out }`; anything else throws a broken detail. */
function git(cwd, args, ok = [0]) {
	const res = spawnSync("git", args, {
		cwd,
		encoding: "utf-8",
		env: { ...process.env, LC_ALL: "C" },
		windowsHide: true,
	});
	if (res.error) throw new Error(`git could not run (${res.error.message})`);
	if (!ok.includes(res.status))
		throw new Error(
			`git ${args[0]} failed: ${(res.stderr ?? "").trim().split("\n")[0]}`,
		);
	return { status: res.status, out: (res.stdout ?? "").trim() };
}

const gitOut = (cwd, args) => git(cwd, args).out;

const REPEATED = new Set(["--decision"]);
const SINGLE = new Set(["--next", "--artifact", "--slice", "--lane"]);
const IF_ABSENT = "--if-absent";

/** `{ next, artifact, slice, lane, decisions, ifAbsent }` from the `write` arguments; a
    bad call throws, so nothing is written. */
function parseArgs(argv) {
	if (argv[0] !== "write")
		throw new Error(`usage: handoff.mjs write --next "<command>" …`);
	const opts = { decisions: [], ifAbsent: argv[1] === IF_ABSENT };
	for (let i = opts.ifAbsent ? 2 : 1; i < argv.length; i += 2)
		readOption(argv[i], argv[i + 1], opts);
	checkOptions(opts);
	return opts;
}

/** Reads one `name value` pair into `opts`; an unknown name or a missing value throws. */
function readOption(name, value, opts) {
	const known = REPEATED.has(name) || SINGLE.has(name);
	if (!known) throw new Error(`unknown option: ${name}`);
	if (value === undefined) throw new Error(`${name} needs a value`);
	if (REPEATED.has(name)) opts.decisions.push(value);
	else opts[name.slice(2)] = value;
}

/** Throws unless the options make a handoff worth writing. */
function checkOptions(opts) {
	if (!opts.next) throw new Error("--next needs a command");
	if (opts.lane !== undefined && laneOf(opts.lane) === null)
		throw new Error("lane must be fast or normal");
}

/** HEAD's symbolic ref, or "" when HEAD is detached (git's quiet exit 1); any
    other failure throws (S17 revision 1). */
function headRef(cwd) {
	const { status, out } = git(cwd, ["symbolic-ref", "--quiet", "HEAD"], [0, 1]);
	return status === 1 ? "" : out;
}

/** The handoff record for `opts`, written from `cwd`'s worktree. */
function record(opts, cwd) {
	const top = gitOut(cwd, ["rev-parse", "--show-toplevel"]);
	const ref = headRef(cwd);
	let artifact = null;
	if (opts.artifact !== undefined) {
		const full = realArg(opts.artifact, cwd);
		const found = realArg(foundPath(opts.artifact, cwd), cwd);
		artifact = {
			path: relative(top, full).replaceAll("\\", "/"),
			content_hash: contentHashOf(readFileSync(found, "utf-8")),
		};
	}
	return {
		v: 1,
		time: new Date().toISOString(),
		next: opts.next,
		artifact,
		slice: opts.slice ?? null,
		lane: opts.lane ?? null,
		branch: ref.startsWith(HEADS) ? ref.slice(HEADS.length) : null,
		decisions: opts.decisions,
	};
}

/** Writes `text` to `path`; with `ifAbsent` a file already there is kept and it throws. */
function save(path, text, ifAbsent) {
	try {
		writeFileSync(path, text, { flag: ifAbsent ? "wx" : "w" });
	} catch (error) {
		if (!ifAbsent || error.code !== "EEXIST") throw error;
		throw new Error(`a handoff is already waiting at ${path}`);
	}
}

/** The writer's stdout for `argv` run in `cwd`; throws a broken detail. */
export function runCli(argv, cwd) {
	const opts = parseArgs(argv);
	const rec = record(opts, cwd);
	const path = `${gitOut(cwd, ["rev-parse", "--path-format=absolute", "--git-dir"])}/${HANDOFF_FILE}`;
	mkdirSync(dirname(path), { recursive: true });
	save(path, `${JSON.stringify(rec, null, 2)}\n`, opts.ifAbsent);
	return `handoff: written ${path}\n`;
}

if (isMain(import.meta.url)) {
	try {
		// Canonical cwd (real-path.mjs): git prints the long form of a Windows 8.3 path.
		process.stdout.write(runCli(process.argv.slice(2), useRealCwd()));
	} catch (err) {
		process.stderr.write(`handoff: broken: ${err?.message ?? err}\n`);
		process.exitCode = 2;
	}
}
