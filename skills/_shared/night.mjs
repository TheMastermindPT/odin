// night.mjs: the files of `odin night`, one set for every worktree of a repository, in
// `<git-common-dir>/odin/night/`:
//   state.json     `{ version, from, until }`, two ISO times. The night is on between them
//                  and ends by itself. A file that cannot be read, of another version, or
//                  of a night longer than MAX_NIGHT_MS counts as off, with `problem`
//                  naming it: never silently.
//   list/<n>.json  one postponed action, written by the approval hook and removed by
//                  `odin night list --clear`. One file for each, not lines of one log: a
//                  line can then go away while a hook adds another, and #<n> stays the
//                  same action. It is made with `wx`, so two windows never share a number.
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

const listFile = (common, n) => join(common, LIST, `${n}.json`);

const codeOf = (error) => error?.code ?? error?.message ?? error;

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

const OFF = Object.freeze({ on: false, until: null, problem: null });

/** Why the state file cannot be used, or null when there is none. */
const stateProblem = (file, error) =>
	error?.code === "ENOENT" && linkProblem(file) === null
		? null
		: `cannot read ${file} (${codeOf(error)})`;

/** `{ on, until, problem }`: `until` (a Date) only while it is on; `problem` when a state
    file is there and cannot be used. Reads that one file. */
export const readNight = (common, now = Date.now()) => {
	const file = stateFile(common);
	try {
		const { from, until } = nightIn(readFileSync(file, "utf-8"));
		const on = from.getTime() <= now && now < until.getTime();
		return on ? { ...OFF, on, until } : OFF;
	} catch (error) {
		return { ...OFF, problem: stateProblem(file, error) };
	}
};

const LINE_FILE = /^([1-9]\d*)\.json$/;

/** The numbers on the list, in order; throws when it cannot be read. */
const numbersOf = (common) => {
	const dir = join(common, LIST);
	try {
		return readdirSync(dir)
			.map((name) => Number(LINE_FILE.exec(name)?.[1]))
			.filter((n) => n > 0)
			.sort((a, b) => a - b);
	} catch (error) {
		if (stateProblem(dir, error) === null) return [];
		throw error;
	}
};

export const countPostponed = (common) => numbersOf(common).length;

const TEXTS = ["at", "folder", "kind", "command"];
const TEXTS_OR_NULL = ["place", "branch", "commit"];

const isAction = (value) =>
	TEXTS.every((key) => typeof value?.[key] === "string") &&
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
		return { n, action: null, problem: `${file}: ${codeOf(error)}` };
	}
};

/** Every line of the list in order, `{ n, action, problem }`: one that cannot be read has
    its `problem` and no action. Throws when the list itself cannot be read. */
export const postponed = (common) =>
	numbersOf(common).map((n) => lineAt(common, n));

const SAME = ["folder", "branch", "kind", "command"];

const isSame = (a, b) => SAME.every((key) => a?.[key] === b[key]);

/** Puts `action` on the list and returns its number: the one it has when the same action
    (folder, branch and command) is there. Throws when it cannot be written. */
export const postpone = (common, action) => {
	const lines = postponed(common);
	const there = lines.find((line) => isSame(line.action, action));
	if (there !== undefined) return there.n;
	mkdirSync(join(nightDir(common), "list"), { recursive: true });
	const text = `${JSON.stringify(action)}\n`;
	for (let n = (lines.at(-1)?.n ?? 0) + 1; ; n++) {
		try {
			writeFileSync(listFile(common, n), text, { flag: "wx" });
			return n;
		} catch (error) {
			// Another window took the number since the list was read.
			if (error?.code !== "EEXIST") throw error;
		}
	}
};

/** Removes line `n` from the list. */
export const removePostponed = (common, n) => {
	nightDir(common);
	rmSync(listFile(common, n), { force: true });
};
