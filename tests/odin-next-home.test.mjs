// tests/odin-next-home.test.mjs: which `.odin/` a linked worktree works from
// (src/status-home.ts). It keeps its own, whatever the main checkout holds, except that
// reviews and validation reports never make a home: a worktree with only those works from
// the main checkout, and its reports are read beside the ones there. A report nobody can
// read stops the work in either place.

import {
	appendFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { acceptYes } from "./helpers/accept-fixtures.mjs";
import {
	approved,
	FEATURE,
	INTENT,
	next,
	odin,
	passedAt,
	preflightAt,
	redAt,
	review,
	S1,
	S2,
	sliceText,
	validation,
	world,
} from "./helpers/next-fixtures.mjs";
import { recordAcceptance } from "./helpers/said-yes.mjs";
import { git, ignoredOdinRepo, put, status, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-next-home-");
afterEach(clean);

/** `world` with its build branch checked out in the linked worktree `wt`, and s1
    accepted there. `.odin/` is in the main checkout only. */
const linked = (options) => {
	const root = temp();
	const w = world(root, options);
	const wt = `${root}/wt`;
	git(w.dir, "switch", "-q", "main");
	git(w.dir, "worktree", "add", "-q", wt, "feat/s1");
	recordAcceptance(w.s1, w.Y, wt);
	return { ...w, wt };
};

const slashed = (text) => text.replaceAll("\\", "/");
const said = ({ envelope }) =>
	slashed([envelope.summary, ...envelope.diagnostics].join("\n"));

/** Makes `.odin/` a folder git does not ignore, in the main checkout and `wt`. */
const unignore = (w) => {
	for (const dir of [w.dir, w.wt]) writeFileSync(`${dir}/.gitignore`, "");
};

const copy = (w) =>
	cpSync(`${w.dir}/.odin/artifacts`, `${w.wt}/.odin/artifacts`, {
		recursive: true,
	});

const s2Text = (fields) =>
	sliceText({ contracts: ["s2-v1"], buildBranch: "", ...fields });
const approveS2 = (dir, rel = S2) => approved(dir, rel, s2Text(), ["s2-v1"]);

describe("a report written in the linked worktree", () => {
	it(
		"a review there keeps the feature for next, status and accept, and counts",
		() => {
			const w = linked();
			review(w.wt, "r1", { branch: "feat/s1", commit: w.Y });
			const { exitCode, envelope } = next(w.wt);
			expect(envelope.data).toMatchObject({
				feature: "alpha",
				state: "validate-owed",
			});
			expect(exitCode).toBe(0);
			expect(status(w.wt, ["--resolve"]).envelope.data.resolved).toMatchObject({
				feature: "alpha",
			});
			expect(said(odin(w.wt, ["accept", "--check"]))).not.toContain(
				"no feature names branch",
			);
		},
		TIMEOUT,
	);

	it(
		"a blocked review there is the fix round, named by a path that opens from the worktree",
		() => {
			const w = linked();
			review(w.wt, "r1", {
				branch: "feat/s1",
				commit: w.Y,
				status: "blocked",
			});
			expect(next(w.wt).envelope.next).toBe(
				"/odin:implement .odin/artifacts/reviews/r1.md",
			);
		},
		TIMEOUT,
	);

	it.each([
		["relative", () => INTENT],
		["the main checkout's", (w) => `${realPosix(w.dir)}/${INTENT}`],
		["the worktree's", (w) => `${realPosix(w.wt)}/${INTENT}`],
	])(
		"a validation there counts beside a review in the main checkout, its parent path %s",
		(_name, parent) => {
			const w = linked();
			review(w.dir, "r1", { branch: "feat/s1", commit: w.Y });
			validation(w.wt, "v1", { parent: parent(w), verdict: "fail" });
			expect(next(w.wt).envelope.data.state).toBe("validation-failed");
		},
		TIMEOUT,
	);

	it(
		"a review there of another branch does not count",
		() => {
			const w = linked();
			review(w.wt, "r1", { branch: "feat/other", commit: w.Y });
			expect(next(w.wt).envelope.data.state).toBe("more-or-finish");
		},
		TIMEOUT,
	);

	const R1 = ".odin/artifacts/reviews/r1.md";

	it(
		"a review there is the one a fix contract names: no fix is asked for before work came after it",
		() => {
			const root = temp();
			const w = world(root);
			const wt = `${root}/wt`;
			git(w.dir, "switch", "-q", "main");
			git(w.dir, "worktree", "add", "-q", wt, "feat/s1");
			passedAt(w.dir, w.Y, { base: w.X });
			review(wt, "r1", { branch: "feat/s1", commit: w.Y, status: "blocked" });
			appendFileSync(
				w.s1,
				`\n#### Test Contract: fix1\n\nReview: ${R1}\n\n- **Behavior F1**: It rejects.\n  - Example: 1 -> 1.\n`,
			);
			expect(next(wt).envelope.data.state).toBe("review-or-accept");
			const check = odin(wt, ["accept", "--check"]).envelope;
			expect(check.data.decision).toBe("ready");
		},
		TIMEOUT,
	);

	it(
		"a fix on HEAD that names a review there is this feature's, its build branch gone",
		() => {
			const w = linked();
			review(w.wt, "r1", { branch: "feat/s1", commit: w.Y, status: "blocked" });
			git(w.wt, "switch", "-q", "-c", "feat/alpha");
			git(w.wt, "branch", "-q", "-D", "feat/s1");
			put(w.wt, "src/a.mjs", "fixed\n");
			git(w.wt, "add", "src/a.mjs");
			git(w.wt, "commit", "-q", "-m", "fix", "-m", `Review: ${R1}`);
			const [slice] = status(w.wt).envelope.data.features[0].slices;
			expect(slice.acceptance).toMatchObject({ state: "void" });
			expect(slice.acceptance.reason).toContain("src/a.mjs");
		},
		TIMEOUT,
	);

	it(
		"the same holds when git does not ignore .odin/",
		() => {
			const w = linked();
			unignore(w);
			review(w.wt, "r1", { branch: "feat/s1", commit: w.Y });
			expect(next(w.wt).envelope.data).toMatchObject({
				feature: "alpha",
				state: "validate-owed",
			});
		},
		TIMEOUT,
	);

	it(
		"empty folders there hold nothing",
		() => {
			const w = linked();
			mkdirSync(`${w.wt}/.odin/artifacts/features/alpha`, { recursive: true });
			expect(next(w.wt).envelope.data.feature).toBe("alpha");
		},
		TIMEOUT,
	);
});

describe("a worktree with files of its own keeps them as home", () => {
	/** What next and status name in the worktree. */
	const named = (w) => {
		const { envelope } = next(w.wt);
		const { data } = status(w.wt).envelope;
		return {
			state: envelope.data?.state ?? null,
			next: envelope.next,
			status: data.next.action,
			slices: data.features
				.find((f) => f.current)
				?.slices.map((s) => s.id)
				.join(" "),
		};
	};

	it(
		"a whole copy whose intent names another branch than the main checkout's",
		() => {
			const w = linked({
				intent: { branch: "main" },
				slice: { branch: "main", buildBranch: "feat/s1" },
			});
			copy(w);
			const text = readFileSync(`${w.dir}/${INTENT}`, "utf-8");
			put(w.wt, INTENT, text.replace("branch: main", "branch: feat/s1"));
			expect(named(w)).toMatchObject({
				state: "re-approve",
				status: "re-approve",
			});
		},
		TIMEOUT,
	);

	it(
		"a copy that renamed a slice the main checkout still has",
		() => {
			const w = linked();
			const renamed = `${FEATURE}/slices/02-parser.md`;
			approveS2(w.dir);
			copy(w);
			renameSync(`${w.wt}/${S2}`, `${w.wt}/${renamed}`);
			approveS2(w.wt, renamed);
			expect(named(w)).toEqual({
				state: "build-owed",
				next: `/odin:implement ${renamed}`,
				status: "implement",
				slices: "s1 parser",
			});
		},
		TIMEOUT,
	);

	it(
		"a copy that dropped a slice the main checkout still has",
		() => {
			const w = linked();
			approveS2(w.dir);
			copy(w);
			rmSync(`${w.wt}/${S2}`);
			expect(named(w)).toMatchObject({
				state: "more-or-finish",
				status: "next",
				slices: "s1",
			});
		},
		TIMEOUT,
	);

	it(
		"a copy with a note added, while the main checkout gained a slice: one note says so",
		() => {
			const w = linked();
			copy(w);
			approveS2(w.dir);
			const text = readFileSync(w.s1, "utf-8");
			put(w.wt, S1, `${text}- 2026-12-23: a note.\n`);
			expect(named(w)).toMatchObject({
				state: "more-or-finish",
				status: "next",
				slices: "s1",
			});
			const notes = status(w.wt).envelope.diagnostics.filter((d) =>
				d.includes("differs in"),
			);
			expect(notes).toHaveLength(1);
			expect(notes[0]).toContain(
				"alpha/slices/01-s1.md, alpha/slices/02-s2.md",
			);
		},
		TIMEOUT,
	);

	it(
		"the same text in both places is no note",
		() => {
			const w = linked();
			copy(w);
			expect(said(status(w.wt))).not.toContain("differs in");
		},
		TIMEOUT,
	);

	it.each([
		["a detached HEAD", ["--detach"], null, "checkout"],
		["a branch nobody names", ["-c", "feat/nobody"], "start", "start"],
	])(
		"%s, with a copy ahead of the main checkout",
		(_name, args, state, action) => {
			const w = linked();
			copy(w);
			approveS2(w.wt);
			git(w.wt, "switch", "-q", ...args);
			expect(named(w)).toMatchObject({
				state,
				status: action,
				slices: "s1 s2",
			});
		},
		TIMEOUT,
	);

	it.each([
		[
			"research",
			"---\nbranch: feat/s1\nstatus: complete\n---\n# New\n",
			"design-owed",
		],
		[
			"designs",
			sliceText({
				contracts: ["new"],
				branch: "feat/s1",
				buildBranch: "",
				status: "ready",
			}),
			"approve",
		],
	])(
		"new %s beside a finished feature of the main checkout on the same branch",
		(kind, text, state) => {
			const w = linked();
			const file = `.odin/artifacts/${kind}/new.md`;
			put(w.wt, file, text);
			const found = named(w);
			expect(found.state).toBe(state);
			expect(found.next).toContain(file);
		},
		TIMEOUT,
	);

	it(
		"a tracked worktree that lost its intent.md says so",
		() => {
			const w = linked();
			unignore(w);
			copy(w);
			rmSync(`${w.wt}/${INTENT}`);
			expect(named(w).status).toBe("reconcile");
			expect(said(next(w.wt))).toContain("it has slices but no intent.md");
		},
		TIMEOUT,
	);
});

describe("a review or validation that cannot be read", () => {
	const UNCLOSED = "close with another ---";
	const blocked = (w) =>
		`branch: feat/s1\ncommit: ${w.Y}\nmerge_status: blocked\n`;
	const failed = `date: e\nverdict: fail\nparent: "${INTENT}"\n`;

	it.each([
		[
			"a blocked review never closed",
			"reviews",
			(w) => `---\n${blocked(w)}\n# R\n`,
			UNCLOSED,
		],
		[
			"a blocked review never opened",
			"reviews",
			(w) => `${blocked(w)}---\n\n# R\n`,
			"no branch",
		],
		[
			"a blocked review with no branch",
			"reviews",
			() => "---\nmerge_status: blocked\n---\n# R\n",
			"no branch",
		],
		[
			"a failed validation never closed",
			"validation",
			() => `---\n${failed}\n## V\n`,
			UNCLOSED,
		],
		[
			"a failed validation with no date",
			"validation",
			() => `---\n${failed.replace("date: e\n", "")}---\n## V\n`,
			"no date",
		],
	])(
		"%s stops next and status in either place",
		(_name, kind, text, why) => {
			const w = linked();
			const file = `.odin/artifacts/${kind}/bad.md`;
			// Without the broken one these say validate-owed or pr-confirm.
			review(w.dir, "r1", { branch: "feat/s1", commit: w.Y });
			if (kind === "validation")
				validation(w.dir, "v1", { parent: INTENT, verdict: "pass" });
			for (const dir of [w.wt, w.dir]) {
				const path = put(dir, file, text(w));
				const told = next(w.wt);
				expect(told.exitCode).toBe(2);
				expect(said(told)).toContain(file);
				expect(said(told)).toContain(why);
				// Whose a validation without a date is can be told, so status need not stop.
				if (why !== "no date") {
					const { data } = status(w.wt).envelope;
					expect(data.next.action).toBe("reconcile");
					expect(data.next.target).toContain(file);
				}
				rmSync(path);
			}
			expect(next(w.wt).exitCode).not.toBe(2);
		},
		TIMEOUT,
	);

	it(
		"a reviews folder that cannot be listed stops both",
		() => {
			const w = linked();
			put(w.wt, ".odin/artifacts/reviews", "x");
			expect(next(w.wt).exitCode).toBe(2);
			expect(status(w.wt).envelope.data.next.action).toBe("reconcile");
		},
		TIMEOUT,
	);

	it(
		"a review of nobody knows what says that it may be moved away",
		() => {
			const w = linked();
			put(
				w.wt,
				".odin/artifacts/reviews/old.md",
				"---\nmerge_status: x\n---\n",
			);
			expect(said(next(w.wt))).toContain("move the file out of the folder");
		},
		TIMEOUT,
	);

	it.each([
		["a note without frontmatter", "reviews/note.md", "# Notes\n\ntext\n"],
		[
			"a note with frontmatter",
			"reviews/todo.md",
			"---\ntitle: Later\ntags: [x]\n---\n# Later\n",
		],
		[
			"another feature's validation with no date",
			"validation/beta.md",
			`---\nverdict: pass\nparent: "${INTENT.replace("alpha", "beta")}"\n---\n# V\n`,
		],
	])(
		"%s stops nothing",
		(_name, name, text) => {
			const w = linked();
			put(w.wt, `.odin/artifacts/${name}`, text);
			expect(next(w.wt).envelope.data.state).toBe("more-or-finish");
			expect(status(w.wt).envelope.data.next.action).not.toBe("reconcile");
		},
		TIMEOUT,
	);
});

describe("no feature anywhere", () => {
	it(
		"no .odin/ at all is a start",
		() => {
			const root = temp();
			const main = ignoredOdinRepo(root);
			rmSync(`${main}/.odin`, { recursive: true, force: true });
			git(main, "worktree", "add", "-q", "-b", "feat/z", `${root}/wt`);
			expect(next(`${root}/wt`).envelope.data.state).toBe("start");
			expect(existsSync(`${root}/wt/.odin`)).toBe(false);
		},
		TIMEOUT,
	);
});

describe("several approved slices: one slice in turn", () => {
	const S3 = `${FEATURE}/slices/03-s3.md`;
	const FILES = { s1: S1, s2: S2, s3: S3 };

	/** Alpha with s1 (contract parse-v1), s2 and s3 approved before any build. */
	const upFront = (lane) => {
		const slice = { buildBranch: "feat/alpha", lane };
		const w = world(temp(), { intent: { lane }, slice, build: false });
		for (const id of ["s2", "s3"])
			approved(
				w.dir,
				FILES[id],
				sliceText({ contracts: [`${id}-v1`], buildBranch: "", lane }),
				[`${id}-v1`],
			);
		return w;
	};

	const build = (dir) => {
		put(
			dir,
			"tests/a.test.mjs",
			'it("B1: adds", () => {});\nit("B2: subtracts", () => {});\n',
		);
		git(dir, "add", "-A");
		git(dir, "commit", "-q", "-m", "s1");
		return git(dir, "rev-parse", "HEAD");
	};

	const agree = (dir, id) => {
		const call = `/odin:implement ${FILES[id]}`;
		expect(next(dir).envelope.next).toBe(call);
		expect(odin(dir, ["status"]).envelope.next).toBe(call);
		expect(status(dir, ["--resolve"]).envelope.data.resolved.slice).toBe(id);
	};

	it(
		"next, status, --resolve and accept name the first unfinished one",
		() => {
			const w = upFront("normal");
			agree(w.dir, "s1");
			const Y = build(w.dir);
			passedAt(w.dir, Y, { branch: "feat/alpha" });
			const accepted = acceptYes(w.dir, S1, "--commit", Y);
			expect(accepted.envelope.data.decision).toBe("recorded");
			expect(accepted.envelope.next).toBe(`/odin:implement ${S2}`);
			agree(w.dir, "s2");
		},
		TIMEOUT,
	);

	const proven = (dir, Y) => passedAt(dir, Y, { branch: "feat/alpha" });
	const redsOwed = (dir, Y) => preflightAt(dir, Y);
	const refused = (dir, Y) => preflightAt(dir, Y, "changes-required");
	const unsurePreflight = (dir, Y) => {
		proven(dir, Y);
		preflightAt(dir, Y, "uncertain");
	};
	const failedSibling = (dir) => {
		put(dir, "tests/b.test.mjs", 'it("B1: adds more", () => {});\n');
		git(dir, "add", "tests/b.test.mjs");
		git(dir, "commit", "-q", "-m", "a second test of B1");
		const Y = git(dir, "rev-parse", "HEAD");
		proven(dir, Y);
		redAt(dir, Y, "B1", {
			test: "tests/b.test.mjs::B1: adds more",
			bucket: "passed",
		});
	};
	const amendedAfter = (dir, Y) => {
		proven(dir, Y);
		git(dir, "commit", "-q", "--amend", "--allow-empty", "-m", "amended");
	};
	const committedAfter = (dir, Y) => {
		proven(dir, Y);
		put(dir, "src/a.mjs", "more\n");
		git(dir, "add", "src/a.mjs");
		git(dir, "commit", "-q", "-m", "more");
	};

	it.each([
		{ lane: "fast", prove: proven, id: "s2", told: "or continue to s2 with" },
		{ lane: "fast", prove: redsOwed, id: "s1", told: S1 },
		{ lane: "fast", prove: refused, id: "s1", told: S1 },
		{
			lane: "fast",
			prove: unsurePreflight,
			id: "s2",
			told: "or continue to s2 with",
		},
		{ lane: "fast", prove: amendedAfter, id: "s1", told: S1 },
		{ lane: "fast", prove: committedAfter, id: "s1", told: S1 },
		{ lane: "fast", prove: failedSibling, id: "s1", told: "B1" },
		{ lane: "normal", prove: proven, id: "s1", told: "review of s1" },
	])(
		"a built slice that waits for its acceptance, $lane lane, $prove.name: status names $id",
		({ lane, prove, id, told }) => {
			const w = upFront(lane);
			prove(w.dir, build(w.dir));
			put(w.dir, ".odin/evidence/features/alpha/s1-preflight.log", "{}");
			expect(next(w.dir).envelope.next).toContain(told);
			expect(odin(w.dir, ["status"]).envelope.next).toBe(
				`/odin:implement ${FILES[id]}`,
			);
		},
		TIMEOUT,
	);
});
