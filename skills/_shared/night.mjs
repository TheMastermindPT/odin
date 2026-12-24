// night.mjs: the files of `odin night`, one set for every worktree of a repository, in
// `<git-common-dir>/odin/night/`:
//   state.json     `{ version, from, until }`, two ISO times. The night is on between them
//                  and ends by itself. A file that cannot be read, of another version, of
//                  a night longer than MAX_NIGHT_MS or of one that has not begun counts as
//                  off, with `problem` naming it: never silently.
//   list/<n>.json  one postponed command, written by the approval hook and removed by
//                  `odin night list --clear`. One file for each, not lines of one log: a
//                  line can then go away while a hook adds another, and #<n> stays the
//                  same action. It is made with `wx`, so two windows never share a number.
//   list/<n>.gone  empty: the highest number cleared, so that no number is used again.
// The night guards against an agent's mistakes: these files are no boundary.
//
// Importable: MAX_NIGHT_MS, nightHome, nightDir, stateFile, stateText, readNight, clockOf,
// postponed, countPostponed, postpone, removePostponed. Pure `fs`, never git: the hook uses it.

import {
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { linkProblem, refuseLinks } from "./link-check.mjs";
import { gitFoldersOf, repoRootOf } from "./main-checkout.mjs";
import { realPath } from "./real-path.mjs";

export const MAX_NIGHT_MS = 12 * 60 * 60 * 1000;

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

/** `date` as `HH:MM` on this computer's clock. */
export const clockOf = (date) =>
	[date.getHours(), date.getMinutes()]
		.map((part) => String(part).padStart(2, "0"))
		.join(":");

const VERSION = 1;

/** The text of the state file for a night between two Dates. */
export const stateText = (from, until) =>
	`${JSON.stringify({ version: VERSION, from, until })}\n`;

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
	return { from, until };
};

const OFF = Object.freeze({
	on: false,
	from: null,
	until: null,
	problem: null,
});

/** Why `file` cannot be read, or null when there is none. */
const problemOf = (file, error) =>
	error?.code === "ENOENT" && linkProblem(file) === null
		? null
		: `cannot read ${file} (${whyOf(error)})`;

/** `{ on, from, until, problem }`: the two Dates only while it is on; `problem` when a
    state file is there and cannot be used. Reads that one file. */
export const readNight = (common, now = Date.now()) => {
	const file = stateFile(common);
	try {
		const { from, until } = nightIn(readFileSync(file, "utf-8"));
		if (now >= until.getTime()) return OFF;
		if (now >= from.getTime()) return { ...OFF, on: true, from, until };
		const problem = `${file} starts at ${clockOf(from)}, later than this computer's clock says: was the clock set back?`;
		return { ...OFF, problem };
	} catch (error) {
		return { ...OFF, problem: problemOf(file, error) };
	}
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
