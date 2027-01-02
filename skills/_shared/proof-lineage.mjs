// proof-lineage.mjs: the one answer to "what is this earlier test now": under its new
// title, retired, or still itself.
//
// Each line a slice wrote about an earlier test is read once, to one full test id, in a
// range its slice was built in (slice-lines.mjs). The renames and retirements that count
// are replayed in the order the ranges were built:
//
//   past    the slices --base holds: which tests an earlier slice's proofs are there.
//   settle  the slice under preflight, then the slices accepted between --base and the
//           candidate: what became of a test the diff lost or touched.
//   own     those later slices again: what became of the slice's own tests.
//
// So an old preflight run again through a newer commit follows a chain of later renames to
// its end, and a reason covers only the change of its own slice: the text each range left
// must be the one the next range, or the candidate, has.
//
// A rename line of an earlier slice that is not followed, or whose slice was built between
// commits that are not known, is a diagnostic, and both its tests stay guarded: the old
// title, and the new one where the base holds it.
//
// Importable: proofLineage.

import { statSync } from "node:fs";
import { resolve } from "node:path";
import {
	approvedRetirements,
	NOT_IN_CONTRACT,
	writtenRetirements,
} from "./approved-retirements.mjs";
import {
	isRename,
	isRetirement,
	proofLines,
	renameReadings,
	titleReadings,
} from "./proof-lines.mjs";
import { presence, testKey, textOf } from "./proof-state.mjs";
import { liveTest, refusalText } from "./proof-step.mjs";
import { lastName, renameHistory } from "./rename-history.mjs";
import { idsIn, repoViews, resolveTestPath } from "./repo-view.mjs";
import {
	isTouches,
	lineReader,
	recordedTouches,
	sliceRanges,
	unfencedLines,
} from "./slice-lines.mjs";
import { once } from "./slice-order.mjs";

// ---- one path per file ----

/** A test at the path `view` has for its file after the renames in the history of `rev`,
    so two names of one file meet. */
const canonical = ({ root, diagnostics }, view, rev) => {
	const history = once(() => {
		const read = renameHistory(root, rev);
		if (read.error)
			diagnostics.add(
				`earlier proof rename history cannot be read: ${read.error}`,
			);
		return read;
	});
	const paths = new Map();
	const pathOf = (path) => {
		if (view.tree.has(path) || history().error) return path;
		if (!paths.has(path))
			paths.set(path, lastName(history(), view.tree, path) ?? path);
		return paths.get(path);
	};
	return (test) => ({ ...test, file: pathOf(test.file) });
};

// ---- the slices --base holds ----

const NOTHING = { counted: [], loose: [] };

/** The tests `title` names in `file` at the base. */
const testsAtBase = (view, file, title) => {
	const path = resolveTestPath(view, file).path ?? file;
	return idsIn(view, path, title)
		.map((test) => ({ file: path, test }))
		.filter((test) => presence(view, test) !== "absent");
};

/** The renames the line may mean for a slice known by one of `names`: `[{ from, to }]`,
    `from` as written (`isWritten`, no resolved id) and `to` the tests the base has under the new title. */
const looseRenames = (ctx, line, names) =>
	proofLines(line, "Touches", names)
		.filter((p) => p.text !== undefined)
		.flatMap((p) =>
			renameReadings(p.text).map(({ from, to }) => ({
				from: ctx.atBase({ file: p.file, test: from, isWritten: true }),
				to: testsAtBase(ctx.views.base, p.file, to),
			})),
		);

/** True when nothing shows the rename reached the base: an old test is there and no new
    one. */
const isAhead = (ctx, line) => {
	const readings = looseRenames(ctx, line, ctx.reader.names());
	return (
		readings.some((r) => presence(ctx.views.base, r.from) !== "absent") &&
		readings.every((r) => r.to.length === 0)
	);
};

/** The rename lines of `refused` that are not followed, each `{ line, why }`. One of a slice
    whose range is not known is left out while nothing shows it reached the base. */
const notFollowed = (ctx, refused) =>
	refused
		.filter((r) => r.reason !== "range" || !isAhead(ctx, r.line))
		.map((r) => ({ line: r.line, why: refusalText(r)[1] }));

/** The approved retirements of an earlier slice, with a diagnostic when it writes some and
    its approval does not hold. */
const retirementsOf = (ctx, slice) => {
	const { lines, problem } = ctx.reader.approved(slice);
	if (problem)
		ctx.diagnostics.add(
			`retirements of the earlier slice ${slice.shown} do not count (${problem})`,
		);
	return lines;
};

/** What `slice` renamed and retired in the ranges the base holds: `{ counted, loose }`,
    `loose` its rename lines that are not followed. The lines of the slice under preflight
    are read in a fix round only, and told by its own reading. */
