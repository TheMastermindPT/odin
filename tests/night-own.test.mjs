// tests/night-own.test.mjs: what a session of `odin run` may record while the night is on
// (skills/_shared/night-own.mjs). The rule behind every case:
// only an answer that `odin run` kept for exactly this file, and for an acceptance this
// commit, is a yes there. The folder of the call, its hour and the words of another answer
// change nothing.

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordAcceptance } from "../skills/_shared/acceptance.mjs";
import { recordApproval } from "../skills/_shared/approval.mjs";
import { stateFile } from "../skills/_shared/night.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { answer, recordsIn, yesTo } from "./helpers/accept-fixtures.mjs";
import {
	odin,
	passedAt,
	S2,
	sliceText,
	world,
} from "./helpers/next-fixtures.mjs";
import { nightOff, nightOn } from "./helpers/run-window.mjs";
import { answerTo } from "./helpers/said-yes.mjs";
import {
	commonDirOf,
	gitDirOf,
	ignoredOdinRepo,
	put,
	temps,
} from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const HELPER = fileURLToPath(
	new URL("../skills/_shared/approval.mjs", import.meta.url),
);
const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-night-own-");
beforeEach(() => vi.stubEnv("ODIN_RUN", "1"));
afterEach(() => {
	vi.unstubAllEnvs();
	clean();
});

/** Slice s1 built and proven on feat/s1, s2 waiting for its approval, with the night on. */
const proven = () => {
	const w = world(temp());
	passedAt(w.dir, w.Y, { base: w.X });
	w.s2 = put(
		w.dir,
		S2,
		sliceText({ contracts: ["s2-v1"], status: "in-review" }),
	);
	nightOn(w.dir);
	return w;
};

/** The answer `label` as `odin run --answer-to` keeps it for `file`. */
const kept = (w, path, { kind, commits = [w.Y], label } = {}) => {
	const file = realPosix(path);
	const text = readFileSync(file, "utf-8");
	const about =
		kind === "accept" ? { commits } : { contracts: { [file]: text } };
	put(
		gitDirOf(w.dir),
		"odin/last-answer.json",
		JSON.stringify({
			at: new Date().toISOString(),
			session_id: "window",
			worktree: w.dir,
			questions: [
				{
					header: "aaaaaaaa.d",
					question_sha256: "0".repeat(64),
					answer: label ?? (kind === "accept" ? "1. Accept" : "1. Approve"),
				},
			],
			decision: {
				...{ id: "aaaaaaaa.d", state: "s", feature: "alpha" },
				file: kind === "accept" ? file : null,
				...{ grants: label === undefined ? kind : null, asks: kind, ...about },
			},
		}),
	);
};

const approve = (w, cwd = w.dir) =>
	odin(cwd, ["approve", "record", w.s2, "--slice", "s2-v1"]);
const accept = (w, cwd = w.dir, more = []) =>
	odin(cwd, ["accept", w.s1, "--commit", w.Y, ...more]);
const isApproved = (w) =>
	odin(w.dir, ["approve", "check", w.s2]).envelope.data.decision === "keep";
const nothingKept = (w) => {
	expect(isApproved(w)).toBe(false);
	expect(recordsIn(w.dir)).toEqual([]);
};

