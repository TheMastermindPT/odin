// later-slices.mjs: the one reader of an intent's `later_slices` frontmatter field, the
// slices planned after the first one, in order: `later_slices: [s2, s3]`. Design writes
// it; `odin next` names the first one that has no slice file, so a finished name may stay.
// It approves nothing: each slice still gets its own contract and its own acceptance.
// The value is a list on one line, because the frontmatter parser reads one line a field:
// an empty value may be the head of a YAML list whose lines it dropped, so it is broken.
//
// Importable: laterSlices.

/** An id as a slice file's name holds it (`02-s2.md`). */
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const HOW = "write it on one line, such as [s2, s3], or [] for none";

/** `item` without spaces and its own pair of quotes. */
const bare = (item) => item.trim().replace(/^(["'])(.*)\1$/, "$2");

/** An id without a number in front, as two names of one slice share it. */
const plainId = (id) => id.toLowerCase().replace(/^\d+-/, "");

/** Why `ids` is no list of different slices, or null. */
const problemOf = (ids) => {
	const wrong = ids.find((id) => !ID.test(id));
	if (wrong !== undefined) return `has no slice id in "${wrong}"`;
	const lower = ids.map((id) => id.toLowerCase());
	if (new Set(lower).size < ids.length) return "names a slice twice";
	const twin = lower.find(
		(id) => id !== plainId(id) && lower.includes(plainId(id)),
	);
	return twin === undefined
		? null
		: `names one slice as ${twin} and without its number`;
};

/** The ids in the field's `value`, in order; none for a missing field (undefined) or `[]`.
    Throws when it is no such list. */
export const laterSlices = (value) => {
	if (value === undefined) return [];
	const list = /^\[(.*)\]$/.exec(value.trim());
	if (list === null)
		throw new Error(`later_slices is no list (${value || "no value"}): ${HOW}`);
	if (list[1].trim() === "") return [];
	const ids = list[1].split(",").map(bare);
	const problem = problemOf(ids);
	if (problem !== null) throw new Error(`later_slices ${problem}: ${HOW}`);
	return ids;
};
