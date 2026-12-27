// tests/odin-run-night-long.test.mjs: the long questions of a night and of the morning after
// it (src/run-fit.ts, src/waiver-text.ts, src/night-notes.ts). The rules behind every case:
// each fits in the dialog; what the developer may refuse for is in it, or it says what is not
// and where that is; nothing is told twice; and an approval that does not fit holds up its
// own feature and no other. The real `claude` is never called.

import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { runCli } from "../src/cli.ts";
import { addChoice } from "../src/night-choices.ts";
import { QUESTION_MAX } from "../src/question-size.ts";
import { on } from "./helpers/accept-fixtures.mjs";
import {
	approved,
	commit,
	INTENT,
	intentText,
	odin,
	preflightAt,
	S1,
	S2,
	sliceText,
} from "./helpers/next-fixtures.mjs";
import { accept, builtTrial, byHand } from "./helpers/night-fixtures.mjs";
import {
	GAMES,
	nightOff,
	nightOn,
	run,
	turn,
	twoWorktrees,
} from "./helpers/run-window.mjs";
import { commonDirOf, git, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-night-long-");
afterEach(() => {
	vi.unstubAllEnvs();
	clean();
});

const LONG = "what the page shows when nothing was saved yet ".repeat(6).trim();
/** The night took `count` choices of `kind` for the slice, each with long texts. */
const took = (w, slice, count, kind = "finding") => {
	for (let i = 1; i <= count; i += 1)
		addChoice(commonDirOf(w.dir), {
			...{ kind, feature: "alpha", slice, branch: "b", commit: null },
			...{ what: `Case ${i}: ${LONG}`, took: LONG, instead: [LONG] },
			...{ why: LONG, undo: LONG, rests_above: false },
		});
};
const questionOf = ({ data }) => {
	const { question } = JSON.parse(data.asked).questions[0];
	expect(question.length).toBeLessThanOrEqual(QUESTION_MAX);
	return question;
};

it(
	"a contract with many choices of the night keeps what may be the developer's own commit",
	() => {
		const w = builtTrial(temp());
		accept(w, S1, w.Y);
		took(w, "s2", 12);
		byHand(w, "src/b.mjs", "mine\n", "my own fix");
		const question = questionOf(run(w));
		expect(question).toContain("\n- It works.\n");
		expect(question).toContain(`A yes covers ${S2}`);
		expect(question).toContain("s2 is a trial of the night");
		expect(question).toMatch(/so they may be yours: \w+ my own fix\./);
		expect(question).toMatch(/\d+ more notes are not shown here/);
		expect(question).toContain("odin next --get data.decision_notes");
	},
	TIMEOUT,
);

it(
	"a product choice with the longest texts fits",
	() => {
		const w = builtTrial(temp());
		took(w, "s1", 1, "product");
		const question = questionOf(run(w));
		expect(question).toContain("this product choice was taken (#1): Case 1");
		expect(question).toMatch(/Do you keep it\?$/);
	},
	TIMEOUT,
);

it(
	"an acceptance without proof tells each choice of the night once, and so does its list",
	() => {
		const w = builtTrial(temp());
		git(w.dir, "switch", "-q", "feat/s1");
		const late = commit(w.dir, "src/a.mjs", "export const a = 4;\n", "later");
		preflightAt(w.dir, late, "acceptable", on(w));
		took(w, "s1", 3);
		const { envelope } = odin(w.main, [
			...["accept", S1, "--commit", late],
			...["--unproven", "no browser here"],
		]);
		expect(envelope.data.question, envelope.summary).not.toBeNull();
		const { question } = envelope.data.question;
		expect(question.length).toBeLessThanOrEqual(QUESTION_MAX);
		const [list] = /\S+\/odin\/unproven\/\S+?\.md/.exec(question);
		const text = readFileSync(list, "utf-8");
		for (const n of [1, 2, 3]) {
			expect(question.split(`Finding #${n} `)).toHaveLength(2);
			expect(text.split(`Case ${n}: ${LONG}`)).toHaveLength(2);
		}
		expect(question).toContain("Some failures or notes above are cut");
	},
	TIMEOUT,
);

/** Feature alpha waits for the approval of more files than one question can name; a session
    of feature beta, in the worktree `other`, waits for an answer. */
const tooMany = () => {
	const w = twoWorktrees(temp());
	const beta = ".odin/artifacts/features/beta";
	const intent = intentText({ branch: "feat/beta" });
	approved(w.main, `${beta}/intent.md`, intent, ["alpha"]);
	const slice = { contracts: ["b-v1"], branch: "feat/beta" };
	const text = sliceText({ ...slice, buildBranch: "feat/other" });
	const own = text.replace("src/a.mjs", "src/b.mjs");
	approved(w.main, `${beta}/slices/01-b1.md`, own, ["b-v1"]);
	const during = turn(w, 1, `I read it.\n\nODIN-QUESTION ${GAMES}`);
	run(w, [], { dir: w.other, during });
	put(w.main, INTENT, intentText().replace("It works.", "It works well."));
	const folder = INTENT.replace("intent.md", "slices");
	for (let i = 0; i < 30; i += 1) {
		const file = `${folder}/${i + 10}-${"orders-".repeat(10)}s.md`;
		const one = sliceText({ contracts: [`c${i}-v1`] });
		approved(w.main, file, one, [`c${i}-v1`]);
		put(w.main, file, one.replace("It works.", "It works well."));
	}
	return w;
};
const TOO_MANY = "do not fit in one question";

it(
	"an approval that does not fit stops its own feature at night, and another one goes on",
	() => {
		const w = tooMany();
		nightOn(w.main);
		const aside = JSON.stringify({ aside: true, ...JSON.parse(GAMES) });
		const stop = run(w, [], {
			during: turn(w, 2, `I read it.\n\nODIN-QUESTION ${aside}`),
		});
		expect(stop.exitCode).toBe(2);
		expect(stop.envelope.summary).toContain(TOO_MANY);
		expect(stop.envelope.next).toMatch(/^odin approve check /);
		expect(stop.said.join("\n")).toMatch(/goes on with .*other/);
		expect(w.claude.calls()[1].cwd).toMatch(/other$/);
		// The next morning the question of the other one is there, and why this one has none.
		nightOff(w.main);
		const list = run(w, ["--questions"], { dir: w.main });
		const text = JSON.stringify([list.text, list.envelope]);
		expect(text).toContain("Which");
		expect(text).toContain(TOO_MANY);
	},
	TIMEOUT,
);

it(
	"and before the night the lines of both features are there",
	() => {
		const w = tooMany();
		vi.stubEnv("ODIN_QUEUE_DIR", temp());
		const { exitCode, text } = runCli(["night", "on"], { cwd: w.main });
		expect(exitCode, text).toBe(0);
		expect(text).toMatch(/^- alpha: does not go on: it waits for you/m);
		expect(text).toMatch(/^- beta: /m);
	},
	TIMEOUT,
);
