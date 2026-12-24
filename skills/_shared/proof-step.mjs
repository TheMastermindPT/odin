// proof-step.mjs: what each line a slice wrote (proof-lines.mjs) says about the tests of
// its range (proof-state.mjs), read once, to one full test id.
//
// A title is resolved against the tests of the range's base, never by one blind split: the
// longest title that is a test there wins; an exact id wins over a bare Python function
// name, which counts only when one test has it. What a line can be:
//
//   touch    `- Touches … <test>`, and the range touched that test.
//   rename   `- Touches … <old> -> <new>`: the range lost <old>, and <new> is live at the
//            candidate, was no test of the files the range changed at the base, is not a
//            test the slice's own contract names, and stands for one lost test only.
//   retire   `- Retires … <test>`, and the range lost that test.
//
// Any other line about a rename or a retirement is refused with its reason: it `unclear`ly
// reads more than one way, its title is `unsure` (the base file cannot be read), the
// `rename` does not count, or it names `none` of the lost tests.
//
// Importable: judgeTouches, judgeRetirements, liveTest, refusalText.

import {
	isRename,
	proofLines,
	renameReadings,
	titleReadings,
} from "./proof-lines.mjs";
import {
	alteredState,
	pathAfter,
	presence,
	resolveId,
	testKey,
} from "./proof-state.mjs";
import { lastName, renameHistory } from "./rename-history.mjs";
import { idsIn, locateIn, resolveTestPath } from "./repo-view.mjs";
import { isTest } from "./source-vocab.mjs";
import { isPython } from "./test-titles.mjs";

// ---- which test of the base a line names ----

/** The base path a later commit of the base's history renamed `file` to, or []. */
const formerPath = (step, file) => {
	const history = renameHistory(step.root, step.revision);
	const path = history.error ? null : lastName(history, step.base.tree, file);
	return path === null ? [] : [path];
};

/** The base files a line that writes `file` may mean: that path at the base, or the file
    the range renamed to it, else the one an older commit renamed it to. */
const homesOf = (step, file) => {
	const { path } = resolveTestPath(step.base, file);
	const renamed = [...step.changes()]
		.filter(([from, change]) => change.path === file && from !== file)
		.map(([from]) => from);
	const homes = [...(path === undefined ? [] : [path]), ...renamed];
	if (homes.length > 0 || step.candidate.tree.has(file)) return homes;
	return formerPath(step, file);
};

const isLost = (step, test) => alteredState(step, test)?.state === "lost";

/** What `title` names in the base files `homes`: `{ test, unsure? }`, `{ many }` or null. A
    lost test wins over one the range kept. */
const namedIn = (step, homes, title) => {
	const hits = homes.flatMap((file) => {
		const hit = resolveId(step.base, file, title);
		return hit ? [{ ...hit, test: { file, test: hit.id } }] : [];
	});
	const ids = hits.filter((hit) => hit.id !== undefined);
	const lost = ids.filter((hit) => isLost(step, hit.test));
	if (lost.length > 1) return { many: lost.map((hit) => hit.id) };
	return lost[0] ?? ids[0] ?? hits[0] ?? null;
};

/** The test the text of `p` names as a whole: the longest title that is a test. A refusal
    (`{ reason }`) when it names several, or when another title is possible too and the file
    cannot be read; null when it names none. */
const wholeTitle = (step, p) => {
	const homes = homesOf(step, p.file);
	if (p.text === undefined)
		return homes.length > 0 ? { test: { file: homes[0] } } : null;
	const hits = titleReadings(p.text)
		.map((title) => namedIn(step, homes, title))
		.filter(Boolean);
	const longest = hits.at(-1);
	if (longest === undefined) return null;
	if (longest.many) return { reason: "unclear" };
	if (longest.unsure && hits.length > 1)
		return {
			reason: "unsure",
			why: `${longest.test.file} cannot be scanned at the base, so the title it names cannot be told`,
		};
	return longest;
};

// ---- the new test of a rename ----

/** Why the test `title`, placed `at` in the file `path`, is no live one, or undefined. A
    condition of a skip call in it (`test.skip(isWebkit)`) leaves it live elsewhere. */
const notLive = (at, path, title) => {
	if (!at.ok) return `${path} cannot be scanned`;
	if (at.commented) return `"${title}" is only in a comment in ${path}`;
	if (!at.found) return `no test "${title}" in ${path}`;
	return at.skipped && !at.gated
		? `"${title}" is skipped or gated in ${path}`
		: undefined;
};

