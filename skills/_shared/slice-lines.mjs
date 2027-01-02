// slice-lines.mjs: the lines every slice of a feature wrote about earlier tests, each read
// (proof-step.mjs) against the commits its slice was built between.
//
// Touches lines come from a slice file's `## TDD Evidence (implement)` and from each
// Markdown record that section links by a relative path (odin#71; of a linked slice file
// only its TDD Evidence), fenced ones left out;
// retirements from its approved contract (approved-retirements.mjs). A linked record is
// read only inside the repository, a symbolic link resolved first; one that leaves it or
// cannot be read throws, so the preflight is broken rather than short of a Touches line.
// For a call in a linked worktree that is the checkout that holds the slice file, which
// may be the main one (main-checkout.mjs checkoutHolding).
//
// A range `{ base, candidate }` ends at a commit the slice was accepted at, or at the
// candidate of a preflight envelope kept for it (acceptance.mjs preflightLogs). It starts
// at the nearest commit before it that is the end of another range or that envelope's
// base. When none or several are nearest, the range is not known, and no rename line of
// the slice counts (reason `range`).
//
//   past   the ranges --base holds: what they renamed is done at the base.
//   later  the ranges of slices accepted between --base and the candidate, never of one
//          that --base already holds an acceptance of.
//
// A slice accepted between the two may have been built before one that was accepted first.
// The commits it was built in are then ranges of its own, and the other one's range starts
// after them. They are told by the `Odin-Slice:` trailers; where no commit has one of the
// feature, by the preflights kept from before the slice was accepted.
//
// Importable: unfencedLines, isTouches, recordedTouches, sliceRanges, lineReader.

import { readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { isAncestor, preflightLogs } from "./acceptance.mjs";
import { approvedRetirements } from "./approved-retirements.mjs";
import { commitGraph } from "./commit-graph.mjs";
import { parseFences } from "./fences.mjs";
import { checkoutHolding } from "./main-checkout.mjs";
import { isRename, isRetirement } from "./proof-lines.mjs";
import { openStep, textOf } from "./proof-state.mjs";
import { judgeRetirements, judgeTouches } from "./proof-step.mjs";
import { realPath } from "./real-path.mjs";
import { idsIn, resolveTestPath } from "./repo-view.mjs";
import { evidenceSection, once, sliceNames } from "./slice-order.mjs";
import { contractSections, parseTestContract } from "./test-contract.mjs";
import { isTitledBy } from "./test-titles.mjs";

// ---- the ranges ----

const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** The range a preflight log records, or [] when it is no envelope (a log may hold the
    helper's own lines, or a broken run). */
const loggedRange = (path) => {
	let data;
	try {
		data = JSON.parse(readFileSync(path, "utf-8").replace(/^﻿/, "")).data;
	} catch {
		return [];
	}
	const { base, candidate } = data ?? {};
	return COMMIT_ID.test(base) && COMMIT_ID.test(candidate)
		? [{ base, candidate }]
		: [];
};

/** isAncestor for one repository, each answer kept; `told(commit, tip)` is asked before
    git, which costs a process. */
const ancestry = (root, told) => {
	const known = new Map();
	return (commit, tip) => {
		const key = `${commit} ${tip}`;
		if (!known.has(key))
			known.set(key, told(commit, tip) ?? isAncestor(root, commit, tip));
		return known.get(key);
	};
};

/** The slice of `slices` whose work a commit is by its trailers, or undefined: they name
    several, or a name that two slices share, such as the `fix1` of their fix rounds. */
const ownerIn = (slices, feature) => {
	const named = slices.flatMap((slice) =>
		contractSections(readFileSync(slice.path, "utf-8"))
			.flatMap(({ id }) => sliceNames(id, slice.path))
			.map((name) => ({ slice, name: `${feature}${name}` })),
	);
	const ownerOf = (name) => {
		const owners = new Set(
			named.filter((n) => n.name === name).map((n) => n.slice),
		);
		return owners.size === 1 ? [...owners][0] : undefined;
	};
	return (commit) => {
		const owners = new Set(commit.slices.map(ownerOf));
		return owners.size === 1 ? [...owners][0] : undefined;
	};
};

/** The runs of commits that are one slice's by their trailers: `[{ slice, base,
    candidate }]`, or null when no trailer names the feature. A merge is in none. */
const markedRuns = (commits, slices) => {
	const feature = `${basename(dirname(dirname(slices[0].path)))}/`;
	const names = commits.flatMap((c) => c.slices);
	if (!names.some((name) => name.startsWith(feature))) return null;
	const ownerOf = ownerIn(slices, feature);
	const runs = new Map();
	for (const commit of commits.filter((c) => c.parents.length === 1)) {
		const slice = ownerOf(commit);
		if (slice === undefined) continue;
		const { sha, parents } = commit;
		const before = runs.get(parents[0]);
		const isNext = before?.slice === slice;
		if (isNext) runs.delete(parents[0]);
		const base = isNext ? before.base : parents[0];
		runs.set(sha, { slice, base, candidate: sha });
	}
	return [...runs.values()];
};

/** The nearest of `commits` strictly before `tip`, or null when none or several are. */
const nearest = (holds, commits, tip) => {
	const before = [...new Set(commits)].filter(
		(commit) => commit !== tip && holds(commit, tip),
	);
	const last = before.filter(
		(commit) =>
			!before.some((other) => other !== commit && holds(commit, other)),
	);
	return last.length === 1 ? last[0] : null;
};

/** The ranges of `slices` (slice-order.mjs's, each `{ path, shown, commits }`) around the
    range `base`..`candidate` of one preflight:
      past(slice)   its ranges the base holds;
      later()       `[{ slice, ranges }]`, the slices built between the two, as isLater(slice)
                    tells for one;
      within(slice)    its ranges that end at an acceptance between the two, and, with one,
                       the runs of commits it was built in outside them;
      inOrder(items)   `items` by their `at` commit, an ancestor first. */
export const sliceRanges = ({ root, slices, base, candidate }) => {
	let graph;
	const holds = ancestry(root, (...pair) => graph?.holds(...pair));
	const logs = new Map();
	const logged = ({ path }) => {
		if (!logs.has(path))
			logs.set(
				path,
				preflightLogs(path)
					.flatMap(loggedRange)
					.filter((r) => holds(r.base, r.candidate)),
			);
		return logs.get(path);
	};
	/** Every commit the slice `s` is known to have ended at. */
	const endsOf = (s) => [
		...new Set([...s.commits, ...logged(s).map((r) => r.candidate)]),
	];
	const ends = once(() => slices.flatMap(endsOf));
	const endingAt = (slice, commit, more = []) => {
		const own = logged(slice)
			.filter((r) => r.candidate === commit)
			.map((r) => r.base);
		const since = holds(commit, base) ? [] : [base];
		const start =
			nearest(holds, [...ends(), ...own, ...since, ...more], commit) ?? own[0];
		return start === undefined ? [] : [{ base: start, candidate: commit }];
	};
	const isIn = (range, commit) =>
		holds(commit, range.candidate) && !holds(commit, range.base);
	/** What the kept preflights of `slice` tell of its work. One at a commit another slice
	    ended at, or from its own acceptance on, may hold the work of others, and so may one
	    with a fix commit in it. */
	const loggedRuns = (slice) => {
		const others = slices.filter((s) => s !== slice).flatMap(endsOf);
		return logged(slice)
			.map((r) => r.candidate)
			.filter((c) => isIn({ base, candidate }, c) && !others.includes(c))
			.filter((c) => !slice.commits.some((at) => holds(at, c)))
			.flatMap((c) => endingAt(slice, c))
			.filter((r) => !graph.commits.some((c) => c.isFix && isIn(r, c.sha)))
			.map((range) => ({ slice, ...range }));
	};
	/** The runs of commits the slices accepted in between were built in. */
	const runs = once(() => {
		graph = commitGraph(root, { base, candidate });
		const all = markedRuns(graph.commits, slices) ?? slices.flatMap(loggedRuns);
		return all.filter((run) => accepted(run.slice).length > 0);
	});
	const past = (slice) =>
		endsOf(slice)
			.filter((commit) => holds(commit, base))
			.flatMap((commit) => endingAt(slice, commit));
	const accepted = (slice) =>
		slice.commits.filter((c) => holds(c, candidate) && !holds(c, base));
	const isLater = (slice) =>
		accepted(slice).length > 0 && !slice.commits.some((c) => holds(c, base));
	const within = (slice) => {
		const at = accepted(slice);
		if (at.length === 0) return [];
		const own = runs().filter((run) => run.slice === slice);
		const others = runs().filter((run) => run.slice !== slice);
		const ends = others.map((run) => run.candidate);
		const ranges = at.flatMap((commit) => endingAt(slice, commit, ends));
		const missed = own.filter((r) => !ranges.some((o) => isIn(o, r.candidate)));
		return [...missed, ...ranges];
	};
	const later = () =>
		slices.filter(isLater).map((slice) => ({ slice, ranges: within(slice) }));
	const inOrder = (items) => {
		const left = [...items];
		const sorted = [];
		while (left.length > 0) {
			const next = left.findIndex((item) =>
				left.every((o) => o.at === item.at || !holds(o.at, item.at)),
			);
			sorted.push(...left.splice(Math.max(next, 0), 1));
		}
		return sorted;
	};
	return { past, isLater, later, within, inOrder };
};

// ---- the lines ----

/** The trimmed lines of the file at `path`, those inside a code fence blanked
    (fences.mjs), so a fenced example never counts. */
export const unfencedLines = (path) => {
	const text = readFileSync(path, "utf-8");
	const { fences, unterminated } = parseFences(text);
	const lines = text.split(/\r?\n/).map((line) => line.trim());
	const spans = fences.map((f) => [f.start, f.end]);
	if (unterminated) spans.push([unterminated.start, lines.length]);
	for (const [start, end] of spans) lines.fill("", start - 1, end);
	return lines;
};

export const isTouches = (line) => line.startsWith("- Touches ");

// A Markdown link's target, `<...>` (spaces allowed) or bare, before an optional title;
// and a reference-style link's definition (`[id]: target`).
const LINK = /\[[^\]]*\]\(\s*(?:<([^>]+)>|([^)\s]+))(?:\s+"[^"]*")?\s*\)/g;
const DEFINITION = /^\s{0,3}\[[^\]]+\]:\s*(?:<([^>]+)>|(\S+))/;
const SCHEME = /^([a-z][a-z\d+.-]+):/i;
const INLINE_CODE = /`[^`]*`/g;

const decoded = (target) => {
	try {
		return decodeURI(target);
	} catch {
		return target;
	}
};

/** Every link target of `line` (inline code left out), `#part` dropped. */
const targetsOf = (line) => {
	const text = line.replace(INLINE_CODE, "");
	const found = [...text.matchAll(LINK)];
	const definition = DEFINITION.exec(text);
	if (definition) found.push(definition);
	return found.map((m) => decoded((m[1] ?? m[2] ?? "").split("#")[0] ?? ""));
};

