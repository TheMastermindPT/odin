// test-contract.mjs — the one reader of a slice's Test Contract. It owns the Test line
// grammar that test-contract-authoring.md writes down: a Test line is `; `-separated
// clauses, each one of
//   `T` [and `T`]* -> `P`         titles in one file
//   `T` in `P` [prose]            one title in one file
//   rewrite in `P` (`T`)          one rewritten title
//   `P` [, `P`]* [prose]          whole files, no title named (the file form)
// Anything else is unreadable: slice-preflight.mjs lists it as `unchecked:`, and
// validate-artifact.mjs --finalizing rejects it in a section not yet approved.
//
// A `Test support:` line names test helpers instead of tests (supportFiles).
//
// A behavior ID that stands twice, or an item meant as a behavior that BEHAVIOR below does
// not read, is a problem of the contract too (contract-faults.mjs draws that line).
//
// Importable (pure): parseTestContract, contractSections, behaviorText, contractHash,
// supportFiles, contractProblems, contractDoubts, isFixRound, isTestPath.

import { createHash } from "node:crypto";
import { contractFaults } from "./contract-faults.mjs";
import { parseFences } from "./fences.mjs";
import { isTest } from "./source-vocab.mjs";

const HEADING = /^(#{2,6})\s+(.*)$/;
const CONTRACT = /^Test Contract:\s*(\S.*)$/;
// `**Behavior B1**: x`, also with a parenthetical after the ID and/or the colon inside
// the bold (`**Behavior B1 (X-1):** x`), as briefs from the design skill write it. The
// word Behavior may be left out (`**B1: x**`) when the ID holds a digit, so a bold
// label such as `**Note:**` is never read as a behavior.
const BEHAVIOR =
	/^- \*\*(?:Behavior ([A-Za-z0-9-]+)|([A-Za-z]+-?\d[A-Za-z0-9-]*))(?: \(.*?\))?(?:\*\*:|:\*\*|:) (.+)$/;
/** What a behavior bullet says, without its ID; null for any other line. */
export const behaviorText = (line) => {
	const said = BEHAVIOR.exec(line)?.[3];
	return said === undefined ? null : said.replace(/\*\*\s*$/, "");
};
const EXEMPT = /^- \*\*TDD-exempt\*\*/;
const SUB = /^ {2}- (Tests?|Expected red[^:]*):\s*(.*)$/;
// One item of the nested list under a `Tests:` sub-bullet, read as its own Test clause.
const NESTED = /^ {4,}- (.*)$/;
const RED_AT = /\bat `?([0-9a-f]{7,40})`?/gi;
const PIN = /^none\s*[—-]\s*pin\b/i;
// A pin-first refactor's characterization test: green at the base and at the candidate,
// its test new, changed or untouched in the slice. Never a plain pin.
const REFACTOR_PIN = /^none\s*(?:—|--|-)\s*refactor\s+pin\b/i;

/** Lines outside fenced code blocks (fences.mjs owns fence parsing), 1-based. */
const unfenced = (text) => {
	const lines = text.split(/\r?\n/);
	const { fences, unterminated } = parseFences(text);
	const inside = new Set();
	const mark = (start, end) => {
		for (let no = start; no <= end; no++) inside.add(no);
	};
	for (const fence of fences) mark(fence.start, fence.end);
	if (unterminated)
		throw new Error(
			`unterminated code fence opened at line ${unterminated.start} of the brief`,
		);
	return lines
		.map((line, i) => ({ line, no: i + 1 }))
		.filter(({ no }) => !inside.has(no));
};

/** The body lines of the section that starts at heading index `i` of `lines`. */
const sectionBody = (lines, i, level) => {
	const body = [];
	for (const entry of lines.slice(i + 1)) {
		const h = HEADING.exec(entry.line);
		if (h && h[1].length <= level) break;
		body.push(entry);
	}
	return body;
};

/** Every `Test Contract: <id>` section of `text`, in order: `{ id, line, body }`. */
export const contractSections = (text) => {
	const lines = unfenced(text);
	return lines.flatMap((entry, i) => {
		const h = HEADING.exec(entry.line);
		const c = h && CONTRACT.exec(h[2].trim());
		return c
			? [
					{
						id: c[1].trim(),
						line: entry.no,
						body: sectionBody(lines, i, h[1].length),
					},
				]
			: [];
	});
};

/** True for the contract id of a deep-review fix round, `fix<N>`: it is agreed with the
    developer in Developer Context, and no approval of the document is about it. */
export const isFixRound = (id) => /^fix\d+$/.test(id);

/** The section of `sliceId`; throws unless exactly one. */
const contractSection = (text, sliceId) => {
	const found = contractSections(text).filter((s) => s.id === sliceId);
	if (found.length === 0)
		throw new Error(`no \`### Test Contract: ${sliceId}\` section`);
	if (found.length > 1)
		throw new Error(
			`${found.length} \`### Test Contract: ${sliceId}\` sections`,
		);
	return found[0];
};

const ticked = (text) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]);

