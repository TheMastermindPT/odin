// night-offer.mjs: when Claude may offer the night (hooks/offer-night.mjs), kept once for
// every worktree of a repository in `<git-common-dir>/odin/night/offer.json`:
// `{ version, evening, again }`. `evening` is the moment `night.offer_from` came round
// when the night was last offered, so each evening has one offer, answered or not; `again`
// is when "Later" brings it back (`odin night later`), or null. An evening lasts until the
// next morning. A file that cannot be read offers nothing: `odin night` names it, and
// `odin night off` removes it.
//
// Importable: offerFile, offerProblem, takeOffer, offerLater. Pure `fs`.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { nightDir, problemOf } from "./night.mjs";
import { lastAt, MORNING, nextAt } from "./night-times.mjs";

const VERSION = 1;
const AGAIN_MS = 60 * 60 * 1000;

export const offerFile = (common) => join(nightDir(common), "offer.json");

const timeOf = (value) => {
	const time = new Date(value).getTime();
	if (Number.isNaN(time)) throw new Error("it holds a time nobody can read");
	return time;
};

/** The last offer, `{ evening, again }` in ms, or null for none; throws when its file
    cannot be read. */
const readOffer = (common) => {
	const file = offerFile(common);
	try {
		const { version, evening, again } = JSON.parse(readFileSync(file, "utf-8"));
		if (version !== VERSION) throw new Error(`it is not of version ${VERSION}`);
		return {
			evening: timeOf(evening ?? Number.NaN),
			again: again === null ? null : timeOf(again ?? Number.NaN),
		};
	} catch (error) {
		const problem = problemOf(file, error);
		if (problem === null) return null;
		throw new Error(problem);
	}
};

/** Why the file of the last offer cannot be read, or null. */
export const offerProblem = (common) => {
	try {
		readOffer(common);
		return null;
	} catch (error) {
		return error.message;
	}
};

/** Writes the offer through a temp file, so a reader never sees half. */
const writeOffer = (common, evening, again) => {
	const file = offerFile(common);
	const next = `${file}.${process.pid}.tmp`;
	const text = JSON.stringify({ version: VERSION, evening, again });
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(next, `${text}\n`);
	renameSync(next, file);
};

/** Has the hour of "Later" passed? */
const isBack = ({ again }, now) => again !== null && now.getTime() >= again;

/** True when the night may be offered at `now` (a Date), with evenings that begin at the
    time `from`; the offer is then taken, so that no other message brings it. Throws when
    the last offer cannot be read or this one not be written. */
export const takeOffer = (common, from, now) => {
	const evening = lastAt(from, now);
	if (now >= nextAt(MORNING, evening)) return false;
	const last = readOffer(common);
	const isNew = last?.evening !== evening.getTime();
	if (!isNew && !isBack(last, now)) return false;
	writeOffer(common, evening, null);
	return true;
};

/** Brings the offer of this evening back an hour after `now`: `{ again }`, null when the
    evening ends before that. Throws when there was no offer. */
export const offerLater = (common, now) => {
	const last = readOffer(common);
	if (last === null) throw new Error("the night has not been offered yet");
	const evening = new Date(last.evening);
	const again = new Date(now.getTime() + AGAIN_MS);
	writeOffer(common, evening, again);
	return { again: again < nextAt(MORNING, evening) ? again : null };
};
