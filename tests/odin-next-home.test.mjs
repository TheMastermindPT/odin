// tests/odin-next-home.test.mjs: which `.odin/` a linked worktree works from when files
// are in the worktree, in the main checkout or in both (src/status-home.ts). The feature
// is never lost because a report was written in the worktree, reports are read from both
// places, and a file of the feature in the wrong place stops the work with where to move
// it. Nothing is ever moved or deleted.

import {
	cpSync,
	existsSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { recordAcceptance } from "../skills/_shared/acceptance.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import {
	approved,
	FEATURE,
	INTENT,
	intentText,
	next,
	odin,
	passedAt,
	review,
	S1,
	S2,
	sliceText,
	validation,
	world,
} from "./helpers/next-fixtures.mjs";
import { git, ignoredOdinRepo, put, status, temps } from "./helpers/status.mjs";
import { tree } from "./helpers/status-trace.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-next-home-");
afterEach(clean);

/** `world` with its build branch checked out in the linked worktree `wt`, and s1
    accepted there. `.odin/` is in the main checkout only. */
const linked = () => {
	const root = temp();
	const w = world(root);
	const wt = `${root}/wt`;
	git(w.dir, "switch", "-q", "main");
	git(w.dir, "worktree", "add", "-q", wt, "feat/s1");
	recordAcceptance(w.s1, w.Y, wt);
	return { ...w, wt };
};

const atMain = (w, rel) => `${realPosix(w.dir)}/${rel}`;
const atOwn = (w, rel) => `${realPosix(w.wt)}/${rel}`;
const slashed = (text) => text.replaceAll("\\", "/");
const said = ({ envelope }) =>
	slashed([envelope.summary, ...envelope.diagnostics].join("\n"));
const featureIn = (dir) =>
	status(dir).envelope.data.features.find((f) => f.current)?.slug;

/** Makes `.odin/` a folder git does not ignore, in the main checkout and `wt`. */
const unignore = (w) => {
	for (const dir of [w.dir, w.wt]) writeFileSync(`${dir}/.gitignore`, "");
};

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
			expect(featureIn(w.wt)).toBe("alpha");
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
		["the main checkout's", (w) => atMain(w, INTENT)],
		["the worktree's", (w) => atOwn(w, INTENT)],
	])(
		"a validation there counts beside a review in the main checkout, its parent path %s",
		(_name, parent) => {
			const w = linked();
			review(w.dir, "r1", { branch: "feat/s1", commit: w.Y });
			validation(w.wt, "v1", { parent: parent(w), verdict: "fail" });
			const { envelope } = next(w.wt);
			expect(envelope.data.state).toBe("validation-failed");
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
});

describe("another file written in the linked worktree", () => {
	it(
		"a brief there does not hide the feature, and is told",
		() => {
			const w = linked();
			const brief = ".odin/artifacts/research/x.md";
			put(w.wt, brief, "---\nbranch: feat/s1\nstatus: complete\n---\n# X\n");
			const res = next(w.wt);
			expect(res.envelope.data.feature).toBe("alpha");
			expect(said(res)).toContain(`not read, in ${realPosix(w.wt)}: ${brief}`);
			expect(slashed(status(w.wt).envelope.diagnostics.join("\n"))).toContain(
				`not read, in ${realPosix(w.wt)}: ${brief}`,
			);
		},
		TIMEOUT,
	);

	it(
		"a slice of the feature there stops the work, says where to move it, and moves nothing",
		() => {
			const w = linked();
			put(w.wt, S2, sliceText({ contracts: ["s2-v1"], status: "in-review" }));
			const before = [tree(w.dir), tree(w.wt)];
			const res = next(w.wt);
			expect(res.exitCode).toBe(2);
			expect(said(res)).toContain(`move ${atOwn(w, S2)} to ${atMain(w, S2)}`);
			expect(status(w.wt).envelope.data.next).toMatchObject({
				action: "reconcile",
				target: S2,
			});
			expect([tree(w.dir), tree(w.wt)]).toEqual(before);
		},
		TIMEOUT,
	);

	it(
		"a changed copy of a slice there stops the work; the same text does not",
		() => {
			const w = linked();
			const text = readFileSync(w.s1, "utf-8");
			put(w.wt, S1, text);
			expect(next(w.wt).envelope.data.state).toBe("more-or-finish");
			put(w.wt, S1, `${text}\nmore\n`);
			const res = next(w.wt);
			expect(res.exitCode).toBe(2);
			expect(said(res)).toContain(
				`put the right text in ${atMain(w, S1)}, then move ${atOwn(w, S1)} out`,
			);
		},
		TIMEOUT,
	);

	it(
		"a slice that alone names the branch stops next too, never 'nothing in progress'",
		() => {
			const w = linked();
			git(w.wt, "switch", "-q", "-c", "feat/later");
			put(w.wt, S1, sliceText({ buildBranch: "feat/later" }));
			const res = next(w.wt);
			expect(res.exitCode).toBe(2);
			expect(said(res)).toContain(atMain(w, S1));
		},
		TIMEOUT,
	);
});