describe("a session of odin run at night records no yes", () => {
	it.each([
		["without any answer", () => {}],
		[
			"on an answer to a question of its own, whatever its label",
			(w) => answer(w.dir, "Shall I use the new date library?", "Approve"),
		],
		[
			"on an Accept to another question",
			(w) => answer(w.dir, "Accept the colour?", "Accept"),
		],
		[
			"on an answer of a window that names just this, which odin run did not keep",
			(w) => yesTo(w.dir, w.Y),
		],
		[
			"on a yes that was kept for another slice",
			(w) => kept(w, w.s1, { kind: "approve" }),
		],
		[
			"on a yes that was kept for another commit",
			(w) => kept(w, w.s1, { kind: "accept", commits: [w.X] }),
		],
		[
			"on a kept no",
			(w) => kept(w, w.s1, { kind: "accept", label: "2. Request changes" }),
		],
	])(
		"%s",
		(_, given) => {
			const w = proven();
			given(w);
			for (const run of [
				approve(w),
				accept(w),
				accept(w, w.dir, ["--evidence", ".gitignore:1"]),
			])
				expect.soft(run.exitCode, run.envelope.summary).not.toBe(0);
			nothingKept(w);
			expect(accept(w, w.dir, ["--check"]).exitCode).toBe(0);
		},
		TIMEOUT,
	);

	it(
		"from a folder outside git or from another repository",
		() => {
			const w = proven();
			answer(w.dir, "Shall I?", "Approve");
			const outside = temp();
			const other = ignoredOdinRepo(temp());
			for (const cwd of [outside, other]) {
				expect.soft(approve(w, cwd).exitCode).not.toBe(0);
				expect.soft(accept(w, cwd).exitCode).not.toBe(0);
			}
			nothingKept(w);
		},
		TIMEOUT,
	);

	it(
		"through the helper scripts, which odin approve and odin accept share",
		() => {
			const w = proven();
			const call = spawnSync(
				process.execPath,
				[HELPER, "record", w.s2, "--slice", "s2-v1"],
				{ cwd: w.dir, encoding: "utf-8" },
			);
			expect.soft(call.status, call.stderr).not.toBe(0);
			for (const result of [
				recordApproval(w.s2, ["s2-v1"], w.dir),
				recordAcceptance(w.s1, w.Y, w.dir),
				recordAcceptance(w.s1, w.Y, w.dir, { evidence: ".gitignore:1" }),
			])
				expect.soft(result.decision).not.toBe("recorded");
			nothingKept(w);
		},
		TIMEOUT,
	);

	it(
		"after the night, when its turn began in it, or when the state of the night is damaged",
		() => {
			const w = proven();
			answer(w.dir, "Shall I?", "Approve");
			writeFileSync(stateFile(commonDirOf(w.dir)), "{ torn");
			expect(approve(w).exitCode).not.toBe(0);
			nightOff(w.dir);
			vi.stubEnv("ODIN_RUN_NIGHT", "1");
			expect(approve(w).exitCode).not.toBe(0);
			nothingKept(w);
		},
		TIMEOUT,
	);
});

describe("a yes of the developer is recorded", () => {
	it(
		"at night when odin run kept it for this very file, and this commit",
		() => {
			const w = proven();
			kept(w, w.s2, { kind: "approve" });
			expect(approve(w).envelope.data.decision).toBe("recorded");
			kept(w, w.s1, { kind: "accept" });
			expect(accept(w).envelope.data.decision).toBe("recorded");
		},
		TIMEOUT,
	);

	it(
		"by day, on the answer to the question that Odin prints",
		() => {
			const w = proven();
			nightOff(w.dir);
			answerTo(w.dir, approve(w).envelope.data.question, "1. Approve");
			expect(approve(w).envelope.data.decision).toBe("recorded");
			yesTo(w.dir, w.Y);
			expect(accept(w).envelope.data.decision).toBe("recorded");
		},
		TIMEOUT,
	);
});

it(
	"a product choice that waits stops an approval from any folder",
	() => {
		vi.unstubAllEnvs();
		const w = proven();
		const folder = join(dirname(stateFile(commonDirOf(w.dir))), "choices");
		mkdirSync(folder, { recursive: true });
		const choice = {
			...{ version: 1, at: new Date().toISOString(), kind: "product" },
			...{ feature: "alpha", slice: "s2", what: "Old files?", took: "kept" },
			...{ instead: ["refused"], why: "w", undo: "u" },
			...{ branch: "feat/s1", commit: w.Y },
		};
		writeFileSync(join(folder, "1.json"), JSON.stringify(choice));
		for (const cwd of [w.dir, temp()]) {
			const { exitCode, envelope } = approve(w, cwd);
			expect.soft(exitCode).toBe(2);
			expect.soft(envelope.summary).toContain("#1");
		}
		expect(isApproved(w)).toBe(false);
	},
	TIMEOUT,
);
