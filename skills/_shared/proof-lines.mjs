// proof-lines.mjs: the one grammar of the lines a slice writes about a test of an earlier
// slice:
//   - Touches <slice-id>: <file> :: <test> -- <reason>              the test changed
//   - Touches <slice-id>: <file> :: <old> -> <new> -- <reason>      its title changed
//   - Retires <slice-id>: <file> :: <test> -- <reason>              it is gone on purpose
// with no `:: <test>` for a whole-file test. The separator before the reason is ` -- ` or
// a long dash between spaces, and a reason must follow it. A title may itself hold `->`,
// `--` or `::`, so nothing here picks one split: every reading is returned, and the caller
// keeps the ones that name real tests.
//
// Importable (pure): proofLines, titleReadings, renameReadings, isRename, isRetirement.

const REASON = / (?:\u2014|--) /g;
const FILE_END = / :: | (?:\u2014|--) /;

/** True when `line` is a retirement line, whatever it names. */
export const isRetirement = (line) => line.startsWith("- Retires ");

/** What `line` (trimmed) says about the slice known by `names`, for `verb` (`Touches` or
    `Retires`): `[{ line, name, file, text? }]`, `name` the one it uses and `text` the rest after the file's ` :: `, absent
    for a whole-file line. Empty for any other line. */
export const proofLines = (line, verb, names) =>
	[...new Set(names)].flatMap((name) => {
		const head = `- ${verb} ${name}: `;
		if (!line.startsWith(head)) return [];
		const rest = line.slice(head.length);
		const end = FILE_END.exec(rest);
		if (end === null) return [];
		const file = rest
			.slice(0, end.index)
			.replaceAll("\\", "/")
			.replace(/^\.\//, "");
		return end[0] === " :: "
			? [{ line, name, file, text: rest.slice(end.index + end[0].length) }]
			: [{ line, name, file }];
	});

/** Every title `text` (`<title> -- <reason>`) may name, the shortest first. */
export const titleReadings = (text) =>
	[...text.matchAll(REASON)].map((m) => text.slice(0, m.index));

/** Every rename `text` (`<old> -> <new> -- <reason>`) may name: `[{ from, to }]`. */
export const renameReadings = (text) =>
	titleReadings(text).flatMap((title) =>
		[...title.matchAll(/ -> /g)].map((m) => ({
			from: title.slice(0, m.index),
			to: title.slice(m.index + 4),
		})),
	);

/** True when `line` (trimmed) is a Touches line that may name a rename, whatever slice and
    file it names. */
export const isRename = (line) => {
	const end = FILE_END.exec(line);
	return (
		line.startsWith("- Touches ") &&
		end?.[0] === " :: " &&
		renameReadings(line.slice(end.index + end[0].length)).length > 0
	);
};
