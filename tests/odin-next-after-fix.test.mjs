// tests/odin-next-after-fix.test.mjs: a deep-review fix commit on top of accepted slices
// voids the acceptance of those it changed (src/acceptance-fixes.ts), and a slice approved
// after it is still built: `odin next`, `--slice`, `odin run`, `odin preflight` and `odin
// accept` take the fix commit as its base. The voided slices are asked again together, once,
// after the last slice, and none is sent back to prove its old tests.

import {
	appendFileSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recordAcceptance } from "../skills/_shared/acceptance.mjs";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { fakeClaude } from "./helpers/fake-claude.mjs";
import {
	approved,
	commit,
	FEATURE,
	INTENT,
	intentText,
	next,
	odin,
	preflightAt,
	redAt,
	review,
	S1,
	S2,
	short,
	sliceText,
} from "./helpers/next-fixtures.mjs";
import { run } from "./helpers/run-window.mjs";
import {
	commonDirOf,
	git,
	ignoredOdinRepo,
	put,
	status,
	temps,
} from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-after-fix-");
afterEach(clean);

const S3 = `${FEATURE}/slices/03-s3.md`;
const BRANCH = "feat/alpha";
const REVIEW = ".odin/artifacts/reviews/r.md";
const GUIDE = "src/AGENTS.md";

/** The slice on `src/<file>.mjs`, whose write-set lists the guide too, as every one does. */
const document = (id, file) =>
	sliceText({ contracts: [`${id}-v1`], ids: ["B1"], buildBranch: BRANCH })
		.replace("- `src/a.mjs`", `- \`src/${file}.mjs\`\n- \`${GUIDE}\``)
		.replace(
			"Example: 1 -> 1.\n",
			`Example: 1 -> 1.\n  - Test: \`B1: ${file}\` in \`tests/${file}.test.mjs\`\n`,
		);

const build = (dir, id, file) => {
	put(dir, `tests/${file}.test.mjs`, `it("B1: ${file}", () => {});\n`);
	put(dir, GUIDE, `${id}\n`);
	return commit(dir, `src/${file}.mjs`, `${id}\n`, id);
};

/** The proofs of the contract `slice` at `sha`, on `base`. */
const proven = (dir, sha, { base, slice, test, id = "B1" }) => {
	preflightAt(dir, sha, "acceptable", { base, slice });
	redAt(dir, sha, id, { base, slice, test });
};

/** The fix round of the review, its contract in s2: a commit that writes `files`. */
const fix = (dir, files) => {
	appendFileSync(
		join(dir, S2),
		`- 2026-11-25: fix1 agreed.\n\n#### Test Contract: fix1\n\nReview: \`${REVIEW}\`\n\n- **Behavior F1**: It rejects.\n  - Test: \`F1: rejects\` in \`tests/f.test.mjs\`\n`,
	);
	for (const file of files) put(dir, file, "fixed\n");
	return commit(
		dir,
		"tests/f.test.mjs",
		'it("F1: rejects", () => {});\n',
		"fix",
		`Review: ${REVIEW}`,
	);
};

/** s1 and s2 accepted with no proof on record (an older Odin made them), a blocked review
    of them, and its fix commit F, which writes `files`. */
const fixed = (files, { later } = {}) => {
	const dir = ignoredOdinRepo(temp());
	approved(dir, INTENT, intentText({ later }), ["alpha"]);
	approved(dir, S1, document("s1", "a"), ["s1-v1"]);
	approved(dir, S2, document("s2", "b"), ["s2-v1"]);
	git(dir, "switch", "-q", "-c", BRANCH);
	const Y1 = build(dir, "s1", "a");
	recordAcceptance(join(dir, S1), Y1, dir);
	const Y2 = build(dir, "s2", "b");
	recordAcceptance(join(dir, S2), Y2, dir);
	review(dir, "r", { branch: BRANCH, commit: Y2, status: "blocked" });
	return { dir, Y1, Y2, F: fix(dir, files) };
};

const planThird = ({ dir }) =>
	approved(dir, S3, document("s3", "c"), ["s3-v1"]);

