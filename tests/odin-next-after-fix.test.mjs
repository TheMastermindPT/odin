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
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { decisionOf, planAt } from "../src/run-decision.ts";
import { acceptYes } from "./helpers/accept-fixtures.mjs";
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
import { recordAcceptance } from "./helpers/said-yes.mjs";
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

/** The contract of the fix round, in s2, with its one test. */
const agreeFix = (dir) =>
	appendFileSync(
		join(dir, S2),
		`- 2026-11-25: fix1 agreed.\n\n#### Test Contract: fix1\n\nReview: \`${REVIEW}\`\n\n- **Behavior F1**: It rejects.\n  - Test: \`F1: rejects\` in \`tests/f.test.mjs\`\n`,
	);

/** A fix commit of the review that writes `files` and nothing else. */
const onlyFix = (dir, files) => {
	for (const file of files) put(dir, file, "words\n");
	git(dir, "add", "-f", ...files);
	git(dir, "commit", "-q", "-m", "fix", "-m", `Review: ${REVIEW}`);
	return git(dir, "rev-parse", "HEAD");
};

/** The fix round of the review: its contract, and a commit that writes `files`. */
const fix = (dir, files) => {
	agreeFix(dir);
	for (const file of files) put(dir, file, "fixed\n");
	return commit(
		dir,
		"tests/f.test.mjs",
		'it("F1: rejects", () => {});\n',
		"fix",
		`Review: ${REVIEW}`,
	);
};

/** s1 and s2 accepted with no proof on record (an older Odin made them), s1 without
    `unproven` when given and with `also` in its write-set, and a blocked review of them. */
const reviewed = ({ later, unproven, also = [] } = {}) => {
	const dir = ignoredOdinRepo(temp());
	approved(dir, INTENT, intentText({ later }), ["alpha"]);
	const named = also.map((path) => `- \`${path}\`\n`).join("");
	const first = document("s1", "a").replace(
		"- `src/a.mjs`\n",
		(m) => m + named,
	);
	approved(dir, S1, first, ["s1-v1"]);
	approved(dir, S2, document("s2", "b"), ["s2-v1"]);
	git(dir, "switch", "-q", "-c", BRANCH);
	const Y1 = build(dir, "s1", "a");
	recordAcceptance(join(dir, S1), Y1, dir, { unproven });
	const Y2 = build(dir, "s2", "b");
	recordAcceptance(join(dir, S2), Y2, dir);
	review(dir, "r", { branch: BRANCH, commit: Y2, status: "blocked" });
	return { dir, Y1, Y2 };
};

/** The same with the fix commit F of the review, which writes `files`. */
const fixed = (files, options) => {
	const w = reviewed(options);
	return { ...w, F: fix(w.dir, files) };
};

const planThird = ({ dir }) =>
	approved(dir, S3, document("s3", "c"), ["s3-v1"]);

const ALL = ["src/a.mjs", "src/b.mjs", GUIDE];
const statesIn = (dir) =>
	status(dir).envelope.data.features[0].slices.map((s) => s.acceptance?.state);