describe("a worktree with a feature of its own", () => {
	it(
		"is read there, and the main checkout's feature on the same branch is told",
		() => {
			const w = linked();
			const beta = ".odin/artifacts/features/beta/intent.md";
			approved(w.wt, beta, intentText({ branch: "feat/s1" }), ["alpha"]);
			const res = next(w.wt);
			expect(res.envelope.data).toMatchObject({
				feature: "beta",
				state: "slice-owed",
			});
			expect(said(res)).toContain(`not read, in ${realPosix(w.dir)}: ${S1}`);
		},
		TIMEOUT,
	);

	it(
		"a whole copy of the feature is read there",
		() => {
			const w = linked();
			cpSync(`${w.dir}/.odin/artifacts`, `${w.wt}/.odin/artifacts`, {
				recursive: true,
			});
			put(w.wt, S2, sliceText({ contracts: ["s2-v1"], status: "in-review" }));
			const { envelope } = next(w.wt);
			expect(envelope.data).toMatchObject({
				feature: "alpha",
				state: "approve",
			});
			expect(envelope.next).toContain(`approves ${S2};`);
		},
		TIMEOUT,
	);

	it(
		"one name for two features stops: their approvals share a folder",
		() => {
			const w = linked();
			git(w.wt, "switch", "-q", "-c", "feat/own");
			put(w.wt, INTENT, intentText({ branch: "feat/own" }));
			const { data } = status(w.wt).envelope;
			expect(data.next).toMatchObject({ action: "reconcile", target: INTENT });
			expect(data.next.reason).toContain("each have a feature alpha");
			expect(next(w.wt).exitCode).toBe(2);
		},
		TIMEOUT,
	);
});

describe("a tracked .odin/", () => {
	it(
		"each worktree reads its own version, and a difference is no stop",
		() => {
			const w = linked();
			unignore(w);
			cpSync(`${w.dir}/.odin`, `${w.wt}/.odin`, { recursive: true });
			git(w.wt, "add", "-A");
			git(w.wt, "commit", "-q", "-m", "track .odin");
			put(w.dir, S2, sliceText({ contracts: ["s2-v1"], status: "in-review" }));
			const { envelope } = status(w.wt);
			const alpha = envelope.data.features.find((f) => f.current);
			expect(alpha.slices.map((s) => s.id)).toEqual(["s1"]);
			expect(envelope.data.next.action).not.toBe("reconcile");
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
			const accepted = odin(w.dir, ["accept", S1, "--commit", Y]);
			expect(accepted.envelope.data.decision).toBe("recorded");
			expect(accepted.envelope.next).toBe(`/odin:implement ${S2}`);
			agree(w.dir, "s2");
		},
		TIMEOUT,
	);

	it.each([
		["fast", "s2", "or continue to s2 with"],
		["normal", "s1", "review of s1"],
	])(
		"a built slice that waits for its acceptance: %s lane names %s",
		(lane, id, told) => {
			const w = upFront(lane);
			const Y = build(w.dir);
			passedAt(w.dir, Y, { branch: "feat/alpha" });
			put(w.dir, ".odin/evidence/features/alpha/s1-preflight.log", "{}");
			expect(next(w.dir).envelope.next).toContain(told);
			expect(odin(w.dir, ["status"]).envelope.next).toBe(
				`/odin:implement ${FILES[id]}`,
			);
		},
		TIMEOUT,
	);
});
