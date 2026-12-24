// facts/js-compare.mjs: the JS/TS text scanner (test-ranges.mjs) compared with the syntax
// tree facts (facts/js.mjs), which decide, over a list of files, for the shadow
// (facts/shadow.mjs) and `odin facts-sweep --lang js` (facts/js-sweep.mjs). Two questions,
// each a `zone` of the log lines:
//
//   test-range  where a test is and how it is skipped, one line per title that is not
//               agreement: `disagreement`; `unsure` or `broken` (the facts cannot tell);
//               `scanner-unread` (the scanner cannot read the file to a balanced end)
//   title       how a template title with `${…}` parts is read: `title cut`, the reader of
//               a behavior's titles (test-titles.mjs titlesStartingWith) stops inside it;
//               `title pattern`, the matcher of a run's report (title-pattern.mjs) ends a
//               `${…}` part at the wrong brace. `scanner` is what was read instead.
//
// The last line is the summary. In it `compared` is every title both readers were asked
// for, always `agreed + disagreed + unsure + scanner_unread`; the titles of a file with no
// facts, for want of ast-grep or after a failed call, are in `tests` and never compared.
// A file with no title to ask for is one line with a null `test` for each reader that could
// not read it. `computed_titles` counts the tests whose title is not written out (`it(name,
// …)`): the tree sees them, the scanner has no question for them, so nothing compares them.
//
// Importable: compareJsFiles.

import { scanTests } from "../test-ranges.mjs";
import { titlesStartingWith } from "../test-titles.mjs";
import { titlePattern } from "../title-pattern.mjs";
import { usableAstGrep } from "./ast-grep-find.mjs";
import { extOf } from "./js.mjs";
import { jsFacts } from "./js-session.mjs";
import { jsAnswer } from "./js-tests.mjs";
import { odinVersion } from "./odin-version.mjs";
import { scannerValue } from "./python-tests.mjs";
import { blobOf } from "./session.mjs";

const UNREAD = "the scanner cannot read it to a balanced end";
/** The states of a file's facts in which ast-grep did read it. */
const ANSWERED = new Set(["ok", "unsure"]);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** One title in one file: `{ kind, scanner, adapter }` when the two do not agree. */
const compareTitle = (at, answer) => {
	if (!at.ok)
		return {
			kind: "scanner-unread",
			scanner: null,
			why: UNREAD,
			adapter: answer,
		};
	const scanner = scannerValue(at);
	// The scanner names a test where the tree holds one with no written title: the tree's
	// "not found" is then an answer, not a doubt.
	const adapter =
		scanner.found && answer.value
			? { status: "ok", value: answer.value }
			: answer;
	if (adapter.status !== "ok")
		return { kind: adapter.status, scanner, adapter };
	return same(adapter.value, scanner)
		? null
		: { kind: "disagreement", scanner, adapter };
};

/** How the title of `test` is read wrongly by today's readers of titles in `source`:
    `{ differs, scanner }`, or null. */
const titleProblem = ({ title, filled }, source, path) => {
	const id = /^([\w-]+):/.exec(title)?.[1];
	const read =
		id === undefined ? [title] : titlesStartingWith(source, id, path);
	if (!read.includes(title))
		return {
			differs: "title cut",
			scanner: read.find((part) => title.startsWith(part)) ?? null,
		};
	const pattern = titlePattern(title);
	return pattern === titlePattern(filled)
		? null
		: { differs: "title pattern", scanner: pattern };
};

/** The tests of `facts` with `${…}` parts in their title: every one, or, given the titles
    `asked`, those one of them names whole or up to a `${…}` part. */
const partTitles = (facts, asked) =>
	facts.status !== "ok"
		? []
		: facts.tests.filter(
				({ title, filled }) =>
					title !== null &&
					title !== filled &&
					(asked === undefined ||
						asked.some(
							(ask) =>
								ask === title || (ask.includes("${") && title.startsWith(ask)),
						)),
			);

/** Every title a test holds in a file, as the scan or the facts read it, each once. */
const titlesOf = (scan, facts) => {
	const scanned = scan.ok ? scan.titles() : [];
	const written = facts.status === "ok" ? facts.tests.map((t) => t.title) : [];
	return [...new Set([...scanned, ...written])].filter((t) => t !== null);
};

/** How many tests of `facts` have a title that is not written out: no reader can be asked
    for one. */
const computedIn = (facts) =>
	facts.status === "ok"
		? facts.tests.filter(({ title }) => title === null).length
		: 0;

/** The lines that name a file with no title to ask for: one per reader that could not
    read it, none when both did. */
const wholeFile = (scan, facts) => {
	const line = { zone: "test-range", test: null, scanner: null };
	return [
		...(facts.status === "ok"
			? []
			: [{ ...line, kind: facts.status, adapter: facts }]),
		...(scan.ok
			? []
			: [
					{
						...line,
						kind: "scanner-unread",
						why: UNREAD,
						adapter: { status: facts.status },
					},
				]),
	];
};

/** One file read by both: `{ tests, lines, titles, computed }`, the titles compared, the
    lines that are not agreement, how many titles with `${…}` parts were read and how many
    tests have a computed title. `titles` of the file
    are the ones to ask for (default: every one either reader finds). */
