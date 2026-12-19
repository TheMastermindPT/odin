// tests/odin-next-finished.test.mjs: `odin next` on the integration branch never takes
// up a feature whose work is already there (src/next-finished.ts): every slice has an
// accepted commit in the history of the branch and its build branch is gone. It is left
// out with a diagnostic, never in silence, and anything short of that proof keeps the
// feature as the step: work that is not in the history, a slice not built, a build
// branch that lives on (renamed), or a branch that is not the integration branch.

import { afterEach, describe, expect, it } from "vitest";
import { recordAcceptance } from "../skills/_shared/acceptance.mjs";
import {
	approved,
	INTENT,
	intentText,
	next,
	S1,
	S2,
	short,
	sliceText,
	world,
} from "./helpers/next-fixtures.mjs";
import { git, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-next-finished-");
afterEach(clean);

/** Feature alpha planned on `branch`, its slice s1 built on feat/s1 and accepted there;
    HEAD is back on `branch`, where nothing is merged yet. */
const accepted = ({ branch = "main" } = {}) => {
	const w = world(temp(), { intent: { branch }, slice: { branch } });
	recordAcceptance(`${w.dir}/${S1}`, w.Y, w.dir);
	if (branch !== "main") git(w.dir, "branch", "-q", branch, "main");
	git(w.dir, "switch", "-q", branch);
	return w;
};

const merge = (w) =>
	git(w.dir, "merge", "-q", "--no-ff", "-m", "merge s1", "feat/s1");
const dropBranch = (w) => git(w.dir, "branch", "-q", "-D", "feat/s1");

/** The same contract approved once more, which voids the acceptance. */
const approveAgain = (w) =>
	approved(w.dir, S1, sliceText({ branch: "main" }), ["parse-v1"]);

/** Alpha's one slice accepted, merged into main and its build branch deleted. */
const finished = () => {
	const w = accepted();
	merge(w);
	dropBranch(w);
	return w;
};

const leftOut = (envelope) =>
	envelope.diagnostics.filter((d) => d.includes("left out"));

/** A remote-tracking branch `name` of origin at `commit`. */
const tracking = (w, name, commit) =>
	git(w.dir, "update-ref", `refs/remotes/origin/${name}`, commit);

describe("a feature whose work is merged and whose build branches are gone", () => {
	it(
		"is not the step although its acceptance is void, and a diagnostic says why",
		() => {
			const w = finished();
			approveAgain(w);
			const { exitCode, envelope } = next(w.dir);
			expect(exitCode).toBe(1);
			expect(envelope.data).toMatchObject({ scope: "none", state: "start" });
			expect(leftOut(envelope)).toEqual([
				`feature alpha left out: its accepted commits are in the history of main and their build branches are gone (s1 at ${short(w.Y)}, acceptance void: its contract was approved again after it was accepted); pass --feature alpha to read it anyway`,
			]);
		},
		TIMEOUT,
	);

	it(
		"says so when its intent lists Deferred Work, and not when that says none",
		() => {
			const w = finished();
			const deferred = (text) => {
				approved(
					w.dir,
					INTENT,
					`${intentText({ branch: "main" })}\n## Deferred Work\n\n${text}\n`,
					["alpha"],
				);
				return leftOut(next(w.dir).envelope)[0];
			};
			expect(deferred("- a second format")).toMatch(
				/; its intent lists Deferred Work; pass --feature alpha /,
			);
			expect(deferred("None.")).not.toMatch(/Deferred/);
		},
		TIMEOUT,
	);

	it(
		"is left out on a default branch that is not called main, as origin/HEAD names it",
		() => {
			const w = accepted({ branch: "trunk" });
			merge(w);
			dropBranch(w);
			expect(leftOut(next(w.dir).envelope)).toEqual([]);
			tracking(w, "trunk", "trunk");
			git(
				w.dir,
				"symbolic-ref",
				"refs/remotes/origin/HEAD",
				"refs/remotes/origin/trunk",
			);
			const { envelope } = next(w.dir);
			expect(envelope.data.state).toBe("start");
			expect(leftOut(envelope)[0]).toMatch(/in the history of trunk /);
		},
		TIMEOUT,
	);

	it(
		"is left out while a remote still keeps the merged build branch",
		() => {
			const w = finished();
			tracking(w, "feat/s1", w.Y);
			expect(leftOut(next(w.dir).envelope)).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"is left out the same way while its acceptance holds",
		() => {
			const { envelope } = next(finished().dir);
			expect(envelope.data.state).toBe("start");
			expect(leftOut(envelope)).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"is still read when the call names it",
		() => {
			const w = finished();
			approveAgain(w);
			const named = next(w.dir, ["--feature", "alpha"]).envelope;
			expect(named.data.state).toBe("accept-again");
			expect(leftOut(named)).toEqual([]);
			const slice = next(w.dir, ["--slice", "s1"]).envelope;
			expect(slice.data.state).toBe("accept-again");
		},
		TIMEOUT,
	);

	it(
		"leaves the step to the open feature beside it, and is told when that one is broken too",
		() => {
			const w = finished();
			const beta = INTENT.replace("alpha", "beta");
			const betaSlice = S1.replace("alpha", "beta");
			approved(w.dir, beta, intentText({ branch: "main" }), ["alpha"]);
			const slice = (buildBranch) =>
				approved(w.dir, betaSlice, sliceText({ branch: "main", buildBranch }), [
					"parse-v1",
				]);
			slice("");
			const open = next(w.dir);
			expect(open.exitCode).toBe(0);
			expect(open.envelope.data).toMatchObject({
				feature: "beta",
				state: "build-owed",
			});
			expect(leftOut(open.envelope)).toHaveLength(1);
			slice("feat/none");
			const broken = next(w.dir);
			expect(broken.exitCode).toBe(2);
			expect(leftOut(broken.envelope)).toHaveLength(1);
		},
		TIMEOUT,
	);
});

describe("what else names the branch is no step while a finished feature was left out", () => {
	const brief = (status) =>
		`---\nbranch: main\nstatus: ${status}\n---\n# Brief\n`;

	it.each([
		["a complete research brief", "research", "/odin:design"],
		["a complete discover brief", "discover", "/odin:research"],
		["an approved flat design", "designs", "/odin:implement"],
	])(
		"%s asks a person, and --brief goes on with it",
		(_, kind, skill) => {
			const w = finished();
			const file = `.odin/artifacts/${kind}/old.md`;
			if (kind === "designs")
				approved(
					w.dir,
					file,
					sliceText({ branch: "main", buildBranch: "", contracts: ["old-v1"] }),
					["old-v1"],
				);
			else put(w.dir, file, brief("complete"));
			const asked = next(w.dir);
			expect(asked.exitCode).toBe(1);
			expect(asked.envelope.data).toMatchObject({
				state: "new-or-old-work",
				who: "human",
			});
			expect(asked.envelope.next).toBe(
				`none (the developer says whether ${file} is new work: if it is, go on with odin next --brief ${file})`,
			);
			expect(leftOut(asked.envelope)).toHaveLength(1);
			const named = next(w.dir, ["--brief", file]);
			expect(named.exitCode).toBe(0);
			expect(named.envelope.next).toBe(`${skill} ${file}`);
		},
		TIMEOUT,
	);

	it(
		"several briefs are all named",
		() => {
			const w = finished();
			put(w.dir, ".odin/artifacts/discover/a.md", brief("complete"));
			put(w.dir, ".odin/artifacts/research/b.md", brief("in-progress"));
			const { exitCode, envelope } = next(w.dir);
			expect(exitCode).toBe(1);
			expect(envelope.next).toBe(
				"none (the developer says whether .odin/artifacts/discover/a.md or .odin/artifacts/research/b.md is new work: if one is, go on with odin next --brief <path>)",
			);
		},
		TIMEOUT,
	);
});

describe("a feature that is not proven finished stays the step", () => {
	const stays = (w, state) => {
		const { envelope } = next(w.dir);
		expect(leftOut(envelope)).toEqual([]);
		expect(envelope.data).toMatchObject({ feature: "alpha", state });
		return envelope;
	};
	const plans = (w, later) =>
		put(w.dir, INTENT, intentText({ branch: "main", later }));

	it(
		"its intent plans a slice that has no file: its design comes next, and once it has one nothing is left",
		() => {
			const w = finished();
			plans(w, "[s1, s2]");
			expect(stays(w, "slice-owed").next).toBe(`/odin:design ${INTENT} s2`);
			plans(w, "[01-s1]");
			expect(leftOut(next(w.dir).envelope)).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"the slices its intent plans cannot be read: broken",
		() => {
			const w = finished();
			plans(w, "s2");
			const { exitCode, envelope } = next(w.dir);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(/cannot tell the later slices/);
			expect(leftOut(envelope)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"its build branch is gone and its work is not in the history: a person is asked",
		() => {
			const w = accepted();
			dropBranch(w);
			approveAgain(w);
			stays(w, "accept-again");
		},
		TIMEOUT,
	);

	it(
		"its build branch is gone and no record names a commit: broken",
		() => {
			const w = world(temp(), {
				intent: { branch: "main" },
				slice: { branch: "main" },
			});
			git(w.dir, "switch", "-q", "main");
			merge(w);
			dropBranch(w);
			const { exitCode, envelope } = next(w.dir);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(/feat\/s1 .*no local branch/);
			expect(leftOut(envelope)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"another slice is not built yet",
		() => {
			const w = finished();
			const text = sliceText({ contracts: ["two-v1"], buildBranch: "" });
			approved(w.dir, S2, text, ["two-v1"]);
			stays(w, "build-owed");
		},
		TIMEOUT,
	);

	it(
		"a file of it waits for an approval",
		() => {
			const w = finished();
			put(w.dir, S1, sliceText({ branch: "main", ids: ["B1", "B2", "B3"] }));
			stays(w, "re-approve");
		},
		TIMEOUT,
	);

	it(
		"its build branch was renamed, not deleted",
		() => {
			const w = accepted();
			merge(w);
			git(w.dir, "branch", "-m", "feat/s1", "feat/renamed");
			approveAgain(w);
			stays(w, "accept-again");
		},
		TIMEOUT,
	);

	it(
		"its slice was built on the checked-out branch itself, which is not gone",
		() => {
			const w = finished();
			approved(w.dir, S1, sliceText({ branch: "main", buildBranch: "main" }), [
				"parse-v1",
			]);
			// Nothing tells the base of merged work: an agent's step, never a command with
			// a part to fill in.
			const { next: step } = stays(w, "red-owed");
			expect(step).toMatch(/^\/odin:implement /);
		},
		TIMEOUT,
	);

	it(
		"a remote keeps its build branch with a commit that is not in the history",
		() => {
			const w = finished();
			const tree = git(w.dir, "rev-parse", "HEAD^{tree}");
			const more = git(w.dir, "commit-tree", tree, "-p", w.Y, "-m", "more");
			tracking(w, "feat/s1", more);
			approveAgain(w);
			stays(w, "accept-again");
		},
		TIMEOUT,
	);

	it(
		"its slices came together on its own branch, which still owes a review",
		() => {
			const w = accepted({ branch: "feat/alpha" });
			merge(w);
			dropBranch(w);
			stays(w, "more-or-finish");
		},
		TIMEOUT,
	);
});
