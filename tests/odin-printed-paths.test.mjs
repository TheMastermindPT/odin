// tests/odin-printed-paths.test.mjs: a command takes the `.odin/` path that Odin prints.
// In a linked worktree with `.odin/` gitignored, `odin status` reads the feature from the
// main checkout and names its files `.odin/...`: each command looks for such a path in the
// worktree first, then at the same place in the main checkout.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { shellWords } from "../skills/_shared/shell-word.mjs";
import { runCli } from "../src/cli.ts";
import { INTENT, S1, sliceText, world } from "./helpers/next-fixtures.mjs";
import { onYesTo } from "./helpers/said-yes.mjs";
import {
	featureFile,
	git,
	gitDirOf,
	ignoredOdinRepo,
	initRepo,
	put,
	status,
	temps,
} from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);
const { temp, clean } = temps("odin-printed-paths-");
afterEach(clean);

const HANDOFF = fileURLToPath(
	new URL("../skills/_shared/handoff.mjs", import.meta.url),
);
const TARGET_BASE = fileURLToPath(
	new URL("../skills/_shared/target-base.mjs", import.meta.url),
);

const odin = (cwd, ...args) => {
	const { text, exitCode } = runCli(args, { cwd });
	return { exitCode, ...JSON.parse(text) };
};

/** Feature alpha, approved, in the main checkout only; its slice s1 is built on `feat/s1`,
    checked out in the linked worktree `wt`. */
const built = () => {
	const dir = temp();
	const w = world(dir);
	git(w.dir, "checkout", "-q", "main");
	const wt = `${dir}/wt`;
	git(w.dir, "worktree", "add", "-q", wt, "feat/s1");
	const head = git(wt, "rev-parse", "HEAD");
	return { main: w.dir, wt, base: git(wt, "rev-parse", "main"), head };
};

/** Feature alpha, not approved yet, in the main checkout only, and a worktree on its
    branch. */
const planned = () => {
	const dir = temp();
	const main = ignoredOdinRepo(dir);
	featureFile(main, "alpha", "intent.md", {
		id: "alpha",
		status: "ready",
		branch: "feat/x",
	});
	const wt = `${dir}/wt`;
	git(main, "worktree", "add", "-q", "-b", "feat/x", wt);
	return { main, wt };
};

