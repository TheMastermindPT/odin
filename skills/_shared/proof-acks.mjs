// proof-acks.mjs: what the written lines (proof-lines.mjs) make of the earlier tests a
// slice lost or touched (earlier-proofs.mjs finds them).
//
//   touched  a `- Touches` line naming the test acknowledges it.
//   lost     a `- Touches … <old> -> <new>` line makes it `touched` with its `new_test`,
//            when the new test is live at the candidate (found, not skipped, gated or
//            commented out), was no test of the files this slice changed at the base, and
//            stands for one lost test only. Else a `- Retires` line of the slice's
//            approved contract (approved-retirements.mjs) makes it `retired`. Else it
//            stays lost, and a diagnostic says why each line about it did not count.
//
// Touches lines come from the slice file's `## TDD Evidence (implement)` and the evidence
// files. When the lines of the current slice do not settle a test, those of the slices
// accepted between the base and the candidate do (slice-order.mjs `later`): an old
// preflight run again through a newer commit reads what that commit's slice wrote.
//
// A title is resolved against real tests, never by one blind split: a line names the
// longest title that is a test at the base, and a line that still reads more than one way
// counts for none.
//
// Importable: settleAltered, liveTest, recordedTouches.

import { readFileSync } from "node:fs";
import { approvedRetirements } from "./approved-retirements.mjs";
import { parseFences } from "./fences.mjs";
import { proofLines, renameReadings, titleReadings } from "./proof-lines.mjs";
import { evidenceSection } from "./slice-order.mjs";
import { isTest } from "./source-vocab.mjs";
import { locateTest } from "./test-ranges.mjs";
import { testIds } from "./test-titles.mjs";

/** The lines of the file at `path`, those inside a code fence blanked (fences.mjs), so a
    fenced example never counts. */
export const unfencedLines = (path) => {
	const text = readFileSync(path, "utf-8");
	const { fences, unterminated } = parseFences(text);
	const lines = text.split(/\r?\n/);
	const spans = fences.map((f) => [f.start, f.end]);
	if (unterminated) spans.push([unterminated.start, lines.length]);
	for (const [start, end] of spans) lines.fill("", start - 1, end);
	return lines;
};

/** The lines of a slice file's TDD Evidence, where its Touches lines are. */
export const recordedTouches = (path) =>
	evidenceSection(unfencedLines(path).join("\n")).map((line) => line.trim());

const testKey = (file, test) => JSON.stringify([file, test]);

// ---- which test a line names ----

/** True when `title` is a test of `file` at the base. */
const isAtBase = (ctx, file, title) => {
	const source = ctx.base.sourceOf(file) ?? "";
	return testIds(source, title, file).some(
		(id) => locateTest(source, id, file).found,
	);
};

/** True when `title` names the tracked test (a Python function names its node ids). */
const names = (ctx, { file, test }, title) =>
	title === test ||
	testIds(ctx.base.sourceOf(file) ?? "", title, file).includes(test);

/** True when the text of `line` names the tracked test: the longest title it may hold
    that is a real test. A diagnostic when a longer one wins over it. */
const namesTest = (ctx, tracked, { line, text }) => {
	const real = titleReadings(text).filter(
		(title) => names(ctx, tracked, title) || isAtBase(ctx, tracked.file, title),
	);
	const longest = real.at(-1);
	if (longest === undefined) return false;
	if (names(ctx, tracked, longest)) return true;
	if (real.some((title) => names(ctx, tracked, title)))
		ctx.diagnostics.add(
			`line names the longer test "${longest}", not "${tracked.test}": ${line}`,
		);
	return false;
};

/** True when `file` is how a line may name the tracked test's file: at the base, at the
    candidate, or as its contract wrote it. */
const namesFile = ({ tracked, change }, file) =>
	[tracked.file, tracked.written, change.path].includes(file);

/** True when the line `p` names the whole-file or titled test of `item`. */
const isAbout = (ctx, item, p) => {
	if (!namesFile(item, p.file)) return false;
	if (item.tracked.test === undefined) return p.text === undefined;
	return p.text !== undefined && namesTest(ctx, item.tracked, p);
};

// ---- a rename ----

/** The live test `title` names in the file `path` of `view`: `{ test }`, or `{ why }`. */
export const liveTest = (view, path, title) => {
	const source = view.sourceOf(path);
	if (source === null) return { why: `${path} cannot be read` };
	const found = testIds(source, title, path).map((test) => ({
		test,
		...locateTest(source, test, path),
	}));
	const [first] = found;
	if (found.length > 1)
		return {
			why: `"${title}" names ${found.length} tests in ${path}: ${found.map((f) => f.test).join(", ")}`,
		};
	if (!first.ok) return { why: `${path} cannot be scanned` };
	if (first.commented)
		return { why: `"${title}" is only in a comment in ${path}` };
	if (!first.found) return { why: `no test "${title}" in ${path}` };
	if (first.skipped)
		return { why: `"${title}" is skipped or gated in ${path}` };
	return { test: first.test };
};

