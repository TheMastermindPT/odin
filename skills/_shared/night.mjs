// night.mjs: the files of `odin night`, one set for every worktree of a repository, in
// `<git-common-dir>/odin/night/`:
//   state.json     `{ version, from, until, cross? }`, two ISO times. The night is on
//                  between them and ends by itself; before `from` it is only planned.
//                  `cross: true` when the developer let the sessions of `odin run` send to
//                  a second model (`odin night on --cross`). A file that
//                  cannot be read, of another version or of a night longer than
//                  MAX_NIGHT_MS counts as off, with `problem` naming it: never silently.
//   offer.json     when the night was last offered (night-offer.mjs).
//   list/<n>.json  one postponed command, written by the approval hook, or one question
//                  (kind QUESTION), by hooks/night-question.mjs; removed by
//                  `odin night list --clear`. One file for each, not lines of one log: a
//                  line can then go away while a hook adds another, and #<n> stays the
//                  same action. It is made with `wx`, so two windows never share a number.
//   list/<n>.gone  empty: the highest number cleared, so that no number is used again.
// The night guards against an agent's mistakes: these files are no boundary.
//
// Importable: QUESTION, nightHome, nightDir, stateFile, stateText, problemOf, readNight,
// nightAround, clearFolder, postponed, countPostponed, postpone, removePostponed. Pure `fs`,
// never git: hooks use it.

