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
// Judged on a separate `git diff --raw -M` (the preflight's own diff has no renames): a
// deleted file, one renamed to a path that is not a test file, a title gone or commented
// out, or a test skipped harder than at the base (live to gated or skipped, gated to
// skipped outright; test-ranges.mjs tells the kind) is `lost`; a test whose text
// changed (a hunk on its base lines, then its text compared, so a test that only moved
// is not) is `touched`, as is any change to a whole-file test. A JS/TS file that cannot
// be scanned is read as touched whole, with a diagnostic. What the slice wrote then
// settles each one (proof-acks.mjs): a `- Touches` line acknowledges a touched test, or a
// lost one whose new title it names and the candidate runs; a `- Retires` line of the
// approved contract makes a lost one `retired`. `<slice-id>` there is the earlier slice's
// Test Contract id or its file name (`02-s2`, or `s2` after the number). Each touched test
// carries `rerun`: the plain runner command that runs it green at the candidate
// (runners.mjs picks the runner).
//
// A test a later slice renamed before the base is followed to its new title
// (past-renames.mjs); one the base no longer holds is a diagnostic, never lost again.
//
// Importable: earlierProofs; rerunCommand (that plain green command for any test, which
// the preflight's refactor pins reuse).

import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { posix, resolve } from "node:path";
import { writtenRetirements } from "./approved-retirements.mjs";
import { followedRenames } from "./past-renames.mjs";
import {
	recordedTouches,
	settleAltered,
	unfencedLines,
} from "./proof-acks.mjs";
import { isRetirement } from "./proof-lines.mjs";
import { lastName, renameHistory } from "./rename-history.mjs";
import { runnerFor } from "./runners.mjs";
import { shellLine } from "./shell-word.mjs";
import { once, sliceNames } from "./slice-order.mjs";
import { isTest } from "./source-vocab.mjs";
import { contractSections, parseTestContract } from "./test-contract.mjs";
import { locateTest } from "./test-ranges.mjs";
import { escapeRegExp, testIds, titlesStartingWith } from "./test-titles.mjs";

const git = (root, args) => {
	const res = spawnSync("git", args, { cwd: root, encoding: "utf-8" });
	if (res.status !== 0)
		throw new Error(
			`git ${args[0]} failed: ${res.stderr.trim().split("\n")[0]}`,
		);
	return res.stdout;
};

// ---- what an owner tracks ----

const PATH_TOKEN = /[\w.@~+/-]+\.[A-Za-z0-9]+/g;

/** The test files a slice file names anywhere in its text. */
const namedTestFiles = (text) => [
	...new Set((text.match(PATH_TOKEN) ?? []).filter((p) => isTest(p))),
];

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
	return lastName(history.renames, ctx.base.tree, written);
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
	const where = ctx.resolve(written);
	if (where.missing) return missingAtBase(ctx, label, written);
	if (where.ambiguous)
		return {
			diagnostic: `earlier proof path ambiguous at base: ${label} ${written} (${where.ambiguous.join(", ")})`,
		};
	return { path: where.path };
};

/** One contract test of an earlier slice as tracked tests (one per pytest node id). */
const trackedTests = (ctx, owner, test) => {
	const where = atBase(ctx, owner.slice, test.path);
	const diagnostics = where.diagnostic ? [where.diagnostic] : [];
	const { path } = where;
	if (path === undefined) return { diagnostics, tests: [] };
	const tracked = { ...owner, file: path, written: test.path };
	if (test.title === undefined) return { diagnostics, tests: [tracked] };
	const titles = testIds(ctx.base.sourceOf(path) ?? "", test.title, path);
	return {
		diagnostics,
		tests: titles.map((title) => ({ ...tracked, test: title })),
	};
};