const pastOf = (ctx, slice) => {
	const isCurrent = slice.path === ctx.artifact;
	const spans = ctx.ranges.past(slice);
	const isFirstBuild = isCurrent && !ctx.isFixRound;
	if (isFirstBuild && spans.length === 0) return NOTHING;
	const renames = recordedTouches(slice.path, ctx.root).filter(isRename);
	const { counted, refused } = ctx.reader.touches(slice.path, spans, renames);
	const loose = notFollowed(ctx, refused);
	if (!isCurrent)
		for (const { line, why } of loose)
			ctx.diagnostics.add(
				`earlier rename not followed (${why}): ${slice.shown}: ${line}`,
			);
	const gone =
		spans.length > 0 && !isCurrent
			? ctx.reader.retires(slice.path, spans, retirementsOf(ctx, slice)).counted
			: [];
	return {
		counted: [...counted.filter((c) => c.kind === "rename"), ...gone],
		loose: loose.map((l) => l.line),
	};
};

/** Every slice's past, in order: `{ moves, loose }`, each move `{ line, name, from, to? }`
    at the paths of the base. */
const readPast = (ctx) => {
	const all = ctx.slices
		.filter((slice) => !ctx.ranges.isLater(slice))
		.map((slice) => pastOf(ctx, slice));
	const counted = ctx.ranges.inOrder(all.flatMap((p) => p.counted));
	return {
		moves: counted.map(({ line, name, from, to }) => ({
			line,
			name,
			from: ctx.atBase(from),
			...(to ? { to: ctx.atBase(to) } : {}),
		})),
		loose: all.flatMap((p) => p.loose),
	};
};

/** Whether a test was one of the owner's: wanted by its contract, or reached from such a
    test by `links` (`[{ from, to: [test] }]`). */
const reachedBy = (links, isWanted) => {
	const reached = new Set();
	const isReached = (test) => isWanted(test) || reached.has(testKey(test));
	let size;
	do {
		size = reached.size;
		for (const { from, to } of links)
			if (isReached(from)) for (const t of to) reached.add(testKey(t));
	} while (reached.size > size);
	return isReached;
};

/** The reader of one preflight call. `ctx` holds `slices`, `artifact`, `isFixRound`, the
    base's `view`, `atBase` (a test at the path the base has for it), `ranges`, `reader` and
    the `diagnostics` set.
      lines()   every line that counted in a range the base holds;
      follow(owner, seeds, isWanted)   the tests of `owner` (`{ slice, names }`) at the base:
                `seeds`, the ones its contract names there, with the past replayed.
                `isWanted(test)` tells whether a test that may be gone was one of them.
                `{ tests, followed }`, `followed` when a line named one. */
const pastLineage = (ctx) => {
	const past = once(() => readPast(ctx));
	const follow = (owner, seeds, isWanted) => {
		const moves = past().moves.filter((m) => owner.names.includes(m.name));
		const loose = past().loose.flatMap((line) =>
			looseRenames(ctx, line, owner.names),
		);
		const isReached = reachedBy(
			[
				...moves.map((m) => ({ from: m.from, to: m.to ? [m.to] : [] })),
				...loose,
			],
			isWanted,
		);
		const kept = loose.filter((l) => isReached(l.from)).flatMap((l) => l.to);
		const live = new Map([...seeds, ...kept].map((t) => [testKey(t), t]));
		const mine = moves.filter((m) => isReached(m.from));
		for (const { from, to } of mine) {
			live.delete(testKey(from));
			if (to === undefined) continue;
			live.set(testKey(to), to);
			ctx.diagnostics.add(
				`earlier proof followed rename: ${owner.slice} ${from.file} :: ${from.test} -> ${to.test}`,
			);
		}
		return { tests: [...live.values()], followed: mine.length > 0 };
	};
	return { follow, lines: () => new Set(past().moves.map((m) => m.line)) };
};

// ---- the slice under preflight ----

/** What the slice wrote: `touches`, the Touches lines of its TDD Evidence and of each
    evidence file that exists (a missing one is the preflight's own finding), without those
    the base already holds the result of; `evidenceOnly`, the ones only an evidence file
    holds; `retires`, the retirements its contract holds. A retirement written anywhere else
    is a diagnostic. */
const readWritten = ({ artifact, root, evidence, cwd, past, diagnostics }) => {
	const recorded = recordedTouches(artifact, root);
	const logged = evidence
		.map((path) => resolve(cwd, path))
		.filter((path) => statSync(path, { throwIfNoEntry: false })?.isFile())
		.flatMap(unfencedLines);
	const { contract, ignored } = writtenRetirements(artifact);
	const elsewhere = logged
		.filter((line) => isRetirement(line) && !contract.includes(line))
		.map((line) => ({ line, why: NOT_IN_CONTRACT }));
	for (const { line, why } of [...ignored, ...elsewhere])
		diagnostics.add(`retirement does not count (${why}): ${line}`);
	const done = past.lines();
	return {
		touches: [...recorded, ...logged.filter(isTouches)].filter(
			(line) => !done.has(line),
		),
		evidenceOnly: new Set(logged.filter((line) => !recorded.includes(line))),
		retires: contract,
	};
};

