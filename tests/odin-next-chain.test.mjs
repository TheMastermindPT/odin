// tests/odin-next-chain.test.mjs: `odin next` around the slices (odin-next-v1, B8 to
// B12): a flat design as its own scope, status's wording as the only wording, the
// post-build chain read by full commits, the stage briefs before a feature, the open
// question first, the handoff never choosing, and nothing written.

import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { recordAcceptance } from "../skills/_shared/acceptance.mjs";
import { postBuild } from "../src/next-state.ts";
import {
	approved,
	commit,
	INTENT,
	intentText,
	next,
	odin,
	passedAt,
	preflightAt,
	preflightOf,
	review,
	S1,
	S2,
	short,
	sliceText,
	validation,
	world,
} from "./helpers/next-fixtures.mjs";
import {
	commonDirOf,
	git,
	ignoredOdinRepo,
	put,
	temps,
} from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-next-chain-");
afterEach(clean);

const DESIGN = ".odin/artifacts/designs/x.md";

/** A repository with no feature: flat design x (contract x-v1) on feat/x, two commits
    past main. */
const designWorld = ({ approve = true, status = "in-progress" } = {}) => {
	const dir = ignoredOdinRepo(temp());
	const X = git(dir, "rev-parse", "HEAD");
	const text = sliceText({
		contracts: ["x-v1"],
		branch: "feat/x",
		buildBranch: "",
		status,
	});
	if (approve) approved(dir, DESIGN, text, ["x-v1"]);
	else put(dir, DESIGN, text);
	git(dir, "switch", "-q", "-c", "feat/x");
	commit(dir, "src/a.mjs", "a\n", "one");
	const H = commit(dir, "src/b.mjs", "b\n", "two");
	return { dir, X, H };
};

describe("B8: a flat design is a scope of its own", () => {
	it(
		"no proof names the preflight call with its base and candidate",
		() => {
			const d = designWorld();
			const { exitCode, envelope } = next(d.dir);
			expect(exitCode).toBe(0);
			expect(envelope.data).toMatchObject({
				scope: "design",
				contract: "x-v1",
				state: "preflight-owed",
			});
			expect(envelope.next).toBe(
				`odin preflight --slice-file ${DESIGN} --slice x-v1 --base ${d.X} --candidate ${d.H}`,
			);
		},
		TIMEOUT,
	);

	it(
		"gate-passed asks once, and a clear review asks for the acceptance before validate",
		() => {
			const d = designWorld();
			passedAt(d.dir, d.H, { feature: null, slice: "x-v1" });
			const asked = next(d.dir);
			expect(asked.exitCode).toBe(1);
			expect(asked.envelope.data.state).toBe("flat-decision");
			expect(asked.envelope.next).toBe(
				"none (flat brief: next step is a developer decision: record the acceptance in Developer Context, then /odin:deep-review)",
			);
			review(d.dir, "r", { branch: "feat/x", commit: d.H });
			const after = next(d.dir);
			expect(after.exitCode).toBe(1);
			expect(after.envelope.data.state).toBe("accept-before-validate");
			expect(after.envelope.next).toMatch(/then \/odin:validate /);
		},
		TIMEOUT,
	);

	it(
		"an unapproved design in review asks for its approval in status's words",
		() => {
			const d = designWorld({ approve: false, status: "in-review" });
			const { exitCode, envelope } = next(d.dir);
			expect(exitCode).toBe(1);
			expect(envelope.data.state).toBe("approve");
			expect(envelope.next).toBe(
				`none (the developer approves ${DESIGN}; then odin approve record ${DESIGN})`,
			);
		},
		TIMEOUT,
	);

	it(
		"two designs naming the branch are broken until --brief picks one",
		() => {
			const d = designWorld();
			put(
				d.dir,
				".odin/artifacts/designs/y.md",
				sliceText({ contracts: ["y-v1"], branch: "feat/x", buildBranch: "" }),
			);
			const { exitCode, envelope } = next(d.dir);
			expect(exitCode).toBe(2);
			expect(envelope.next).toBe("none (pass --brief <path>)");
			const picked = next(d.dir, ["--brief", DESIGN]);
			expect(picked.exitCode).toBe(0);
			expect(picked.envelope.data.contract).toBe("x-v1");
		},
		TIMEOUT,
	);
});