/** The Markdown records `lines` link by a relative path, each once. A web address or a
    file of another kind is no record; a `file:` link to a Markdown file is one Odin will
    not follow, so it throws rather than read as no Touches line. */
const linkedRecords = (lines, path) => {
	const records = lines
		.flatMap(targetsOf)
		.filter((t) => /\.(?:md|markdown)$/i.test(t));
	const local = records.find(
		(t) => SCHEME.exec(t)?.[1]?.toLowerCase() === "file",
	);
	if (local !== undefined)
		throw new Error(
			`TDD Evidence link is not a relative path: ${local} (in ${path}); link the record by a path relative to the slice file`,
		);
	return [...new Set(records.filter((t) => !SCHEME.test(t)))];
};

const isInside = (root, path) => {
	const rel = relative(root, path);
	return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
};

const EVIDENCE_HEADING = /^##\s+TDD Evidence \(implement\)\s*$/m;

/** The lines of the record at `at` that count: a slice file's TDD Evidence only, never
    its design text; any other record whole. */
const countedLines = (at) => {
	const lines = unfencedLines(at);
	const text = lines.join("\n");
	return EVIDENCE_HEADING.test(text) ? evidenceSection(text) : lines;
};

/** The counted lines of the record `target` the slice file at `path` links, read only
    inside the checkout that holds the slice file, or the repository at `root` when that is
    another one's; throws when it leaves it or cannot be read. */
const recordLines = (path, root, target) => {
	const file = realPath(path);
	const home = realPath(checkoutHolding(file, root));
	const at = resolve(dirname(file), target);
	if (!isInside(home, at) || !isInside(home, realPath(at)))
		throw new Error(
			`TDD Evidence link leaves the repository: ${target} (in ${path}); link a record inside it`,
		);
	try {
		return countedLines(at);
	} catch (error) {
		throw new Error(
			`TDD Evidence link cannot be read: ${target} (in ${path}): ${error.code ?? error.message}`,
		);
	}
};

