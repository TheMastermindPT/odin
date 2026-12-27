// _ps-paths.mjs: how a PowerShell path value names files (W4 fix 1 round 3 T3),
// for the shell-write rule (_shell-writes.mjs). A value is a top-level comma
// list (`log.txt,.git\config`), each piece judged on its own, with any
// `FileSystem::` provider prefix dropped. A .NET file method
// (`[IO.File]::WriteAllText(path, text)`) writes its leading path arguments,
// which are firm; its other methods, and `[IO.Path]`, only read or compute.
//
// Words are the hook tokenizer's: `raw` marks quoted characters, `dynamicAt`
// where run-time parts stand in `value`. Importable: pathPieces,
// isPsNull, withoutProvider, netFileTargets, netFileTargetsIn, isNetFileCall.

const PROVIDER_PREFIX = /^(microsoft\.powershell\.core\\)?filesystem::/i;

/** Does a run-time part stand from `from` to `to`? Unknown places (`parts`
    undefined) count anywhere. */
const hasRunTimePart = (parts, from, to) =>
	parts === undefined || parts.some((at) => at >= from && at <= to);

/** Is `word`'s text from `from` to `to` computed: a run-time part there, or a
    glob in its unquoted text? */
function sliceComputed(word, from, to, isComputed) {
	if (word.dynamic && hasRunTimePart(word.dynamicAt, from, to)) return true;
	const raw = (word.raw ?? word.value).slice(from, to);
	return isComputed({ value: word.value.slice(from, to), raw, dynamic: false });
}

/** The comma-separated pieces of a path word, `{ value, computed }`. */
export function pathPieces(word, isComputed) {
	const raw = word.raw ?? word.value;
	const cuts = [-1];
	for (let i = 0; i < raw.length; i++) if (raw[i] === ",") cuts.push(i);
	cuts.push(raw.length);
	return cuts.slice(1).map((end, k) => {
		const from = cuts[k] + 1;
		return {
			value: word.value.slice(from, end).replace(PROVIDER_PREFIX, ""),
			computed: sliceComputed(word, from, end, isComputed),
		};
	});
}

/** PowerShell `$null` (`> $null`) discards the output: no file. */
export const isPsNull = (word, mode) =>
	mode === "ps" &&
	word.value === "" &&
	word.vars?.length === 1 &&
	/^null$/i.test(word.vars[0]);

/** `path` without a provider prefix. */
export const withoutProvider = (path) => path.replace(PROVIDER_PREFIX, "");

const NET_FILE_CALL = /^\[(system\.)?io\.(file|directory|path)\]::(\w+)$/i;

// How many leading arguments each writing method takes as paths.
const NET_PATH_COUNTS = new Map([
	...[
		"writealltext",
		"writealllines",
		"writeallbytes",
		"appendalltext",
		"appendalllines",
		"writealltextasync",
		"writealllinesasync",
		"writeallbytesasync",
		"appendalltextasync",
		"appendalllinesasync",
		"create",
		"createtext",
		"appendtext",
		"openwrite",
		"open",
		"delete",
		"setattributes",
		"encrypt",
		"decrypt",
		"setcreationtime",
		"setcreationtimeutc",
		"setlastwritetime",
		"setlastwritetimeutc",
		"setlastaccesstime",
		"setlastaccesstimeutc",
		"setunixfilemode",
		"createdirectory",
	].map((m) => [m, 1]),
	["copy", 2],
	["move", 2],
	["createsymboliclink", 2],
	["replace", 3],
]);

/** Is a method call (`{ name, items }`, as the tokenizer records it on its
    word) one of a `[IO.File]`, `[IO.Directory]` or `[IO.Path]` method? */
const isNetCall = (call) => NET_FILE_CALL.test(call.name);

/** Does `word` call a `[IO.File]`, `[IO.Directory]` or `[IO.Path]` method,
    wherever a comma list puts the call in it? */
export const isNetFileCall = (word) => word.calls?.some(isNetCall) ?? false;

/** The arguments of a .NET call, one `{ word, value, computed }` per
    position (W4 CR2 G5): its own argument items (`{ word }` or `{ group }`)
    split at their top-level commas, an empty position kept. */
function netArguments(call, isComputed) {
	const positions = [[]];
	for (const item of call.items) {
		if (item.group) positions.at(-1).push(groupPiece(item.group, isComputed));
		else addWordPieces(positions, item.word, isComputed);
	}
	return positions.map(positionArgument);
}

/** Adds a word's comma pieces: each comma starts the next position. A word
    that is only an argument expression (`'a', ('b')`) is read like a group,
    standing on its own word. */
function addWordPieces(positions, word, isComputed) {
	if (isOnlyExpression(word)) {
		positions.at(-1).push(groupPiece(word.expression, isComputed, word));
		return;
	}
	pathPieces(word, isComputed).forEach((piece, n) => {
		if (n > 0) positions.push([]);
		if (piece.value !== "" || piece.computed)
			positions.at(-1).push({ word, ...piece });
	});
}

const isOnlyExpression = (word) =>
	word.value === "" && (word.expression?.length ?? 0) > 0;

const QUOTED = /^\0+$/;

/** A `( … )` argument: the one quoted word it holds, else computed (a
    command, a variable or an expression), standing on `standIn` when given. */
function groupPiece(segments, isComputed, standIn) {
	const [word, more] = segments.length === 1 ? segments[0].words : [];
	const literal =
		word !== undefined &&
		more === undefined &&
		!isComputed(word) &&
		QUOTED.test(word.raw);
	if (literal) return { word, value: word.value, computed: false };
	return { word: standIn ?? segments[0].words[0], value: "", computed: true };
}

/** One position's argument: its only part; none is an empty literal, and
    several (an expression such as `"a" + "b"`) are computed. */
const positionArgument = (parts) =>
	parts.length === 1
		? parts[0]
		: { word: parts[0]?.word, value: "", computed: parts.length > 1 };

/** The firm path targets of the .NET file method calls in `word`. */
export const netFileTargets = (word, isComputed) =>
	word.calls
		.filter(isNetCall)
		.flatMap((call) => callTargets(call, word, isComputed));

/** The firm path targets of the .NET file method calls among `words` (a
    method's own arguments, which run no command). */
export const netFileTargetsIn = (words, isComputed) =>
	words
		.filter(isNetFileCall)
		.flatMap((word) => netFileTargets(word, isComputed));

// The methods whose first path is where the content comes from.
const NET_SOURCE_FIRST = new Set(["copy", "move", "replace"]);

/** The firm path targets of one .NET file method call on `callWord`; a link
    it makes keeps no odin exemption, and the file a copy, move or replace
    starts from is marked `isSource`. A computed position with no word of its
    own (an empty group) stands on the call's word. */
function callTargets(call, callWord, isComputed) {
	const method = NET_FILE_CALL.exec(call.name)[3].toLowerCase();
	const count = NET_PATH_COUNTS.get(method) ?? 0;
	const keepsOdin = method !== "createsymboliclink";
	const hasSource = NET_SOURCE_FIRST.has(method);
	return netArguments(call, isComputed)
		.slice(0, count)
		.map(({ word, value, computed }, at) => ({
			word: word ?? callWord,
			value,
			computed,
			keepsOdin,
			firm: true,
			isSource: hasSource && at === 0,
		}))
		.filter(({ value, computed }) => value !== "" || computed);
}
