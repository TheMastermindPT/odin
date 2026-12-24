// tests/odin-clean.test.mjs: `odin clean [--apply] [--older-than <hours>]` (Q6), the dry
// run that lists orphaned Odin clutter: run folders under `<git-common-dir>/odin/cross`
// and `/evidence`, seen-mark session folders under `/guidance-seen`, and entries of the
// temporary folder named with an Odin prefix (skills/_shared/odin-temp.mjs). An item is
// orphaned when its newest mtime (the folder and its direct children) is older than
// `--older-than` (default 24, minimum 1). A link is never followed and never deleted.
//
// Every case runs on a temp git repository and an injected temp root and clock, so the
// real temporary folder is never scanned. Ages are set with utimesSync.

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { REQUIRED_COMMANDS } from "../scripts/dev/smoke-copied-plugin.mjs";
import { BRANCH_NOTES, TEMP_PREFIX } from "../skills/_shared/odin-temp.mjs";
import { cleanCommand, runClean } from "../src/clean.ts";
import { runCli } from "../src/cli.ts";
import {
	brokenResult,
	envelopeSchema,
	toEnvelope,
	UsageError,
} from "../src/contract.ts";
import {
	age,
	cleanFixtures,
	folder,
	link,
	NOW,
	oldClutter,
	paths,
	SESSION,
} from "./helpers/clean-fixtures.mjs";
import { validate } from "./helpers/json-schema.ts";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);