/** The tests of a behavior with no Test line: titled by its ID in the named files. */
const testsByIdIn = (ctx, owner, b, files) => {
	if (files.length === 0)
		return {
			diagnostics: [
				`earlier proof for ${owner.slice} (${b.id}) has no named test file to track`,
			],
			tests: [],
		};
	const found = files.map((written) => atBase(ctx, owner.slice, written));
	const tests = found
		.filter((w) => w.path)
		.flatMap(({ path }) => {
			const source = ctx.base.sourceOf(path) ?? "";
			return titlesStartingWith(source, b.id, path)
				.flatMap((title) => testIds(source, title, path))
				.map((title) => ({ ...owner, file: path, test: title }));
		});
	return {
		diagnostics: found.map((w) => w.diagnostic).filter(Boolean),
		tests,
	};
};

const behaviorTests = (ctx, owner, b, files) => {
	if (!b.hasTest) return [testsByIdIn(ctx, owner, b, files)];
	return b.tests.map((test) => trackedTests(ctx, owner, test));
};

/** The tests of `parts` (one owner's) with the titles later slices gave them in place of
    the old ones (past-renames.mjs). */
const withRenames = (ctx, owner, parts) => {
	const followed = followedRenames(
		{
			files: ctx.files,
			view: ctx.base,
			resolve: (written) =>
				ctx.resolve(written).path ?? renamedTo(ctx, written) ?? undefined,
		},
		owner,
	);
	const isOld = (t) =>
		followed.replaced.some(
			(old) =>
				old.file === t.file &&
				old.test.split("::").at(-1) === t.test?.split("::").at(-1),
		);
	return [
		...parts.map((p) => ({ ...p, tests: p.tests.filter((t) => !isOld(t)) })),
		followed,
	];
};

/** Every test the earlier slice file at `path` proves, with the ids that name it. */
const ownedTests = (ctx, path) => {
	const text = readFileSync(path, "utf-8");
	const files = namedTestFiles(text);
	const ids = contractSections(text)
		.map((s) => s.id)
		.filter((id) => !(path === ctx.artifact && id === ctx.slice));
	const parts = ids.flatMap((id) => {
		const owner = { slice: id, names: sliceNames(id, path) };
		const tests = parseTestContract(text, id).behaviors.flatMap((b) =>
			behaviorTests(ctx, owner, b, files),
		);
		return withRenames(ctx, owner, tests);
	});
	return {
		tests: parts.flatMap((p) => p.tests),
		diagnostics: parts.flatMap((p) => p.diagnostics),
	};
};

// ---- the diff ----

/** `git diff --raw -z -M` from the base to the candidate, by base path:
    `{ status, path, same }` (`path` at the candidate, `same` when the blob is unchanged). */
const rawDiff = (root, base, candidate) => {
	const words = git(root, [
		"diff",
		"--raw",
		"-z",
		"-M",
		"--no-abbrev",
		base,
		candidate,
	])
		.split("\0")
		.filter(Boolean);
	const changes = new Map();
	for (let i = 0; i < words.length; i++) {
		const [, , oldSha, newSha, status] = words[i].slice(1).split(" ");
		const two = /^[RC]/.test(status);
		const from = words[++i];
		const to = two ? words[++i] : from;
		changes.set(from, { status: status[0], path: to, same: oldSha === newSha });
	}
	return changes;
};

/** The base-side line spans of the hunks of `path` (`[first, last]`, an insertion as the
    line it follows). */
const hunks = (root, base, candidate, path) =>
	[
		...git(root, [
			"diff",
			"-U0",
			"--no-color",
			"--no-ext-diff",
			"--no-renames",
			base,
			candidate,
			"--",
			path,
		]).matchAll(/^@@ -(\d+)(?:,(\d+))? /gm),
	].map((m) => {
		const start = Number(m[1]);
		const count = m[2] === undefined ? 1 : Number(m[2]);
		return count === 0 ? [start, start] : [start, start + count - 1];
	});

/** True when a hunk reaches the base lines `[first, last]` or inserts just above them
    (a new decorator). */
const overlaps = (spans, [first, last]) =>
	spans.some(([a, b]) => a <= last && b >= first - 1);

// ---- judging one tracked test ----

