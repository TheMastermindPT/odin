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

/** The ids in the field's `value`, in order; none for a missing field (undefined) or `[]`.
    Throws when it is no such list. */
export const laterSlices = (value) => {
	if (value === undefined) return [];
	const list = /^\[(.*)\]$/.exec(value.trim());
	if (list === null)
		throw new Error(`later_slices is no list (${value || "no value"}): ${HOW}`);
	if (list[1].trim() === "") return [];
	const ids = list[1].split(",").map(bare);
	const wrong = ids.find((id) => !ID.test(id));
	if (wrong !== undefined)
		throw new Error(`later_slices has no slice id in "${wrong}": ${HOW}`);
	if (new Set(ids.map((id) => id.toLowerCase())).size < ids.length)
		throw new Error(`later_slices names a slice twice: ${HOW}`);
	return ids;
};