/** The one live test `title` names in the file `path` of `view`: `{ test }` or `{ why }`.
    In a JS/TS file ast-grep cannot read, a title in its text counts: that test then owes a
    recorded green run (earlier-proofs.mjs), which tells whether it is live. */
export const liveTest = (view, path, title) => {
	const source = view.sourceOf(path);
	if (source === null) return { why: `${path} cannot be read` };
	const hit = resolveId(view, path, title);
	if (hit?.many)
		return {
			why: `"${title}" names ${hit.many.length} tests in ${path}: ${hit.many.join(", ")}`,
		};
	if (hit?.unsure && !isPython(path))
		return { test: { file: path, test: hit.id } };
	const at = locateIn(view, path, hit?.id ?? title);
	const why = notLive(at, path, title);
	return why === undefined ? { test: { file: path, test: hit.id } } : { why };
};

/** The candidate path the renamed test must be in, when the line writes `file`: the one the
    lost test's file has now, or for a file git reads as deleted the changed file the line
    names. Null when there is none. */
const newHome = (step, lost, file) => {
	const change = step.changes().get(lost.file);
	if (change.status !== "D") return change.path;
	const { path } = resolveTestPath(step.candidate, file);
	return path !== undefined && step.candidate.changed.has(path) ? path : null;
};

/** The ids the base file `file` may hold the new test `to` under: its own, and for a Python
    test of the same file the same function in a class the candidate no longer has it in. */
const oldIds = (step, to, file) => {
	if (!isPython(file) || file !== to.file) return [to.test];
	const bare = to.test.split("::").at(-1);
	return [
		to.test,
		...idsIn(step.base, file, bare).filter(
			(test) => presence(step.candidate, { file, test }) !== "found",
		),
	];
};

/** Why `to` is no new test, or null: the lost test's file or a test file the range changed
    held it at the base (a test moved between files is an old one), or cannot be read. */
const notNew = (step, lost, to) => {
	const files = new Set([lost.file, ...step.base.changed]);
	for (const file of files) {
		if (!step.base.tree.has(file) || !isTest(file)) continue;
		const held = oldIds(step, to, file).map((test) =>
			presence(step.base, { file, test }),
		);
		if (held.includes("found"))
			return `"${to.test}" was already a test at the base, in ${file}`;
		if (held.includes("unreadable"))
			return `${file} cannot be scanned at the base, so "${to.test}" may be an old test`;
	}
	return null;
};

/** Whether `title` qualifies as the new title of the lost test, for a line that writes
    `file`: `{ to }` or `{ why }`. */
const renameTarget = (step, lost, file, title) => {
	const path = newHome(step, lost, file);
	if (path === null)
		return { why: `${file} is deleted: name the file the new test is in` };
	if (!isTest(path)) return { why: `${path} is not a test file` };
	const live = liveTest(step.candidate, path, title);
	if (live.why) return live;
	if (step.isOwn(step.candidate, live.test))
		return {
			why: `"${live.test.test}" is this slice's own test in its contract`,
		};
	const why = notNew(step, lost, live.test);
	return why ? { why } : { to: live.test };
};

// ---- one line ----

/** The base files a rename line may take its old test from: the ones its path means, then,
    when it names a file the range changed, each file git reads as deleted. */
const oldHomes = (step, file) => {
	const { path } = resolveTestPath(step.candidate, file);
	const deleted = step.candidate.changed.has(path)
		? [...step.changes()].filter(([, c]) => c.status === "D").map(([f]) => f)
		: [];
	return [homesOf(step, file), deleted.filter((f) => isTest(f))];
};

/** The renames `p` may mean, each old title a test of the base: `[{ old, to }]`. */
const renamesOf = (step, p) => {
	if (p.text === undefined) return [];
	const [own, deleted] = oldHomes(step, p.file);
	return renameReadings(p.text).flatMap(({ from, to }) => {
		const found = namedIn(step, own, from);
		const old =
			found && (found.many || isLost(step, found.test))
				? found
				: (namedIn(step, deleted, from) ?? found);
		return old ? [{ old, to }] : [];
	});
};

/** The refusal of a Touches line that counts for nothing, or null for an ordinary line
    about a test the range left alone. */
const refusedTouch = (p, { whole, renames, targets }) => {
	if (targets.length > 0) return { reason: "rename", why: targets[0].why };
	if (renames.some(({ old }) => old.many)) return { reason: "unclear" };
	if (whole) return whole.reason ? whole : null;
	return isRename(p.line) ? { reason: "none" } : null;
};