/** The ranges the slice's own lines are read in: the whole one, unless slices accepted in
    between changed its tests again. Then the ones it was accepted at, else what came before
    the first of them. */
const ownSpans = ({
	artifact,
	base,
	candidate,
	slices,
	ranges,
	laterSlices,
}) => {
	if (laterSlices().length === 0) return [{ base, candidate }];
	const own = slices.filter((s) => s.path === artifact).flatMap(ranges.within);
	if (own.length > 0) return own;
	const [first] = ranges.inOrder(
		laterSlices().flatMap((l) => l.ranges.map((r) => ({ ...r, at: r.base }))),
	);
	return first === undefined || first.base === base
		? []
		: [{ base, candidate: first.base }];
};

/** The slice's own readings, each on first use: `touches()` the counted Touches lines,
    `retires()` its approved retirements judged. */
const ownLines = (ctx) => {
	const { artifact, reader, diagnostics } = ctx;
	const written = once(() => readWritten(ctx));
	const spans = once(() => ownSpans(ctx));
	const tell = (refused) => {
		for (const r of refused) diagnostics.add(`${refusalText(r)[0]}: ${r.line}`);
	};
	const touches = once(() => {
		const said = reader.touches(artifact, spans(), written().touches);
		tell(said.refused);
		return said.counted;
	});
	const retires = once(() => {
		const { lines, problem } = approvedRetirements(artifact);
		if (problem)
			for (const line of written().retires)
				diagnostics.add(`retirement does not count (${problem}): ${line}`);
		const said = reader.retires(artifact, spans(), lines);
		tell(said.refused.filter((r) => r.reason !== "none"));
		return said;
	});
	return { written, touches, retires };
};

// ---- the slices accepted in between ----

/** The lines of one later slice: `{ counted, refused }`, each with `by`, the slice. */
const readLater = ({ root, reader, diagnostics }, { slice, ranges }) => {
	const { lines, problem } = reader.approved(slice);
	if (problem)
		diagnostics.add(
			`retirements of the later slice ${slice.shown} do not count (${problem})`,
		);
	const touches = reader.touches(
		slice.path,
		ranges,
		recordedTouches(slice.path, root),
	);
	const gone = reader.retires(slice.path, ranges, lines);
	const by = (said) => said.map((s) => ({ ...s, by: slice }));
	return {
		counted: by([...touches.counted, ...gone.counted]),
		refused: by(touches.refused.filter((r) => isRename(r.line))),
	};
};

// ---- the replay ----

/** `test` after every line of `counted` that names it as a test of a slice known by one of
    `names`, one after the other: `{ test, hops, isCovered }`, or `{ retired: true, hops }`.
    `isCovered` when the lines' ranges account for every change of its text, from the base
    to the candidate. */
const replay = ({ atHead, views }, test, names, counted) => {
	const hops = [];
	let now = atHead(test);
	let text = textOf(views.base, test);
	let isCovered = true;
	for (const c of counted) {
		const isAbout =
			names.includes(c.name) &&
			testKey(atHead(c.from)) === testKey(now) &&
			!hops.some((hop) => hop.at === c.at);
		if (!isAbout) continue;
		hops.push(c);
		if (c.kind === "retire") return { retired: true, hops };
		isCovered &&= c.before === text;
		now = atHead(c.to);
		text = c.after;
	}
	isCovered &&= textOf(views.candidate, now) === text;
	return { test: now, hops, isCovered };
};

/** replay for a test the range lost: null when no line renames or retires it, else its
    end, with `why` when the new test is not live at the candidate. */
const settledBy = (ctx, test, names, counted) => {
	const end = replay(ctx, test, names, counted);
	if (end.retired) return end;
	if (!end.hops.some((hop) => hop.kind === "rename")) return null;
	const { why } = liveTest(ctx.views.candidate, end.test.file, end.test.test);
	return why ? { ...end, why } : end;
};

/** The lineage of one preflight call: `artifact` the slice file, `views` its base and
    candidate trees, `order` slice-order.mjs's earlierSlices, `evidence` its evidence files
    from `cwd`. `diagnostics` is the set every note goes to. */
