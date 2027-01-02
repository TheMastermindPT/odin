// earlier-proofs.mjs — cross-slice proof invalidation, part of the slice preflight: does
// this slice's diff alter a test an earlier approved slice of the same feature proved
// itself with?
//
// Owners: the earlier slice files slice-order.mjs finds: a lower number, or accepted at a
// commit --base holds.
//
// What an owner tracks, read at the base: each Test line's tests; for a behavior with no
// Test line, the titles starting with its ID in the test files its slice file names (only
// there, so one slice's `B1` never meets another's); else a diagnostic. A path missing at
// the base is followed through the base's renames (one `git log -M --diff-filter=R` per
// call, replayed oldest first) to the file the base holds, with a diagnostic; a path
// with no such rename keeps `already absent at base`, and a history git cannot read is
// a diagnostic of its own.
//
// A test a later slice renamed or retired before the base is followed to what it is there
// (proof-lineage.mjs); one the base does not hold is a diagnostic, never lost again.
//
// What the diff made of each one is proof-state.mjs's to say: `lost` or `touched`. What the
// slices wrote then settles it (proof-lineage.mjs): a `- Touches` line acknowledges a
// touched test, or a lost one whose new title it names and the candidate runs; a
// `- Retires` line of the approved contract makes a lost one `retired`. `<slice-id>` there
// is the earlier slice's Test Contract id or its file name (`02-s2`, or `s2` after the
// number). Each touched test carries `rerun`: the plain runner command that runs it green
// at the candidate (runners.mjs picks the runner).
//
// Importable: earlierProofs; rerunCommand (that plain green command for any test, which
// the preflight's refactor pins reuse); testFilesNamed.

import { readFileSync } from "node:fs";
import { posix } from "node:path";
import {
	alteredState,
	openStep,
	pathAfter,
	shownIn,
	testKey,
} from "./proof-state.mjs";
import { lastName } from "./rename-history.mjs";
import {
	computedHint,
	idsIn,
	resolveTestPath,
	titlesIn,
} from "./repo-view.mjs";
import { runnerFor } from "./runners.mjs";
import { shellLine } from "./shell-word.mjs";
import { sliceNames } from "./slice-order.mjs";
import { isTest } from "./source-vocab.mjs";
import { contractSections, parseTestContract } from "./test-contract.mjs";
import { isPython, isTitledBy } from "./test-titles.mjs";
import { titlePattern } from "./title-pattern.mjs";

// ---- what an owner tracks ----

const PATH_TOKEN = /[\w.@~+/-]+\.[A-Za-z0-9]+/g;

/** The test files a slice file names anywhere in its text. */
const namedTestFiles = (text) => [
	...new Set((text.match(PATH_TOKEN) ?? []).filter((p) => isTest(p))),
];

/** Every test file the slice files at `paths` name, as written: all a preflight's
    contracts and earlier proofs can ask about beyond the files the slice changed. */
export const testFilesNamed = (paths) => [
	...new Set(
		paths.flatMap((path) => namedTestFiles(readFileSync(path, "utf-8"))),
	),
];