import {
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { linkProblem, refuseLinks } from "./link-check.mjs";
import { gitFoldersOf, repoRootOf } from "./main-checkout.mjs";
import { MAX_NIGHT_MS } from "./night-times.mjs";
import { realPath } from "./real-path.mjs";

/** The kind of a line that holds a question; its command is AskUserQuestion's input. */
export const QUESTION = "question";

const NIGHT = "odin/night";
const LIST = `${NIGHT}/list`;

/** The git common dir of the repository `cwd` is in: `{ common }`, or `{ problem }`. */
export const nightHome = (cwd) => {
	const root = repoRootOf(realPath(cwd));
	if (root === null) return { problem: `${cwd} is in no git repository` };
	const { common, problem } = gitFoldersOf(root);
	return problem === undefined ? { common } : { problem };
};

/** The night's folder, once no link leads it elsewhere; throws when one does. */
export const nightDir = (common) => {
	refuseLinks(common, LIST);
	return join(common, NIGHT);
};

export const stateFile = (common) => join(common, NIGHT, "state.json");

const listFile = (common, n, end = "json") => join(common, LIST, `${n}.${end}`);

/** Why a read failed, without the text that JSON.parse quotes from the file. */
const whyOf = (error) =>
	error instanceof SyntaxError
		? "it is damaged"
		: (error?.code ?? error?.message ?? error);

const VERSION = 1;

/** The text of the state file for a night between two Dates. */
export const stateText = (from, until, { cross = false } = {}) =>
	`${JSON.stringify({ version: VERSION, from, until, ...(cross ? { cross } : {}) })}\n`;

/** The night that the state `text` gives, as Dates; throws when it gives none. */
const nightIn = (text) => {
	const state = JSON.parse(text);
	if (state?.version !== VERSION)
		throw new Error(`it is not of version ${VERSION}`);
	const from = new Date(state.from ?? Number.NaN);
	const until = new Date(state.until ?? Number.NaN);
	const length = until.getTime() - from.getTime();
	if (Number.isNaN(length)) throw new Error("it lacks a start or end time");
	if (length > MAX_NIGHT_MS) throw new Error("it lasts more than 12 hours");
	return { from, until, cross: state.cross === true };
};

const OFF = Object.freeze({
	on: false,
	cross: false,
	from: null,
	until: null,
	problem: null,
});

/** Why `file` cannot be read, or null when there is none. */
export const problemOf = (file, error) =>
	error?.code === "ENOENT" && linkProblem(file) === null
		? null
		: `cannot read ${file} (${whyOf(error)})`;

/** `{ on, cross, from, until, problem }`: the two Dates while it is on or planned; `problem` when
    a state file is there and cannot be used. Reads that one file. */
export const readNight = (common, now = Date.now()) => {
	const file = stateFile(common);
	try {
		const night = nightIn(readFileSync(file, "utf-8"));
		if (now >= night.until.getTime()) return OFF;
		return { ...OFF, ...night, on: now >= night.from.getTime() };
	} catch (error) {
		return { ...OFF, problem: problemOf(file, error) };
	}
};

// Git keeps the git dir of a submodule in `modules/` of the repository around it, or of
// that repository's worktree.
const INSIDE = /(?:[\\/]worktrees[\\/][^\\/]+)?[\\/]modules[\\/]/g;

/** readNight with its `common`, for the repository of the git common dir `common` and, when
    that is a submodule, those around it: the nearest night that is on; else the nearest
    planned or unreadable one; else its own, which is off. */
export const nightAround = (common, now) => {
	const outer = [...common.matchAll(INSIDE)].map(({ index }) =>
		common.slice(0, index),
	);
	const nights = [common, ...outer.reverse()].map((dir) => ({
		common: dir,
		...readNight(dir, now),
	}));
	return (
		nights.find(({ on }) => on) ??
		nights.find(({ until, problem }) => (until ?? problem) !== null) ??
		nights[0]
	);
};

/** Makes room where a folder is in the place of `file`: an empty one is removed; one that
    holds something is kept, and this throws and names it. */
export const clearFolder = (file) => {
	if (!lstatSync(file, { throwIfNoEntry: false })?.isDirectory()) return;
	const [first] = readdirSync(file);
	if (first !== undefined)
		throw new Error(
			`${file} is a folder and holds something (${first}): look at it and move it away first`,
		);
	rmdirSync(file);
};

const LIST_FILE = /^([1-9]\d*)\.(json|gone)$/;

/** The numbers on the list (`json`) and those kept as `gone`, each in order; throws when
    the list cannot be read. */
const numbersOf = (common) => {
	const dir = join(common, LIST);
	const numbers = { json: [], gone: [] };
	try {
		for (const name of readdirSync(dir)) {
			const [, n, end] = LIST_FILE.exec(name) ?? [];
			if (end !== undefined) numbers[end].push(Number(n));
		}
	} catch (error) {
		if (problemOf(dir, error) !== null) throw error;
	}
	for (const list of Object.values(numbers)) list.sort((a, b) => a - b);
	return numbers;
};

export const countPostponed = (common) => numbersOf(common).json.length;

const TEXTS = ["at", "folder", "kind", "command"];
const TEXTS_OR_NULL = ["place", "branch", "commit", "unsure"];

const isAction = (value) =>
	TEXTS.every((key) => typeof value?.[key] === "string") &&
	!Number.isNaN(Date.parse(value.at)) &&
	TEXTS_OR_NULL.every(
		(key) => value[key] === null || typeof value[key] === "string",
	);

const lineAt = (common, n) => {
	const file = listFile(common, n);
	try {
		const action = JSON.parse(readFileSync(file, "utf-8"));
		if (!isAction(action)) throw new Error("it is no postponed action");
		return { n, action, problem: null };
	} catch (error) {
		return { n, action: null, problem: `${file}: ${whyOf(error)}` };
	}
};

/** Every line of the list in order, `{ n, action, problem }`: one that cannot be read has
    its `problem` and no action. Throws when the list itself cannot be read. */
export const postponed = (common) =>
	numbersOf(common).json.map((n) => lineAt(common, n));

const SAME = ["folder", "branch", "kind", "command"];

const isSame = (line, action, from) =>
	line !== null &&
	Date.parse(line.at) >= from.getTime() &&
	SAME.every((key) => line[key] === action[key]);

/** Puts `action` on the list and returns its number: the one it has when the same action
    (folder, branch and command) was put there since `from`, the start of the night.
    Throws when it cannot be written. */
export const postpone = (common, action, from) => {
	const { json, gone } = numbersOf(common);
	const there = json.find((n) =>
		isSame(lineAt(common, n).action, action, from),
	);
	if (there !== undefined) return there;
	mkdirSync(join(nightDir(common), "list"), { recursive: true });
	const text = `${JSON.stringify(action)}\n`;
	for (let n = Math.max(json.at(-1) ?? 0, gone.at(-1) ?? 0) + 1; ; n++) {
		try {
			writeFileSync(listFile(common, n), text, { flag: "wx" });
			return n;
		} catch (error) {
			// Another window took the number since the list was read.
			if (error?.code !== "EEXIST") throw error;
		}
	}
};

/** Takes the lines `numbers` off the list and keeps the highest one gone. */
export const removePostponed = (common, numbers) => {
	if (numbers.length === 0) return;
	nightDir(common);
	const { gone } = numbersOf(common);
	const highest = Math.max(...numbers, ...gone);
	writeFileSync(listFile(common, highest, "gone"), "");
	for (const n of numbers) rmSync(listFile(common, n), { force: true });
	for (const n of gone)
		if (n < highest) rmSync(listFile(common, n, "gone"), { force: true });
};
