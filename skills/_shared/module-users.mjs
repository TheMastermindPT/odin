// module-users.mjs: who uses a JS/TS or Python file in production at two revisions, for the
// `--support` rule (src-support.mjs). Two answers, never mixed:
//
//   certain    production code imports it: a relative JS/TS import, or a Python import by
//              the module's path, read by a parser (module-users-js.mjs,
//              module-users-python.mjs). It counts through any file that is only for tests
//              (a barrel of fakes, a mock folder, a test package), wherever that is;
//   possible   an import nobody can resolve from the code alone could be of it (an alias, a
//              Node subpath, a path put together, a pattern), or a file names it in a string.
//
// A test, the runner's setup and a file only for tests are no production use, nor is a
// TypeScript type import. Nothing found means that nothing was found, never that the file
// is unused.
//
// Few calls, whatever the size of the repository: per revision one search and one read of
// what it found, and one more of each per step from files to the ones that import them. A
// text that both revisions share is read and parsed once.
//
// A language gives: `isRead(file)`, `sourceOf(file, text)` (`key` tells two texts apart),
// `ask(sources, context)` (what its parser reads, by key), `patterns(at)` of the lines that
// may use `at.target`, `loaders` and `loaderFiles` (the lines that load by a name worked
// out), `usesIn(read, file, at, lines)`, and `namedIn(at)`, a string that names the file.
//
// Importable: usersOf.

import { spawnSync } from "node:child_process";
import { basename, posix } from "node:path";
import { isFolderFile, JS, stemOf } from "./module-users-js.mjs";
import { PYTHON } from "./module-users-python.mjs";
import { blobTexts } from "./repo-view.mjs";
import { isTest, isTestTree } from "./source-vocab.mjs";

// ---- which files are only for tests ----

/** `cartFake.v2` as `cart-fake-v2`. */
const dashed = (name) =>
	name
		.replace(/([a-z0-9])([A-Z])/g, "$1-$2")
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter(Boolean)
		.join("-");

const DOUBLE = "fakes?|stubs?|mocks?|fixtures?|testkit";
const HELPER = "test-(?:utils?|helpers?|support|doubles?|kit)";
const TEST_FOLDER = new RegExp(`^(?:${DOUBLE}|${HELPER}|testing)$`);
const TEST_FILE = new RegExp(`(?:^|-)(?:${DOUBLE}|${HELPER})(?:-|$)`);
const RUNNER_SETUP = /^(vitest|jest|playwright|cypress)\.[\w.-]+$/;

/** True for a file that only a test runner starts from. */
const isRunnerFile = (path) =>
	isTest(path) ||
	basename(path) === "conftest.py" ||
	RUNNER_SETUP.test(basename(path));

const isStory = (path) => /\.stories\.\w+$/.test(path);

/** True for a file that its name or a folder above it marks as only for tests; who uses
    it is asked too. A story also runs in a page for people. */
const isOnlyForTests = (path) => {
	if (isStory(path)) return false;
	const folders = path.split("/").slice(0, -1).map(dashed);
	return (
		isTestTree(path) ||
		folders.some((folder) => TEST_FOLDER.test(folder)) ||
		TEST_FILE.test(dashed(stemOf(path)))
	);
};

// ---- git ----

const MAX_BUFFER = 256 * 1024 * 1024;
/** Texts that only tell about a file, and Odin's own. */
const NO_CODE = [":(exclude)*.md", ":(exclude)*.snap", ":(exclude).odin"];

/** git's output in `top`, "" for an exit 1 that says nothing (a search with no match, two
    trees that differ); a failure throws. */
const gitOut = (top, args) => {
	const res = spawnSync("git", args, {
		cwd: top,
		encoding: "utf-8",
		maxBuffer: MAX_BUFFER,
	});
	const said = String(res.error?.message ?? res.stderr);
	if (res.status === 0 || `${res.status}${said}` === "1") return res.stdout;
	const why = said.split("\n")[0];
	throw new Error(
		`cannot search for who uses the file: git ${args[0]}: ${why}`,
	);
};

const GREP = ["grep", "-I", "-z", "-n", "-i", "-E"];

