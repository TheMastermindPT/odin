// tests/helpers/earlier-slices.mjs: a feature of several slices in a real temporary
// repository, for the tests of renamed and retired earlier proofs: slice files approved
// with a human answer on record, built, accepted and preflighted.

import { appendFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { recordAcceptance } from "../../skills/_shared/acceptance.mjs";
import { recordApproval } from "../../skills/_shared/approval.mjs";
import { runPreflight } from "../../skills/_shared/slice-preflight.mjs";
import { headOf, repoCopy } from "./repo-copy.ts";
import { git, initRepo, put, temps } from "./status.mjs";

export const SLICES = ".odin/artifacts/features/demo/slices";
export const EVIDENCE = ".odin/evidence/features/demo/slices";
const { temp, clean } = temps("odin-earlier-");

export { clean };

export const FILE = "tests/s2.test.mjs";
export const KEEPS_A = "B1: keeps a";
export const KEEPS_B = "B2: keeps b";
export const NEW_A = "B1: keeps every a";

export const jsTest = (title, value = 1, head = "it") =>
	`${head}(${JSON.stringify(title)}, () => {\n\texpect(${value}).toBe(${value});\n});\n`;
export const jsFile = (...titles) =>
	titles.map((title, i) => jsTest(title, i + 1)).join("\n");
/** A file long enough that git still sees a rename when its one title changes. */
export const longTest = (title) =>
	`it("${title}", () => {\n${"\texpect(1).toBe(1);\n".repeat(12)}});\n`;
export const testLine = (id, title, file) =>
	`- **Behavior ${id}**: it holds.\n  - Test: ${title === undefined ? "" : `\`${title}\` -> `}\`${file}\`\n  - Expected red: missing\n`;

/** A slice file: `contract` under its Test Contract, `intent` above it. */
export const sliceText = (n, contract, { intent = "", front = "" } = {}) => `---
date: d
author: a
commit: c
branch: b
repository: r
status: in-progress
${front}---
# Slice s${n}

## Next Slice

s${n} does its part.
${intent}
### Test Contract: s${n}

${contract}
## Developer Context

- 2026-11-24: the developer approved s${n}.

## TDD Evidence (implement)

- s${n}: red, then green.
`;

export const OWN = (n) => ({
	[`tests/s${n}.test.mjs`]: jsFile(`B1: s${n} thing`),
});
export const OWN_LINE = (n) =>
	testLine("B1", `B1: s${n} thing`, `tests/s${n}.test.mjs`);
export const S2_LINES = [
	testLine("B1", KEEPS_A, FILE),
	testLine("B2", KEEPS_B, FILE),
].join("");

/** The feature demo on feat/demo; `.odin/` is ignored. */
export const feature = () => {
	const dir = join(temp(), "app");
	repoCopy("feature demo", dir, (at) => {
		initRepo(at);
		git(at, "config", "core.autocrlf", "false");
		put(at, ".git/info/exclude", ".odin/\n");
		git(at, "switch", "-q", "-c", "feat/demo");
	});
	const head = () => headOf(dir);
	const path = (n) => join(dir, SLICES, `0${n}-s${n}.md`);
	const write = (n, text) => put(dir, `${SLICES}/0${n}-s${n}.md`, text);
	/** The developer's answer the cycle hook keeps, fresh, for the next approval. */
	const answer = () =>
		put(
			dir,
			".git/odin/last-answer.json",
			JSON.stringify({
				at: new Date().toISOString(),
				worktree: dir,
				session_id: "fixture",
				questions: [
					{ header: "Approve", question_sha256: "0".repeat(64), answer: "Yes" },
				],
			}),
		);
	const approve = (n, text, { human = true } = {}) => {
		write(n, text);
		if (human) answer();
		else rmSync(join(dir, ".git/odin"), { recursive: true, force: true });
		const r = recordApproval(path(n), [`s${n}`], dir);
		expect(r).toMatchObject({ decision: "recorded" });
		return r.copy;
	};
	/** Commit slice `n`: `files` written (null deletes), after `run(dir)`. */
	const build = (n, files = {}, run = () => {}) => {
		const base = head();
		run(dir);
		for (const [name, text] of Object.entries(files))
			if (text === null) rmSync(join(dir, name));
			else put(dir, name, text);
		git(dir, "add", "-A");
		git(dir, "commit", "-q", "-m", `s${n}`);
		return { base, candidate: head() };
	};
	const note = (n, line) => appendFileSync(path(n), `\n${line}\n`);
	/** Keep the envelope of slice `n`'s preflight on `range`, as implement saves it. */
	const log = (n, { base, candidate }) =>
		put(
			dir,
			`.odin/evidence/features/demo/s${n}-preflight.log`,
			JSON.stringify({
				command: "preflight",
				data: { slice_file: path(n), slice: `s${n}`, base, candidate },
			}),
		);
	const accept = (n, commit) =>
		expect(recordAcceptance(path(n), commit, dir).decision).toBe("recorded");
	const preflight = (n, { base, candidate }, options = {}) =>
		runPreflight({
			artifact: path(n),
			slice: `s${n}`,
			base,
			candidate,
			cwd: dir,
			...options,
		});
	return {
		dir,
		head,
		path,
		write,
		approve,
		build,
		note,
		log,
		accept,
		preflight,
	};
};

/** s2 built with `files` and `contract`, then s4 approved with `retires` in its contract
    and built with `change`. */
export const twoSlices = ({
	files = { [FILE]: jsFile(KEEPS_A, KEEPS_B) },
	contract = S2_LINES,
	extra = {},
	retires = "",
	four = (f) =>
		f.approve(4, sliceText(4, OWN_LINE(4), { intent: `\n${retires}\n` })),
	change = {},
	run,
} = {}) => {
	const f = feature();
	for (const [name, text] of Object.entries(extra)) put(f.dir, name, text);
	f.approve(2, sliceText(2, contract));
	const two = f.build(2, files);
	f.accept(2, two.candidate);
	four(f);
	const range = f.build(4, { ...OWN(4), ...change }, run);
	return { f, two, four: range, check: (o) => f.preflight(4, range, o) };
};
