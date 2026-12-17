// _reach-writes.mjs — what a copy, move, download or extraction reaches, for the
// shell-write rule (_shell-writes.mjs) and through it the protected-path guard
// (_protected-paths.mjs). Each target carries a `reach`:
//
//   "place"   a sure write: judged by its own place too (the plugin's folder, the
//             user's git config, a repository's hooks folder)
//   "holds"   a removal, rename or extraction: also asks when the folder it
//             reaches holds a protected path
//
//   copies    the destination, and the path each source makes there
//             (`cp -r src/.claude .` makes `./.claude`)
//   mv        each source holds (a rename removes it), the destination, and the
//             paths the sources make there
//   rsync     the last operand, and the paths the sources make there
//   curl -o, wget -O        the file written
//   tar -x (-C), unzip (-d) the folder extracted into, the cwd by default
//
// Words are the hook tokenizer's; a made-up word (`{ value: "." }`) stands for a
// default folder. Importable: createdTargets, moveTargets, rsyncTargets,
// downloadTargets, extractTargets.

/** A target as _shell-writes.mjs makes them, with its reach. */
const reached = (word, value, reach, firm = true) => ({
	word,
	value,
	keepsOdin: true,
	firm,
	reach,
});

const isOperand = (word) => !/^-./.test(word.value);

/** The last part of a path, without trailing separators. */
const lastPart = (value) =>
	value
		.replace(/[\\/]+$/, "")
		.split(/[\\/]/)
		.pop() ?? "";

/** The paths `sources` make in the destination `dest` (`{ word, value }`). */
export function createdTargets(dest, sources) {
	return sources
		.map((source) => lastPart(source.value))
		.filter((name) => name !== "" && name !== "." && name !== "..")
		.map((name) =>
			reached(
				dest.word,
				`${dest.value.replace(/[\\/]+$/, "")}/${name}`,
				"place",
			),
		);
}

/** mv: each source holds (a rename removes it), the last operand is the
    destination, and the sources make their names there. */
export function moveTargets(args) {
	const operands = args.filter(isOperand);
	if (operands.length < 2)
		return operands.map((word) => reached(word, word.value, "holds"));
	const dest = operands.at(-1);
	const sources = operands.slice(0, -1);
	return [
		...sources.map((word) => reached(word, word.value, "holds")),
		reached(dest, dest.value, "place"),
		...createdTargets({ word: dest, value: dest.value }, sources),
	];
}

/** rsync: the last operand is the destination. */
export function rsyncTargets(args) {
	const operands = args.filter(isOperand);
	if (operands.length < 2) return [];
	const dest = operands.at(-1);
	return [
		reached(dest, dest.value, "place"),
		...createdTargets({ word: dest, value: dest.value }, operands.slice(0, -1)),
	];
}

// The options that name the file a download writes.
const OUTPUT_OPTIONS = {
	curl: { short: "-o", long: "--output" },
	wget: { short: "-O", long: "--output-document" },
};

/** Does `v` start with the short option `short` and hold its value too (`-ofile`)? */
const joinsShort = (v, short) =>
	v.startsWith(short) && v.length > short.length && !v.startsWith("--");

/** The `{ word, value }` an option `short`/`long` gives at `k`, or null. */
function optionAt(args, k, { short, long }) {
	const v = args[k].value;
	if (v === short || v === long)
		return { word: args[k + 1], value: args[k + 1]?.value };
	if (long !== undefined && v.startsWith(`${long}=`))
		return { word: args[k], value: v.slice(long.length + 1) };
	if (joinsShort(v, short))
		return { word: args[k], value: v.slice(short.length) };
	return null;
}

/** Every value of an option in `args`. */
const optionValues = (args, option) =>
	args
		.map((_, k) => optionAt(args, k, option))
		.filter((hit) => hit !== null && hit.word !== undefined);

/** curl -o and wget -O: the file written. */
export function downloadTargets(name, args) {
	return optionValues(args, OUTPUT_OPTIONS[name]).map(({ word, value }) =>
		reached(word, value, "place"),
	);
}

const CWD = { value: "." };
const TAR_DIRECTORY = { short: "-C", long: "--directory" };
const UNZIP_DIRECTORY = { short: "-d" };
// unzip modes that only list or test.
const UNZIP_READS = new Set(["-l", "-t", "-v", "-z", "-Z"]);

/** Does a tar call extract (`x` in its first cluster, or --extract/--get)? */
const tarExtracts = (args) =>
	args.some(
		(w, k) =>
			w.value === "--extract" ||
			w.value === "--get" ||
			(/^-?[A-Za-z]*x[A-Za-z]*$/.test(w.value) &&
				(k === 0 || w.value[0] === "-")),
	);

/** The folder each extraction writes into: its directory options, or the cwd. */
function extractFolders(args, option) {
	const dirs = optionValues(args, option);
	return (dirs.length === 0 ? [{ word: CWD, value: "." }] : dirs).map(
		({ word, value }) => reached(word, value, "holds"),
	);
}

/** tar -x and unzip: the folder they extract into; null for another command. */
export function extractTargets(name, args) {
	if (name === "tar")
		return tarExtracts(args) ? extractFolders(args, TAR_DIRECTORY) : [];
	if (name === "unzip")
		return args.some((w) => UNZIP_READS.has(w.value))
			? []
			: extractFolders(args, UNZIP_DIRECTORY);
	return null;
}

export const isDownloader = (name) => Object.hasOwn(OUTPUT_OPTIONS, name);