export const proofLineage = ({ order, views, ...call }) => {
	const { root, base, candidate, artifact } = call;
	const { slices, isFixRound } = order;
	const diagnostics = new Set();
	const ranges = sliceRanges({ root, slices, base, candidate });
	const reader = lineReader({ root, base, candidate, views, slices });
	const laterSlices = once(() =>
		ranges.later().filter(({ slice }) => slice.path !== artifact),
	);
	const ctx = {
		...call,
		views,
		slices,
		isFixRound,
		ranges,
		reader,
		diagnostics,
		laterSlices,
	};
	ctx.atBase = canonical(ctx, views.base, base);
	ctx.atHead = canonical(ctx, views.candidate, candidate);
	ctx.past = pastLineage(ctx);
	const own = ownLines(ctx);
	const later = once(() => {
		const read = laterSlices().map((l) => readLater(ctx, l));
		return {
			counted: read.flatMap((r) => r.counted),
			refused: read.flatMap((r) => r.refused),
		};
	});
	/** The slice's own lines and the later ones, in the order they were built. */
	const allLines = once(() =>
		ranges.inOrder([
			...own.touches(),
			...own.retires().counted,
			...later().counted,
		]),
	);

	/** What became of a test the range lost, of a slice known by one of `names`: `{ test,
	    hops, isCovered }` (renamed, `isCovered` when each later change has its own reason),
	    `{ retired, hops }`, or null when it stays lost; `hops` the lines that say so, a later
	    slice's with `by`. The approvals are read only for a test no rename of the slice
	    settles; throws when one cannot be told. */
	const settleLost = (test, names) => {
		const renamed = settledBy(ctx, test, names, own.touches());
		if (renamed?.isCovered && !renamed.why) return renamed;
		const all = settledBy(ctx, test, names, allLines());
		if (!all?.why) return all;
		diagnostics.add(
			`rename does not count (${all.why}): ${all.hops.at(-1).line}`,
		);
		return null;
	};

	/** Whether the slice's line about the touched test, with those of later slices, gives a
	    reason for each change. */
	const isAcknowledged = (test, names) => {
		const isSaid = ({ hops, isCovered }) => hops.length > 0 && isCovered;
		if (isSaid(replay(ctx, test, names, own.touches()))) return true;
		return (
			laterSlices().length > 0 &&
			isSaid(
				replay(
					ctx,
					test,
					names,
					ranges.inOrder([...own.touches(), ...later().counted]),
				),
			)
		);
	};

	/** The slice with a Touches line that names the test, though no line counts for its
	    change: that lies outside the ranges the line is read in. Undefined with none. */
	const unheardIn = ({ file, test }, names) => {
		if (laterSlices().length === 0) return undefined;
		const isAbout = (line) =>
			proofLines(line, "Touches", names).some(
				(p) =>
					ctx.atHead(p).file === ctx.atHead({ file }).file &&
					(p.text === undefined
						? test === undefined
						: titleReadings(p.text).includes(test)),
			);
		const read = new Set([artifact, ...laterSlices().map((l) => l.slice.path)]);
		return slices.find(
			({ path }) => read.has(path) && recordedTouches(path, root).some(isAbout),
		)?.shown;
	};

	/** A diagnostic for each line that may have been meant for a test that stays lost: an
	    approved retirement that names none of the earlier `tests`, and a later rename that
	    is not followed. */
	const noteLost = (tests) => {
		const known = new Set(tests.map(testKey));
		const { counted, refused } = own.retires();
		const named = [
			...counted.map((c) => ({ line: c.line, about: c.from })),
			...refused.filter((r) => r.reason === "none"),
		];
		for (const { line, about } of named)
			if (about === undefined || !known.has(testKey(about)))
				diagnostics.add(
					`retirement names no test of an earlier slice: ${line}`,
				);
		for (const r of later().refused)
			diagnostics.add(
				`later rename not followed (${refusalText(r)[1]}): ${r.by.shown}: ${r.line}`,
			);
	};

	/** What later slices made of the own tests of the slice known by `names`: `{ start,
	    at, settle(test) }`, `start` the view of the slice as it was before them, at the
	    commit `at`, and `settle` as settleLost. Null when no line of theirs renames or retires one. */
	const ownTests = (names) => {
		if (laterSlices().length === 0) return null;
		const counted = ranges.inOrder(later().counted);
		const isAbout = (c) => c.kind !== "touch" && names.includes(c.name);
		const first = counted.find(isAbout);
		if (first === undefined) return null;
		const end = ownSpans(ctx)[0]?.candidate ?? first.since;
		return {
			start: repoViews(root, base, end, views.candidate.facts).candidate,
			at: end,
			settle: (test) => {
				const settled = settledBy(ctx, test, names, counted);
				return settled?.why ? null : settled;
			},
		};
	};

	return {
		diagnostics,
		follow: ctx.past.follow,
		/** Read the slice's own lines, so each one that does not count is told. */
		readOwn: () => void own.touches(),
		isEvidenceOnly: (line) => own.written().evidenceOnly.has(line),
		settleLost,
		isAcknowledged,
		unheardIn,
		noteLost,
		ownTests,
	};
};