/** The parenthesis depth and code-span state after reading `ch`. */
const scan = (state, ch) => {
	if (ch === "`") return { ...state, code: !state.code };
	if (state.code) return state;
	if (ch === "(") return { ...state, depth: state.depth + 1 };
	if (ch === ")") return { ...state, depth: Math.max(0, state.depth - 1) };
	return state;
};

/** True when `text[i]` is a clause-separating `; ` outside parentheses and code. */
const splitsAt = (state, text, i) =>
	!state.code &&
	state.depth === 0 &&
	text[i] === ";" &&
	/\s/.test(text[i + 1] ?? "");

/** A Test line's clauses: split on `; ` only outside parentheses and code spans. */
const clauses = (text) => {
	const out = [];
	let state = { depth: 0, code: false };
	let start = 0;
	for (let i = 0; i < text.length; i++) {
		if (splitsAt(state, text, i)) {
			out.push(text.slice(start, i));
			start = i + 1;
		} else state = scan(state, text[i]);
	}
	out.push(text.slice(start));
	return out.map((c) => c.trim()).filter(Boolean);
};
const withoutParens = (text) =>
	text.replace(/`[^`]*`|\([^()]*\)/g, (m) => (m.startsWith("`") ? m : " "));

/** `T` [and `T`]* -> `P`: every title before the last arrow, one path after it. */
const arrowClause = (clause) => {
	const arrow = clause.lastIndexOf("->");
	if (arrow === -1) return null;
	const titles = ticked(withoutParens(clause.slice(0, arrow)));
	const path = ticked(clause.slice(arrow + 2))[0];
	const readable = titles.length && path && titles.every((t) => t.trim());
	return readable ? titles.map((title) => ({ title, path })) : null;
};