const ALL = ["src/a.mjs", "src/b.mjs", GUIDE];
const statesIn = (dir) =>
	status(dir).envelope.data.features[0].slices.map((s) => s.acceptance?.state);

const accept = (dir, slice, sha) =>
	odin(dir, ["accept", slice, "--commit", sha]).envelope;

const F1_PROOF = {
	slice: "fix1",
	id: "F1",
	test: "tests/f.test.mjs::F1: rejects",
};

describe("a slice approved after a review fix", () => {
	it.each([
		["every slice", ALL, ["void", "void"], ["s1", "s2"]],
		["the first slice only", ["src/a.mjs"], ["void", "accepted"], ["s1"]],
		["the slice before it only", ["src/b.mjs"], ["accepted", "void"], ["s2"]],
	])(
		"that changed %s starts at the fix, and the others are asked once at the end",
		(_, files, states, voided) => {
			const w = fixed(files);
			const { dir, Y2, F } = w;
			expect(statesIn(dir)).toEqual(states);
			planThird(w);
			for (const args of [[], ["--slice", "s3"]]) {
				const { data, next: named } = next(dir, args).envelope;
				expect(data, named).toMatchObject({ state: "build-owed", slice: "s3" });
				expect(named).toBe(`/odin:implement ${S3}`);
			}
			const told = next(dir).envelope.diagnostics.filter((d) =>
				d.includes("asked again"),
			);
			expect(told).toHaveLength(1);
			for (const id of voided) expect(told[0]).toContain(id);
			expect(status(dir).envelope.data.next.target).toBe(S3);

			const Y3 = build(dir, "s3", "c");
			expect(next(dir).envelope.next).toBe(
				`odin preflight --slice-file ${S3} --slice s3-v1 --base ${F} --candidate ${Y3}`,
			);
			expect(odin(dir, ["preflight"]).envelope.data.base).toBe(F);
			const third = { slice: "s3-v1", test: "tests/c.test.mjs::B1: c" };
			proven(dir, Y3, { base: F, ...third });
			expect(next(dir).envelope.data).toMatchObject({
				state: "review-or-accept",
				slice: "s3",
			});
			expect(accept(dir, S3, Y3).data.decision).toBe("recorded");

			// What the fix owes comes first, never the old tests of the slices.
			const owed = next(dir).envelope;
			expect(owed.next).toContain(`--slice fix1 --base ${Y2} --candidate ${F}`);
			proven(dir, F, { base: Y2, ...F1_PROOF });
			const { data, next: ask } = next(dir).envelope;
			expect(data.state).toBe("accept-again");
			for (const id of voided) expect(ask).toContain(id);
			expect(ask).toContain(short(F));
			for (const id of voided) {
				const file = id === "s1" ? S1 : S2;
				expect(accept(dir, file, F).data.decision).toBe("recorded");
			}
			expect(statesIn(dir)).toEqual(["accepted", "accepted", "accepted"]);
			expect(next(dir).envelope.data.state).toBe("deep-review-owed");
		},
		TIMEOUT,
	);

	it(
		"a planned slice with no file is not held back by the voids either",
		() => {
			const { dir, F } = fixed(ALL, { later: "[s2, s3]" });
			// The fix of the blocked review is read before more is planned.
			expect(next(dir).envelope.data.state).toBe("deep-review-owed");
			review(dir, "clear", { branch: BRANCH, commit: F });
			expect(next(dir).envelope).toMatchObject({
				data: { state: "slice-owed" },
				next: `/odin:design ${INTENT} s3`,
			});
		},
		TIMEOUT,
	);

	it(
		"a void for any other reason still closes the way",
		() => {
			const w = fixed(ALL);
			planThird(w);
			approved(
				w.dir,
				S1,
				readFileSync(join(w.dir, S1), "utf-8").replace(
					"It works.",
					"It holds.",
				),
				["s1-v1"],
			);
			const { data } = next(w.dir).envelope;
			expect(data.slice).toBe("s1");
			expect(next(w.dir, ["--slice", "s2"]).envelope.data?.state).not.toBe(
				"build-owed",
			);
		},
		TIMEOUT,
	);

	it(
		"a later commit of the slice itself owes its proofs, whatever the fix",
		() => {
			const { dir } = fixed(ALL);
			const own = commit(
				dir,
				"src/a.mjs",
				"more\n",
				"more of s1",
				"Odin-Slice: alpha/s1",
			);
			const out = accept(dir, S1, own);
			expect(out.data.decision).toBe("refused");
			expect(out.data.owed.map(({ what }) => what).join()).toContain("s1-v1");
		},
		TIMEOUT,
	);
});