/** The Touches lines of a slice file's TDD Evidence and of each record it links, in the
    repository at `root`; a linked line the section already holds, or another record,
    is read once. */
export const recordedTouches = (path, root) => {
	const section = evidenceSection(unfencedLines(path).join("\n"));
	const own = section.filter(isTouches);
	const linked = linkedRecords(section, path)
		.flatMap((target) => recordLines(path, root, target))
		.filter(isTouches);
	return [...own, ...new Set(linked.filter((line) => !own.includes(line)))];
};

/** True when the Test line `t` names the test of `view`. */
const isTestLineOf = (view, { file, test }, t) =>
	t.title !== undefined &&
	resolveTestPath(view, t.path).path === file &&
	idsIn(view, file, t.title).includes(test);

/** Whether a contract of the slice file at `path` names a test of a view as its own: by a
    Test line, or by its ID for a behavior with none. */
const ownTestsOf = (path) => {
	const behaviors = once(() => {
		const text = readFileSync(path, "utf-8");
		return contractSections(text).flatMap(
			({ id }) => parseTestContract(text, id).behaviors,
		);
	});
	return (view, test) =>
		behaviors().some((b) =>
			b.hasTest
				? b.tests.some((t) => isTestLineOf(view, test, t))
				: isTitledBy(test.test, b.id, test.file),
		);
};

/** The refusal to keep for a line refused in several ranges: the first that says more than
    that it names no lost test. */
const keepRefusal = (refusals, refused) => {
	const before = refusals.get(refused.line);
	if (before === undefined || before.reason === "none")
		refusals.set(refused.line, refused);
};

/** A counted line with `at` and `since`, the commits its range ends and starts at, and the
    text of its test at both, `before` and `after`. */
const placed = (step, span, counted) => ({
	...counted,
	at: span.candidate,
	since: span.base,
	before: textOf(step.base, counted.from),
	...(counted.to ? { after: textOf(step.candidate, counted.to) } : {}),
});

const unknownRange = (lines) =>
	lines.filter(isRename).map((line) => ({ line, reason: "range" }));

/** `lines` judged in each range of `steps`: `{ counted, refused }`. A rename or retirement
    counts in the first range it can; a touch in each, since its reason covers every change
    of its own slice. */
const judgeIn = (steps, judge, lines, names) => {
	if (steps.length === 0) return { counted: [], refused: unknownRange(lines) };
	const left = new Set(lines);
	const said = new Set();
	const refusals = new Map();
	const counted = steps.flatMap(({ span, open }) => {
		if (left.size === 0) return [];
		const step = open();
		const judged = judge(step, [...left], names);
		for (const c of judged.counted) {
			said.add(c.line);
			if (c.kind !== "touch") left.delete(c.line);
		}
		for (const r of judged.refused) keepRefusal(refusals, r);
		return judged.counted.map((c) => placed(step, span, c));
	});
	return {
		counted,
		refused: [...refusals.values()].filter((r) => !said.has(r.line)),
	};
};

/** The reader of one preflight call, for the slice files `slices` (slice-order.mjs's) and
    the preflight's own `views` of `base`..`candidate`:
      touches(path, ranges, lines)   the Touches `lines` of the slice file judged;
      retires(path, ranges, lines)   the Retires ones;
      names()                        every name a line may use for a slice;
      approved(slice)                `{ lines, problem? }`, its approved retirements, not
                                     looked up when its file writes none. */
export const lineReader = ({ root, base, candidate, views, slices }) => {
	const names = once(() => [
		...new Set(
			slices.flatMap(({ path }) =>
				contractSections(readFileSync(path, "utf-8")).flatMap(({ id }) =>
					sliceNames(id, path),
				),
			),
		),
	]);
	const isWhole = (span) => span.base === base && span.candidate === candidate;
	const stepsOf = (path, spans) => {
		const isOwn = ownTestsOf(path);
		return spans.map((span) => ({
			span,
			open: once(() => ({
				...openStep({
					root,
					...span,
					views: isWhole(span) ? views : undefined,
					facts: views?.candidate.facts,
				}),
				isOwn,
			})),
		}));
	};
	const reader = (judge) => (path, spans, lines) =>
		judgeIn(stepsOf(path, spans), judge, lines, names());
	return {
		names,
		touches: reader(judgeTouches),
		retires: reader(judgeRetirements),
		approved: ({ path }) =>
			unfencedLines(path).some(isRetirement)
				? approvedRetirements(path)
				: { lines: [] },
	};
};
