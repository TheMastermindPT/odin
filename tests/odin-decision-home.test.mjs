// tests/odin-decision-home.test.mjs — W3 F3b B1 (CR4, G4): one home for the decision
// log. `odin decide` writes where decisionLogHome puts it (the main checkout when the log
// is gitignored in a linked worktree), and `odin packet` section 4 and `odin status
// --brief` read the same place, from the linked worktree and from the main checkout.

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.ts";
import { teamGitignore } from "../src/init-ignore.ts";
import {
	featureFile,
	git,
	initRepo,
	put,
	status,
	temps,
} from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-decision-home-");
afterEach(clean);

const FEATURE = ".odin/artifacts/features/alpha";
const SLICE = `${FEATURE}/slices/01-s1.md`;
const LOG = ".odin/decisions/log";
const BLOCK_HEAD = "Decisions touching this slice (from .odin/decisions/log/):";

const run = (cwd, argv) => {
	const { text, exitCode } = runCli(argv, { cwd });
	return { exitCode, envelope: JSON.parse(text) };
};

/** A main checkout with the feature committed, then `gitignore` committed as its
    `.gitignore` (by default the decision log only), and a linked worktree `wt` on
    feat/w. */
const linkedRepo = (gitignore = `${LOG}/\n`) => {
	const base = temp();
	const main = initRepo(`${base}/main`);
	featureFile(main, "alpha", "intent.md", { id: "intent", branch: "feat/w" });
	featureFile(main, "alpha", "slices/01-s1.md", { id: "s1", branch: "feat/w" });
	git(main, "add", "-A");
	git(main, "commit", "-q", "-m", "feature");
	put(main, ".gitignore", gitignore);
	git(main, "add", "-A");
	git(main, "commit", "-q", "-m", "ignore");
	const wt = `${base}/wt`;
	git(main, "worktree", "add", "-q", "-b", "feat/w", wt);
	return { main, wt };
};

const decide = (cwd, choice) => {
	const res = run(cwd, [
		"decide",
		"--target",
		SLICE,
		"--choice",
		choice,
		"--rejected",
		"Something else",
		"--owner",
		"lead",
		"--source",
		"fixture",
	]);
	expect(res.exitCode, res.envelope.summary).toBe(0);
};

const sectionFour = (cwd) => {
	const res = run(cwd, ["packet", "--slice-file", SLICE, "--mode", "build"]);
	expect(res.exitCode, res.envelope.summary).toBe(0);
	const text = res.envelope.data.rendered;
	const start = text.indexOf("## 4. Guardrails");
	return text.slice(start, text.indexOf("\n## ", start + 1));
};

const briefDecisions = (cwd) => {
	const res = status(cwd, ["--brief"]);
	expect(res.exitCode).toBe(0);
	return res.envelope.data.decisions;
};

describe("odin decide, packet and status --brief share one decision-log home", () => {
	it(
		"a decision made in a linked worktree with a gitignored log shows in its packet section 4 and its status --brief",
		() => {
			const { main, wt } = linkedRepo();
			decide(wt, "Keep the queue in memory");
			expect(readdirSync(join(main, ...LOG.split("/")))).toHaveLength(1);
			const four = sectionFour(wt);
			expect(four).toContain(BLOCK_HEAD);
			expect(four).toContain("- Keep the queue in memory; rejected:");
			expect(briefDecisions(wt)).toMatchObject({ status: "ok", count: 1 });
		},
		TIMEOUT,
	);

	it(
		"odin#25: under the team profile the log is tracked, so a linked worktree keeps its own log",
		() => {
			const { main, wt } = linkedRepo(teamGitignore(undefined));
			decide(wt, "Keep the queue in memory");
			expect(readdirSync(join(wt, ...LOG.split("/")))).toHaveLength(1);
			expect(existsSync(join(main, ...LOG.split("/")))).toBe(false);
			expect(briefDecisions(wt)).toMatchObject({ status: "ok", count: 1 });
		},
		TIMEOUT,
	);

	it(
		"the same from the main checkout",
		() => {
			const { main } = linkedRepo();
			decide(main, "Cap carts at two");
			const four = sectionFour(main);
			expect(four).toContain("- Cap carts at two; rejected:");
			expect(briefDecisions(main)).toMatchObject({ status: "ok", count: 1 });
		},
		TIMEOUT,
	);
});