const IN_FORM = /^`([^`]+)`\s+in\s+`([^`]+)`/;
const REWRITE_FORM = /^rewrite in `([^`]+)`\s*\(`([^`]+)`\)/;

/** `T` in `P`, or rewrite in `P` (`T`). */
const wordClause = (clause) => {
	const inForm = IN_FORM.exec(clause);
	if (inForm) return [{ title: inForm[1], path: inForm[2] }];
	const rewrite = REWRITE_FORM.exec(clause);
	return rewrite ? [{ title: rewrite[2], path: rewrite[1] }] : null;
};

/** True for a code span that names a file: no spaces, an extension, and either a
    folder or a test file's name (so `Schema.SchemaError` or `error.cause` is not one). */
export const isTestPath = (token) =>
	/^[\w.@~+/-]+\.[A-Za-z0-9]+$/.test(token) &&
	(token.includes("/") || isTest(token));

const LEAD_PATH = /^`([^`]+)`/;
const NEXT_PATH = /^\s*(?:,\s*(?:and\s+)?|and\s+)`([^`]+)`/;

/** `P` [, `P`]* then prose: the leading run of file paths, each a whole-file test. */
const fileClause = (clause) => {
	const paths = [];
	let rest = clause;
	let m = LEAD_PATH.exec(rest);
	while (m && isTestPath(m[1])) {
		paths.push(m[1]);
		rest = rest.slice(m[0].length);
		m = NEXT_PATH.exec(rest);
	}
	return paths.length ? paths.map((path) => ({ path })) : null;
};

const readClause = (clause) => {
	if (clause.includes("``")) return null;
	return arrowClause(clause) ?? wordClause(clause) ?? fileClause(clause);
};

/** Record a Test sub-bullet's tests, or its unreadable clauses as unchecked. */
const addTests = (behavior, text, no) => {
	const parts = clauses(text);
	if (parts.length === 0) return;
	behavior.hasTest = true;
	for (const clause of parts) {
		const tests = readClause(clause);
		if (tests) behavior.tests.push(...tests);
		else behavior.unchecked.push({ line: no, text: clause });
	}
};

/** Record an Expected-red sub-bullet: a pin or refactor-pin marker and the revisions it
    names. */
const addRed = (behavior, text) => {
	if (PIN.test(text)) behavior.pin = true;
	if (REFACTOR_PIN.test(text)) behavior.refactorPin = true;
	// "none observable … at <sha>" names a revision where red was NOT seen: no re-proof.
	if (/^none\b/i.test(text)) return;
	for (const m of text.matchAll(RED_AT)) {
		const sha = m[1].toLowerCase();
		if (!behavior.redAt.includes(sha)) behavior.redAt.push(sha);
	}
};

const newBehavior = (id, line) => ({
	id,
	line,
	tests: [],
	unchecked: [],
	pin: false,
	refactorPin: false,
	redAt: [],
	hasTest: false,
});

/** Apply one contract-section line to the behaviors and TDD exemptions read so far. */
const readLine = (parsed, entry) => {
	const nested = parsed.listing && NESTED.exec(entry.line);
	if (nested) {
		parsed.nested.push(entry.no);
		addTests(parsed.current, nested[1], entry.no);
		return;
	}
	parsed.listing = false;
	readEntry(parsed, entry);
};

/** A behavior header, TDD exemption, or Test / Expected-red sub-bullet. */
const readEntry = (parsed, { line, no }) => {
	const b = BEHAVIOR.exec(line);
	if (b) {
		parsed.current = newBehavior(b[1] ?? b[2], no);
		parsed.behaviors.push(parsed.current);
		return;
	}
	if (EXEMPT.test(line)) {
		parsed.exempt.push(no);
		parsed.current = null;
		return;
	}
	const sub = SUB.exec(line);
	if (!sub || !parsed.current) return;
	if (!sub[1].startsWith("Test")) return addRed(parsed.current, sub[2]);
	addTests(parsed.current, sub[2], no);
	parsed.listing = true;
};

/** The behaviors and TDD exemptions of one section body, and what in it would pass without
    a test (contract-faults.mjs). */
const parseSection = (section) => {
	const parsed = {
		behaviors: [],
		exempt: [],
		nested: [],
		current: null,
		listing: false,
	};
	for (const entry of section.body) readLine(parsed, entry);
	const { behaviors, exempt } = parsed;
	return { behaviors, exempt, ...contractFaults(section, parsed) };
};

/** The Test Contract of `sliceId` in brief `text`:
    `{ behaviors: [{ id, line, tests: [{ path, title? }], unchecked: [{ line, text }],
    pin, refactorPin, redAt: [sha] }], exempt: [line], faults, doubts }`, the last two
    `[{ line, problem, said }]` (contract-faults.mjs). A test without `title` is a whole
    file. `pin` is `Expected red: none — pin`, `refactorPin` is `none — refactor pin`
    (also with `--` or `-`), never both.
    Throws on a missing or duplicate section. */
export const parseTestContract = (text, sliceId) =>
	parseSection(contractSection(text, sliceId));

/** Those of `lines` that promise something: the behavior and TDD-exempt bullets with the
    lines indented under them. */
const promisedOf = (lines) => {
	const kept = [];
	let isOwn = false;
	for (const line of lines) {
		if (/^\S/.test(line)) isOwn = BEHAVIOR.test(line) || EXEMPT.test(line);
		if (isOwn && line.trim()) kept.push(line.trimEnd());
	}
	return kept;
};

/** The sha256 of what the contract `sliceId` of `text` promises (promisedOf). Prose
    beside it, and what is written after a fix round's contract in Developer Context,
    changes nothing. Throws as parseTestContract does. */
export const contractHash = (text, sliceId) => {
	const lines = contractSection(text, sliceId).body.map(({ line }) => line);
	return createHash("sha256")
		.update(promisedOf(lines).join("\n"))
		.digest("hex");
};

const SUPPORT = /^ {2,}- Test support:\s*(.*)$/;

/** The files the contract `lines` name as test support, in backticks on a `Test support:`
    line under a behavior: `--support` may overlay them inside a `src` folder
    (src-support.mjs). A line anywhere else is no promise and names none. */
export const supportFiles = (lines) =>
	promisedOf(lines).flatMap((line) => ticked(SUPPORT.exec(line)?.[1] ?? ""));

/** What a reader cannot check in one section (contractSections), in line order: `[{ line,
    problem }]`: a Test clause it cannot read, or a fault (contract-faults.mjs), with its
    `said`. A behavior without a Test line is fine: its tests are found at
    the candidate by the behavior ID that starts their titles (slice-preflight.mjs). */
export const contractProblems = (section) => {
	const { behaviors, faults } = parseSection(section);
	const clauses = behaviors.flatMap((b) =>
		b.unchecked.map((u) => ({
			line: u.line,
			problem: `${b.id} unreadable Test clause: ${u.text}`,
		})),
	);
	return [...clauses, ...faults].sort((a, b) => a.line - b.line);
};

/** What in one section may be meant as a behavior and may be a note, for the author to
    settle: `[{ line, problem }]`, never a reason to refuse. */
export const contractDoubts = (section) => parseSection(section).doubts;
