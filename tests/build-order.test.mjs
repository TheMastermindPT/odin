// tests/build-order.test.mjs: slices built in another order than they were accepted in. A
// Touches line counts for a change in the commits its slice was built in, told by their
// `Odin-Slice:` trailers or by its kept preflight, also when a slice built after it was
// accepted first; never for a commit of another slice or an unmarked one. Real temporary git
// repositories, approvals and acceptances.

import { afterEach, describe, expect, it } from "vitest";
import {
	clean,
	FILE,
	feature,
	jsTest,
	KEEPS_A,
	KEEPS_B,
	NEW_A,
	OWN,
	OWN_LINE,
	S2_LINES,
	SLICES,
	sliceText,
} from "./helpers/earlier-slices.mjs";
import { git } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
afterEach(clean);

/** The file of s2's two tests, the first with `value` in its text. */
const text = (value, title = KEEPS_A) =>
	`${jsTest(title, value)}\n${jsTest(KEEPS_B, 2)}`;
const LINE = `- Touches s2: ${FILE} :: ${KEEPS_A} -- on purpose`;
const RENAMES = `- Touches s2: ${FILE} :: ${KEEPS_A} -> ${NEW_A} -- on purpose`;

/** Commits `files` as slice `n`, with the trailers of the slices `marks`. */
const make = (f, n, files, marks = [n]) => {
	const range = f.build(n, files);
	if (marks.length === 0) return range;
	const trailers = marks.map((m) => `Odin-Slice: demo/s${m}`).join("\n");
	git(f.dir, "commit", "-q", "--amend", "-m", `s${n}`, "-m", trailers);
	return { ...range, candidate: f.head() };
};

/** s2 and s3 built and accepted, then `work(f)`, then s5 built and accepted, one more
    commit, and s4 accepted there; with `marks` empty, s3 and s5 have no trailer. `check(n)` is the preflight of s3 or s5 through a fix
    that came last. */
const history = ({ work, five = {}, marks, loose = {} }) => {
	const f = feature();
	f.approve(2, sliceText(2, S2_LINES));
	f.accept(2, make(f, 2, { [FILE]: text(1) }).candidate);
	for (const n of [3, 4, 5]) f.approve(n, sliceText(n, OWN_LINE(n)));
	const ranges = { 3: make(f, 3, OWN(3), marks && []) };
	f.accept(3, ranges[3].candidate);
	work(f);
	ranges[5] = make(f, 5, { ...OWN(5), ...five }, marks);
	f.accept(5, ranges[5].candidate);
	f.accept(4, make(f, 9, { "src/more.mjs": "more\n", ...loose }, []).candidate);
	const { candidate } = make(f, 9, { "src/s3.mjs": "fixed\n" }, []);
	const check = (n) => f.preflight(n, { base: ranges[n].base, candidate });
	return { f, check };
};

/** s4 built with `files`. */
const four =
	(files = { [FILE]: text(7) }, { marks, log = false } = {}) =>
	(f) => {
		const range = make(f, 4, { ...OWN(4), ...files }, marks);
		if (log) f.log(4, range);
	};

const statesOf = (r) =>
	r.earlierProofs.map((p) => [p.new_test ?? p.test, p.state, p.acknowledged]);
const SETTLED = [[KEEPS_A, "touched", true]];
const OPEN = [[KEEPS_A, "touched", false]];

describe("a Touches line of a slice accepted after one that was built later", () => {
	it.each([
		["trailer", {}],
		["kept preflight", { marks: [], log: true }],
	])(
		"counts for the change in the commits its %s tells",
		(_name, told) => {
			const marks = told.log ? [] : undefined;
			const { f, check } = history({ work: four(undefined, told), marks });
			f.note(4, LINE);
			const r = check(3);
			expect(statesOf(r)).toEqual(SETTLED);
			expect(r.findings).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"counts for a rename, and for a change of it in the next commit of the slice",
		() => {
			const work = (f) => {
				four({ [FILE]: text(1, NEW_A) })(f);
				four({ [FILE]: text(7, NEW_A) })(f);
			};
			const { f, check } = history({ work });
			f.note(4, RENAMES);
			expect(statesOf(check(3))).toEqual([[NEW_A, "touched", true]]);
		},
		TIMEOUT,
	);

	it(
		"counts beside the line of the slice that changed the test after it",
		() => {
			const { f, check } = history({
				work: four(),
				five: { [FILE]: text(8) },
			});
			f.note(4, LINE);
			expect(statesOf(check(3))).toEqual(OPEN);
			f.note(5, LINE);
			expect(statesOf(check(3))).toEqual(SETTLED);
		},
		TIMEOUT,
	);

	it(
		"counts in the preflight of its own slice, run again",
		() => {
			const { f, check } = history({ work: four() });
			f.note(4, LINE);
			const base = git(f.dir, "rev-parse", "HEAD~4");
			expect(statesOf(f.preflight(4, { base, candidate: f.head() }))).toEqual(
				SETTLED,
			);
			expect(statesOf(check(5))).toEqual([]);
		},
		TIMEOUT,
	);
});

describe("a Touches line never counts for a commit that is not its slice's", () => {
	const seven = { [FILE]: text(7) };

	it.each([
		["the slice accepted first made", { work: four({}), five: seven }],
		["is unmarked", { work: four(undefined, { marks: [] }) }],
		["names two slices", { work: four(undefined, { marks: [4, 5] }) }],
		[
			"is unmarked and in its kept preflight, on a branch with trailers",
			{ work: four(undefined, { marks: [], log: true }) },
		],
	])(
		"one that %s",
		(_name, given) => {
			const { f, check } = history(given);
			f.note(4, LINE);
			const r = check(3);
			expect(statesOf(r)).toEqual(OPEN);
			expect(r.findings).toEqual([
				`earlier-proof-touched: s2 ${FILE} :: ${KEEPS_A} (a Touches line in ${SLICES}/04-s4.md names it, but the change is outside the commits that slice is known to be built in)`,
			]);
		},
		TIMEOUT,
	);

	it(
		"one of a slice whose change the line of the slice around it would cover",
		() => {
			const { f, check } = history({ work: four() });
			f.note(5, LINE);
			expect(statesOf(check(3))).toEqual(OPEN);
		},
		TIMEOUT,
	);

	it.each([
		["at the commit another slice was accepted at", 0],
		["after its slice was accepted", 1],
	])(
		"a kept preflight %s tells no work of the slice",
		(_name, late) => {
			const { f, check } = history({
				work: four({}, { marks: [] }),
				marks: [],
				five: late ? {} : seven,
			});
			f.note(4, LINE);
			const base = git(f.dir, "rev-parse", "HEAD~3");
			if (late) make(f, 9, seven, []);
			const candidate = git(f.dir, "rev-parse", late ? "HEAD" : "HEAD~2");
			f.log(4, { base, candidate });
			const r = late
				? f.preflight(3, {
						base: git(f.dir, "rev-parse", "HEAD~5"),
						candidate,
					})
				: check(3);
			expect(statesOf(r)).toEqual(OPEN);
		},
		TIMEOUT,
	);

	it(
		"with no line at all the finding says so",
		() => {
			const { check } = history({ work: four() });
			expect(check(3).findings).toEqual([
				`earlier-proof-touched: s2 ${FILE} :: ${KEEPS_A} (no Touches line)`,
			]);
		},
		TIMEOUT,
	);
});
