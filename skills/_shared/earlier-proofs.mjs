// earlier-proofs.mjs — cross-slice proof invalidation, part of the slice preflight: does
// this slice's diff alter a test an earlier approved slice of the same feature proved
// itself with?
//
// Owners: for the slice file `slices/NN-*.md`, every `slices/MM-*.md` beside it with
// MM < NN as numbers (MM <= NN in a deep-review fix round, `--slice fix<N>`, so the
// owning slice's own tests are kept), whose approval (approval.mjs inspectApproval)
// `matches` or is `append-only`. `none` owns nothing; `reopens` is a diagnostic; an
// approval that cannot be told (`unknown`) or a tampered copy is a broken call. Any other
// file is a flat brief: one diagnostic, nothing owned.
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
// be scanned is read as touched whole, with a diagnostic. A touched test is acknowledged
// by `- Touches <slice-id>: <file> :: <test> — <reason>` (`<file> — <reason>` for a whole
// file; ` -- ` also separates) in the slice file's `## TDD Evidence (implement)` or an
// evidence file; `<slice-id>` is the earlier slice's Test Contract id or its file name
// (`02-s2`, or `s2` after the number). Each touched test carries `rerun`: the plain
// runner command that runs it green at the candidate (runners.mjs picks the runner).
//
// Importable: earlierProofs; rerunCommand (that plain green command for any test, which
// the preflight's refactor pins reuse).

import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, posix, relative, resolve } from "node:path";
import { inspectApproval } from "./approval.mjs";
import { parseFences } from "./fences.mjs";
import { runnerFor } from "./runners.mjs";
import { shellLine } from "./shell-word.mjs";
import { isTest } from "./source-vocab.mjs";
import { contractSections, parseTestContract } from "./test-contract.mjs";
import { locateTest } from "./test-ranges.mjs";
import {
	escapeRegExp,
	isPython,
	pythonNodeIds,
	titlesStartingWith,
} from "./test-titles.mjs";

const SLICE_NAME = /^(\d+)-(.*)\.md$/;
const FIX_ROUND = /^fix\d+$/;

const git = (root, args) => {
	const res = spawnSync("git", args, { cwd: root, encoding: "utf-8" });
	if (res.status !== 0)
		throw new Error(
			`git ${args[0]} failed: ${res.stderr.trim().split("\n")[0]}`,
		);
	return res.stdout;
};

// ---- owners ----

const OWNING = new Set(["matches", "append-only"]);

/** Whether the earlier slice file at `path` owns proofs: `{ owner: path }`,
    `{ diagnostic }` (reopens) or `{}` (never approved); throws when its approval
    cannot be told or its approved copy was tampered with. */
const ownership = (path, root) => {
	const shown = relative(root, path).replaceAll("\\", "/");
	const seen = inspectApproval(path);
	if (seen.state === "unknown")
		throw new Error(`earlier slice ${shown}: ${seen.reason}`);
	if (seen.state === "reopens")
		return { diagnostic: `earlier slice ${shown} skipped (reopens)` };
	return OWNING.has(seen.state) ? { owner: path } : {};
};

/** The earlier slice files that own proofs: `{ owners: [path], diagnostics }`. */
const ownerFiles = (artifact, slice, root) => {
	const current = SLICE_NAME.exec(basename(artifact));
	if (!current || basename(dirname(artifact)) !== "slices")
		return {
			owners: [],
			diagnostics: [
				"earlier proofs: no feature slices (not a slices/NN-*.md file)",
			],
		};
	const limit = Number(current[1]) + (FIX_ROUND.test(slice) ? 1 : 0);
	const dir = dirname(artifact);
	const judged = readdirSync(dir)
		.map((name) => ({ name, m: SLICE_NAME.exec(name) }))
		.filter(({ m }) => m && Number(m[1]) < limit)
		.sort((a, b) => Number(a.m[1]) - Number(b.m[1]))
		.map(({ name }) => ownership(join(dir, name), root));
	return {
		owners: judged.filter((j) => j.owner).map((j) => j.owner),
		diagnostics: judged.filter((j) => j.diagnostic).map((j) => j.diagnostic),
	};
};

// ---- what an owner tracks ----

const PATH_TOKEN = /[\w.@~+/-]+\.[A-Za-z0-9]+/g;

/** The test files a slice file names anywhere in its text. */
const namedTestFiles = (text) => [
	...new Set((text.match(PATH_TOKEN) ?? []).filter((p) => isTest(p))),
];

/** The renames in the history of `base`, oldest first (`[{ from, to }]`), or
    `{ error }` when git cannot read it. */