describe("a .odin/ path Odin prints, in a linked worktree", () => {
	it(
		"the odin approve record line of odin status works there",
		() => {
			const { main, wt } = planned();
			const { next } = status(wt).envelope;
			const line = /odin (approve record [^)]+)\)$/.exec(next)?.[1];
			expect(line).toBe(`approve record ${INTENT}`);
			const record = () => odin(wt, ...shellWords(line));
			const res = onYesTo(join(main, INTENT), wt, record);
			expect(res.exitCode, res.summary).toBe(0);
			expect(res.data).toMatchObject({
				decision: "recorded",
				copy: expect.stringContaining("main"),
			});
			expect(existsSync(join(wt, ".odin"))).toBe(false);
			expect(odin(main, "approve", "check", INTENT).data.decision).toBe("keep");
		},
		TIMEOUT,
	);

	it(
		"odin approve check, packet, preflight and accept read the slice file there",
		() => {
			const { main, wt, base, head } = built();
			expect(odin(wt, "approve", "check", S1).data.decision).toBe("keep");

			const packet = odin(wt, "packet", "--mode", "build", "--slice-file", S1);
			expect(packet.exitCode, packet.summary).toBe(0);
			expect(packet.data.rendered).toContain(`${main}/${S1}`);

			const revs = ["--base", base, "--candidate", head];
			const preflight = odin(wt, "preflight", "--slice-file", S1, ...revs);
			expect(preflight.status, preflight.summary).toBe("ok");
			expect(preflight.data.slice).toBe("parse-v1");

			const accept = odin(wt, "accept", S1, "--commit", head, "--check");
			expect(accept.status, accept.summary).toBe("ok");
		},
		TIMEOUT,
	);

	it(
		"odin reprove-red --slice-file knows the slice, with a base to work out too",
		() => {
			const { wt, head } = built();
			const place = ["--slice-file", S1, "--slice", "no-such-contract"];
			const res = odin(wt, "reprove-red", ...place, "--commit", head);
			expect(res.summary).toContain("is no Test Contract of");
			const filled = odin(wt, "preflight", "--slice-file", S1);
			expect(filled.status, filled.summary).toBe("ok");
		},
		TIMEOUT,
	);

	it(
		"evidence given to packet and preflight, and the files of fix-packet",
		() => {
			const { main, wt, base, head } = built();
			const log = ".odin/evidence/run.txt";
			put(main, log, `ran at ${head}\n`);
			put(main, ".odin/evidence/s.patch", git(wt, "diff", base, head));
			const revs = ["--base", base, "--candidate", head];
			const packet = odin(
				wt,
				"packet",
				"--mode",
				"candidate",
				"--slice-file",
				S1,
				...revs,
				"--patch",
				".odin/evidence/s.patch",
				"--evidence",
				log,
			);
			expect(packet.exitCode, packet.summary).toBe(0);
			const slice = ["--slice-file", S1, "--evidence", log];
			const preflight = odin(wt, "preflight", ...slice, ...revs);
			expect(JSON.stringify(preflight)).not.toContain("run.txt");
			put(main, ".odin/evidence/full.md", packet.data.rendered);
			put(main, ".odin/evidence/prior.md", "no table\n");
			const fix = odin(
				wt,
				"fix-packet",
				"--mode",
				"candidate",
				"--full",
				".odin/evidence/full.md",
				"--findings",
				".odin/evidence/prior.md",
				"--prior",
				base,
				"--candidate",
				head,
			);
			expect(fix.exitCode, fix.summary).toBe(0);
			expect(fix.data.why).toBe("no prior finding is marked fixed");
		},
		TIMEOUT,
	);

	it(
		"the document of seam-fit, the report of target-base and the answer cross ingest reads",
		() => {
			const { main, wt, head } = built();
			const doc = ".odin/artifacts/designs/d.md";
			put(main, doc, "## Predicted Touch Set\n\n- `src/a.mjs`\n");
			const fit = odin(wt, "seam-fit", "--from", doc);
			expect(fit.status, fit.summary).toBe("ok");

			const report = ".odin/artifacts/validation/v.md";
			put(main, report, "no commit named\n");
			const checked = spawnSync(
				process.execPath,
				[TARGET_BASE, "--local", "--target", "main", "--validation", report],
				{ cwd: wt, encoding: "utf-8" },
			);
			expect(checked.stdout + checked.stderr).toContain(
				`${report} names no candidate_revision commit`,
			);

			const reply = ".odin/evidence/reply.json";
			put(main, reply, "not JSON\n");
			const call = ["ingest", "--role", "review", "--file", reply];
			const ingest = odin(wt, "cross", ...call, "--rev", head);
			expect(JSON.stringify(ingest)).not.toContain("cannot be read");
		},
		TIMEOUT,
	);

	it(
		"the worktree's own file wins",
		() => {
			const { wt } = built();
			put(wt, S1, sliceText({ contracts: ["own-v1"] }));
			const res = odin(wt, "packet", "--mode", "build", "--slice-file", S1);
			expect(JSON.stringify(res)).toContain("own-v1");
		},
		TIMEOUT,
	);

	it(
		"a file in neither checkout is still refused, by the path in the worktree",
		() => {
			const { wt } = built();
			const none = ".odin/artifacts/features/alpha/slices/09-none.md";
			for (const args of [
				["approve", "check", none],
				["packet", "--mode", "build", "--slice-file", none],
			]) {
				const res = odin(wt, ...args);
				expect(res.exitCode).toBe(2);
				expect(res.summary).toContain("is not a readable file");
				expect(res.summary).toContain("wt");
			}
		},
		TIMEOUT,
	);

	it(
		"a path outside .odin/ is never looked for in the main checkout",
		() => {
			const { main, wt } = planned();
			const text = readFileSync(join(main, INTENT), "utf-8");
			put(main, "notes/intent.md", text);
			expect(odin(wt, "approve", "check", "notes/intent.md").exitCode).toBe(2);
		},
		TIMEOUT,
	);

	it(
		"odin decide finds it too when the decision log is tracked and the artifacts are not",
		() => {
			const dir = temp();
			const main = initRepo(`${dir}/main`);
			put(main, ".gitignore", ".odin/artifacts/\n");
			git(main, "add", "-A");
			git(main, "commit", "-q", "-m", "ignore");
			featureFile(main, "alpha", "intent.md", { id: "alpha" });
			const wt = `${dir}/wt`;
			git(main, "worktree", "add", "-q", "-b", "feat/x", wt);
			const res = odin(
				wt,
				"decide",
				"--target",
				INTENT,
				"--choice",
				"a",
				"--owner",
				"lead",
				"--source",
				"fixture",
			);
			expect(res.exitCode, res.summary).toBe(0);
			expect(res.data.path).toContain("/wt/");
		},
		TIMEOUT,
	);

	it(
		"handoff.mjs keeps the path as printed, with the hash of the file it found",
		() => {
			const { wt } = planned();
			const run = spawnSync(
				process.execPath,
				[HANDOFF, "write", "--next", "/odin:plan", "--artifact", INTENT],
				{ cwd: wt, encoding: "utf-8" },
			);
			expect(run.status, run.stderr).toBe(0);
			const kept = JSON.parse(
				readFileSync(join(gitDirOf(wt), "odin", "handoff.json"), "utf-8"),
			);
			expect(kept.artifact.path).toBe(INTENT);
			expect(status(wt).envelope.data.handoff.drift).toBe(null);
		},
		TIMEOUT,
	);
});