/** True when a test file is deleted, or renamed to a path no runner reads as a test, so its
    tests no longer run even with the content unchanged. */
const isGone = (change) =>
	change.status === "D" || (change.status === "R" && !isTest(change.path));

const touchedAt = (change) =>
	change.status === "R"
		? { state: "touched", new_file: change.path }
		: { state: "touched" };

const SKIP_RANK = { false: 0, conditional: 1, unconditional: 2 };

/** True when the candidate skips the test harder than the base did: a live test now
    skipped or gated, or a gated one now skipped outright. A skip already at the base is
    not this slice's doing. */
const newlySkipped = (before, after) =>
	SKIP_RANK[after.skipped] > SKIP_RANK[before.skipped];

/** The state of a test found on both sides: lost when gone or newly skipped, touched
    when its text changed (a modified file first needs a hunk on its base lines), else
    null. */
const comparedState = (ctx, tracked, change, [before, after]) => {
	if (!after.found || newlySkipped(before, after)) return { state: "lost" };
	const hit =
		change.status !== "M" || overlaps(ctx.hunksOf(tracked.file), before.lines);
	return hit && before.text !== after.text ? touchedAt(change) : null;
};

/** A diagnostic for a tracked test the base does not hold: this slice did not lose it. */
const absentAtBase = (ctx, { slice, file, test }) => {
	ctx.diagnostics.add(
		`earlier proof already absent at base: ${slice} ${file} :: ${test}`,
	);
	return null;
};

/** The state of a titled test in a file the diff changed, or null when it holds. */
const titledState = (ctx, tracked, change) => {
	const before = locateTest(
		ctx.base.sourceOf(tracked.file) ?? "",
		tracked.test,
		tracked.file,
	);
	if (before.ok && !before.found) return absentAtBase(ctx, tracked);
	if (isGone(change)) return { state: "lost" };
	const after = locateTest(
		ctx.candidate.sourceOf(change.path) ?? "",
		tracked.test,
		change.path,
	);
	if (before.ok && after.ok)
		return comparedState(ctx, tracked, change, [before, after]);
	const side = before.ok ? "candidate" : "base";
	ctx.diagnostics.add(
		`earlier proof file cannot be scanned at ${side}, read as touched whole: ${tracked.file}`,
	);
	return touchedAt(change);
};

/** The state of one tracked test, or null when this slice left it alone. */
const stateOf = (ctx, tracked, change) => {
	if (change === undefined) return null;
	if (tracked.test !== undefined) return titledState(ctx, tracked, change);
	if (isGone(change)) return { state: "lost" };
	return change.same ? null : touchedAt(change);
};

// ---- the written lines ----

/** What this slice wrote about earlier tests, for proof-acks.mjs: `touches`, the lines of
    its TDD Evidence and of each evidence file that exists (a missing one is the
    preflight's own finding); `evidenceOnly`, the ones only an evidence file holds; and
    `written`, the retirements its slice file holds. A retirement in a place no approval
    covers is a diagnostic. */
const writtenLines = (ctx, evidence, cwd) => {
	const recorded = recordedTouches(ctx.artifact);
	const logged = evidence
		.map((path) => resolve(cwd, path))
		.filter((path) => statSync(path, { throwIfNoEntry: false })?.isFile())
		.flatMap((path) => unfencedLines(path).map((line) => line.trim()));
	const written = writtenRetirements(ctx.artifact);
	const unapproved = [...written.appended, ...logged.filter(isRetirement)];
	for (const line of unapproved)
		if (!written.contract.includes(line))
			ctx.diagnostics.add(
				`retirement does not count (only the approved contract of the slice can retire a test, never TDD evidence, Developer Context or Follow-up): ${line}`,
			);
	return {
		touches: [...recorded, ...logged],
		evidenceOnly: new Set(logged.filter((line) => !recorded.includes(line))),
		written,
	};
};

// ---- rerun ----