/** A written path without `./`, with `/`. */
const plain = (path) => path.replaceAll("\\", "/").replace(/^\.\//, "");

/** The base path the contract path `written` was renamed to (rename-history.mjs); null when
    there is none, or when the history cannot be read (a diagnostic). */
const renamedTo = (ctx, written) => {
	const history = ctx.renames();
	if (history.error) {
		ctx.diagnostics.add(
			`earlier proof rename history cannot be read: ${history.error}`,
		);
		return null;
	}
	return lastName(history, ctx.base.tree, written);
};

/** A contract path missing at the base: the file it was renamed to, with a diagnostic,
    else the absent diagnostic. */
const missingAtBase = (ctx, label, written) => {
	const renamed = renamedTo(ctx, written);
	if (renamed === null)
		return {
			diagnostic: `earlier proof already absent at base: ${label} ${written}`,
		};
	return {
		path: renamed,
		diagnostic: `earlier proof followed rename: ${written} → ${renamed}`,
	};
};

/** `path` resolved at the base (following a rename), or a diagnostic. */
const atBase = (ctx, label, written) => {
	const where = resolveTestPath(ctx.base, written);
	// A file of that very path that is gone is never another one whose path ends alike.
	const isOther = where.path !== undefined && where.path !== plain(written);
	if (isOther && ctx.renames().everHeld?.(plain(written)))
		return missingAtBase(ctx, label, written);
	if (where.missing) return missingAtBase(ctx, label, written);
	if (where.ambiguous)
		return {
			diagnostic: `earlier proof path ambiguous at base: ${label} ${written} (${where.ambiguous.join(", ")})`,
		};
	return { path: where.path };
};

/** Whether `file` is where the contract path `written` is, or was before it was renamed. */
const isFileOf = (written, path) => (file) =>
	file === path ||
	file === plain(written) ||
	file.endsWith(`/${plain(written)}`);

const lastPart = (id) => id.split("::").at(-1);

/** Whether the test id `test` in `file` is the contract's `title`: the same one, or a method
    of a bare Python function name; a name a line wrote (`isWritten`) may be bare too. */
const isTitleOf = (title, { file, test, isWritten = false }) => {
	if (test === title) return true;
	const isTitled = test !== undefined && title !== undefined;
	if (!isTitled || !isPython(file)) return false;
	return isWritten
		? lastPart(test) === title || lastPart(title) === test
		: lastPart(test) === title;
};

/** The tests of an owner at the base after the slices before it (proof-lineage.mjs): `seeds`
    found there at `where` (atBase's), and `isWanted`. A path gone from the base is told
    only when no line says what became of its tests. */
const followed = (ctx, owner, { where, seeds, isWanted }) => {
	const past = ctx.lineage.follow(owner, seeds, isWanted);
	const isExplained = where.path === undefined && past.followed;
	if (where.diagnostic && !isExplained) ctx.diagnostics.add(where.diagnostic);
	return past.tests.map((test) => ({ ...owner, ...test }));
};

/** The test ids `title` names in the base file `path` (the title itself when there is
    none). */
const idsAtBase = (ctx, path, title) =>
	path === undefined ? [title] : idsIn(ctx.base, path, title);

/** One contract test of an earlier slice as tracked tests (one per pytest node id). */
const trackedTests = (ctx, owner, { path: written, title }) => {
	const where = atBase(ctx, owner.slice, written);
	const { path } = where;
	const ids = title === undefined ? [undefined] : idsAtBase(ctx, path, title);
	const seeds =
		path === undefined
			? []
			: ids.map((test) =>
					test === undefined ? { file: path } : { file: path, test },
				);
	const isFile = isFileOf(written, path);
	return followed(ctx, owner, {
		where,
		seeds,
		isWanted: (test) => isFile(test.file) && isTitleOf(title, test),
	});
};

/** The tests of a behavior with no Test line: titled by its ID in the file `written`. */
const testsByIdIn = (ctx, owner, b, written) => {
	const where = atBase(ctx, owner.slice, written);
	const { path } = where;
	const seeds = (path === undefined ? [] : titlesIn(ctx.base, path, b.id))
		.flatMap((title) => idsIn(ctx.base, path, title))
		.map((test) => ({ file: path, test }));
	const isFile = isFileOf(written, path);
	const isOfId = ({ file, test }) =>
		test !== undefined && isTitledBy(test, b.id, file);
	return followed(ctx, owner, {
		where,
		seeds,
		isWanted: (test) => isFile(test.file) && isOfId(test),
	});
};

const behaviorTests = (ctx, owner, b, files) => {
	if (b.hasTest)
		return b.tests.flatMap((test) => trackedTests(ctx, owner, test));
	if (files.length === 0)
		ctx.diagnostics.add(
			`earlier proof for ${owner.slice} (${b.id}) has no named test file to track`,
		);
	return files.flatMap((written) => testsByIdIn(ctx, owner, b, written));
};

/** Every test the earlier slice file at `path` proves, with the ids that name it. */
const ownedTests = (ctx, path) => {
	const text = readFileSync(path, "utf-8");
	const files = namedTestFiles(text);
	const ids = contractSections(text)
		.map((s) => s.id)
		.filter((id) => !(path === ctx.artifact && id === ctx.slice));
	return ids.flatMap((id) => {
		const owner = { slice: id, names: sliceNames(id, path) };
		return parseTestContract(text, id).behaviors.flatMap((b) =>
			behaviorTests(ctx, owner, b, files),
		);
	});
};

// ---- what became of an altered test ----

/** What the tests of a file ast-grep cannot read on a side owe, told. */
const OWES = {
	base: "so each of its tests owes a Touches line or a recorded green run (that run also with the line when a condition may skip the test, or a call Odin does not know has its title)",
	candidate:
		"so each of its tests owes a recorded green run on the candidate, also with a Touches line; one renamed there needs that line to name its new title (`<old> -> <new>`), and owes the run of the new one",
};

/** The tests of `ctx.tests` the diff altered: `[{ tracked, state, isUnseen }]`, with a
    diagnostic for one that cannot be judged; `isUnseen` when ast-grep cannot read its file
    on a side, or the base has its title in a call Odin does not know. */
const alteredTests = (ctx) =>
	ctx.tests.flatMap((tracked) => {
		const said = alteredState(ctx.step, tracked);
		if (said === null) return [];
		const { note: written, unscanned, isOutside = false, ...state } = said;
		const note = isOutside
			? "is titled in a call Odin does not know at base, so only a recorded green run or a Touches line can settle it"
			: written;
		if (note)
			ctx.diagnostics.add(
				`earlier proof ${note}: ${tracked.slice} ${tracked.file} :: ${tracked.test}`,
			);
		const isUnread = unscanned !== undefined && !isPython(tracked.file);
		if (unscanned)
			ctx.diagnostics.add(
				`earlier proof file cannot be scanned at ${unscanned}, ${isUnread ? OWES[unscanned] : "read as touched whole"}: ${tracked.file}`,
			);
		return written ? [] : [{ tracked, state, isUnseen: isUnread || isOutside }];
	});

/** The test a touched one is at the candidate, when only a green run there can tell that it
    still runs; undefined for any other. The candidate alone decides, whatever a Touches
    line says (proof-state.mjs shownIn); one it shows live owes the run only when the base
    did not show it and no line acknowledges it. */
const owedRun = (ctx, { tracked, isUnseen, entry }) => {
	const path = entry.new_file ?? pathAfter(ctx.step, tracked.file);
	const title = entry.new_test ?? tracked.test;
	const isTitled = title !== undefined && !isPython(path);
	if (entry.state !== "touched" || !isTitled) return undefined;
	const isLive = shownIn(ctx.step.candidate, path, title) === "live";
	const isOpen = isUnseen && !entry.acknowledged;
	return isOpen || !isLive ? { path, title } : undefined;
};

/** The state of a lost test a line settles (`end`, proof-lineage.mjs settleLost). */
const settledState = (ctx, tracked, { retired, test, hops, isCovered }) => {
	const last = hops.at(-1);
	if (retired) {
		if (last.by)
			ctx.diagnostics.add(
				`earlier proof retired by the later slice ${last.by.shown}: ${describeTest({ ...tracked, test: tracked.test ?? "(whole file)" })}`,
			);
		return { state: "retired", acknowledged: true };
	}
	for (const { line, by } of hops)
		if (!by && ctx.lineage.isEvidenceOnly(line))
			ctx.diagnostics.add(
				`rename is only in an evidence file, which later preflights do not read (add it to \`## TDD Evidence (implement)\`): ${line}`,
			);
	return {
		state: "touched",
		...(test.file === tracked.file ? {} : { new_file: test.file }),
		new_test: test.test,
		acknowledged: isCovered,
	};
};

/** The state of an altered test once the written lines are read: `touched` with
    `acknowledged`, `retired`, or `lost`. */
const afterLines = (ctx, { tracked, state }) => {
	const { slice: _slice, names, ...test } = tracked;
	if (state.state === "touched")
		return { ...state, acknowledged: ctx.lineage.isAcknowledged(test, names) };
	const end = ctx.lineage.settleLost(test, names);
	if (end === null) return state;
	const settled = settledState(ctx, tracked, end);
	if (!settled.acknowledged)
		ctx.diagnostics.add(
			`earlier proof renamed, then changed with no reason of its own (each slice that changes it writes a Touches line): ${describeTest(tracked)}`,
		);
	return settled;
};

// ---- rerun ----

const RERUN = {
	vitest: (path, test, config) => [
		"vitest",
		"run",
		...(config === undefined ? [] : ["--config", config]),
		path,
		...(test === undefined ? [] : ["-t", titlePattern(test)]),
	],
	playwright: (path, test, config) => [
		"playwright",
		"test",
		...(config === undefined ? [] : ["-c", config]),
		path,
		...(test === undefined ? [] : ["-g", titlePattern(test, { each: false })]),
	],
	// Jest's `-t` takes a pattern of the test's full name; its it.each placeholders are
	// vitest's.
	jest: (path, test) => [
		"jest",
		"--runTestsByPath",
		path,
		...(test === undefined ? [] : ["-t", titlePattern(test)]),
	],
	pytest: (path, test) => [
		"pytest",
		test === undefined ? path : `${path}::${test}`,
	],
};

/** The plain command that runs the test `test` (the whole file when undefined) of the file
    at `path` (from the repository root `root`) green: `{ command, diagnostic? }`, the
    runner chosen by runners.mjs, vitest named with a diagnostic when it is ambiguous. */
export const rerunCommand = (root, config, path, test) => {
	const chosen = runnerFor(root, path, { config });
	const { runner = "vitest", folder = "" } = chosen;
	const words = RERUN[runner](
		folder ? posix.relative(folder, path) : path,
		test,
		chosen.config,
	);
	const command = folder
		? `${shellLine(["cd", folder])} && ${shellLine(words)}`
		: shellLine(words);
	return chosen.ambiguous
		? {
				command,
				diagnostic: `rerun runner ambiguous: ${chosen.ambiguous}; the rerun names vitest`,
			}
		: { command };
};

/** The plain command that runs the touched test green at the candidate. */
const rerunOf = (ctx, path, test) => {
	const { command, diagnostic } = rerunCommand(
		ctx.root,
		ctx.config,
		path,
		test,
	);
	if (diagnostic) ctx.diagnostics.add(diagnostic);
	return command;
};

const describeTest = ({ slice, file, test }) =>
	test === undefined ? `${slice} ${file}` : `${slice} ${file} :: ${test}`;

/** The reported entry for a tracked test in its settled `state`. */
const entryOf = (ctx, tracked, state) => {
	const entry = { slice: tracked.slice, file: tracked.file };
	if (tracked.test !== undefined) entry.test = tracked.test;
	Object.assign(entry, state);
	if (state.state === "touched")
		entry.rerun = rerunOf(
			ctx,
			entry.new_file ?? tracked.file,
			entry.new_test ?? tracked.test,
		);
	return entry;
};

/** Why the touched `tracked` test is a finding: no line names it, or one does that was not
    written for this change. */
const unsaid = (ctx, { names, file, test }) => {
	const shown = ctx.lineage.unheardIn({ file, test }, names);
	return shown === undefined
		? "no Touches line"
		: `a Touches line in ${shown} names it, but the change is outside the commits that slice is known to be built in`;
};

const findingOf = (ctx, { tracked, entry }) => {
	if (entry.state === "lost") {
		const hint =
			entry.test === undefined
				? ""
				: computedHint(ctx.step.candidate, [pathAfter(ctx.step, entry.file)]);
		return `earlier-proof-lost: ${describeTest(entry)}${hint}`;
	}
	return entry.acknowledged
		? null
		: `earlier-proof-touched: ${describeTest(entry)} (${unsaid(ctx, tracked)})`;
};

const unique = (tests) => {
	const seen = new Set();
	return tests.filter((t) => {
		const key = `${t.slice} ${testKey(t)}`;
		return seen.has(key) ? false : seen.add(key);
	});
};

/** The cross-slice check of one preflight call: `{ entries, owed, findings, diagnostics,
    acknowledged }` (`owed` the tests, `{ path, title }`, in a file ast-grep cannot read
    that owe a recorded green run, no finding (owedRun); the count of acknowledged touches, renames and retirements, which make
    the outcome partial). `order` is slice-order.mjs's earlierSlices, `views` the
    preflight's views of the base and candidate trees, `lineage` proof-lineage.mjs's and
    `renames()` the base's rename history (rename-history.mjs), read when first asked. Throws
    on a broken call (an approval or an acceptance that cannot be told). */
export const earlierProofs = ({
	root,
	base,
	candidate,
	artifact,
	slice,
	config,
	views,
	order,
	lineage,
	renames,
}) => {
	const { owners } = order;
	const ctx = {
		root,
		config,
		artifact,
		slice,
		lineage,
		base: views.base,
		step: openStep({ root, base, candidate, views }),
		renames,
		diagnostics: lineage.diagnostics,
	};
	for (const d of order.diagnostics) ctx.diagnostics.add(d);
	if (owners.length === 0)
		return {
			entries: [],
			owed: [],
			findings: [],
			diagnostics: [...ctx.diagnostics],
			acknowledged: 0,
		};
	ctx.tests = unique(owners.flatMap((path) => ownedTests(ctx, path)));
	lineage.readOwn();
	const altered = alteredTests(ctx).map((item) => ({
		...item,
		entry: entryOf(ctx, item.tracked, afterLines(ctx, item)),
	}));
	// Unseen and not acknowledged is no finding: the run it owes settles it.
	const judged = altered.filter(
		({ isUnseen, entry }) => !isUnseen || entry.acknowledged,
	);
	const entries = judged.map(({ entry }) => entry);
	if (entries.some((e) => e.state === "lost"))
		lineage.noteLost(ctx.tests.map(({ file, test }) => ({ file, test })));
	return {
		entries,
		owed: altered.map((item) => owedRun(ctx, item)).filter(Boolean),
		findings: judged.map((item) => findingOf(ctx, item)).filter(Boolean),
		diagnostics: [...ctx.diagnostics],
		acknowledged: entries.filter((e) => e.acknowledged).length,
	};
};