const renameHistory = (root, base) => {
	const res = spawnSync(
		"git",
		[
			"-c",
			"core.quotepath=false",
			"log",
			"-M",
			"--diff-filter=R",
			"--name-status",
			"--format=%H",
			"-n",
			"500",
			base,
		],
		{ cwd: root, encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 },
	);
	if (res.error || res.status !== 0)
		return {
			error: `git log failed: ${res.error?.message ?? res.stderr.trim().split("\n")[0]}`,
		};
	const renames = res.stdout
		.split(/\r?\n/)
		.filter((line) => /^R\d*\t/.test(line))
		.map((line) => {
			const [, from, to] = line.split("\t");
			return { from, to };
		});
	return { renames: renames.reverse() };
};

/** The base path the contract path `written` was renamed to, replaying the base's
    renames oldest first (old → new, then on from new); null when no chain ends at a
    file the base holds, or when the history cannot be read (a diagnostic). */
const renamedTo = (ctx, written) => {
	const history = ctx.renames();
	if (history.error) {
		ctx.diagnostics.add(
			`earlier proof rename history cannot be read: ${history.error}`,
		);
		return null;
	}
	const wanted = written.replaceAll("\\", "/").replace(/^\.\//, "");
	let name = null;
	for (const { from, to } of history.renames) {
		const first = name === null && from.endsWith(`/${wanted}`);
		if (from === (name ?? wanted) || first) name = to;
	}
	return name !== null && ctx.base.tree.has(name) ? name : null;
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
	if (test.title === undefined)
		return { diagnostics, tests: [{ ...owner, file: path }] };
	const titles = isPython(path)
		? pythonNodeIds(ctx.base.sourceOf(path) ?? "", test.title)
		: [test.title];
	return {
		diagnostics,
		tests: titles.map((title) => ({ ...owner, file: path, test: title })),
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
				.flatMap((title) =>
					isPython(path) ? pythonNodeIds(source, title) : [title],
				)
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

/** Every test the earlier slice file at `path` proves, with the ids that name it. */
const ownedTests = (ctx, path) => {
	const text = readFileSync(path, "utf-8");
	const stem = basename(path, ".md");
	const files = namedTestFiles(text);
	const ids = contractSections(text)
		.map((s) => s.id)
		.filter((id) => !(path === ctx.artifact && id === ctx.slice));
	const parts = ids.flatMap((id) => {
		const owner = {
			slice: id,
			names: [id, stem, SLICE_NAME.exec(`${stem}.md`)[2]],
		};
		return parseTestContract(text, id).behaviors.flatMap((b) =>
			behaviorTests(ctx, owner, b, files),
		);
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

/** The state of a titled test in a file the diff changed, or null when it holds. */
const titledState = (ctx, tracked, change) => {
	const before = locateTest(
		ctx.base.sourceOf(tracked.file) ?? "",
		tracked.test,
		tracked.file,
	);
	const after = locateTest(
		ctx.sourceAt(change.path) ?? "",
		tracked.test,
		change.path,
	);
	if (!before.ok || !after.ok) {
		const side = before.ok ? "candidate" : "base";
		ctx.diagnostics.add(
			`earlier proof file cannot be scanned at ${side}, read as touched whole: ${tracked.file}`,
		);
		return touchedAt(change);
	}
	if (before.found) return comparedState(ctx, tracked, change, [before, after]);
	ctx.diagnostics.add(
		`earlier proof already absent at base: ${tracked.slice} ${tracked.file} :: ${tracked.test}`,
	);
	return null;
};

/** True when a test file was renamed to a path no runner reads as a test, so its tests no
    longer run even with the content unchanged. */
const renamedOutOfTests = (change) =>
	change.status === "R" && !isTest(change.path);

/** The state of one tracked test, or null when this slice left it alone. */
const stateOf = (ctx, tracked) => {
	const change = ctx.changes.get(tracked.file);
	if (change === undefined) return null;
	if (change.status === "D" || renamedOutOfTests(change))
		return { state: "lost" };
	if (tracked.test === undefined) return change.same ? null : touchedAt(change);
	return titledState(ctx, tracked, change);
};

// ---- acknowledgement and rerun ----

/** The lines of the `## TDD Evidence (implement)` section of `text`. */
const evidenceSection = (text) => {
	const lines = text.split(/\r?\n/);
	const at = lines.findIndex((l) =>
		/^##\s+TDD Evidence \(implement\)\s*$/.test(l),
	);
	if (at < 0) return [];
	const end = lines.findIndex((l, i) => i > at && /^#{1,2}\s/.test(l));
	return lines.slice(at + 1, end < 0 ? lines.length : end);
};

/** The text of `path` with every line inside a code fence blanked (fences.mjs), so a
    fenced example never acknowledges a touch. */
const unfencedText = (path) => {
	const text = readFileSync(path, "utf-8");
	const { fences, unterminated } = parseFences(text);
	const lines = text.split(/\r?\n/);
	const spans = fences.map((f) => [f.start, f.end]);
	if (unterminated) spans.push([unterminated.start, lines.length]);
	for (const [start, end] of spans) lines.fill("", start - 1, end);
	return lines.join("\n");
};

/** Every line that may acknowledge a touch: the slice file's TDD Evidence section and
    each evidence file that exists (a missing one is the preflight's own finding), lines
    inside code fences left out. */
const ackLines = (artifact, evidence, cwd) => {
	const files = evidence
		.map((path) => resolve(cwd, path))
		.filter((path) => statSync(path, { throwIfNoEntry: false })?.isFile());
	return [
		...evidenceSection(unfencedText(artifact)),
		...files.flatMap((path) => unfencedText(path).split("\n")),
	].map((line) => line.trim());
};

/** True when one of `lines` acknowledges `entry` with a reason. */
const acknowledged = (lines, tracked, entry) => {
	const files = [tracked.file, entry.new_file].filter(Boolean);
	const targets = files.map((f) =>
		tracked.test === undefined ? f : `${f} :: ${tracked.test}`,
	);
	const heads = tracked.names.flatMap((id) =>
		targets.map((t) => `- Touches ${id}: ${t}`),
	);
	return lines.some((line) =>
		heads.some((head) => {
			if (!line.startsWith(head)) return false;
			const rest = /^ (?:—|--) (.*)$/.exec(line.slice(head.length));
			return Boolean(rest?.[1].trim());
		}),
	);
};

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

/** The reported entry for a tracked test in `state`. */
const entryOf = (ctx, tracked, state) => {
	const entry = { slice: tracked.slice, file: tracked.file };
	if (tracked.test !== undefined) entry.test = tracked.test;
	Object.assign(entry, state);
	if (state.state !== "touched") return entry;
	entry.acknowledged = acknowledged(ctx.ackLines, tracked, entry);
	entry.rerun = rerunOf(ctx, entry.new_file ?? tracked.file, tracked.test);
	return entry;
};

const findingOf = (entry) => {
	if (entry.state === "lost")
		return `earlier-proof-lost: ${describeTest(entry)}`;
	return entry.acknowledged
		? null
		: `earlier-proof-touched: ${describeTest(entry)} (no Touches line)`;
};

/** `make`, called on first use only, its value kept. */
const once = (make) => {
	let value;
	let made = false;
	return () => {
		if (!made) [value, made] = [make(), true];
		return value;
	};
};

const unique = (tests) => {
	const seen = new Set();
	return tests.filter((t) => {
		const key = JSON.stringify([t.slice, t.file, t.test]);
		return seen.has(key) ? false : seen.add(key);
	});
};

/** The cross-slice check of one preflight call: `{ entries, findings, diagnostics,
    acknowledged }` (the count of acknowledged touches, which make the outcome partial).
    `views.base` is the preflight's view of the base tree (`sourceOf`), `resolve` finds a
    contract path there. Throws on a broken call (an approval that cannot be told). */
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
	resolve: resolvePath,
}) => {
	const { owners, diagnostics } = ownerFiles(artifact, slice, root);
	const ctx = {
		root,
		config,
		artifact,
		slice,
		base: views.base,
		resolve: resolvePath,
		renames: once(() => renameHistory(root, base)),
		diagnostics: new Set(diagnostics),
		sourceAt: views.candidate.sourceOf,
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
	ctx.changes = rawDiff(root, base, candidate);
	const spans = new Map();
	ctx.hunksOf = (path) => {
		if (!spans.has(path)) spans.set(path, hunks(root, base, candidate, path));
		return spans.get(path);
	};
	ctx.ackLines = ackLines(artifact, evidence, cwd);
	const entries = unique(owned.flatMap((o) => o.tests)).flatMap((tracked) => {
		const state = stateOf(ctx, tracked);
		return state ? [entryOf(ctx, tracked, state)] : [];
	});
	return {
		entries,
		findings: entries.map(findingOf).filter(Boolean),
		diagnostics: [...ctx.diagnostics],
		acknowledged: entries.filter((e) => e.acknowledged).length,
	};
};
