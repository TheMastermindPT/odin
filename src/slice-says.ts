// slice-says.ts: what a slice does and how to try it, in the words of its own file, for the
// question that the developer gets in the morning (night-notes.ts): they did not see the
// night's work begin. The design guide asks for two lines in the slice file:
//   Does: <what they get, in one plain sentence>
//   Try it: <how to see it>
// An older file has none. The first behavior of its contract then says what it does, and how
// to try it is said to be missing, never made up.
//
// Importable: sliceSays.

import {
	behaviorText,
	contractSections,
} from "../skills/_shared/test-contract.mjs";

const lineOf = (name: string): RegExp =>
	new RegExp(String.raw`^\s*(?:[-*]\s+)?\**${name}:\**\s*(\S.*)$`, "im");
const DOES = lineOf("Does");
const TRY = lineOf("Try it");
const LONGEST = 240;

/** What the first behavior of the first contract in `text` says. */
const firstBehavior = (text: string): string | undefined =>
	contractSections(text)
		.flatMap(({ body }) => body.map(({ line }) => behaviorText(line)))
		.find((said) => said !== null) ?? undefined;

/** `text` on one line, short, with an end. */
const sentence = (text: string): string => {
	const line = text.trim().replace(/\s+/g, " ");
	const cut =
		line.length > LONGEST ? `${line.slice(0, LONGEST).trimEnd()}…` : line;
	return /[.!?…]$/.test(cut) ? cut : `${cut}.`;
};

/** What the slice `id` with the file `text` does, and how to try it. */
export const sliceSays = (id: string, text: string): string => {
	const does = DOES.exec(text)?.[1] ?? firstBehavior(text);
	const way = TRY.exec(text)?.[1];
	return [
		does === undefined
			? `${id}: its file does not say in one line what it does.`
			: `${id} does this: ${sentence(does)}`,
		way === undefined
			? "Its file does not say how to try it."
			: `To try it: ${sentence(way)}`,
	].join(" ");
};