const accept = (dir, slice, sha) =>
	acceptYes(dir, slice, "--commit", sha).envelope;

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

	/** A commit without a trailer that nobody judged. */
	const loose = (dir, file) => commit(dir, file, "loose\n", "loose");

	it.each([
		["refused", "before the fix", "src/a.mjs", true],
		["refused", "after the fix", "src/a.mjs", false],
		["recorded", "before the fix", "docs/other.mjs", true],
	])(
		"accepting again is %s with a commit nobody judged %s in %s",
		(decision, _, file, isBefore) => {
			const { dir } = reviewed();
			if (isBefore) loose(dir, file);
			const F = fix(dir, ALL);
			const base = git(dir, "rev-parse", `${F}^`);
			proven(dir, F, { base, ...F1_PROOF });
			const at = isBefore ? F : loose(dir, file);
			const out = accept(dir, S1, at);
			expect(out.data.decision, out.summary).toBe(decision);
			if (decision === "refused")
				expect(out.data.owed.map(({ what }) => what).join()).toContain("s1-v1");
		},
		TIMEOUT,
	);

	it(
		"the preflight that accepting again asks for adds nothing to what is owed (odin#124)",
		() => {
			const { dir, Y2 } = reviewed();
			// Nobody judged this commit, so s1 owes its own proofs again.
			loose(dir, "src/a.mjs");
			const F = fix(dir, ALL);
			const before = accept(dir, S1, F).data.owed.map(({ what }) => what);
			const base = git(dir, "rev-parse", `${Y2}~2`);
			preflightAt(dir, F, "acceptable", { base, slice: "s1-v1" });
			const after = accept(dir, S1, F).data.owed.map(({ what }) => what);
			expect(before[0]).toContain("s1-v1: ");
			expect(before[0]).toContain("no preflight");
			expect(after).toEqual(before.slice(1));
			expect(after.join()).toContain("s1-v1 B1: no red");
		},
		TIMEOUT,
	);

	it.each([
		["both slices", ALL],
		["that slice only", ["src/a.mjs"]],
	])(
		"a fix of %s: the proof one was accepted without stays named, in the question and the record",
		(_, files) => {
			const gap = {
				proofs: ["s1-v1 B1 (red)"],
				reason: "no database on this computer",
			};
			const { dir, Y2, F } = fixed(files, { unproven: gap });
			proven(dir, F, { base: Y2, ...F1_PROOF });
			const { data, next: ask } = next(dir).envelope;
			expect(data.state).toBe("accept-again");
			for (const said of [...gap.proofs, gap.reason])
				expect(ask).toContain(said);
			expect(ask).toContain(
				"; ask with odin accept --check, one call for each",
			);
			// `odin run` asks it with the same words, once, without the agent's part.
			const { asked } = decisionOf(realPosix(dir), planAt(dir, []));
			const { question } = JSON.parse(asked).questions[0];
			expect(question.split(gap.reason)).toHaveLength(2);
			expect(question).not.toContain("--check");
			const { summary, data: checked } = odin(dir, [
				...["accept", S1, "--commit", F, "--check"],
			]).envelope;
			const note = `s1 was accepted before without proof of ${gap.proofs[0]}: ${gap.reason}.`;
			expect(checked.decision_notes).toEqual([note]);
			expect(summary).toContain(note);
			const done = accept(dir, S1, F).data;
			expect(done).toMatchObject({ decision: "recorded", unproven: gap });
			const [first] = status(dir).envelope.data.features[0].slices;
			expect(first.acceptance).toMatchObject({
				state: "accepted",
				unproven: gap,
			});
		},
		TIMEOUT,
	);

	const mergeMain = (dir) => {
		git(dir, "switch", "-q", "main");
		commit(dir, "src/theirs.mjs", "t\n", "theirs", `Review: ${REVIEW}`);
		git(dir, "switch", "-q", BRANCH);
		git(dir, "merge", "-q", "--no-ff", "--no-edit", "main");
		return git(dir, "rev-parse", "HEAD");
	};

	it.each([
		["held by the target, moved on to it", { after: "forward" }],
		["held by the target, which merged the branch", { after: "merged" }],
		["under the merge that the branch moved on to", { after: "joined" }],
		["on top of a merge of the target", { before: "theirs" }],
		["with the target merged after it", { after: "theirs" }],
	])(
		"the fix commit %s is where the next slice starts",
		(_, { before, after }) => {
			const w = reviewed();
			const { dir } = w;
			if (before === "theirs") mergeMain(dir);
			const F = fix(dir, ALL);
			if (after === "forward") git(dir, "branch", "-q", "-f", "main", F);
			if (after === "merged" || after === "joined") {
				git(dir, "switch", "-q", "main");
				commit(dir, "src/other.mjs", "o\n", "another feature");
				git(dir, "merge", "-q", "--no-ff", "--no-edit", BRANCH);
				git(dir, "switch", "-q", BRANCH);
			}
			if (after === "joined") git(dir, "merge", "-q", "--ff-only", "main");
			const base = after === "theirs" ? mergeMain(dir) : F;
			planThird(w);
			expect(next(dir).envelope.data).toMatchObject({
				state: "build-owed",
				slice: "s3",
			});
			const Y3 = build(dir, "s3", "c");
			expect(next(dir).envelope.next).toContain(
				`--base ${base} --candidate ${Y3}`,
			);
			expect(odin(dir, ["preflight"]).envelope.data.base).toBe(base);
			const packet = odin(dir, ["packet", "--mode", "candidate"]).envelope;
			expect(packet.diagnostics[0], packet.summary).toContain(
				`base ${short(base)} `,
			);
		},
		TIMEOUT,
	);
});

