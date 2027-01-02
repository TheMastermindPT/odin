// bound-question.mjs: the questions that Odin writes for approvals and acceptances, each for
// one file or for several, and for an acceptance without some proofs (`waive`), for one. No other question records one: nothing reads the words of a
// question that a session wrote itself.
//
// The header is the id, `<8 hex>.q`, made of all that a yes would cover: the kind, each file
// with its text or its contract, the commit and the notes the developer must see. When one of
// them changes it is another question. What it covers is kept, by its id, in
// `<git-common-dir>/odin/questions/<id>.json` when it is printed, so that the answer can be
// tied to it (said-answers.mjs), whatever the language it is asked in.
//
// Importable: isQuestionId, nameOf, approveQuestion, acceptQuestion, waiveQuestion, printed,
// questionAt, writeWhole, dropOlder, CHOICES, QUESTION_MAX.

import { createHash, randomUUID } from "node:crypto";
import {
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { withoutBookkeeping } from "./append-only.mjs";
import { numbered } from "./interrupted-choice.mjs";
import { realPosix } from "./real-path.mjs";

const QUESTION_ID = /^[0-9a-f]{8}\.q$/;
/** How long a question is kept: its panel may stay open for days. */
const KEPT_MS = 14 * 24 * 60 * 60_000;
/** The most characters of a question that Odin writes (src/question-size.ts says why). */
export const QUESTION_MAX = 1600;

/** Whether `text` is the id of a question that Odin wrote for approvals or acceptances. */
export const isQuestionId = (text) =>
	typeof text === "string" && QUESTION_ID.test(text);

/** `alpha/01-s1` for a slice file of the feature alpha, `designs/brief` for a flat one: the
    same for every worktree. */
export const nameOf = (artifact) =>
	realPosix(artifact)
		.replace(/^.*\/\.odin\/artifacts\//, "")
		.replace(/^features\//, "")
		.replace("/slices/", "/")
		.replace(/\.md$/, "");

/** The label and the description of each choice (src/run-decision.ts offers them too). */
export const CHOICES = Object.freeze({
	accept: ["Accept", "The result is right as it is"],
	approve: ["Approve", "The contract is right as written"],
	changes: ["Request changes", "Say what must be different"],
});

const BUILD = [
	["Approve and build", "Its build starts without another question"],
	["Approve without the build", CHOICES.approve[1]],
];

const WAIVE = [
	"Accept without proof",
	"The gap and this reason are kept in the acceptance record",
];
const DO_NOT = ["Do not accept", "The slice stays open"];

const hashOf = (value) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** `text` and as many of `notes` as fit, and how many are left out. */
const withNotes = (text, notes) => {
	for (let shown = notes.length; shown >= 0; shown -= 1) {
		const left = notes.length - shown;
		const more =
			left === 0
				? []
				: [`${left} more to judge: read the message before this question.`];
		const whole = [text, ...notes.slice(0, shown), ...more].join(" ");
		if (whole.length <= QUESTION_MAX) return whole;
	}
	throw new Error("one question cannot name so many files: ask for fewer");
};

/** `{ id, kind, items, yes, question }`: what is kept, and `question` as AskUserQuestion takes
    it. The first `yes` options are a yes, the one after them the no. */
const bound = ({
	kind,
	items,
	key,
	text,
	notes = [],
	choices,
	no = CHOICES.changes,
}) => {
	const id = `${hashOf([kind, key]).slice(0, 8)}.q`;
	const options = [...choices, no].map(([label, description], at) => ({
		label: numbered(label, at),
		description,
	}));
	const question = { header: id, question: withNotes(text, notes), options };
	return { id, kind, items, yes: choices.length, question };
};

const namesIn = (items) => items.map(({ name }) => name).join(" and ");

/** The question for the approval of `artifacts` as they are written now, with `isBuild` for
    the build too. */
export const approveQuestion = (artifacts, isBuild = false) => {
	const items = artifacts.map((artifact) => ({
		name: nameOf(artifact),
		text: readFileSync(artifact, "utf-8"),
	}));
	const texts = items.map(({ name, text }) => [name, withoutBookkeeping(text)]);
	const verb = items.length === 1 ? "it is" : "they are";
	const build = isBuild ? ", and does the build start" : "";
	return bound({
		kind: "approve",
		items,
		key: [isBuild, texts],
		text: `Do you approve ${namesIn(items)} as ${verb} written now${build}?`,
		choices: isBuild ? BUILD : [CHOICES.approve],
	});
};

/** The question that asks to accept `slices`, each `{ artifact, hash, commit, notes }`: the
    slice file, the hash of the contract that governs it, the commit it was built at (a full
    id) and what the developer must see. */
export const acceptQuestion = (slices) => {
	const items = slices.map(({ artifact, hash, commit, notes = [] }) => ({
		name: nameOf(artifact),
		...{ hash, commit, notes },
	}));
	const commits = [...new Set(items.map(({ commit }) => commit.slice(0, 7)))];
	return bound({
		kind: "accept",
		items,
		key: items,
		text: `Do you accept ${namesIn(items)} as built at commit ${commits.join(" and ")}?`,
		notes: [...new Set(items.flatMap(({ notes }) => notes))],
		choices: [CHOICES.accept],
	});
};

/** The question `text` (src/waiver-text.ts) that asks to accept one slice, as acceptQuestion
    takes it, without some of its proofs: `gap` is a hash of all that is missing, why, and what
    else the developer must see. */
export const waiveQuestion = ({ artifact, hash, commit, gap }, text) => {
	const items = [{ name: nameOf(artifact), hash, commit, notes: [], gap }];
	return bound({
		...{ kind: "waive", items, key: items, text },
		...{ choices: [WAIVE], no: DO_NOT },
	});
};

// ---- the files ----

/** Writes `value` to `file` through a temp file, so that no reader sees half of it. */
export const writeWhole = (file, value) => {
	mkdirSync(dirname(file), { recursive: true });
	const next = `${file}.${randomUUID()}.tmp`;
	try {
		writeFileSync(next, JSON.stringify(value), { flag: "wx" });
		renameSync(next, file);
	} finally {
		rmSync(next, { force: true });
	}
};

/** Removes the files in `folder` that were written more than `ms` ago. One that another
    process removed meanwhile is gone all the same. */
export const dropOlder = (folder, ms) => {
	for (const name of readdirSync(folder)) {
		const file = join(folder, name);
		const at = statSync(file, { throwIfNoEntry: false })?.mtimeMs;
		if (at !== undefined && Date.now() - at > ms) rmSync(file, { force: true });
	}
};

const folderOf = (commonDir) => join(commonDir, "odin", "questions");

/** Keeps what the question `asked` covers in the repository with the git folder `commonDir`,
    and gives the question to ask. */
export const printed = (commonDir, asked) => {
	const folder = folderOf(commonDir);
	writeWhole(join(folder, `${asked.id}.json`), asked);
	dropOlder(folder, KEPT_MS);
	return asked.question;
};

/** What the question `id` covers, or null when nothing here says it: Odin never printed it, or
    its file is gone or damaged. An answer to it is then none (said-answers.mjs). */
export const questionAt = (commonDir, id) => {
	if (!isQuestionId(id)) return null;
	try {
		const file = join(folderOf(commonDir), `${id}.json`);
		const kept = JSON.parse(readFileSync(file, "utf-8"));
		return Array.isArray(kept.items) && Array.isArray(kept.question.options)
			? kept
			: null;
	} catch {
		return null;
	}
};
