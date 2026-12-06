// _glob-part.mjs: can one path part, written as a shell glob, match a name (W4
// fix 1 round 3 T2)? For the git-folder check: `.gi?`, `.g*t`, `.gi[t]` and
// `{.git,x}` can all name `.git`. Only a part holding a glob or brace character
// (`*`, `?`, `[`, `{`) is a pattern; any other is compared as written, so
// `.github` and `.gitignore` never match. Braces expand first; then, as in the
// shell, a leading `.` must be written, so `*` never names `.git`. Case is
// ignored (fail closed).
//
// Importable: isGlobPart, globCanMatch.

const GLOB_CHARACTERS = /[*?[{]/;

/** Does `part` hold a glob or brace character? */
export const isGlobPart = (part) => GLOB_CHARACTERS.test(part);

// Brace expansion stops here; the rest is matched as written.
const MAX_ALTERNATIVES = 64;

/** The index of the `}` closing the `{` at `open`, and the top-level commas
    between them, or null when it does not close. */
function braceSpan(part, open) {
	const commas = [];
	let depth = 0;
	for (let i = open; i < part.length; i++) {
		if (part[i] === "{") depth++;
		else if (part[i] === "}" && --depth === 0) return { close: i, commas };
		else if (part[i] === "," && depth === 1) commas.push(i);
	}
	return null;
}

/** Does a brace span hold alternatives the budget still allows? */
const expands = (span, budget) =>
	span !== null && span.commas.length > 0 && budget.left > 0;

/** `part` with its brace alternatives expanded (`{.git,x}` gives `.git`, `x`). */
function expandBraces(part, budget = { left: MAX_ALTERNATIVES }) {
	const open = part.indexOf("{");
	const span = open === -1 ? null : braceSpan(part, open);
	if (!expands(span, budget)) return [part];
	const cuts = [open, ...span.commas, span.close];
	const head = part.slice(0, open);
	const tail = part.slice(span.close + 1);
	const alternatives = cuts
		.slice(1)
		.map((cut, k) => part.slice(cuts[k] + 1, cut));
	budget.left -= alternatives.length;
	return alternatives.flatMap((alt) =>
		expandBraces(`${head}${alt}${tail}`, budget),
	);
}

const escapeRegex = (text) => text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

/** A bracket expression's body as a regex class: `!x` and `^x` negate. */
function bracketClass(body) {
	const negated = body[0] === "!" || body[0] === "^";
	const inner = (negated ? body.slice(1) : body).replace(/[\\\]^]/g, "\\$&");
	return `[${negated ? "^" : ""}${inner}]`;
}

/** The glob text at `i` as regex text, and the index after it. */
function globStep(glob, i) {
	const ch = glob[i];
	if (ch === "*") return { text: ".*", next: i + 1 };
	if (ch === "?") return { text: ".", next: i + 1 };
	const end = ch === "[" ? glob.indexOf("]", i + 2) : -1;
	if (end !== -1)
		return { text: bracketClass(glob.slice(i + 1, end)), next: end + 1 };
	return { text: escapeRegex(ch), next: i + 1 };
}

/** A brace-free glob as an anchored, case-blind regex. */
function globRegex(glob) {
	let text = "";
	for (let i = 0; i < glob.length; ) {
		const step = globStep(glob, i);
		text += step.text;
		i = step.next;
	}
	return new RegExp(`^${text}$`, "i");
}

/** Can the glob `part` match `name`? A leading `.` in `name` must be written. */
export function globCanMatch(part, name) {
	return expandBraces(part).some(
		(glob) =>
			(!name.startsWith(".") || glob.startsWith(".")) &&
			globRegex(glob).test(name),
	);
}