const compareFile = ({ path, source, titles: asked }, scan, facts) => {
	const titles = asked ?? titlesOf(scan, facts);
	const ranges = titles.flatMap((test) => {
		const at = scan.ok ? scan.locate(test) : scan;
		const line = compareTitle(at, jsAnswer(facts, test));
		return line === null ? [] : [{ zone: "test-range", test, ...line }];
	});
	const whole = titles.length === 0 ? wholeFile(scan, facts) : [];
	const parts = partTitles(facts, asked);
	const misread = parts.flatMap((test) => {
		const problem = titleProblem(test, source, path);
		return problem === null
			? []
			: [
					{
						kind: "disagreement",
						zone: "title",
						test: test.title,
						adapter: { status: "ok", value: { title: test.filled } },
						...problem,
					},
				];
	});
	return {
		tests: titles.length,
		titles: parts.length,
		computed: computedIn(facts),
		lines: [...ranges, ...whole, ...misread],
	};
};

/** The facts of `files` (each with its `key`): `{ status, why?, tool, calls, ms, files:
    Map(key -> facts) }`, from the run's session `options.facts`, else from a new one over
    the ast-grep found, asked its version first. With no file to read, no tool is looked
    for. */
const readFacts = (files, options) => {
	const none = { tool: null, calls: 0, ms: 0, files: new Map() };
	if (files.length === 0) return { status: "ok", ...none };
	const { why, ...tool } = options.facts ? {} : usableAstGrep(options);
	if (why !== undefined) return { status: "unavailable", why, ...none };
	const session = options.facts ?? jsFacts({ ...options, required: false });
	session.queue(() => files);
	const answers = new Map(
		files.map(({ key, path, source }) => {
			const got = session.factsOf(path, source);
			return [key, got.file ?? got];
		}),
	);
	const run = session.runOf(files[0].path);
	return {
		status: run.status,
		...(run.why === undefined ? {} : { why: run.why }),
		tool: run.status === "unavailable" ? null : { ...run.found, ...tool },
		calls: run.calls,
		ms: run.ms,
		files: answers,
	};
};

const sum = (items, key) => items.reduce((n, item) => n + item[key], 0);

/** What the lines of the compared files `read` add up to: the counts of a summary. */
const countsOf = (read) => {
	const answered = read.filter(({ status }) => ANSWERED.has(status));
	const lines = answered.flatMap((file) =>
		file.lines.map((line) => ({ ...line, path: file.path })),
	);
	const ranges = lines.filter(({ zone }) => zone === "test-range");
	const titled = ranges.filter(({ test }) => test !== null);
	const of = (kind) => titled.filter((line) => line.kind === kind).length;
	const filesOf = (kind) =>
		new Set(ranges.filter((l) => l.kind === kind).map((l) => l.path)).size;
	const apart = (status) => read.filter((file) => file.status === status);
	const compared = sum(answered, "tests");
	return {
		files: read.length,
		sources: new Set(read.map(({ key }) => key)).size,
		tests: sum(read, "tests"),
		compared,
		agreed: compared - titled.length,
		disagreed: of("disagreement"),
		unsure: of("unsure"),
		unsure_files: filesOf("unsure"),
		scanner_unread: of("scanner-unread"),
		scanner_unread_files: filesOf("scanner-unread"),
		broken_files: apart("broken").length,
		broken_tests: sum(apart("broken"), "tests"),
		unavailable_files: apart("unavailable").length,
		unavailable_tests: sum(apart("unavailable"), "tests"),
		titles_compared: sum(answered, "titles"),
		titles_disagreed: lines.length - ranges.length,
		computed_titles: sum(answered, "computed"),
	};
};

/** The lines of one compared file: its own, or one for a file whose call failed; none
    for want of ast-grep, which the summary says. */
const linesOf = ({ status, tests, lines, facts }) => {
	if (ANSWERED.has(status)) return lines;
	return status === "broken"
		? [{ kind: status, zone: "test-range", test: null, tests, adapter: facts }]
		: [];
};

/** The comparison of `files` (each `{ path, source, titles? }`) as log lines, the summary
    last (see the header). `options`: `facts` the session of a run that decided with it
    (facts/session.mjs), or `root` the repository, `configured` its `facts.astGrep`, `env` the environment, `spawn` stands in for spawnToolSync in tests. */
export const compareJsFiles = (files, options) => {
	const odin = odinVersion();
	const keyed = files.map((file) => {
		const blob = blobOf(file.source);
		// The grammar is the extension's: one text under two of them is two sources.
		return { ...file, blob, key: `${blob}.${extOf(file.path)}` };
	});
	const {
		status,
		why,
		tool,
		calls,
		ms,
		files: answers,
	} = readFacts(keyed, options);
	const read = keyed.map((file) => {
		const facts = answers.get(file.key) ?? { status };
		const scan = scanTests(file.source, file.path);
		return {
			...file,
			...compareFile(file, scan, facts),
			facts,
			status: facts.status,
		};
	});
	const lines = read.flatMap((file) =>
		linesOf(file).map(({ kind, zone, ...line }) => ({
			kind,
			lang: "js",
			verdict: "ast",
			zone,
			path: file.path,
			blob: file.blob,
			...line,
			odin,
		})),
	);
	const summary = {
		kind: "summary",
		lang: "js",
		verdict: "ast",
		zone: "test-range",
		status,
		...(why === undefined ? {} : { why }),
		tool,
		calls,
		ms,
		...countsOf(read),
		odin,
		at: new Date().toISOString(),
	};
	return [...lines, summary];
};
