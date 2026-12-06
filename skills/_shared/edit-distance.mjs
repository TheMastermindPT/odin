// edit-distance.mjs: the one owner of edit distance, for "did you mean" hints.
//   editDistance   the Levenshtein distance, case-sensitive, except that two words that
//                  differ only in case are 1 apart (never 0, never their full length)
//   nearestWithin  the single known word nearest a word within `maxDistance` edits, or
//                  undefined: when none is that near, when two are equally nearest, or
//                  when the word is longer than `maxLength` (never compared at all)
// Pure: no input is changed, nothing is read.

/** The Levenshtein distance between `a` and `b`; a case-only difference is 1. */
export const editDistance = (a, b) => {
	if (a !== b && a.toLowerCase() === b.toLowerCase()) return 1;
	let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
	for (let i = 1; i <= a.length; i++) {
		const row = [i];
		for (let j = 1; j <= b.length; j++)
			row[j] = Math.min(
				previous[j] + 1,
				row[j - 1] + 1,
				previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
			);
		previous = row;
	}
	return previous[b.length];
};

/** The one word of `known` nearest `word` within `maxDistance` edits, or undefined when
    none is, when the nearest is a tie, or when `word` is longer than `maxLength`. */
export const nearestWithin = (word, known, { maxDistance, maxLength }) => {
	if (word.length > maxLength) return undefined;
	let best;
	let bestDistance = maxDistance + 1;
	let tied = false;
	for (const candidate of known) {
		const distance = editDistance(word, candidate);
		if (distance < bestDistance) {
			[best, bestDistance, tied] = [candidate, distance, false];
		} else if (distance === bestDistance) tied = true;
	}
	return tied ? undefined : best;
};