/** The file the renamed test must be in, when the line names `file`: the candidate's path
    of the tracked file, or for a file git reads as deleted the changed file the line
    names. Null when there is none. */
const renamedFile = (ctx, { change }, file) => {
	if (change.status !== "D") return change.path;
	return ctx.candidate.changed.has(file) && ctx.candidate.tree.has(file)
		? file
		: null;
};

/** Where `test` was already a test at the base: the tracked file or any test file the
    slice changed (a test moved between files is an old test), or undefined. */
const oldHome = (ctx, tracked, test) =>
	[...new Set([tracked.file, ...ctx.base.changed])].find(
		(file) =>
			ctx.base.tree.has(file) && isTest(file) && isAtBase(ctx, file, test),
	);

/** Whether `to` qualifies as the new title of the lost test: `{ path, test }` or
    `{ why }`. */
const renameTarget = (ctx, item, file, to) => {
	const path = renamedFile(ctx, item, file);
	if (path === null)
		return { why: `${file} is deleted: name the file the new test is in` };
	if (!isTest(path)) return { why: `${path} is not a test file` };
	const live = liveTest(ctx.candidate, path, to);
	if (live.why) return live;
	const old = oldHome(ctx, item.tracked, to);
	if (old !== undefined)
		return { why: `"${to}" was already a test at the base, in ${old}` };
	return { path, test: live.test };
};

/** True when a rename line's file is one the lost test may be named by: its own, or any
    file when its own is deleted (renamedFile checks that one). */
const mayRename = (item, file) =>
	namesFile(item, file) || item.change.status === "D";

/** What the line `p` claims for the lost test of `item`: [] when it renames another test,
    else one `{ line, path, test }`, `{ line, why }` or `{ line, unclear }`. */
const renameClaims = (ctx, item, p) => {
	if (p.text === undefined || !mayRename(item, p.file)) return [];
	const targets = renameReadings(p.text)
		.filter(({ from }) => names(ctx, item.tracked, from))
		.map(({ to }) => renameTarget(ctx, item, p.file, to));
	if (targets.length === 0) return [];
	const good = targets.filter((t) => t.why === undefined);
	if (good.length > 1) return [{ line: p.line, unclear: true }];
	return [{ line: p.line, ...(good[0] ?? targets[0]) }];
};

// ---- the Touches lines ----

const isValid = (claim) => claim.why === undefined;

/** The claims of `lines` for the altered test of `item`. */
const claimsIn = (ctx, item, lines) =>
	lines
		.flatMap((line) => proofLines(line, "Touches", item.tracked.names))
		.flatMap((p) => {
			if (item.state.state === "touched")
				return isAbout(ctx, item, p) ? [{ line: p.line }] : [];
			return item.tracked.test === undefined ? [] : renameClaims(ctx, item, p);
		});

/** The claims of the current slice's lines, with those of the later slices when none of
    them is valid. */
const claimsOf = (ctx, item) => {
	const own = claimsIn(ctx, item, ctx.touches);
	if (own.some(isValid)) return own;
	return [
		...own,
		...ctx
			.later()
			.flatMap(({ path }) => claimsIn(ctx, item, recordedTouches(path))),
	];
};

/** The keys of `pairs` (`[key, value]`) that hold more than one distinct value. */
const shared = (pairs) => {
	const values = new Map();
	for (const [key, value] of pairs)
		values.set(key, (values.get(key) ?? new Set()).add(value));
	return new Set([...values].filter(([, v]) => v.size > 1).map(([key]) => key));
};

const targetOf = ({ path, test }) => testKey(path, test);

/** Why a valid claim still does not count: `unclear` holds the lines that read more than
    one way, `taken` the new tests that several lost ones claim. */
const conflicts = (judged) => {
	const valid = judged.flatMap(({ item, claims }) =>
		claims.filter(isValid).map((claim) => ({
			claim,
			key: testKey(item.tracked.file, item.tracked.test),
		})),
	);
	const unclear = shared(valid.map(({ claim, key }) => [claim.line, key]));
	for (const { claim } of valid) if (claim.unclear) unclear.add(claim.line);
	const renames = valid.filter(({ claim }) => claim.test !== undefined);
	return {
		unclear,
		taken: shared(renames.map(({ claim, key }) => [targetOf(claim), key])),
	};
};

/** Why `claim` does not count, as a diagnostic, or null when it does. */
const refusal = (claim, { unclear, taken }) => {
	const { line, why, path, test } = claim;
	if (unclear.has(line))
		return `line reads more than one way, so it counts for none: ${line}`;
	if (why !== undefined) return `rename does not count (${why}): ${line}`;
	return test !== undefined && taken.has(targetOf(claim))
		? `rename does not count (several earlier tests name the one new test ${path} :: ${test}): ${line}`
		: null;
};

