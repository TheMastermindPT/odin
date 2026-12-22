// mutation-words.mjs: how `mutation.command` (odin-config.mjs) says where the changed files
// go. Every mutation tool takes its file list in its own way, so the command names the
// place and Odin only fills it in:
//   {files}    the word is repeated once per file: `--file={files}` becomes `--file=a.rs
//              --file=b.rs`, and `{files}` alone one word per file
//   {files:,}  the files joined by commas in one word, as Stryker's --mutate takes them
// A command with neither is whole: it runs as written.
//
// Importable: placeholderProblem, takesFiles, withFiles.

const EACH = "{files}";
const JOINED = "{files:,}";
const PLACES = /\{files(?::,)?\}/g;
const UNKNOWN = /\{files\b(?!\}|:,\})/;

/** What is wrong with the placeholders of `words`, or null. */
export const placeholderProblem = (words) => {
	if (words.some((word) => UNKNOWN.test(word)))
		return `knows only the placeholders ${EACH} and ${JOINED}`;
	return takesFiles(words.slice(0, 1))
		? "must start with a program, not with a file placeholder"
		: null;
};

/** True when a word of `words` has a place for the files. */
export const takesFiles = (words) =>
	words.some((word) => word.includes(EACH) || word.includes(JOINED));

/** Throws when a file name would read as something else in the command. */
const checkNames = (words, files) => {
	const option = files.find((file) => file.startsWith("-"));
	if (option !== undefined)
		throw new Error(`a changed file reads as an option: ${option}`);
	const split = files.find((file) => file.includes(","));
	if (split !== undefined && words.some((word) => word.includes(JOINED)))
		throw new Error(`${JOINED} cannot hold a file name with a comma: ${split}`);
};

/** `words` with `files` in the places the placeholders name; throws on a file name that
    would not come through as one file. */
export const withFiles = (words, files) => {
	checkNames(words, files);
	const joined = files.join(",");
	// Both placeholders in one pass: a file name may hold a placeholder's own text.
	const filled = (word, file) =>
		word.replace(PLACES, (place) => (place === EACH ? file : joined));
	return words.flatMap((word) =>
		word.includes(EACH)
			? files.map((file) => filled(word, file))
			: [filled(word, "")],
	);
};