describe("a commit after the acceptance of s1, which a review fix then voids", () => {
	const BOTH = "src/both.mjs";
	const FILES = {
		"s1 only": ["src/a.mjs"],
		"s2 only": ["src/b.mjs"],
		"both slices": [BOTH],
		"both and s1 only": [BOTH, "src/a.mjs"],
		"a test that s1 pins": ["tests/kept.test.mjs"],
	};
	const PINNED =
		"- **Behavior B2**: It stays.\n  - Test: `B2: kept` in `tests/kept.test.mjs`\n  - Expected red: none - pin\n";

	/** The commit `loose` at the place `when` of a history in which s1, s2 and s3 are built
	    and accepted, a fix of s1 comes last, and its proofs and those of s2 and s3 pass:
	    what accepting s1 again at the end says. With `isLate` the write-set of s2 names the
	    common file only since a new approval before the fix. */
	const again = ({
		when,
		files,
		trailer,
		verdict = "acceptable",
		isLate = false,
	}) => {
		const dir = ignoredOdinRepo(temp());
		const withBoth = (id, file) =>
			document(id, file).replace(
				"## Write set\n\n",
				`## Write set\n\n- \`${BOTH}\`\n`,
			);
		approved(dir, INTENT, intentText(), ["alpha"]);
		const first = withBoth("s1", "a").replace(
			"\n## Write set",
			() => `${PINNED}\n## Write set`,
		);
		approved(dir, S1, first, ["s1-v1"]);
		const second = isLate ? document("s2", "b") : withBoth("s2", "b");
		approved(dir, S2, second, ["s2-v1"]);
		approved(dir, S3, document("s3", "c"), ["s3-v1"]);
		git(dir, "switch", "-q", "-c", BRANCH);
		const at = (place) => {
			if (place !== when) return;
			for (const file of files) put(dir, file, "loose\n");
			git(dir, "add", "-A");
			const words = ["-m", "loose", ...(trailer ? ["-m", trailer] : [])];
			git(dir, "commit", "-q", ...words);
		};
		const take = (file, id, name, judged) => {
			const base = git(dir, "rev-parse", "HEAD");
			at(`in the range of ${id}`);
			const sha = build(dir, id, name);
			preflightAt(dir, sha, judged, { base, slice: `${id}-v1` });
			recordAcceptance(join(dir, file), sha, dir);
		};
		const Y1 = build(dir, "s1", "a");
		recordAcceptance(join(dir, S1), Y1, dir);
		at("before the range of s2");
		take(S2, "s2", "b", verdict);
		at("under a merge of the target");
		git(dir, "switch", "-q", "main");
		commit(dir, "src/theirs.mjs", "t\n", "theirs");
		git(dir, "switch", "-q", BRANCH);
		git(dir, "merge", "-q", "--no-ff", "--no-edit", "main");
		take(S3, "s3", "c", "acceptable");
		if (isLate) approved(dir, S2, withBoth("s2", "b"), ["s2-v1"]);
		at("before the fix");
		review(dir, "r", { branch: BRANCH, commit: "HEAD", status: "blocked" });
		const base = git(dir, "rev-parse", "HEAD");
		const F = fix(dir, ["src/a.mjs"]);
		proven(dir, F, { base, ...F1_PROOF });
		at("after the fix");
		return accept(dir, S1, git(dir, "rev-parse", "HEAD"));
	};

	const PLACES = [
		"before the range of s2",
		"in the range of s2",
		"under a merge of the target",
		"in the range of s3",
		"before the fix",
		"after the fix",
	];
	const S2_TRAILER = "Odin-Slice: alpha/s2";

	it.each([
		...PLACES.map((when) => ["owes", when, "s1 only", ""]),
		...PLACES.map((when) => ["does not owe", when, "s2 only", ""]),
		...PLACES.map((when) => [
			when === "in the range of s2" ? "does not owe" : "owes",
			when,
			"s1 only",
			S2_TRAILER,
		]),
		["owes", "before the range of s2", "both slices", ""],
		["does not owe", "in the range of s2", "both slices", ""],
		["owes", "in the range of s2", "both and s1 only", ""],
		["owes", "in the range of s3", "both slices", ""],
		["owes", "before the fix", "both slices", ""],
		["owes", "in the range of s2", "both slices", "Odin-Slice: alpha/s1"],
		["owes", "in the range of s2", "s1 only", "Odin-Slice: beta/s2"],
		["owes", "in the range of s2", "s1 only", "Odin-Slice: alpha/unknown"],
		["owes", "in the range of s2", "a test that s1 pins", ""],
		["owes", "before the fix", "a test that s1 pins", ""],
	])(
		"%s the proofs of s1: %s, in a file of %s, %s",
		(owes, when, named, trailer) => {
			const out = again({ when, files: FILES[named], trailer });
			const owed = out.data.owed ?? [];
			expect(out.data.decision, out.summary).toBe(
				owes === "owes" ? "refused" : "recorded",
			);
			if (owes === "owes")
				expect(owed.map(({ what }) => what).join()).toContain("s1-v1");
		},
		TIMEOUT,
	);

	it(
		"a range whose preflight did not pass is no evidence",
		() => {
			const when = "in the range of s2";
			const verdict = "changes-required";
			const out = again({ when, files: [BOTH], verdict });
			expect(out.data.decision).toBe("refused");
		},
		TIMEOUT,
	);

	it.each([[""], [S2_TRAILER]])(
		"a preflight from before the contract that holds now is no evidence %s",
		(trailer) => {
			const when = "in the range of s2";
			const out = again({ when, files: [BOTH], trailer, isLate: true });
			expect(out.data.decision).toBe("refused");
			expect(out.data.owed.map(({ what }) => what).join()).toContain("s1-v1");
		},
		TIMEOUT,
	);
});

