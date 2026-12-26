// night-choices.ts: what was chosen without the developer while `odin night` was on, one
// file for each choice in `<git-common-dir>/odin/night/choices/`:
//   <n>.json        the choice, as `odin night took` or `odin run` wrote it. It is made with
//                   `wx`, so two sessions never share a number, and it is never changed;
//   <n>.ruled.json  what the developer said of it in the morning: keep it or turn it round.
// A choice is no approval and no acceptance, and nothing reads it as one: it is only told,
// in the question where the developer says yes (night-notes.ts). A file that cannot be read
// is told there as well, never left out.
//
// Importable: KINDS, Kind, Choice, addChoice, hasChoices, readChoices, ruleOn, Ruling.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { refuseLinks } from "../skills/_shared/link-check.mjs";
import { problemOf } from "../skills/_shared/night.mjs";
import type { AbsPath } from "./packet-types.ts";

/** In the order they are told: a product choice is the one that most needs a look. */
export const KINDS = ["product", "finding", "procedure"] as const;
export type Kind = (typeof KINDS)[number];

/** What the developer said: keep it, or turn it round `to` another option. For the second
    also how the work stood then, its commit and the hash of its contract (night-notes.ts),
    to tell whether it was changed since. */
export type Ruling =
	| { readonly ruled: "keep" }
	| {
			readonly ruled: "turn";
			readonly to: string;
			readonly commit: string | null;
			readonly contract: string | null;
	  };

type Given = {
	readonly kind: Kind;
	readonly feature: string;
	/** The id of the slice it is about, one that may have no file yet. */
	readonly slice: string;
	/** What had to be decided, what was taken, and what else there was. */
	readonly what: string;
	readonly took: string;
	readonly instead: readonly string[];
	readonly why: string;
	/** What it costs to undo it. */
	readonly undo: string;
	/** Whether a slice built on this one would have to be done again if it were turned
	    round (night-rests.ts); absent when nobody said. */
	readonly rests_above?: boolean;
	/** The branch and commit checked out when it was taken. */
	readonly branch: string;
	readonly commit: string | null;
};

export type Choice = Given & {
	readonly n: number;
	readonly at: string;
	readonly ruling: Ruling | null;
};

const CHOICES = "odin/night/choices";

const folderOf = (common: AbsPath): AbsPath => {
	refuseLinks(common, CHOICES);
	return join(common, CHOICES);
};

const FILE = /^([1-9]\d*)\.json$/;

/** The numbers of the choices, in order; none without a folder. */
const numbersIn = (common: AbsPath): number[] => {
	const folder = folderOf(common);
	try {
		return readdirSync(folder)
			.flatMap((name) => FILE.exec(name)?.[1] ?? [])
			.map(Number)
			.sort((a, b) => a - b);
	} catch (error) {
		if (problemOf(folder, error) === null) return [];
		throw error;
	}
};

/** Whether a night ever took a choice in the repository. */
export const hasChoices = (common: AbsPath): boolean =>
	numbersIn(common).length > 0;

const isObject = (value: unknown): value is { readonly [f: string]: unknown } =>
	typeof value === "object" && value !== null;

const TEXTS = ["at", "feature", "slice", "what", "took", "why", "undo"];

const isTexts = (value: unknown): boolean =>
	Array.isArray(value) && value.every((one) => typeof one === "string");

const isChoice = (value: unknown): value is Omit<Choice, "n" | "ruling"> =>
	isObject(value) &&
	isTexts([...TEXTS, "branch"].map((field) => value[field])) &&
	!Number.isNaN(Date.parse(String(value.at))) &&
	KINDS.some((kind) => kind === value.kind) &&
	isTexts(value.instead) &&
	["boolean", "undefined"].includes(typeof value.rests_above) &&
	isTextOrNull(value.commit);

const isTextOrNull = (value: unknown): boolean =>
	value === null || typeof value === "string";

const isRuling = (value: unknown): value is Ruling =>
	isObject(value) &&
	(value.ruled === "keep" ||
		(value.ruled === "turn" &&
			typeof value.to === "string" &&
			isTextOrNull(value.commit) &&
			isTextOrNull(value.contract)));

/** What `file` holds, or null when it is not there; throws when it cannot be read or is
    not what `isIt` takes. */
const readAs = <T>(
	file: AbsPath,
	isIt: (value: unknown) => value is T,
): T | null => {
	try {
		const value: unknown = JSON.parse(readFileSync(file, "utf-8"));
		if (isIt(value)) return value;
	} catch (error) {
		const problem = problemOf(file, error);
		if (problem === null) return null;
		throw new Error(problem);
	}
	throw new Error(`cannot read ${file} (it is not whole)`);
};

/** Every choice in order, and why each that cannot be read cannot. Throws when the folder
    itself cannot be read. */
export const readChoices = (
	common: AbsPath,
): { readonly choices: readonly Choice[]; readonly problems: string[] } => {
	const folder = folderOf(common);
	const problems: string[] = [];
	const choices = numbersIn(common).flatMap((n) => {
		try {
			const choice = readAs(join(folder, `${n}.json`), isChoice);
			const ruling = readAs(join(folder, `${n}.ruled.json`), isRuling);
			return choice === null ? [] : [{ ...choice, n, ruling }];
		} catch (error) {
			problems.push(error instanceof Error ? error.message : String(error));
			return [];
		}
	});
	return { choices, problems };
};

/** Keeps `given` and returns its number. Throws when it cannot be written. */
export const addChoice = (common: AbsPath, given: Given): number => {
	const folder = folderOf(common);
	mkdirSync(folder, { recursive: true });
	const text = `${JSON.stringify({ version: 1, at: new Date().toISOString(), ...given })}\n`;
	for (let n = (numbersIn(common).at(-1) ?? 0) + 1; ; n += 1) {
		try {
			writeFileSync(join(folder, `${n}.json`), text, { flag: "wx" });
			return n;
		} catch (error) {
			// Another session took the number since the folder was read.
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		}
	}
};

/** Keeps what the developer said of the choice `n`; a later word takes the place of an
    earlier one. */
export const ruleOn = (common: AbsPath, n: number, ruling: Ruling): void =>
	writeFileSync(
		join(folderOf(common), `${n}.ruled.json`),
		`${JSON.stringify({ at: new Date().toISOString(), ...ruling })}\n`,
	);