/** The lines at `rev` that match one of the extended `patterns`, each `{ file, line, text
    }`, in the files `specs` name. */
const linesAt = (top, rev, patterns, specs = ["."]) =>
	gitOut(top, [
		...[...GREP, "--no-color", "--no-column", "--full-name"],
		...patterns.flatMap((pattern) => ["-e", pattern]),
		...[rev, "--", ...specs, ...NO_CODE],
	])
		.split("\n")
		.filter(Boolean)
		.map((entry) => {
			const [at, line, text = ""] = entry.split("\0");
			return { file: at.slice(rev.length + 1), line: Number(line), text };
		});

const unique = (list) => [...new Set(list)];

/** A reader of many texts at a revision, `{ rev, files }`, in one git call; a file the
    revisions do not differ in is read once for both. */
const textReader = (top, { base, commit }) => {
	const differs = new Set(
		gitOut(top, ["diff", "--name-only", "--no-renames", "-z", base, commit]) //
			.split("\0"),
	);
	const known = new Map();
	return (rev, paths) => {
		const keyOf = (path) => (differs.has(path) ? `${rev}:${path}` : path);
		const unread = paths.filter((path) => !known.has(keyOf(path)));
		const texts = blobTexts(top, rev, unread);
		for (const path of unread) {
			if (!texts.has(path)) throw new Error(`cannot read ${rev}:${path}`);
			known.set(keyOf(path), texts.get(path));
		}
		return new Map(paths.map((path) => [path, known.get(keyOf(path))]));
	};
};

/** What the parser of `language` reads of many texts, each text once. */
const parser = (language, context) => {
	const known = new Map();
	return (texts) => {
		const sources = [...texts].map(([file, text]) => ({
			file,
			...language.sourceOf(file, text),
		}));
		const unread = new Map(
			sources.filter(({ key }) => !known.has(key)).map((s) => [s.key, s]),
		);
		if (unread.size > 0)
			for (const [key, read] of language.ask([...unread.values()], context))
				known.set(key, read);
		return new Map(sources.map(({ file, key }) => [file, known.get(key)]));
	};
};

// ---- one revision ----

/** The name in the nearest package.json above `path`, or undefined. */
const packageOf = (path, { files, textsOf }) => {
	const folders = path.split("/").slice(0, -1);
	const found = folders
		.map((_, i) => `${folders.slice(0, i + 1).join("/")}/package.json`)
		.findLast((at) => files.has(at));
	if (found === undefined) return undefined;
	return /"name"\s*:\s*"([^"]+)"/.exec(textsOf([found]).get(found))?.[1];
};

/** The names the last part of a path to `target` can have: its own, or for a folder's
    index file the folder's (`searched`) and the name of the package it is in. `names` are
    the ones that tell something with no path before them: never `src`. */
const namesOf = (target, revision) => {
	if (!isFolderFile(target))
		return { searched: [stemOf(target)], names: [stemOf(target)] };
	const folders = posix.dirname(target).split("/").reverse();
	const telling = folders.find((f) => !/^(src|lib|\.)$/.test(f)) ?? folders[0];
	const pack = packageOf(target, revision)?.split("/").at(-1);
	const names = [telling, pack].filter(Boolean);
	return { searched: [folders[0], ...names], names };
};

/** One revision: `files`, and `usesOf(targets, isFollowed)`, every use of one of them, each
    `{ target, file, line, isSure }`, `isFollowed` when they are on the way from the file
    asked about. */