describe("B9: status's wording is the only wording", () => {
	const statusNext = (dir) => odin(dir, ["status"]).envelope.next;

	it(
		"approve, draft and re-approve say what odin status says",
		() => {
			const w = world(temp());
			const s2 = (status) =>
				put(w.dir, S2, sliceText({ contracts: ["s2-v1"], status }));
			const says = (state) => {
				const { exitCode, envelope } = next(w.dir);
				expect(exitCode).toBe(1);
				expect(envelope.data.state).toBe(state);
				expect(envelope.next).toBe(statusNext(w.dir));
			};
			s2("in-review");
			says("approve");
			s2("in-progress");
			says("draft");
			put(w.dir, S1, sliceText({ ids: ["B1", "B2", "B3"] }));
			says("re-approve");
		},
		TIMEOUT,
	);

	it(
		"an approved intent with no slice file is slice-owed in status's words",
		() => {
			const dir = ignoredOdinRepo(temp());
			git(dir, "switch", "-q", "-c", "feat/alpha");
			approved(dir, INTENT, intentText(), ["alpha"]);
			const { exitCode, envelope } = next(dir);
			expect(exitCode).toBe(0);
			expect(envelope.data.state).toBe("slice-owed");
			expect(envelope.next).toBe(statusNext(dir));
		},
		TIMEOUT,
	);

	it(
		"an unrelated active brief elsewhere does not change the step",
		() => {
			const w = world(temp());
			put(
				w.dir,
				".odin/artifacts/research/other.md",
				"---\nbranch: main\nstatus: in-progress\n---\n# Other\n",
			);
			expect(next(w.dir).envelope.next).toBe(preflightOf(w));
		},
		TIMEOUT,
	);
});

