// tests/odin-next-flat-fix.test.mjs: a flat brief goes through what a feature slice does.
// Its fix rounds (`Test Contract: fix<N>`) are judged on the commit before the fix, beside
// its own contract, and after a merge of the target the re-proof `odin next` names is one
// `odin reprove-red` takes. The commands are run as printed.

import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	approved,
	commit,
	next,
	odin,
	perform,
	preflightAt,
	redAt,
	review,
	sliceText,
} from "./helpers/next-fixtures.mjs";
import { git, ignoredOdinRepo, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-flat-fix-");
afterEach(clean);

const DESIGN = ".odin/artifacts/designs/x.md";
const REVIEW = ".odin/artifacts/reviews/r.md";
const TEST_FILE = "tests/a.test.mjs";

// A vitest stand-in: the test `B1: adds` passes when `src/adds.mjs` exists.
const RUNNER = `import { existsSync, readFileSync, writeFileSync } from "node:fs";
const out = process.argv.find((a) => a.startsWith("--outputFile="))?.slice(13);
const titles = [...readFileSync("${TEST_FILE}", "utf-8").matchAll(/it\\("([^"]+)"/g)].map((m) => m[1]);
const cases = titles.map((name) => ({ name, passes: existsSync("src/" + name.split(": ")[1] + ".mjs") }));
const xml = cases.map(({ name, passes }) => \`<testcase classname="${TEST_FILE}" name="\${name}">\${passes ? "" : '<failure message="no source">t</failure>'}</testcase>\`).join("");
if (out) writeFileSync(out, \`<?xml version="1.0"?><testsuites><testsuite name="t">\${xml}</testsuite></testsuites>\`);
process.exit(cases.every((c) => c.passes) ? 0 : 1);
`;

const testsOf = (titles) =>
	titles.map((title) => `it("${title}", () => {});\n`).join("");

/** Commits the tests `titles` and one source file for each word of `sources`. */
const build = (dir, titles, sources, ...message) => {
	for (const word of sources) put(dir, `src/${word}.mjs`, "export {};\n");
	return commit(dir, TEST_FILE, testsOf(titles), ...message);
};

const OWN = ["B1: adds", "B2: subtracts"];

/** Flat brief x built in one commit H on feat/x. */
const flatWorld = (contracts = ["x-v1"]) => {
	const dir = ignoredOdinRepo(temp());
	const X = git(dir, "rev-parse", "HEAD");
	const text = sliceText({ contracts, branch: "feat/x", buildBranch: "" });
	approved(dir, DESIGN, text, contracts);
	put(dir, "node_modules/vitest/vitest.mjs", RUNNER);
	appendFileSync(join(dir, ".git", "info", "exclude"), "node_modules/\n");
	git(dir, "switch", "-q", "-c", "feat/x");
	const H = build(dir, OWN, ["adds", "subtracts"], "x");
	return { dir, X, H };
};

/** Runs every command `odin next` names until another kind of step; returns the lines
    run and that step. Each must run and none may come twice. */
const walk = (dir, args = []) => {
	const lines = [];
	for (;;) {
		const { envelope } = next(dir, args);
		if (envelope.data?.who !== "command") return { lines, stop: envelope };
		expect(lines).not.toContain(envelope.next);
		lines.push(envelope.next);
		const ran = perform(dir, envelope.next);
		expect(ran.exitCode, `${envelope.next}: ${ran.envelope.summary}`).not.toBe(
			2,
		);
	}
};

/** The same, its gates passed, a blocked review of H, and the contract of the fix round,
    whose one test is `title`. */
const inFixRound = (title, contracts) => {
	const w = flatWorld(contracts);
	for (const slice of contracts ?? [])
		expect(walk(w.dir, ["--slice", slice]).stop.data.state).toBe(
			"flat-decision",
		);
	if (contracts === undefined)
		expect(walk(w.dir).stop.data.state).toBe("flat-decision");
	review(w.dir, "r", { branch: "feat/x", commit: w.H, status: "blocked" });
	const path = join(w.dir, DESIGN);
	const [id] = title.split(":");
	put(
		w.dir,
		DESIGN,
		`${readFileSync(path, "utf-8")}\n#### Test Contract: fix1\n\nReview: ${REVIEW}\n\n- **Behavior ${id}**: It is fixed.\n  - Example: 1 -> 1.\n  - Test: \`${title}\` in \`${TEST_FILE}\`\n`,
	);
	return w;
};

const fix = (w, title, sources) =>
	build(w.dir, [...OWN, title], sources, "fix", `Review: ${REVIEW}`);

describe("the fix round of a flat brief", () => {
	it(
		"before the fix commit, the review is still what to work on",
		() => {
			const w = inFixRound("B3: rounds");
			const { exitCode, envelope } = next(w.dir);
			expect(exitCode).toBe(0);
			expect(envelope.data).toMatchObject({
				state: "review-blocked",
				contract: "x-v1",
			});
			expect(envelope.next).toBe(`/odin:implement ${REVIEW}`);
		},
		TIMEOUT,
	);

	it.each([[[]], [["--slice", "fix1"]], [["--slice", "x-v1"]]])(
		"the fix is proved on the commit before it, and nothing of the brief again (%j)",
		(args) => {
			const w = inFixRound("B3: rounds");
			const F = fix(w, "B3: rounds", ["rounds"]);
			const { lines, stop } = walk(w.dir, args);
			expect(lines).toEqual([
				`odin preflight --slice-file ${DESIGN} --slice fix1 --base ${w.H} --candidate ${F}`,
				expect.stringMatching(/^odin reprove-red .*--slice fix1 .*B3: rounds/),
			]);
			expect(lines[1]).toContain(`--base ${w.H}`);
			expect(stop.data.state).toBe("deep-review-owed");
		},
		TIMEOUT,
	);

	it(
		"a fix test that passed before the fix is no red",
		() => {
			// `src/adds.mjs` is the brief's own work: only main lacks it.
			const w = inFixRound("B3: adds");
			fix(w, "B3: adds", ["rounds"]);
			const { stop } = walk(w.dir, ["--slice", "fix1"]);
			expect(stop.data.state).toBe("proof-failed");
			expect(stop.data.reason).toMatch(/^B3 /);
		},
		TIMEOUT,
	);

	/** A passed preflight and red of fix1 at `F` on main, as the version before proved it. */
	const provenOnMain = (w, F) => {
		const on = { feature: null, slice: "fix1", base: w.X };
		preflightAt(w.dir, F, "acceptable", on);
		redAt(w.dir, F, "B3", { ...on, test: `${TEST_FILE}::B3: adds` });
	};

	it(
		"a fix proved on another base than the commit before it is proved again",
		() => {
			const w = inFixRound("B3: adds");
			const F = fix(w, "B3: adds", ["rounds"]);
			provenOnMain(w, F);
			const owed = next(w.dir).envelope;
			expect(owed.data.state).toBe("preflight-owed");
			expect(owed.next).toContain(`--slice fix1 --base ${w.H}`);
			perform(w.dir, owed.next);
			// The preflight on the right base does not bring the old red back.
			expect(next(w.dir).envelope.next).toMatch(/^odin reprove-red .*fix1/);
			expect(walk(w.dir).stop.data.state).toBe("proof-failed");
		},
		TIMEOUT,
	);

	it.each([
		// `src/adds.mjs` is the brief's own work: the test is red on main, not before the fix.
		["B3: adds", "proof-failed"],
		["B3: rounds", "deep-review-owed"],
	])(
		"an Expected red at an older commit does not move the base of the fix (%s)",
		(title, state) => {
			const w = inFixRound(title);
			appendFileSync(join(w.dir, DESIGN), `  - Expected red: at ${w.X}\n`);
			const F = fix(w, title, ["rounds"]);
			const on = { feature: null, slice: "fix1" };
			preflightAt(w.dir, F, "acceptable", { ...on, base: w.H });
			const test = `${TEST_FILE}::${title}`;
			redAt(w.dir, F, "B3", { ...on, base: w.X, test });
			const owed = next(w.dir).envelope;
			expect(owed.data.state).toBe("red-owed");
			expect(owed.next).toContain(`--base ${w.H} `);
			expect(walk(w.dir).stop.data.state).toBe(state);
		},
		TIMEOUT,
	);

	/** What a person reads when no commit names the review: the fix may not be made yet, or
	    its commit lacks the line, and where that line goes. */
	const saysBothWaysOut = (said) => {
		expect(said).toMatch(/^none \(/);
		expect(said).toContain(`not made yet: /odin:implement ${REVIEW}`);
		expect(said).toContain(`\`Review: ${REVIEW}\``);
		expect(said).toContain("last paragraph");
		expect(said).toContain("`Co-Authored-By:`");
		expect(said).toMatch(/changes the ids of the commits after it/);
		expect(said).not.toMatch(/empty/);
	};

	it.each([
		[
			"a README commit",
			(dir) => {
				commit(dir, "README.md", "typo\n", "docs");
			},
		],
		[
			"a rebase on main",
			(dir) => {
				git(dir, "switch", "-q", "main");
				commit(dir, "src/other.mjs", "o\n", "other");
				git(dir, "switch", "-q", "feat/x");
				git(dir, "rebase", "-q", "main");
			},
		],
		[
			"a fix whose review line is in a middle paragraph",
			(dir) => {
				const trailer = "Co-Authored-By: A <a@example.invalid>";
				build(
					dir,
					[...OWN, "B3: rounds"],
					["rounds"],
					"fix",
					`Review: ${REVIEW}`,
					trailer,
				);
			},
		],
	])(
		"after %s it does not claim that a fix exists: the person reads both ways out",
		(_, work) => {
			const w = inFixRound("B3: rounds");
			work(w.dir);
			const { envelope } = next(w.dir);
			expect(envelope.data).toMatchObject({ who: "human", contract: "fix1" });
			expect(envelope.data.reason).toContain(`no commit names ${REVIEW}`);
			saysBothWaysOut(envelope.next);
		},
		TIMEOUT,
	);

	/** The named fix F is on main too, and one more commit has the brief's own proofs. */
	const onMainToo = (w, F) => {
		git(w.dir, "branch", "-f", "main", F);
		const L = commit(w.dir, "src/later.mjs", "l\n", "later");
		const on = { feature: null, slice: "x-v1", base: F };
		preflightAt(w.dir, L, "acceptable", on);
		for (const title of OWN)
			redAt(w.dir, L, title.slice(0, 2), {
				...on,
				test: `${TEST_FILE}::${title}`,
			});
	};

	it(
		"a named and proven fix that is now on main too is not asked about",
		() => {
			const w = inFixRound("B3: rounds");
			const F = fix(w, "B3: rounds", ["rounds"]);
			expect(walk(w.dir).stop.data.state).toBe("deep-review-owed");
			onMainToo(w, F);
			const { envelope } = next(w.dir);
			expect(envelope.data).toMatchObject({ contract: "x-v1" });
			expect(envelope.data.state).not.toBe("red-owed");
		},
		TIMEOUT,
	);

	it(
		"a named fix that main got before its proofs still owes them",
		() => {
			const w = inFixRound("B3: rounds");
			onMainToo(w, fix(w, "B3: rounds", ["rounds"]));
			const { envelope } = next(w.dir);
			expect(envelope.data.state).toBe("preflight-owed");
			expect(envelope.next).toContain(`--slice fix1 --base ${w.H}`);
		},
		TIMEOUT,
	);

	it.each([[[]], [["--slice", "fix1"]], [["--slice", "x-v1"]]])(
		"a fix commit that does not name its review stops, whatever is on record (%j)",
		(args) => {
			const w = inFixRound("B3: rounds");
			const F = build(w.dir, [...OWN, "B3: rounds"], ["rounds"], "fix");
			provenOnMain(w, F);
			const { envelope } = next(w.dir, args);
			expect(envelope.data).toMatchObject({ who: "human", contract: "fix1" });
			expect(envelope.data.reason).toContain(`no commit names ${REVIEW}`);
			saysBothWaysOut(envelope.next);

			git(
				w.dir,
				"commit",
				"-q",
				"--amend",
				"--no-edit",
				"--trailer",
				`Review: ${REVIEW}`,
			);
			expect(walk(w.dir, args).stop.data.state).toBe("deep-review-owed");
		},
		TIMEOUT,
	);

	it(
		"a commit of .odin/ files alone after the review is no fix",
		() => {
			const w = inFixRound("B3: rounds");
			git(w.dir, "add", "-f", DESIGN);
			git(w.dir, "commit", "-q", "-m", "record");
			expect(walk(w.dir).stop.data.state).toBe("review-blocked");
		},
		TIMEOUT,
	);

	it(
		"a brief of two contracts still asks which, and the fix is owed whichever is named",
		() => {
			const w = inFixRound("B3: rounds", ["x-v1", "x-v2"]);
			fix(w, "B3: rounds", ["rounds"]);
			expect(next(w.dir).envelope.summary).toContain(
				"cannot tell the contract",
			);
			for (const slice of ["x-v1", "x-v2", "fix1"])
				expect(next(w.dir, ["--slice", slice]).envelope.next).toContain(
					"--slice fix1",
				);
		},
		TIMEOUT,
	);
});

describe("a flat brief after a merge of the target", () => {
	const mergedWorld = () => {
		const w = flatWorld();
		git(w.dir, "switch", "-q", "main");
		commit(w.dir, "src/other.mjs", "o\n", "other");
		git(w.dir, "switch", "-q", "feat/x");
		git(w.dir, "merge", "-q", "--no-ff", "--no-edit", "main");
		return w;
	};

	it(
		"every command odin next names runs, up to the decision",
		() => {
			const w = mergedWorld();
			const { lines, stop } = walk(w.dir);
			// The preflight, then one call for both tests of the file.
			expect(lines).toHaveLength(2);
			for (const line of lines) expect(line).toContain(w.H);
			expect(stop.data.state).toBe("flat-decision");
		},
		TIMEOUT,
	);

	it(
		"the work under the merge is the brief's before any preflight, an older commit is not",
		() => {
			const w = mergedWorld();
			const prove = (commitId) =>
				odin(w.dir, [
					"reprove-red",
					"--slice-file",
					DESIGN,
					"--commit",
					commitId,
					"--base",
					w.X,
					"--test",
					`${TEST_FILE}::B1: adds`,
					"--",
					process.execPath,
					join(w.dir, "node_modules/vitest/vitest.mjs"),
					"--outputFile={report}",
				]);
			expect(prove(w.H).envelope.verdict).toBe("acceptable");
			const refused = prove("main");
			expect(refused.exitCode).toBe(2);
			expect(refused.envelope.summary).toContain(
				"not the head of its branch feat/x",
			);
		},
		TIMEOUT,
	);
});