/** A diagnostic for a rename no later preflight will find: they read slice files only. */
const noteEvidenceOnly = (ctx, { line, test }) => {
	if (test !== undefined && ctx.evidenceOnly.has(line))
		ctx.diagnostics.add(
			`rename is only in an evidence file, which later preflights do not read (add it to \`## TDD Evidence (implement)\`): ${line}`,
		);
};

/** The state a claim that counts gives the altered test. */
const claimedState = ({ tracked, state }, { path, test }) => {
	if (test === undefined) return { ...state, acknowledged: true };
	return {
		state: "touched",
		...(path === tracked.file ? {} : { new_file: path }),
		new_test: test,
		acknowledged: true,
	};
};

/** The state of one altered test after its Touches lines, with a diagnostic for each line
    that does not count when none does. */
const afterClaims = (ctx, { item, claims }, conflict) => {
	const counted = claims.find((claim) => refusal(claim, conflict) === null);
	if (counted) {
		noteEvidenceOnly(ctx, counted);
		return claimedState(item, counted);
	}
	for (const claim of claims) ctx.diagnostics.add(refusal(claim, conflict));
	return item.state.state === "touched"
		? { ...item.state, acknowledged: false }
		: item.state;
};

// ---- the Retires lines ----

/** True when one of the approved `lines` retires the lost test of `item`. */
const isRetiredBy = (ctx, item, lines) =>
	lines.some((line) =>
		proofLines(line, "Retires", item.tracked.names).some((p) =>
			isAbout(ctx, item, p),
		),
	);

const RETIRED = { state: "retired", acknowledged: true };

/** The current slice's approved retirement lines, with a diagnostic for each written one
    that does not count and for an approval with no human answer on record. */
const ownRetirements = (ctx) => {
	const approved = approvedRetirements(ctx.artifact);
	if (approved.problem)
		for (const line of ctx.written.contract)
			ctx.diagnostics.add(
				`retirement does not count (${approved.problem}): ${line}`,
			);
	if (approved.unrecorded && approved.lines.length > 0)
		ctx.diagnostics.add(
			"the approval that names a retirement has no human answer on record: confirm the developer gave it",
		);
	return approved.lines;
};

/** A diagnostic for each approved line that names no test of an earlier slice: a lost
    test beside it may be the one it meant. */
const noteUnmatched = (ctx, lines) => {
	const whole = (tracked) => ({ tracked, change: { path: tracked.file } });
	for (const line of lines)
		if (!ctx.tests.some((t) => isRetiredBy(ctx, whole(t), [line])))
			ctx.diagnostics.add(
				`retirement names no test of an earlier slice: ${line}`,
			);
};

/** The approved retirement lines of the later slice `by`, with a diagnostic when its
    approval no longer holds. */
const laterRetirements = (ctx, by) => {
	const { lines, problem } = approvedRetirements(by.path);
	if (problem)
		ctx.diagnostics.add(
			`retirements of the later slice ${by.shown} do not count (${problem})`,
		);
	return lines;
};

/** The state of a lost test after the approved retirements of the later slices. */
const afterLater = (ctx, item) => {
	const by = ctx
		.later()
		.find((slice) => isRetiredBy(ctx, item, laterRetirements(ctx, slice)));
	if (by === undefined) return item.state;
	ctx.diagnostics.add(
		`earlier proof retired by the later slice ${by.shown}: ${item.tracked.slice} ${item.tracked.file} :: ${item.tracked.test ?? "(whole file)"}`,
	);
	return RETIRED;
};

/** `states` with each lost test that an approved contract retires made `retired`. */
const afterRetirements = (ctx, altered, states) => {
	if (!states.some((s) => s.state === "lost")) return states;
	const lines = ownRetirements(ctx);
	const settled = states.map((state, i) => {
		if (state.state !== "lost") return state;
		const item = altered[i];
		return isRetiredBy(ctx, item, lines) ? RETIRED : afterLater(ctx, item);
	});
	if (settled.some((s) => s.state === "lost")) noteUnmatched(ctx, lines);
	return settled;
};

/** The state of each altered earlier test (`{ tracked, change, state }`) once the written
    lines are read, in order: `touched` with `acknowledged`, `retired` or `lost` (see the
    header). `ctx` is earlier-proofs.mjs's. Throws when an approval it needs cannot be
    told. */
export const settleAltered = (ctx, altered) => {
	const judged = altered.map((item) => ({ item, claims: claimsOf(ctx, item) }));
	const conflict = conflicts(judged);
	return afterRetirements(
		ctx,
		altered,
		judged.map((j) => afterClaims(ctx, j, conflict)),
	);
};