// The parts of an `it.each` title vitest fills in per case: `%%` (a literal `%`), a
// printf placeholder (`%s`, `%d`, `%#`, …) or a `$name.path` of an object row.
const EACH_PART = /%%|%[sdifjoOp#]|\$[A-Za-z_][\w.]*|[\s\S]/g;

/** The `-t` pattern of a vitest title: each `it.each` placeholder matches any text, the
    rest literally, so `adds (%s)` runs `adds (1)`. */
const vitestPattern = (title) =>
	title.replace(EACH_PART, (part) => {
		if (part === "%%") return "%";
		return part.length > 1 ? ".+" : escapeRegExp(part);
	});

const RERUN = {
	vitest: (path, test) => [
		"vitest",
		"run",
		path,
		...(test === undefined ? [] : ["-t", vitestPattern(test)]),
	],
	playwright: (path, test) => [
		"playwright",
		"test",
		path,
		...(test === undefined ? [] : ["-g", escapeRegExp(test)]),
	],
	// Jest's `-t` takes a pattern of the test's full name; its it.each placeholders are
	// vitest's.
	jest: (path, test) => [
		"jest",
		"--runTestsByPath",
		path,
		...(test === undefined ? [] : ["-t", vitestPattern(test)]),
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

const findingOf = (entry) => {
	if (entry.state === "lost")
		return `earlier-proof-lost: ${describeTest(entry)}`;
	return entry.acknowledged
		? null
		: `earlier-proof-touched: ${describeTest(entry)} (no Touches line)`;
};

const unique = (tests) => {
	const seen = new Set();
	return tests.filter((t) => {
		const key = JSON.stringify([t.slice, t.file, t.test]);
		return seen.has(key) ? false : seen.add(key);
	});
};

/** The altered tests of `tests`: `[{ tracked, change, state }]`. */
const alteredTests = (ctx, changes) =>
	ctx.tests.flatMap((tracked) => {
		const change = changes.get(tracked.file);
		const state = stateOf(ctx, tracked, change);
		return state ? [{ tracked, change, state }] : [];
	});

/** The cross-slice check of one preflight call: `{ entries, findings, diagnostics,
    acknowledged }` (the count of acknowledged touches, renames and retirements, which make
    the outcome partial). `order` is slice-order.mjs's earlierSlices, `views` the
    preflight's views of the base and candidate trees, `resolve` finds a contract path at
    the base. Throws on a broken call (an approval or an acceptance that cannot be told). */
export const earlierProofs = ({
	root,
	base,
	candidate,
	artifact,
	slice,
	evidence,
	cwd,
	config,
	views,
	order,
	resolve: resolvePath,
}) => {
	const { owners, diagnostics, files, later } = order;
	const ctx = {
		root,
		config,
		artifact,
		slice,
		files,
		later,
		base: views.base,
		candidate: views.candidate,
		resolve: resolvePath,
		renames: once(() => renameHistory(root, base)),
		diagnostics: new Set(diagnostics),
	};
	if (owners.length === 0)
		return {
			entries: [],
			findings: [],
			diagnostics: [...ctx.diagnostics],
			acknowledged: 0,
		};
	const owned = owners.map((path) => ownedTests(ctx, path));
	for (const d of owned.flatMap((o) => o.diagnostics)) ctx.diagnostics.add(d);
	ctx.tests = unique(owned.flatMap((o) => o.tests));
	const spans = new Map();
	ctx.hunksOf = (path) => {
		if (!spans.has(path)) spans.set(path, hunks(root, base, candidate, path));
		return spans.get(path);
	};
	Object.assign(ctx, writtenLines(ctx, evidence, cwd));
	const altered = alteredTests(ctx, rawDiff(root, base, candidate));
	const entries = settleAltered(ctx, altered).map((state, i) =>
		entryOf(ctx, altered[i].tracked, state),
	);
	return {
		entries,
		findings: entries.map(findingOf).filter(Boolean),
		diagnostics: [...ctx.diagnostics],
		acknowledged: entries.filter((e) => e.acknowledged).length,
	};
};