describe("a review fix of guides and other text", () => {
	const SKILL = "skills/x/SKILL.md";
	const OWN = `${FEATURE}/slices/02-s2.md`;

	it.each([
		["a skill", [SKILL], [SKILL], "void"],
		["a text file", ["docs/help.txt"], ["docs/help.txt"], "void"],
		["a guide", ["src/CLAUDE.md"], ["src/CLAUDE.md"], "accepted"],
		["nothing of it", [SKILL], [], "accepted"],
	])(
		"when the write-set names %s, a fix of it finds the slice by that name",
		(_, files, also, state) => {
			const { dir } = reviewed({ also });
			onlyFix(dir, files);
			expect(statesIn(dir)).toEqual([state, "accepted"]);
		},
		TIMEOUT,
	);

	it(
		"a fix round whose contract names a test owes that proof, whatever it changed",
		() => {
			const { dir, Y2 } = reviewed();
			agreeFix(dir);
			const T = onlyFix(dir, ["README.md"]);
			expect(statesIn(dir)).toEqual(["accepted", "void"]);
			expect(next(dir).envelope.next).toContain(
				`--slice fix1 --base ${Y2} --candidate ${T}`,
			);
		},
		TIMEOUT,
	);

	it(
		"a fix of the feature's own files under .odin/, where git tracks them, voids nothing",
		() => {
			const { dir } = reviewed();
			git(dir, "add", "-f", OWN);
			git(dir, "commit", "-q", "-m", "fix", "-m", `Review: ${REVIEW}`);
			expect(statesIn(dir)).toEqual(["accepted", "accepted"]);
		},
		TIMEOUT,
	);

	it.each([[[GUIDE]], [["docs/notes.md", "docs/a.rst", "src/CLAUDE.md"]]])(
		"%s voids no acceptance, and the next slice starts after it",
		(files) => {
			const w = reviewed();
			const { dir } = w;
			const T = onlyFix(dir, files);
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

	it.each([
		["tests/fixtures/story.md"],
		["requirements.txt"],
		["requirements/base.txt"],
		["api/constraints/dev.txt"],
	])(
		"%s, which a program reads, counts as code",
		(path) => {
			const { dir } = reviewed();
			onlyFix(dir, [path]);
			expect(statesIn(dir)).toEqual(["accepted", "void"]);
		},
		TIMEOUT,
	);
});

describe("odin run after a review fix", () => {
	const ID = "11111111-1111-4111-8111-111111111111";

	/** The world with s3 approved, in a linked worktree whose log ends with the session of
	    s2, which began `ago` ms ago, printed `events` and was not followed to its end. */
	const left = (events, ago = 600_000) => {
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
			since: Date.now() - ago,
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
	const ended = (result, { isError = false, exit = 0 } = {}) => [
		{ type: "result", subtype: "success", is_error: isError, result },
		{ type: "odin_exit", status: exit },
	];
	const DONE = ended("Done.");
	const ASKS = `ODIN-QUESTION ${JSON.stringify({
		questions: [
			{
				question: "Which one?",
				header: "One",
				multiSelect: false,
				options: [{ label: "A" }, { label: "B" }],
			},
		],
	})}`;

	it.each([
		["that asked something", ended(ASKS), undefined],
		["that failed", ended("It broke", { isError: true, exit: 1 }), undefined],
		["that says it failed", ended("It broke", { isError: true }), undefined],
		["that began after its slice was accepted", DONE, 0],
	])(
		"still follows an ended session %s",
		(_, events, ago) => {
			const w = left(events, ago);
			expect(run(w, ["--dry-run"]).told).toContain(
				"would follow the session of alpha s2",
			);
			// One that ended well is noted as such, and the next step then starts.
			if (events === DONE) return;
			run(w);
			expect(w.claude.calls()).toHaveLength(0);
		},
		TIMEOUT,
	);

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