const revisionAt = ({ top, rev, tree, language, readTexts, parse }) => {
	const files = new Set(tree);
	const textsOf = (paths) => readTexts(rev, paths);
	let loading;
	/** The files that load a module by a name worked out while they run. */
	const loaders = () => {
		loading ??= unique(
			linesAt(top, rev, language.loaders, language.loaderFiles).map(
				({ file }) => file,
			),
		).filter((file) => !isOnlyForTests(file));
		return loading;
	};
	const usesOf = (targets, isFollowed) => {
		const ats = targets.map((target) => ({
			...{ target, files, isFollowed },
			...namesOf(target, { files, textsOf }),
		}));
		const lines = linesAt(
			top,
			rev,
			unique(ats.flatMap(language.patterns)),
		).filter(({ file }) => !isRunnerFile(file));
		const byFile = Map.groupBy(lines, ({ file }) => file);
		const code = unique([...byFile.keys(), ...loaders()]).filter(
			(file) => language.isRead(file) && !isRunnerFile(file),
		);
		const reads = parse(textsOf(code));
		const other = lines.filter(({ file }) => !language.isRead(file));
		return ats.flatMap((at) => {
			const { target } = at;
			const isNamed = language.namedIn(at);
			return [
				...code
					.filter((file) => file !== target)
					.flatMap((file) =>
						language
							.usesIn(reads.get(file), file, at, byFile.get(file) ?? [])
							.map((use) => ({ target, file, ...use })),
					),
				...other
					.filter(({ text }) => isNamed.test(text))
					.map(({ file, line }) => ({ target, file, line, isSure: false })),
			];
		});
	};
	return { files, usesOf };
};

// ---- the walk ----

/** The next files to ask about, of `steps`, and the steps left: the sure ones first, since
    one certain use ends the walk, each file once. */
const nextSteps = (steps, seen) => {
	const open = steps.filter(({ target }) => !seen.has(target));
	const sure = open.filter(({ isSure }) => isSure);
	const now = new Map(
		(sure.length > 0 ? sure : open).map((step) => [step.target, step]),
	);
	for (const target of now.keys()) seen.add(target);
	return { now, later: open.filter(({ target }) => !now.has(target)) };
};

/** One use, of the file `step` asked about: `{ step }` to go on from, `{ certain }`, or
    `{ possible }`, with the words for a person (`src/a.ts:3 through src/fakes/index.ts`). */
const readUse = ({ file, line, ...use }, { isSure: isStepSure, through }) => {
	const isSure = isStepSure && use.isSure && !isStory(file);
	if (isOnlyForTests(file))
		return { step: { target: file, isSure, through: [file, ...through] } };
	const place = `${file}:${line}`;
	const text = [place, ...(through.length ? [through.join(", ")] : [])].join(
		" through ",
	);
	return isSure ? { certain: text } : { possible: { file, place, text } };
};

/** The production uses of `path` at one revision: `{ certain, possible }`, `possible` each
    `{ file, place, text }`, one per place. */
const productionUses = ({ files, usesOf }, path) => {
	const possible = new Map();
	const seen = new Set();
	let steps = files.has(path)
		? [{ target: path, isSure: true, through: [] }]
		: [];
	while (steps.length > 0) {
		const { now, later } = nextSteps(steps, seen);
		const read = usesOf([...now.keys()], !now.has(path)).map((use) =>
			readUse(use, now.get(use.target)),
		);
		const certain = read.find((use) => use.certain)?.certain;
		if (certain !== undefined) return { certain, possible: [] };
		for (const { possible: use } of read)
			if (use && !possible.has(use.place)) possible.set(use.place, use);
		steps = [...later, ...read.flatMap(({ step }) => step ?? [])];
	}
	return { possible: [...possible.values()] };
};

/** Who uses `path` in production at the base and at the commit of `trees` (their full ids
    and files): `{ certain: { where, user } | undefined, possible: [user] }`. `python` tells
    the language; `facts` is the section of `.odin/config.json`. */
export const usersOf = (path, { top, trees, python, facts = {} }) => {
	const language = python ? PYTHON : JS;
	const readTexts = textReader(top, trees);
	const parse = parser(language, { top, facts, path });
	const at = (rev, tree) =>
		productionUses(
			revisionAt({ top, rev, tree, language, readTexts, parse }),
			path,
		);
	const base = at(trees.base, trees.baseFiles);
	if (base.certain !== undefined)
		return {
			certain: { where: "the base", user: base.certain },
			possible: [],
		};
	const commit = at(trees.commit, trees.commitFiles);
	if (commit.certain !== undefined)
		return {
			certain: { where: "the commit", user: commit.certain },
			possible: [],
		};
	const now = new Set(commit.possible.map(({ file }) => file));
	return {
		certain: undefined,
		possible: [
			...commit.possible.map(({ text }) => text),
			...base.possible
				.filter(({ file }) => !now.has(file))
				.map(({ text }) => `${text} at the base`),
		],
	};
};
