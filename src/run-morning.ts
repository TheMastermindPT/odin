// run-morning.ts: the words of a question of `odin run` (run-decision.ts) that comes after a
// night: many of them wait then, and the developer saw none of the work. So a contract is
// asked with what it promises, a short line for each behavior, and a result without the
// names of the reviewers, the commit and the command that records a yes. What the proofs or
// the reviews miss is still said. By day the question is the one that `odin next` words.
//
// Importable: morningQuestion.

import { basename } from "node:path";
import {
	behaviorText,
	contractSections,
} from "../skills/_shared/test-contract.mjs";

const LONGEST = 140;

const short = (text: string): string => {
	const line = text.trim().replace(/\s+/g, " ");
	return line.length > LONGEST ? `${line.slice(0, LONGEST).trimEnd()}…` : line;
};

/** The text of each file that a yes approves, by its path. */
type Contracts = { readonly [file: string]: string };

/** What the contracts in `text` promise, a line each. */
const promisesIn = (text: string): readonly string[] =>
	contractSections(text)
		.flatMap(({ body }) => body.map(({ line }) => behaviorText(line)))
		.flatMap((said) => (said === null ? [] : [`- ${short(said)}`]));

const promises = (contracts: Contracts): readonly string[] => {
	const all = Object.entries(contracts);
	return all.flatMap(([file, text]) => {
		const lines = promisesIn(text);
		if (lines.length === 0) return [`${basename(file)} names no behavior.`];
		const whose = all.length === 1 ? "It" : basename(file);
		return [`${whose} promises:`, ...lines];
	});
};

const CLEAN =
	/then odin accept: .* reported 0 blockers at \S+, with (\d+) concerns? and (\d+) suggestions?(?:; (.*))?$/;

/** `2 concerns`; "" for none. */
const counted = (count: string | undefined, what: string): string =>
	count === "0" ? "" : `${count} ${what}${count === "1" ? "" : "s"}`;

/** What the proofs and the reviews of a result say, or what is missing there. */
const standing = (decision: string): string => {
	const clean = CLEAN.exec(decision);
	if (clean === null)
		return `(${decision.replace(/,? then odin accept\b(?: for each)?/, "")})`;
	const [, concerns, suggestions, missing] = clean;
	const some = [
		counted(concerns, "concern"),
		counted(suggestions, "suggestion"),
	].filter(Boolean);
	const found =
		some.length === 0
			? "its reviews found no problem"
			: `its reviews found no blocker, but ${some.join(" and ")}`;
	const but = missing === undefined ? "" : ` But ${missing}.`;
	return `Its proofs are complete, and ${found}.${but}`;
};

const ASKS: { readonly [state: string]: string } = {
	approve: "do you approve this contract?",
	"re-approve":
		"it changed after you approved it. Do you approve it as it is now?",
};

type Asked = {
	readonly label: string;
	readonly state: string;
	readonly decision: string;
	/** Whether a yes accepts a result. */
	readonly isResult: boolean;
	readonly contracts?: Contracts | undefined;
};

/** The question about `asked` after a night; null when the words of the day are as short. */
export const morningQuestion = (asked: Asked): string | null => {
	const { label, state, decision, isResult, contracts = {} } = asked;
	if (isResult)
		return `${label}: do you accept the result? ${standing(decision)}`;
	const ask = ASKS[state];
	const said = promises(contracts);
	return ask === undefined || said.length === 0
		? null
		: [`${label}: ${ask}`, ...said].join("\n");
};