describe("a review fix of guides and other text", () => {
	it.each([[[GUIDE]], [["docs/notes.md", "src/CLAUDE.md"]]])(
		"%s voids no acceptance, and the next slice starts after it",
		(files) => {
			const w = fixed([]);
			const { dir, Y2 } = w;
			git(dir, "reset", "-q", "--hard", Y2);
			for (const file of files) put(dir, file, "words\n");
			const T = commit(dir, files[0], "words 2\n", "fix", `Review: ${REVIEW}`);
			expect(statesIn(dir)).toEqual(["accepted", "accepted"]);
			planThird(w);
			expect(next(dir).envelope.data.state).toBe("build-owed");
			const Y3 = build(dir, "s3", "c");
			expect(next(dir).envelope.next).toContain(
				`--base ${T} --candidate ${Y3}`,
			);
		},
		TIMEOUT,
	);

	it(
		"a text file that a test reads counts as code",
		() => {
			const w = fixed([]);
			const { dir, Y2 } = w;
			git(dir, "reset", "-q", "--hard", Y2);
			const text = "tests/fixtures/story.md";
			commit(dir, text, "x\n", "fix", `Review: ${REVIEW}`);
			expect(statesIn(dir)).toEqual(["accepted", "void"]);
		},
		TIMEOUT,
	);
});

describe("odin run after a review fix", () => {
	const ID = "11111111-1111-4111-8111-111111111111";

	/** The world with s3 approved, in a linked worktree whose log ends with the session of
	    s2, which printed `events` and was not followed to its end. */
	const left = (events) => {
		const w = fixed(ALL);
		planThird(w);
		git(w.dir, "switch", "-q", "main");
		const linked = join(w.dir, "../linked");
		git(w.dir, "worktree", "add", "-q", linked, BRANCH);
		const folder = join(
			commonDirOf(w.dir),
			"odin",
			"run",
			cycleShardId(linked),
		);
		mkdirSync(join(folder, "turns"), { recursive: true });
		const step = {
			event: "starting",
			id: ID,
			turn: 1,
			since: Date.now(),
			label: "alpha s2",
			stage: "implement",
			next: `/odin:implement ${S2}`,
			key: "k",
		};
		writeFileSync(join(folder, "steps.jsonl"), `${JSON.stringify(step)}\n`);
		writeFileSync(
			join(folder, "turns", `${ID}.1.jsonl`),
			events.map((e) => `${JSON.stringify(e)}\n`).join(""),
		);
		return { dir: linked, claude: fakeClaude(join(w.dir, "../bin")) };
	};
	const DONE = [
		{ type: "result", subtype: "success", is_error: false, result: "Done." },
		{ type: "odin_exit", status: 0 },
	];

	it(
		"starts the build of the new slice, not the ended session of another one",
		() => {
			const w = left(DONE);
			const dry = run(w, ["--dry-run"]);
			expect(dry.told).toContain("would start a session with /odin:implement");
			expect(dry.told).toContain("03-s3.md");
			const { data, told } = run(w, [], {
				during: [() => w.claude.called(1), () => w.claude.end("Nothing done.")],
			});
			expect(data.stopped, told).toBe("nothing-changed");
			const [call, ...more] = w.claude.calls();
			expect(more).toEqual([]);
			expect(call.prompt).toContain("03-s3.md");
		},
		TIMEOUT,
	);

	it(
		"still follows a session that works",
		() => {
			const w = left([{ type: "odin_start", pid: process.pid }]);
			expect(run(w, ["--dry-run"]).told).toContain(
				"would follow the session of alpha s2",
			);
		},
		TIMEOUT,
	);
});
