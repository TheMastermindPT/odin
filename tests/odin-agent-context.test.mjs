// odin-agent-context.test.mjs: the agent-facing call surface. `odin preflight`, `packet`,
// `reprove-red` and `accept` work out a missing slice file, base, candidate and patch
// from the branch and the feature's slices (the lookup `odin status --resolve` does),
// say what they chose in one `context:` diagnostic, and stop with the candidates and
// the flag to pass when the lookup finds none or several. `--get <dotted.field>` prints
// one value of the envelope. A judging command names its next step in `next` and ends
// its readable output with a `NEXT:` line. Real repositories, in-process.

import { existsSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { recordApproval } from "../skills/_shared/approval.mjs";
import { runCli } from "../src/cli.ts";
import {
	doctorNext,
	preflightNext,
	reproveNext,
	statusNext,
} from "../src/next-step.ts";
import { featureFile, git, initRepo, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-agent-context-");
afterEach(clean);

const odin = (cwd, ...argv) => {
	const { text, exitCode } = runCli(argv, { cwd });
	return { text, exitCode, envelope: () => JSON.parse(text) };
};

const BRANCH = "feat/x";
const SLICES = ".odin/artifacts/features/alpha/slices";

/** A repository on `feat/x` with feature alpha (its intent naming the branch) and
    slices `ids`, each built on the branch, all committed; `base` is main's commit. */
const featureRepo = (ids = ["s1"]) => {
	const dir = initRepo(`${temp()}/repo`);
	const base = git(dir, "rev-parse", "HEAD");
	git(dir, "switch", "-q", "-c", BRANCH);
	const intent = featureFile(dir, "alpha", "intent.md", {
		id: "alpha",
		branch: BRANCH,
	});
	const slices = ids.map((id, i) =>
		featureFile(dir, "alpha", `slices/0${i + 1}-${id}.md`, {
			id,
			branch: BRANCH,
			buildBranch: BRANCH,
		}),
	);
	const commit = (name) => {
		put(dir, `src/${name}.ts`, `export const ${name} = 1;\n`);
		git(dir, "add", "-A");
		git(dir, "commit", "-q", "-m", name);
		return git(dir, "rev-parse", "HEAD");
	};
	const approve = () => {
		recordApproval(intent, [], dir);
		slices.forEach((slice, i) => {
			recordApproval(slice, [ids[i]], dir);
		});
	};
	return { dir, base, slices, commit, approve };
};

const short = (sha) => sha.slice(0, 7);

const expectNextLast = (env, lines) => {
	expect(typeof env.next).toBe("string");
	expect(lines.at(-1)).toBe(`NEXT: ${env.next}`);
};

describe("--get <dotted.field>", () => {
	it("prints a string field raw and any other value as JSON", () => {
		const cwd = temp();
		const version = odin(cwd, "version", "--get", "data.version");
		expect(version.exitCode).toBe(0);
		expect(version.text).toMatch(/^\d+\.\d+\.\d+\n$/);
		const data = odin(cwd, "version", "--get", "data");
		expect(JSON.parse(data.text)).toEqual({
			version: version.text.trim(),
		});
		const list = odin(cwd, "version", "--get", "diagnostics");
		expect(list.text).toBe("[]\n");
	});

	it("a missing field is a broken envelope, exit 2", () => {
		const out = odin(temp(), "version", "--get", "data.nope");
		expect(out.exitCode).toBe(2);
		const env = out.envelope();
		expect(env.status).toBe("broken");
		expect(env.summary).toContain("data.nope");
	});

	it("--get without a field is a broken call", () => {
		const out = odin(temp(), "version", "--get");
		expect(out.exitCode).toBe(2);
		expect(out.envelope().summary).toContain("--get");
	});
});

describe("context lookup", () => {
	it(
		"preflight with no arguments takes the slice built on the branch, the merge-base with main and the branch head",
		() => {
			const repo = featureRepo();
			const candidate = repo.commit("a");
			const out = odin(repo.dir, "preflight");
			expect(out.exitCode).not.toBe(2);
			const env = out.envelope();
			expect(env.data).toMatchObject({
				base: repo.base,
				candidate,
			});
			expect(String(env.data?.slice_file)).toMatch(/01-s1\.md$/);
			expect(env.diagnostics[0]).toBe(
				`context: slice ${SLICES}/01-s1.md (from branch ${BRANCH} build_branch); candidate ${short(candidate)} (from branch ${BRANCH}); base ${short(repo.base)} (from merge-base with main)`,
			);
			expectNextLast(env, env.diagnostics);
		},
		TIMEOUT,
	);

	it(
		"explicit arguments win and nothing is reported as inferred",
		() => {
			const repo = featureRepo();
			const first = repo.commit("a");
			const candidate = repo.commit("b");
			const [slice = ""] = repo.slices;
			const out = odin(
				repo.dir,
				"preflight",
				"--slice-file",
				slice,
				"--base",
				first,
				"--candidate",
				candidate,
			);
			const env = out.envelope();
			expect(env.data).toMatchObject({ base: first, candidate });
			expect(env.diagnostics.some((d) => d.startsWith("context:"))).toBe(false);
		},
		TIMEOUT,
	);

	it(
		"two unfinished slices built on the branch stop the call with both listed and the flag to pass",
		() => {
			const repo = featureRepo(["s1", "s2"]);
			repo.commit("a");
			const out = odin(repo.dir, "preflight");
			expect(out.exitCode).toBe(2);
			const env = out.envelope();
			const text = env.diagnostics.join("\n");
			expect(text).toContain(`${SLICES}/01-s1.md`);
			expect(text).toContain(`${SLICES}/02-s2.md`);
			expect(env.summary).toContain("--slice-file");
			expect(env.next).toMatch(/^none \(/);
			expectNextLast(env, env.diagnostics);
		},
		TIMEOUT,
	);

	it(
		"no feature naming the branch stops the call: never a guess",
		() => {
			const dir = initRepo(`${temp()}/repo`);
			const out = odin(dir, "preflight");
			expect(out.exitCode).toBe(2);
			const env = out.envelope();
			expect(env.summary).toContain("no feature names branch main");
			expect(env.summary).toContain("--slice-file");
		},
		TIMEOUT,
	);

	it(
		"a later slice's base is the earlier slice's accepted commit; with no acceptance the call stops",
		() => {
			const repo = featureRepo(["s1", "s2"]);
			repo.approve();
			const first = repo.commit("a");
			const [s1 = "", s2 = ""] = repo.slices;
			const unaccepted = odin(repo.dir, "preflight", "--slice-file", s2);
			expect(unaccepted.exitCode).toBe(2);
			expect(unaccepted.envelope().summary).toContain("--base");
			const accepted = odin(repo.dir, "accept", s1, "--commit", first);
			expect(accepted.exitCode).toBe(0);
			const candidate = repo.commit("b");
			const env = odin(repo.dir, "preflight").envelope();
			expect(env.data).toMatchObject({ base: first, candidate });
			expect(env.diagnostics[0]).toContain(
				`base ${short(first)} (from slice s1 acceptance)`,
			);
		},
		TIMEOUT,
	);

	it(
		"accept with no arguments records the slice built on the branch at its head",
		() => {
			const repo = featureRepo();
			repo.approve();
			const candidate = repo.commit("a");
			const out = odin(repo.dir, "accept");
			expect(out.exitCode).toBe(0);
			const env = out.envelope();
			expect(env.data).toMatchObject({
				decision: "recorded",
				commit: candidate,
			});
			expect(env.diagnostics[0]).toMatch(/^context: slice .*01-s1\.md/);
			expectNextLast(env, env.diagnostics);
		},
		TIMEOUT,
	);

	it(
		"packet in candidate mode writes the base-to-candidate patch it was not given",
		() => {
			const repo = featureRepo();
			repo.approve();
			const candidate = repo.commit("a");
			const out = odin(repo.dir, "packet", "--mode", "candidate");
			expect(out.exitCode).toBe(0);
			const env = out.envelope();
			const line = env.diagnostics.find((d) => d.startsWith("context:")) ?? "";
			expect(line).toContain(`candidate ${short(candidate)}`);
			const patch = /patch (\S+) \(written from git diff/.exec(line)?.[1];
			expect(patch && existsSync(patch)).toBe(true);
			expect(String(env.data?.rendered)).toContain("src/a.ts");
			expectNextLast(env, env.diagnostics);
		},
		TIMEOUT,
	);

	it(
		"reprove-red with no --commit re-proves the branch head against the inferred base",
		() => {
			const repo = featureRepo();
			const candidate = repo.commit("a");
			const out = odin(
				repo.dir,
				"reprove-red",
				"--",
				"node",
				"-e",
				"process.exit(1)",
			);
			const env = out.envelope();
			expect(env.data).toMatchObject({ commit: candidate, base: repo.base });
			expect(env.diagnostics[0]).toMatch(/^context: slice .*01-s1\.md/);
			expectNextLast(env, env.diagnostics);
		},
		TIMEOUT,
	);
});

describe("NEXT line", () => {
	it(
		"status and doctor end their readable lines with the next step",
		() => {
			const repo = featureRepo();
			const status = odin(repo.dir, "status").envelope();
			expectNextLast(status, status.data?.lines);
			expect(status.next).toMatch(/^none \(.*approve/);
			const doctor = odin(repo.dir, "doctor").envelope();
			expectNextLast(doctor, doctor.data?.lines);
		},
		TIMEOUT,
	);

	it(
		"preflight names the first red re-proof next, else the candidate packet carrying only explicit arguments",
		() => {
			const repo = featureRepo();
			const [slice = ""] = repo.slices;
			const contract = (title) => `---
branch: ${BRANCH}
build_branch: ${BRANCH}
status: in-progress
---

# Slice s1

### Test Contract: s1

- **Behavior B1**: Any git push asks.
  - Test: \`${title}\` -> \`tests/hook.test.mjs\`
`;
			put(
				repo.dir,
				"tests/hook.test.mjs",
				'it("asks before any git push", () => {});\n',
			);
			put(
				repo.dir,
				slice.slice(repo.dir.length + 1),
				contract("asks before any git push"),
			);
			const candidate = repo.commit("a");
			const red = odin(
				repo.dir,
				"preflight",
				"--candidate",
				candidate,
			).envelope();
			const [reprove] = red.data?.reprove ?? [];
			expect(reprove).toBeDefined();
			expect(red.next).toBe(`odin reprove-red ${reprove}`);
			put(
				repo.dir,
				slice.slice(repo.dir.length + 1),
				contract("asks before any git pull"),
			);
			const findings = odin(repo.dir, "preflight").envelope();
			expect(findings.next).toMatch(/^none \(fix the \d+ finding/);
		},
		TIMEOUT,
	);
});

describe("next step derivation", () => {
	const ok = (data, verdict = "acceptable", summary = "s") => ({
		status: "ok",
		exitCode: 0,
		verdict,
		summary,
		data,
	});
	const filled = {
		values: { "slice-file": "/r/s.md", base: "b0", candidate: "c'1" },
		inferred: new Set(["slice-file", "base"]),
	};

	it("preflight with nothing to re-prove names the candidate packet with the given arguments only, quoted", () => {
		const data = { findings: [], reprove: [], reprove_pin: [] };
		expect(preflightNext(ok(data), filled)).toBe(
			"odin packet --mode candidate --candidate 'c'\\''1'",
		);
		expect(
			preflightNext(ok({ ...data, reprove_pin: ["--expect green x"] }), filled),
		).toBe("odin reprove-red --expect green x");
		expect(preflightNext({ status: "broken", summary: "x" }, filled)).toBe(
			undefined,
		);
	});

	it("reprove-red: a rerun call first, an acceptable red the packet, anything else none", () => {
		const given = ["--base", "b0", "--candidate", "c1"];
		expect(reproveNext(ok({ rerun: ["--commit c1 --test t"] }), given)).toBe(
			"odin reprove-red --commit c1 --test t",
		);
		expect(reproveNext(ok({ rerun: [] }), given)).toBe(
			"odin packet --mode candidate --base b0 --candidate c1",
		);
		expect(
			reproveNext(ok({ rerun: [] }, "changes-required", "green at c1"), given),
		).toBe("none (not proven, a person decides how to go on: green at c1)");
	});

	it.each([
		["implement", "s.md", "/odin:implement s.md"],
		["issue", null, "/odin:issue"],
		["draft", "features/a", "/odin:design features/a"],
		["draft", "a.md", "none (finish a.md, then the developer approves it)"],
		["re-approve", "a.md", "none (the developer re-approves or revises a.md)"],
	])("status %s names %s", (action, target, expected) => {
		expect(statusNext({ action, reason: "r", target })).toBe(expected);
	});

	it("status: a handoff is its own command, a reconcile and a start wait for a person", () => {
		expect(
			statusNext({
				action: "handoff",
				reason: "/odin:validate a.md (the pending handoff from t)",
				target: "a.md",
			}),
		).toBe("/odin:validate a.md");
		expect(
			statusNext({
				action: "reconcile",
				reason: "reconcile a: b",
				target: "a",
			}),
		).toBe("none (a person reconciles a: b)");
		expect(
			statusNext({
				action: "start",
				reason: "nothing in progress",
				target: null,
			}),
		).toBe("none (the developer chooses what to start: nothing in progress)");
	});

	it("doctor: problems, then unknowns, are none; all ok is odin status", () => {
		expect(
			doctorNext([
				{ id: "git", status: "problem" },
				{ id: "node", status: "unknown" },
			]),
		).toMatch(/^none \(fix the problem check\(s\): git,/);
		expect(doctorNext([{ id: "node", status: "unknown" }])).toBe(
			"none (a person decides on the unknown check(s): node)",
		);
		expect(doctorNext([{ id: "git", status: "ok" }])).toBe("odin status");
	});
});