/** What one Touches line says: a `touch`, a `rename`, a refusal, or null. */
const judgeTouch = (step, p) => {
	const whole = wholeTitle(step, p);
	const renames = renamesOf(step, p);
	const targets = renames
		.filter(({ old }) => !old.many && isLost(step, old.test))
		.map(({ old, to }) => ({
			from: old.test,
			...renameTarget(step, old.test, p.file, to),
		}));
	const good = targets
		.filter((t) => t.to)
		.map(({ from, to }) => ({ kind: "rename", from, to }));
	if (whole?.test && alteredState(step, whole.test)?.state === "touched")
		good.push({
			kind: "touch",
			from: whole.test,
			to: { ...whole.test, file: pathAfter(step, whole.test.file) },
		});
	if (good.length > 1) return { reason: "unclear" };
	return good[0] ?? refusedTouch(p, { whole, renames, targets });
};

// ---- all the lines ----

const severalNames = ({ file, test }) =>
	`several earlier tests name the one new test ${file} :: ${test}`;

/** `judged` with each rename whose new test several lost ones claim, or whose old test an
    earlier line gave another new one, refused. */
const claimedOnce = (judged) => {
	const renames = judged.filter((j) => j.kind === "rename");
	const claims = (pick) => {
		const by = new Map();
		for (const r of renames) {
			const [key, value] = pick(r).map(testKey);
			by.set(key, [...(by.get(key) ?? []), value]);
		}
		return by;
	};
	const olds = claims((r) => [r.to, r.from]);
	const news = claims((r) => [r.from, r.to]);
	return judged.map((j) => {
		if (j.kind !== "rename") return j;
		const { line, name, from, to } = j;
		const refuse = (why) => ({ line, name, reason: "rename", why });
		if (new Set(olds.get(testKey(to))).size > 1)
			return refuse(severalNames(to));
		return news.get(testKey(from))[0] === testKey(to)
			? j
			: refuse(`an earlier line already gives "${from.test}" a new title`);
	});
};

const isRefused = (j) => j.reason !== undefined;

const sorted = (judged) => ({
	counted: judged.filter((j) => !isRefused(j)),
	refused: judged.filter(isRefused),
});

/** The lines of `lines` for `verb` about a slice known by one of `names`, parsed. */
const parsed = (lines, verb, names) =>
	lines.flatMap((line) => proofLines(line, verb, names));

/** What the Touches `lines` say about the tests of `step` (an opened range with
    `isOwn(view, test)`, true for a test the slice's contract names): `{ counted, refused }`,
    each counted one `{ kind, line, name, from, to }`, each refused one `{ line, reason,
    why? }`. A line that renames a test of no slice in `names` is refused too. */
export const judgeTouches = (step, lines, names) => {
	const known = parsed(lines, "Touches", names);
	const named = new Set(known.map((p) => p.line));
	const unknown = lines
		.filter((line) => !named.has(line) && isRename(line))
		.map((line) => ({ line, reason: "none" }));
	const judged = known.flatMap((p) => {
		const said = judgeTouch(step, p);
		return said ? [{ line: p.line, name: p.name, ...said }] : [];
	});
	return sorted([...claimedOnce(judged), ...unknown]);
};

/** What the approved Retires `lines` say about the tests of `step`: as judgeTouches, each
    counted one `{ kind: "retire", line, name, from }`. A refused one with the reason `none`
    carries the test it names, if any, as `about`. */
export const judgeRetirements = (step, lines, names) => {
	const known = parsed(lines, "Retires", names);
	const named = new Set(known.map((p) => p.line));
	const judged = known.map(({ line, name, ...p }) => {
		const whole = wholeTitle(step, p);
		if (whole?.reason) return { line, name, ...whole };
		return whole && isLost(step, whole.test)
			? { kind: "retire", line, name, from: whole.test }
			: { line, name, reason: "none", about: whole?.test };
	});
	const unknown = lines
		.filter((line) => !named.has(line))
		.map((line) => ({ line, reason: "none" }));
	return sorted([...judged, ...unknown]);
};

// Each refusal: the sentence of a line of the slice under preflight, and the reason given
// for a line of another slice.
const REFUSALS = {
	unclear: () => [
		"line reads more than one way, so it counts for none",
		"it reads more than one way, so it counts for none",
	],
	unsure: ({ why }) => [`line does not count (${why})`, why],
	rename: ({ why }) => [`rename does not count (${why})`, why],
	range: () => [
		"line does not count (the commits its slice was built between are not known)",
		"the commits its slice was built between are not known: it has no saved preflight, nor an acceptance with another before it",
	],
	none: () => [
		"rename names no lost earlier test",
		"it names no lost earlier test",
	],
};

/** Why the refused line does not count: `[sentence, reason]`. */
export const refusalText = (refused) => REFUSALS[refused.reason](refused);