describe("B10: the post-build chain reads full commits, one fix cycle per slice commit", () => {
	/** s1 accepted at its head on feat/s1, W then Y. */
	const built = () => {
		const w = world(temp());
		const Y = commit(w.dir, "src/a.mjs", "a\n", "s1 more");
		recordAcceptance(`${w.dir}/${S1}`, Y, w.dir);
		return { ...w, W: w.Y, Y };
	};

	it(
		"a clear review at the head with no report is validate-owed; a pass report asks",
		() => {
			const b = built();
			review(b.dir, "r", { branch: "feat/s1", commit: short(b.Y) });
			const owed = next(b.dir);
			expect(owed.exitCode).toBe(0);
			expect(owed.envelope.next).toBe(`/odin:validate ${INTENT}`);
			validation(b.dir, "v", { parent: INTENT, verdict: "pass" });
			const asked = next(b.dir);
			expect(asked.exitCode).toBe(1);
			expect(asked.envelope.data.state).toBe("pr-confirm");
			expect(asked.envelope.next).not.toMatch(/^\/odin:pr/);
		},
		TIMEOUT,
	);

	it(
		"a clear review at an older commit in range is stale: deep-review-owed",
		() => {
			const b = built();
			review(b.dir, "r", { branch: "feat/s1", commit: b.W });
			const { exitCode, envelope } = next(b.dir);
			expect(exitCode).toBe(0);
			expect(envelope.data.state).toBe("deep-review-owed");
			expect(envelope.data.gate.state).toBe("stale");
			expect(envelope.next).toBe("/odin:deep-review");
		},
		TIMEOUT,
	);

	it(
		"a blocked review is a fix round once per slice commit, then the cap asks",
		() => {
			const b = built();
			review(b.dir, "r1", {
				branch: "feat/s1",
				commit: b.Y,
				status: "blocked",
			});
			const round = next(b.dir);
			expect(round.envelope.data.state).toBe("review-blocked");
			expect(round.envelope.next).toBe(
				"/odin:implement .odin/artifacts/reviews/r1.md",
			);
			const F = commit(
				b.dir,
				"docs/n.md",
				"n\n",
				"fix",
				"Review: .odin/artifacts/reviews/r1.md",
			);
			recordAcceptance(`${b.dir}/${S1}`, F, b.dir);
			review(b.dir, "r2", { branch: "feat/s1", commit: F, status: "blocked" });
			const cap = next(b.dir);
			expect(cap.exitCode).toBe(1);
			expect(cap.envelope.data.state).toBe("review-cap");
			// A second fix round, allowed by the developer, never leads to a third review.
			const F2 = commit(
				b.dir,
				"docs/n.md",
				"n2\n",
				"fix 2",
				"Review: .odin/artifacts/reviews/r2.md",
			);
			recordAcceptance(`${b.dir}/${S1}`, F2, b.dir);
			const after = next(b.dir);
			expect(after.exitCode).toBe(1);
			expect(after.envelope.data.state).toBe("review-cap");
			expect(after.envelope.next).toMatch(
				/the developer decides: \/odin:deep-review once more, or \/odin:validate/,
			);
			// A report names no commit and may be older than the fix: it only adds a choice.
			validation(b.dir, "v", { parent: INTENT, verdict: "pass" });
			const told = next(b.dir).envelope;
			expect(told.data.state).toBe("review-cap");
			expect(told.next).toContain("recorded as unreviewed, or /odin:pr ");
			expect(told.next).toContain(`v.md already validated ${F2.slice(0, 12)})`);
		},
		TIMEOUT,
	);

	it(
		"fixes picked from a clear review ask before another review",
		() => {
			const b = built();
			review(b.dir, "r1", { branch: "feat/s1", commit: b.Y });
			validation(b.dir, "old", { parent: INTENT, verdict: "fail" });
			const F = commit(
				b.dir,
				"docs/n.md",
				"n\n",
				"fix",
				"Review: .odin/artifacts/reviews/r1.md",
			);
			recordAcceptance(`${b.dir}/${S1}`, F, b.dir);
			const { envelope } = next(b.dir);
			expect(envelope.data.state).toBe("review-cap");
			expect(envelope.next).toMatch(
				/^none \(the developer decides: \/odin:deep-review/,
			);
		},
		TIMEOUT,
	);

	it("the cap question offers the pull request only once every slice is accepted", () => {
		const head = "b".repeat(40);
		const look = {
			reviews: () => [{ file: "r1.md", sha: "a".repeat(40), status: "clear" }],
			validations: () => [
				{ file: "v.md", verdict: "pass", date: "2026-01-01" },
			],
			reaches: (_sha, to) => to === head,
			fixesSinceSliceCommit: () => 1,
			workOf: (sha) => sha,
		};
		const asked = (toAccept) =>
			postBuild(look, {
				kind: "feature",
				doc: INTENT,
				folder: "alpha",
				base: "c".repeat(40),
				head,
				lane: "normal",
				toAccept,
				later: null,
			}).next;
		expect(asked(["s1"])).toMatch(
			/or accept s1 at bbbbbbb and \/odin:validate/,
		);
		expect(asked(["s1"])).not.toContain("/odin:pr");
		expect(asked([])).toContain("/odin:pr");
	});

	it(
		"a review commit that names nothing is broken, exit 2",
		() => {
			const b = built();
			review(b.dir, "r", { branch: "feat/s1", commit: "0000000" });
			const { exitCode, envelope } = next(b.dir);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(/0000000/);
		},
		TIMEOUT,
	);
});

describe("B11: before a feature, the branch's briefs are the chain", () => {
	const discover = (dir, name, branch) =>
		put(
			dir,
			`.odin/artifacts/discover/${name}.md`,
			`---\nbranch: ${branch}\nstatus: complete\n---\n# FRD\n`,
		);

	it(
		"a complete discover brief on the branch owes research",
		() => {
			const dir = ignoredOdinRepo(temp());
			git(dir, "switch", "-q", "-c", "feat/alpha");
			discover(dir, "x_alpha", "feat/alpha");
			const { exitCode, envelope } = next(dir);
			expect(exitCode).toBe(0);
			expect(envelope.data.state).toBe("research-owed");
			expect(envelope.next).toBe(
				"/odin:research .odin/artifacts/discover/x_alpha.md",
			);
		},
		TIMEOUT,
	);

	it(
		"two discover briefs on main are broken until --brief picks one",
		() => {
			const dir = ignoredOdinRepo(temp());
			discover(dir, "a", "main");
			discover(dir, "b", "main");
			const both = next(dir);
			expect(both.exitCode).toBe(2);
			expect(both.envelope.next).toBe("none (pass --brief <path>)");
			const one = next(dir, ["--brief", ".odin/artifacts/discover/a.md"]);
			expect(one.exitCode).toBe(0);
			expect(one.envelope.next).toBe(
				"/odin:research .odin/artifacts/discover/a.md",
			);
		},
		TIMEOUT,
	);

	it(
		"nothing in scope is start, exit 1",
		() => {
			const dir = ignoredOdinRepo(temp());
			const { exitCode, envelope } = next(dir);
			expect(exitCode).toBe(1);
			expect(envelope.data.state).toBe("start");
			expect(envelope.next).toBe(
				"none (the developer names the work: /odin:discover)",
			);
		},
		TIMEOUT,
	);
});

const HANDOFF = fileURLToPath(
	new URL("../skills/_shared/handoff.mjs", import.meta.url),
);

/** Every file under `dir` with its bytes and time, sorted. */
const snapshot = (dir) => {
	const out = [];
	const walk = (folder) => {
		for (const name of readdirSync(folder).sort()) {
			const path = join(folder, name);
			const info = statSync(path);
			if (info.isDirectory()) walk(path);
			else out.push([path, readFileSync(path, "base64"), info.mtimeMs]);
		}
	};
	walk(dir);
	return out;
};

describe("B12: a question first, the handoff never chooses, nothing written", () => {
	it(
		"an open ask marker for this worktree comes first",
		() => {
			const w = world(temp());
			const asks = join(commonDirOf(w.dir), "odin", "asks");
			mkdirSync(asks, { recursive: true });
			writeFileSync(
				join(asks, "a.json"),
				JSON.stringify({ worktree: w.dir, at: Date.now() }),
			);
			const { exitCode, envelope } = next(w.dir);
			expect(exitCode).toBe(1);
			expect(envelope.data.state).toBe("question-open");
		},
		TIMEOUT,
	);

	it(
		"a pending handoff only adds a diagnostic",
		() => {
			const w = world(temp());
			const res = spawnSync(
				process.execPath,
				[HANDOFF, "write", "--next", "/odin:validate x"],
				{ cwd: w.dir, encoding: "utf-8" },
			);
			expect(res.status).toBe(0);
			const { envelope } = next(w.dir);
			expect(envelope.next).toBe(preflightOf(w));
			expect(envelope.diagnostics).toContain(
				`handoff: says /odin:validate x; records say ${preflightOf(w)}`,
			);
		},
		TIMEOUT,
	);

	it(
		"it writes nothing in the worktree or the shared git folder",
		() => {
			const w = world(temp());
			preflightAt(w.dir, w.Y);
			const odinDir = join(commonDirOf(w.dir), "odin");
			const before = [snapshot(w.dir)];
			next(w.dir);
			expect([snapshot(w.dir)]).toEqual(before);
			expect(readdirSync(odinDir)).not.toContain("patches");
		},
		TIMEOUT,
	);
});