const { temp, clean, setup } = cleanFixtures("odin-clean-test-");
afterEach(() => clean());
describe("the Odin temp names have one owner (R2)", () => {
	it("lists the nine prefixes and the branch-notes folder", () => {
		expect(Object.values(TEMP_PREFIX).sort()).toEqual(
			[
				"odin-asked-",
				"odin-fencedup-",
				"odin-gh-",
				"odin-guard-",
				"odin-ignore-",
				"odin-jsfacts-",
				"odin-rr-",
				"odin-rules-",
				"odin-zoo-",
			].sort(),
		);
		expect(BRANCH_NOTES).toBe("odin-branch-notes");
	});

	it("no shipped module or zoo fixture names an Odin temp folder by a literal", () => {
		const root = join(dirname(fileURLToPath(import.meta.url)), "..");
		const literal = /join\(\s*tmpdir\(\),\s*["'`]odin-/;
		const offenders = ["hooks", "skills", "src", "bin", "tests/fixtures/zoo"]
			.flatMap((dir) =>
				readdirSync(join(root, dir), { recursive: true }).map((f) =>
					join(dir, String(f)),
				),
			)
			.filter((file) => /\.(m?js|ts)$/.test(file))
			.filter((file) => literal.test(readFileSync(join(root, file), "utf-8")));
		expect(offenders).toEqual([]);
	});
});

describe("odin clean: a dry run that lists orphaned Odin clutter", () => {
	it(
		"lists one old item of each kind, deletes nothing, exit 0 acceptable, the envelope valid",
		() => {
			const fx = setup();
			const listed = oldClutter(fx);
			const result = runClean([], fx.at);
			const { envelope, exitCode } = toEnvelope(cleanCommand, result);
			expect(exitCode).toBe(0);
			expect(envelope.verdict).toBe("acceptable");
			expect(validate(envelope, envelopeSchema(cleanCommand))).toEqual([]);
			expect(paths(envelope.data.items)).toEqual([...listed].sort());
			expect(envelope.data.applied).toBe(false);
			const byPath = Object.fromEntries(
				envelope.data.items.map((item) => [item.path, item]),
			);
			expect(byPath[listed[0]]).toEqual({
				path: listed[0],
				kind: "cross-run",
				age_hours: 30,
				reason: "older than 24h",
			});
			expect(byPath[listed[1]].kind).toBe("evidence-run");
			expect(byPath[listed[2]].kind).toBe("seen-session");
			for (const path of listed.slice(3))
				expect(byPath[path].kind).toBe("temp");
			for (const path of listed) expect(existsSync(path)).toBe(true);
			expect(envelope.data.kept).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"lists an old patch folder of the context lookup, never a young one or another name there",
		() => {
			const fx = setup();
			const old = folder(`${fx.odin}/patches/0123456789ab-ba9876543210`, 30);
			writeFileSync(`${old}/alpha-s1.patch`, "diff\n");
			age(old, 30);
			folder(`${fx.odin}/patches/aaaaaaaaaaaa-bbbbbbbbbbbb`, 1);
			folder(`${fx.odin}/patches/not-a-patch`, 30);
			const { envelope } = toEnvelope(cleanCommand, runClean([], fx.at));
			expect(validate(envelope, envelopeSchema(cleanCommand))).toEqual([]);
			expect(
				envelope.data.items.filter((item) => item.path.includes("/patches/")),
			).toEqual([
				{ path: old, kind: "patch", age_hours: 30, reason: "older than 24h" },
			]);
		},
		TIMEOUT,
	);

	it(
		"never lists the worktree's .odin/, cycles, last-answer, issue drafts or a name of no kind",
		() => {
			const fx = setup();
			folder(`${fx.top}/.odin`, 99);
			folder(`${fx.odin}/cycles`, 99);
			folder(`${fx.odin}/issues`, 99);
			writeFileSync(`${fx.odin}/cycles.jsonl`, "");
			age(`${fx.odin}/cycles.jsonl`, 99);
			writeFileSync(`${fx.odin}/last-answer.json`, "{}");
			age(`${fx.odin}/last-answer.json`, 99);
			folder(`${fx.odin}/guidance-seen/not-a-session`, 99);
			folder(`${fx.tempRoot}/other-thing`, 99);
			folder(`${fx.tempRoot}/odin-copied-x`, 99);
			writeFileSync(`${fx.tempRoot}/odin-rr-file`, "");
			age(`${fx.tempRoot}/odin-rr-file`, 99);
			const { data } = runClean([], fx.at);
			expect(data.items).toEqual([]);
			expect(data.kept).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"ages by the newest mtime of the folder and its direct children only",
		() => {
			const fx = setup();
			const freshChild = folder(`${fx.tempRoot}/odin-rr-child`, 30);
			utimesSync(join(freshChild, "f.txt"), new Date(NOW), new Date(NOW));
			const deep = `${fx.tempRoot}/odin-rr-deep`;
			folder(join(deep, "sub"), 1);
			age(deep, 30);
			const { data } = runClean([], fx.at);
			expect(paths(data.items)).toEqual([deep]);
			expect(data.kept).toEqual([
				{ path: freshChild, kind: "temp", reason: "recent" },
			]);
		},
		TIMEOUT,
	);

	it(
		"--older-than moves the bar; nothing touched within the last hour is listed",
		() => {
			const fx = setup();
			const thirty = folder(`${fx.tempRoot}/odin-gh-30`, 30);
			const halfHour = folder(`${fx.tempRoot}/odin-gh-half`, 0.5);
			const twoHours = folder(`${fx.tempRoot}/odin-gh-two`, 2);
			expect(paths(runClean(["--older-than", "48"], fx.at).data.items)).toEqual(
				[],
			);
			const one = runClean(["--older-than", "1"], fx.at).data;
			expect(paths(one.items)).toEqual([thirty, twoHours].sort());
			expect(one.items.find((i) => i.path === twoHours).age_hours).toBe(2);
			expect(one.kept).toEqual([
				{ path: halfHour, kind: "temp", reason: "recent" },
			]);
			expect(runClean(["--older-than", "1"], fx.at).summary).toContain(
				"dry run",
			);
		},
		TIMEOUT,
	);

	it.each([
		[["--older-than", "0"]],
		[["--older-than", "-3"]],
		[["--older-than", "abc"]],
		[["--older-than", "1.5"]],
		[["--older-than"]],
		[["--force"]],
		[["extra"]],
	])("a bad call is a usage error: %j", (args) => {
		const fx = setup();
		let thrown;
		try {
			runClean(args, fx.at);
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toBeInstanceOf(UsageError);
		const { envelope, exitCode } = toEnvelope(
			cleanCommand,
			brokenResult(thrown, cleanCommand.usage),
		);
		expect(exitCode).toBe(2);
		expect(envelope.diagnostics.join("\n")).toContain("usage: odin clean");
	});

	it("outside a git repository is broken", () => {
		const outside = temp();
		expect(() =>
			runClean([], { cwd: outside, tempRoot: outside, now: () => NOW }),
		).toThrow(/git/);
	});

	it(
		"a link is never followed, never listed as an item, and kept with the reason link",
		(ctx) => {
			const fx = setup();
			const target = folder(`${fx.base}/elsewhere`, 99);
			folder(`${target}/run9-cccccccc`, 99);
			mkdirSync(`${fx.odin}/cross`, { recursive: true });
			mkdirSync(`${fx.odin}/guidance-seen`, { recursive: true });
			const links = [
				link(ctx, target, `${fx.tempRoot}/odin-rr-link`),
				link(ctx, target, `${fx.odin}/cross/run3-dddddddd`),
				link(ctx, target, `${fx.odin}/guidance-seen/${SESSION}`),
				link(ctx, target, `${fx.odin}/evidence`),
			];
			const { data } = runClean([], fx.at);
			expect(data.items).toEqual([]);
			expect(paths(data.kept)).toEqual([...links].sort());
			for (const kept of data.kept) expect(kept.reason).toBe("link");
			expect(existsSync(`${target}/run9-cccccccc/f.txt`)).toBe(true);
		},
		TIMEOUT,
	);
});

/** A pid that has exited: a child node process run to its end. */
const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid;

/** An old cross run whose `owner.json` holds `text`, aged 30 hours with it. */
const ownedRun = (fx, name, text) => {
	const dir = folder(`${fx.odin}/cross/${name}`, 30);
	writeFileSync(join(dir, "owner.json"), text);
	return age(dir, 30);
};

const owner = (pid, host = hostname()) =>
	JSON.stringify({ pid, host, started_at: new Date(NOW).toISOString() });

describe("odin clean never deletes a live run (PR24 G1)", () => {
	it(
		"an old run owned by a live pid on this host is kept as running, dry run and --apply",
		() => {
			const fx = setup();
			const live = ownedRun(fx, "live-aaaaaaaa", owner(process.pid));
			const dry = runClean([], fx.at).data;
			expect(dry.items).toEqual([]);
			expect(dry.kept).toEqual([
				{ path: live, kind: "cross-run", reason: "running" },
			]);
			const applied = runClean(["--apply"], fx.at).data;
			expect(applied.items).toEqual([]);
			expect(existsSync(live)).toBe(true);
		},
		TIMEOUT,
	);

	it(
		"a dead owner pid, an unreadable marker, or another host follows the age rule",
		() => {
			const fx = setup();
			const dead = ownedRun(fx, "dead-aaaaaaaa", owner(deadPid()));
			const garbled = ownedRun(fx, "garb-aaaaaaaa", "{ not json");
			const remote = ownedRun(
				fx,
				"host-aaaaaaaa",
				owner(process.pid, `not-${hostname()}`),
			);
			const { data } = runClean([], fx.at);
			expect(paths(data.items)).toEqual([dead, garbled, remote].sort());
			expect(data.kept).toEqual([]);
		},
		TIMEOUT,
	);
});

describe("odin clean in the CLI and the copied-plugin smoke", () => {
	it("odin --help lists clean, and the smoke requires it", () => {
		const help = JSON.parse(runCli(["--help"], { cwd: temp() }).text);
		expect(help.data.commands.map((c) => c.name)).toContain("clean");
		expect(REQUIRED_COMMANDS).toContain("clean");
	});

	it("odin clean --schema is the envelope schema of a judging command", () => {
		const { text, exitCode } = runCli(["clean", "--schema"], { cwd: temp() });
		expect(exitCode).toBe(0);
		expect(JSON.parse(text)).toEqual(envelopeSchema(cleanCommand));
		expect(cleanCommand.judges).toBe(true);
	});
});
