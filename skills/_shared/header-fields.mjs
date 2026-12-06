// header-fields.mjs: the one owner of the field checks a tracked Odin header shares: a
// ratchet rule file's `metadata.odin` (src/rule-file.ts) and a Defect Memory lesson's
// frontmatter (src/lesson-file.ts). One line, a date, and a source are checked here, so
// the two headers can never read the same field two ways (shared-vocab-union).
//
// Importable: isLine, isDate, isSource. Pure, no Node built-ins.

/** True for one non-empty line with no control character (a tab or line end included)
    and no Unicode line or paragraph separator (U+2028, U+2029), which also end a line. */
export const isLine = (value) =>
	typeof value === "string" &&
	value.trim() !== "" &&
	!/[\p{Cc}\u2028\u2029]/u.test(value);

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** True for a real calendar date written YYYY-MM-DD. */
export const isDate = (value) => {
	const parts = typeof value === "string" ? DATE.exec(value) : null;
	if (parts === null) return false;
	const date = new Date(`${value}T00:00:00Z`);
	return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
};

const SOURCE = /^(?:fp:)?[0-9a-f]{7,64}$/;

/** True for a commit SHA or a finding fingerprint (`fp`, optionally `fp:`-led), in hex. */
export const isSource = (value) =>
	typeof value === "string" && SOURCE.test(value);
