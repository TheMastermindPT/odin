// tests/slice-order.test.mjs: which slices come before the slice under preflight
// (slice-order.mjs): a lower number, or accepted at a commit --base holds. So a slice
// inserted later with a lower number is stopped when it alters a test of a higher slice
// it is built on, a lower slice not built yet raises no finding, and a rebase or a squash
// drops no protection. Real temporary git repositories, approvals and acceptances.

import { appendFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recordAcceptance } from "../skills/_shared/acceptance.mjs";
import { recordApproval } from "../skills/_shared/approval.mjs";
import { runPreflight } from "../skills/_shared/slice-preflight.mjs";
import { git, initRepo, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const SLICES = ".odin/artifacts/features/demo/slices";
const { temp, clean } = temps("odin-order-");
afterEach(clean);

const testFile = (n) => `tests/s${n}.test.mjs`;
const testText = (n, value = n) =>
	`it("B1: s${n} thing", () => {\n\texpect(${value}).toBe(${value});\n});\n`;

const FRONTMATTER = `---
date: d
author: a
commit: c
branch: b
repository: r
status: in-progress
---
`;

/** A slice file `s<n>` whose one behavior is proved in `file`. */
const sliceText = (n, file = testFile(n), title = `B1: s${n} thing`) =>
	`${FRONTMATTER}# Slice s${n}

## Next Slice

s${n} does its part.

### Test Contract: s${n}

- **Behavior B1**: s${n} does a thing.
  - Test: \`${title}\` -> \`${file}\`
  - Expected red: the thing is missing

## Developer Context

- 2026-11-24: the developer approved s${n}.

## TDD Evidence (implement)
`;

/** A repository for the feature demo on the branch feat/demo; `.odin/` is ignored. */
const feature = () => {
	const dir = join(temp(), "app");
	initRepo(dir);
	put(dir, ".git/info/exclude", ".odin/\n");
	git(dir, "switch", "-q", "-c", "feat/demo");
	const head = () => git(dir, "rev-parse", "HEAD");
	const commit = (files, message) => {
		for (const [path, text] of Object.entries(files)) put(dir, path, text);
		git(dir, "add", "-A");
		git(dir, "commit", "-q", "-m", message);
		return head();
	};
	const path = (n) => join(dir, SLICES, `0${n}-s${n}.md`);
	const approve = (n, text = sliceText(n)) => {
		put(dir, `${SLICES}/0${n}-s${n}.md`, text);
		expect(recordApproval(path(n), [`s${n}`], dir).decision).toBe("recorded");
	};
	/** Build slice `n`: its test and any `files`, committed, with its evidence line. */
	const build = (n, files = {}) => {
		const base = head();
		const candidate = commit({ [testFile(n)]: testText(n), ...files }, `s${n}`);
		appendFileSync(path(n), `\n- B1 red, then green: s${n}.log\n`);
		return { base, candidate };
	};
	const accept = (n, commitId) => recordAcceptance(path(n), commitId, dir);
	const preflight = (n, { base, candidate }, slice = `s${n}`) =>
		runPreflight({ artifact: path(n), slice, base, candidate, cwd: dir });
	return { dir, head, commit, path, approve, build, accept, preflight };
};

const about = (lines) => lines.filter((l) => /slice |earlier/.test(l));
const unbuilt = (n) =>
	`earlier slice ${SLICES}/0${n}-s${n}.md is not built or accepted yet: its tests are not guarded`;
const touched = (n) =>
	`earlier-proof-touched: s${n} ${testFile(n)} :: B1: s${n} thing (no Touches line)`;

describe("a slice inserted before an accepted one", () => {
	it(
		"06 is judged with 04 and 05 unbuilt, then 04 altering a test of 06 is stopped",
		() => {
			const f = feature();
			f.commit({ "tests/shared.test.mjs": testText("hared") }, "shared test");
			// 04 will change a test that is there already, 05 adds its own.
			f.approve(4, sliceText(4, "tests/shared.test.mjs", "B1: shared thing"));
			f.approve(5);
			f.approve(6);
			const six = f.build(6, {
				"tests/shared.test.mjs": testText("hared", "6"),
			});
			const first = f.preflight(6, six);
			expect(first.earlierProofs).toEqual([]);
			expect(first.outcome).toBe("clean");
			expect(about(first.diagnostics)).toEqual([unbuilt(4), unbuilt(5)]);

			f.accept(6, six.candidate);
			const four = f.build(4, { [testFile(6)]: testText(6, "66") });
			const second = f.preflight(4, four);
			expect(second.findings).toContain(touched(6));
			expect(second.outcome).toBe("findings");
			appendFileSync(
				f.path(4),
				`- Touches s6: ${testFile(6)} :: B1: s6 thing -- now counts in 66.\n`,
			);
			expect(f.preflight(4, four).outcome).toBe("partial");

			// 05 comes after both.
			f.accept(4, four.candidate);
			const five = f.build(5, {
				[testFile(4)]: testText(4, "44"),
				"tests/shared.test.mjs": testText("hared", "5"),
				[testFile(6)]: testText(6, "666"),
			});
			expect(
				f.preflight(5, five).earlierProofs.map(({ slice }) => slice),
			).toEqual(["s4", "s6"]);
		},
		TIMEOUT,
	);

	it(
		"a preflight log shows a build as well, and an accepted slice needs no evidence line",
		() => {
			const f = feature();
			for (const n of [1, 2, 3]) f.approve(n);
			const c1 = f.commit({ [testFile(1)]: testText(1) }, "s1");
			f.accept(1, c1);
			f.commit({ [testFile(2)]: testText(2) }, "s2");
			const three = f.build(3, {
				[testFile(1)]: testText(1, "11"),
				[testFile(2)]: testText(2, "22"),
			});
			const before = f.preflight(3, three);
			expect(before.findings).toEqual([touched(1)]);
			expect(about(before.diagnostics)).toEqual([unbuilt(2)]);
			put(f.dir, ".odin/evidence/features/demo/S2-preflight.log", "{}");
			expect(f.preflight(3, three).findings).toEqual([touched(1), touched(2)]);
		},
		TIMEOUT,
	);
});

describe("an accepted slice with a higher number", () => {
	/** s2 built and accepted first, then s1 built altering s2's test, from `from`. */
	const inserted = (between = () => {}) => {
		const f = feature();
		f.commit({ [testFile(2)]: testText(2, "0") }, "s2's test as a draft");
		f.approve(1);
		f.approve(2);
		const two = f.build(2);
		f.accept(2, two.candidate);
		between(f);
		const one = f.build(1, { [testFile(2)]: testText(2, "22") });
		return { f, one };
	};

	it(
		"is guarded when --base is its commit, and told when --base does not hold it",
		() => {
			const { f, one } = inserted();
			expect(f.preflight(1, one).findings).toEqual([touched(2)]);
			const elsewhere = inserted(({ dir }) =>
				git(dir, "switch", "-q", "-c", "feat/side", "HEAD~1"),
			);
			const r = elsewhere.f.preflight(1, elsewhere.one);
			expect(r.earlierProofs).toEqual([]);
			expect(about(r.diagnostics)).toEqual([
				expect.stringMatching(
					/^slice \.odin\/.*\/02-s2\.md was accepted at [0-9a-f]{7}, which is not in the history of --base: its tests are not guarded$/,
				),
			]);
		},
		TIMEOUT,
	);

	it(
		"an amended commit, even one pruned away, is told, not silent",
		() => {
			const { f, one } = inserted(({ dir }) => {
				git(dir, "commit", "-q", "--amend", "-m", "s2 again");
				git(dir, "reflog", "expire", "--expire=now", "--all");
				git(dir, "gc", "-q", "--prune=now");
			});
			expect(about(f.preflight(1, one).diagnostics)).toEqual([
				expect.stringContaining("not in the history of --base"),
			]);
		},
		TIMEOUT,
	);

	it(
		"is still earlier after it is accepted again at a later commit",
		() => {
			const { f, one } = inserted();
			f.accept(2, f.commit({ "src/s2.js": "fixed\n" }, "s2 fixed"));
			expect(f.preflight(1, one).findings).toEqual([touched(2)]);
		},
		TIMEOUT,
	);

	it(
		"built but not accepted, its tests are said not to be guarded",
		() => {
			const f = feature();
			for (const n of [1, 2, 3]) f.approve(n);
			f.build(2);
			expect(about(f.preflight(1, f.build(1)).diagnostics)).toEqual([
				`slice ${SLICES}/02-s2.md is built but not accepted yet: its tests are not guarded`,
			]);
		},
		TIMEOUT,
	);

	it(
		"a contract reopened since is told, never read as approved",
		() => {
			const { f, one } = inserted();
			writeFileSync(f.path(2), sliceText(2).replace("does a thing", "differs"));
			expect(about(f.preflight(1, one).diagnostics)).toEqual([
				`earlier slice ${SLICES}/02-s2.md skipped (reopens)`,
			]);
		},
		TIMEOUT,
	);
});

describe("a lower slice keeps its protection", () => {
	/** s1 built and accepted, `rewrite(f)` the history, then s2 altering s1's test. */
	const after = (rewrite) => {
		const f = feature();
		f.approve(1);
		f.approve(2);
		f.accept(1, f.build(1).candidate);
		rewrite(f);
		return f.preflight(2, f.build(2, { [testFile(1)]: testText(1, "11") }));
	};

	it.each([
		[
			"a rebase",
			(f) => {
				git(f.dir, "switch", "-q", "main");
				f.commit({ "main.txt": "moved\n" }, "main");
				git(f.dir, "switch", "-q", "feat/demo");
				git(f.dir, "rebase", "-q", "main");
			},
		],
		[
			"a squash merge with the branch deleted",
			({ dir }) => {
				git(dir, "switch", "-q", "main");
				git(dir, "merge", "-q", "--squash", "feat/demo");
				git(dir, "commit", "-q", "-m", "squashed");
				git(dir, "branch", "-q", "-D", "feat/demo");
			},
		],
	])(
		"after %s of its accepted commit",
		(_name, rewrite) => {
			const r = after(rewrite);
			expect(r.findings).toEqual([touched(1)]);
			expect(about(r.diagnostics)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"fast lane: a built slice with no acceptance yet is guarded by its number",
		() => {
			const f = feature();
			f.approve(1);
			f.approve(2);
			f.build(1);
			const two = f.build(2, { [testFile(1)]: testText(1, "11") });
			expect(f.preflight(2, two).findings).toEqual([touched(1)]);
		},
		TIMEOUT,
	);

	it(
		"a fix round guards its own slice and the accepted ones after it",
		() => {
			const f = feature();
			f.approve(1);
			f.approve(2);
			f.accept(1, f.build(1).candidate);
			f.accept(2, f.build(2).candidate);
			appendFileSync(
				f.path(1),
				"\n#### Test Contract: fix1\n\n- **Behavior F1**: fixed.\n  - Test: `F1: fixed` -> `tests/fix.test.mjs`\n  - Expected red: not fixed\n",
			);
			const base = f.head();
			const candidate = f.commit(
				{
					"tests/fix.test.mjs": 'it("F1: fixed", () => {});\n',
					[testFile(1)]: testText(1, "11"),
					[testFile(2)]: testText(2, "22"),
				},
				"fix1",
			);
			const r = f.preflight(1, { base, candidate }, "fix1");
			expect(r.earlierProofs.map((p) => p.slice)).toEqual(["s1", "s2"]);
		},
		TIMEOUT,
	);
});

describe("a broken acceptance record", () => {
	it.each([1, 2, 3])(
		"of slice 0%i makes the preflight of 02 broken",
		(n) => {
			const f = feature();
			for (const slice of [1, 2, 3]) f.approve(slice);
			f.build(1);
			const two = f.build(2);
			const { path } = f.accept(n, two.candidate);
			writeFileSync(join(dirname(path), "accepted-x.json"), "{}");
			expect(() => f.preflight(2, two)).toThrow(
				new RegExp(`^slice .*/0${n}-s${n}\\.md: malformed acceptance record: `),
			);
		},
		TIMEOUT,
	);
});
