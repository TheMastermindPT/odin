// open-choices.mjs: the product choices that a reader of a contract named as open, in the
// reader's own words. The review record (review-record.mjs) keeps counts and never a
// finding, so the words are kept apart, for the question of the morning (src/night-named.ts):
// one file for each reader and text of a contract,
//   <git-common-dir>/odin/night/readers/<hash of the text>-<role>.json
// with `at`, `night` (whether a night was on), `count` (what the result line counts, or
// null) and `lines`. The newest report of a reader on a text takes the place of the one
// before, and one that names no choice removes it. A line that holds a secret is not kept,
// only that there was one.
//
// Importable: keepOpen, readOpen.

import {
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { refuseLinks } from "./link-check.mjs";
import { REVIEW_ROLES } from "./review-report.mjs";
import { tokenRuleIds } from "./secret-rules.mjs";

/** The folder of the files, in the git common dir. */
const READERS = "odin/night/readers";

const fileOf = (common, text_sha256, role) =>
	join(common, READERS, `${text_sha256}-${role}.json`);

const withoutSecret = ({ kind, said }) => ({
	kind,
	said:
		tokenRuleIds(said).length === 0
			? said
			: "a choice whose line holds a secret, so it is not kept",
});

/** Keeps what the reader `role` named of the contract with the hash `text_sha256`: `lines`
    (review-report.mjs openLines), and `count`, how many its result line counts. */
export const keepOpen = (
	common,
	{ text_sha256, role, isNight, lines, count },
) => {
	refuseLinks(common, READERS);
	const file = fileOf(common, text_sha256, role);
	if (lines.length === 0 && (count ?? 0) === 0) {
		rmSync(file, { force: true });
		return;
	}
	mkdirSync(join(common, READERS), { recursive: true });
	const kept = {
		version: 1,
		at: new Date().toISOString(),
		night: isNight,
		count,
		lines: lines.map(withoutSecret),
	};
	const part = `${file}.${process.pid}`;
	writeFileSync(part, `${JSON.stringify(kept)}\n`);
	renameSync(part, file);
};

const isLine = (line) =>
	typeof line?.said === "string" && ["counted", "small"].includes(line.kind);

const isKept = (value) =>
	!Number.isNaN(Date.parse(value?.at)) &&
	typeof value.night === "boolean" &&
	(value.count === null || Number.isInteger(value.count)) &&
	Array.isArray(value.lines) &&
	value.lines.every(isLine);

/** What one reader named, or null when it named nothing; throws when that cannot be read. */
const readOne = (file) => {
	let text;
	try {
		text = readFileSync(file, "utf-8");
	} catch (error) {
		if (error.code === "ENOENT") return null;
		throw error;
	}
	const value = JSON.parse(text);
	if (!isKept(value)) throw new Error("it is not whole");
	return value;
};

/** What the readers named of the contract with the hash `text_sha256`, and each file of
    theirs that cannot be read. */
export const readOpen = (common, text_sha256) => {
	const reports = [];
	const problems = [];
	for (const role of REVIEW_ROLES) {
		const file = fileOf(common, text_sha256, role);
		try {
			const report = readOne(file);
			if (report !== null) reports.push(report);
		} catch {
			problems.push(file);
		}
	}
	return { reports, problems };
};
