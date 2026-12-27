// tests/odin-run-morning.test.mjs: the product choices that a night took, in the morning
// (src/night-notes.ts, run-decision.ts). The rules behind every case: each stands in a
// question of its own, before the one where the developer says yes, and that yes is
// refused until they said something about every one; one that they turn round goes to a
// session, and the work it is about is not accepted as it was.

import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.ts";
import { acceptYes } from "./helpers/accept-fixtures.mjs";
import {
	commit,
	INTENT,
	odin,
	passedAt,
	review,
	S1,
	S2,
	short,
	sliceText,
	validation,
} from "./helpers/next-fixtures.mjs";
import { reviewedAt } from "./helpers/review-fixtures.mjs";
import {
	answered,
	atCall,
	build,
	nightOff,
	nightOn,
	run,
	turn,
	twoWorktrees,
} from "./helpers/run-window.mjs";
import { onYesTo } from "./helpers/said-yes.mjs";
import { git, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-morning-");
afterEach(clean);

const provenAt = (w, commit) => {
	passedAt(w.main, commit, { base: w.X });
	reviewedAt(w.main, { slice: "parse-v1", file: S1, base: w.X, commit });
};

/** Slice s1 proven and waiting, after a night that took a product choice for `slice`. */
const morning = (slice = "s1", more = []) => {
	const w = twoWorktrees(temp());
	w.X = git(w.main, "rev-parse", "HEAD");
	build(w);
	w.Y = git(w.dir, "rev-parse", "HEAD");
	provenAt(w, w.Y);
	nightOn(w.main);
	const what = "What happens to old files?";
	take(w, { slice, kind: "product", what, more });
	nightOff(w.main);
	return w;
};

/** A session of the night says what it took for `slice`. */
const take = (w, { slice, kind, what, more = [] }) => {
	const { exitCode } = runCli(
		[
			...["night", "took", `--slice=${slice}`, `--kind=${kind}`],
			...[`--what=${what}`, "--took=they stay readable"],
			...["--instead=they are refused", ...more],
			...["--why=nothing is lost", "--undo=one behaviour"],
		],
		{ cwd: w.dir },
	);
	expect(exitCode).toBe(0);
};

/** The developer picks `label` in the window for the question of `stop`. */
const pick = (w, { data }, label) => {
	answered(w.dir, "window", data.asked, label);
	return run(w, [`--answer-to=${data.id}`, `--answer=${label}`]);
};
const optionsOf = ({ data }) =>
	JSON.parse(data.asked).questions[0].options.map(({ label }) => label);
const accept = (w, sha) =>
	acceptYes(w.dir, join(w.main, S1), "--commit", sha).envelope.data;

it(
	"a choice about a finding, taken after the last acceptance, is told in the question before the pull request",
	() => {
		const w = morning();
		pick(w, run(w), "1. Keep it");
		expect(accept(w, w.Y).decision).toBe("recorded");
		review(w.main, "r", { branch: "feat/s1", commit: short(w.Y) });
		validation(w.main, "v", { parent: INTENT, verdict: "pass" });
		nightOn(w.main);
		const what = "A name that is hard to read";
		take(w, { slice: "s1", kind: "finding", what });
		nightOff(w.main);
		const stop = run(w);
		expect(stop.data.state).toBe("pr-confirm");
		expect(stop.data.asked).toContain("A name that is hard to read");
	},
	TIMEOUT,
);

describe("a product choice of the night", () => {
	it(
		"comes before the acceptance, which is refused until it is kept",
		() => {
			const w = morning();
			const stop = run(w);
			expect(stop.data).toMatchObject({
				stopped: "person",
				state: "night-choice",
				id: expect.stringMatching(/\.d$/),
			});
			expect(stop.data.asked).toContain("What happens to old files?");
			expect(optionsOf(stop)).toEqual(["1. Keep it", "2. Turn it round"]);
			expect(accept(w, w.Y)).toMatchObject({
				decision: "refused",
				reason: expect.stringContaining("#1"),
			});
			expect(pick(w, stop, "1. Keep it").exitCode).toBe(0);
			const next = run(w);
			expect(next.data.state).toBe("accept-owed");
			expect(next.data.asked).not.toContain("old files");
			expect(accept(w, w.Y).decision).toBe("recorded");
			expect(w.claude.calls()).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"turned round goes to a session with what the developer wants, and the old commit is not accepted",
		() => {
			const w = morning();
			pick(w, run(w), "2. Turn it round");
			expect(accept(w, w.Y)).toMatchObject({ decision: "refused" });
			const changes = atCall(w, 1, () => {
				const Z = commit(w.dir, "src/a.mjs", "export const a = 2;\n", "s1");
				provenAt(w, Z);
				w.claude.end();
			});
			const stop = run(w, [], { during: [changes] });
			const [call] = w.claude.calls();
			expect(call.prompt).toBe(`/odin:implement ${w.main}/${S1}`);
			expect(call.system).toContain("they are refused");
			const Z = git(w.dir, "rev-parse", "HEAD");
			expect(stop.data.state).toBe("night-choice");
			expect(stop.data.asked).toMatch(
				/You asked for: they are refused\. .*changed since: .* s1 \(src\/a\.mjs\)/,
			);
			expect(optionsOf(stop)).toEqual(["1. Yes, it is right", "2. Not yet"]);
			expect(accept(w, Z).decision).toBe("refused");
			expect(pick(w, stop, "1. Yes, it is right").exitCode).toBe(0);
			expect(run(w).data.state).toBe("accept-owed");
			expect(accept(w, Z).decision).toBe("recorded");
		},
		TIMEOUT,
	);

	it(
		"turned round is not settled by any commit: not yet gives it to a session again",
		() => {
			const w = morning();
			pick(w, run(w), "2. Turn it round");
			const Z = commit(w.dir, "docs/n.md", "n\n", "notes");
			provenAt(w, Z);
			const stop = run(w);
			expect(w.claude.calls()).toEqual([]);
			expect(stop.data.asked).toContain("notes (docs/n.md)");
			expect(accept(w, Z).decision).toBe("refused");
			pick(w, stop, "2. Not yet");
			run(w, ["--max-steps", "1"], { during: turn(w, 1) });
			expect(w.claude.calls()[0].system).toContain("they are refused");
			expect(accept(w, Z).decision).toBe("refused");
		},
		TIMEOUT,
	);

	it(
		"with several other options has a way to each",
		() => {
			const w = morning("s1", ["--instead=they are converted"]);
			const stop = run(w);
			expect(optionsOf(stop)).toEqual([
				"1. Keep it",
				"2. Turn it round (they are refused)",
				"3. Turn it round (they are converted)",
			]);
			pick(w, stop, "3. Turn it round (they are converted)");
			run(w, ["--max-steps", "1"], { during: turn(w, 1) });
			expect(w.claude.calls()[0].system).toContain("they are converted");
		},
		TIMEOUT,
	);

	it(
		"is still open after words that choose nothing",
		() => {
			const w = morning();
			const stop = run(w);
			expect(pick(w, stop, "Let me think").text).toContain("still open");
			expect(run(w).data).toMatchObject({ state: "night-choice" });
			expect(accept(w, w.Y).decision).toBe("refused");
		},
		TIMEOUT,
	);

	it(
		"in a contract comes before its approval, and turned round it goes back to its design",
		() => {
			const w = morning("s2");
			const doc = {
				contracts: ["s2-v1"],
				buildBranch: "",
				status: "in-review",
			};
			put(w.main, S2, sliceText(doc));
			expect(accept(w, w.Y).decision).toBe("recorded");
			const record = () =>
				onYesTo(join(w.main, S2), w.main, () =>
					odin(w.main, ["approve", "record", S2, "--slice", "s2-v1"]),
				);
			const stop = run(w);
			expect(stop.data.state).toBe("night-choice");
			expect(record()).toMatchObject({ exitCode: 2 });
			pick(w, stop, "2. Turn it round");
			expect(record()).toMatchObject({ exitCode: 2 });
			const changes = atCall(w, 1, () => {
				put(w.main, S2, sliceText({ ...doc, ids: ["B1"] }));
				w.claude.end();
			});
			const asked = run(w, [], { during: [changes] });
			expect(w.claude.calls()[0].prompt).toBe(`/odin:design ${w.main}/${S2}`);
			expect(asked.data.state).toBe("night-choice");
			expect(record()).toMatchObject({ exitCode: 2 });
			pick(w, asked, "1. Yes, it is right");
			expect(run(w).data.state).toBe("approve");
			expect(record().envelope.data.decision).toBe("recorded");
		},
		TIMEOUT,
	);
});
