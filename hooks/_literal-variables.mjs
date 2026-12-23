// _literal-variables.mjs — Bash variables whose value the approval hook can know
// from the command itself, so `S=/tmp/sp; $S/run.sh` is read as `/tmp/sp/run.sh`
// (one script file, D11 residual risk) instead of a computed command word.
//
// A variable qualifies only when every doubt is ruled out; otherwise it stays
// computed and the hook keeps asking (fail closed, D13):
//   - it is assigned exactly once, by a top-level segment that holds nothing but
//     plain assignments: not in a group, a pipe, a substitution, a background job
//     or the body of an `if`, loop or `case`;
//   - the value is a non-empty literal of path-safe characters (no blanks, globs,
//     quotes or expansions), so it can never split into several words;
//   - no use of the variable comes before the assignment, and no word holds it
//     unexpanded (`'$S'`, `\$S`: a nested shell would expand it to its own value);
//   - no builtin that can change or re-read variables appears (`read`, `export`,
//     `eval`, …), in which case no variable qualifies; a `for`/`select` loop only
//     takes its own loop variable out.
// Its uses are read as the value where the assignment surely ran: to the end of
// the command when it runs first or after `;`/newline, else to the end of its
// `&&` chain (`cd x && E=y && cmd > $E/f; tail $E/f` reads the first `$E`). A use
// after that chain may see the value or the one from before the command; the
// `after` option of literalCommand picks which one the reading assumes:
// "unknown" (left as written), "literal" (the value) or "unset" (empty, and only
// for a name the hook's environment does not hold; else left as written).
// A value built from a variable read earlier (`R=$E/reviews`) qualifies on the
// next pass. `$TEMP`, `$TMP` and `$TMPDIR` are read from the hook's environment
// when the command never names them except as `$NAME`/`${NAME}`.
//
// literalReadings gives every such reading, and also reads a `for` loop over plain
// words with its variable as each word in turn, inside the loop's body only.
//
// untouchedTempNames gives the temp folder variables (the three above and
// `$CLAUDE_JOB_DIR`) the command leaves untouched in the same way, whatever their
// value: the write guard reads a path they lead as outside the repository.
//
// Importable (pure, given the hook's tokenizer): literalCommand, literalReadings,
// untouchedTempNames, insideCompound.

const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s;
// Any word that sets a name: `x=`, `x+=`, `x[0]=`.
const SETS_NAME = /^([A-Za-z_][A-Za-z0-9_]*)(\[[^\]]*\])?\+?=/s;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SAFE_VALUE = /^[A-Za-z0-9_./:@%+,~-]+$/;
const CHANGES_VARIABLES = new Set([
	"read",
	"case",
	"while",
	"until",
	"export",
	"declare",
	"local",
	"typeset",
	"readonly",
	"unset",
	"mapfile",
	"readarray",
	"getopts",
	"eval",
	"source",
	".",
	"let",
	"coproc",
]);
// Builtins that set a variable only through an option (`printf -v x`,
// `wait -p x`).
const OPTION_SETTERS = { printf: "v", wait: "p" };
const LOOPS = new Set(["for", "select"]);
// Keywords that open or close an `if`, loop or `case` body.
const OPENS = new Set(["if", "for", "select", "while", "until", "case"]);
const CLOSES = new Set(["fi", "done", "esac"]);
const KEYWORDS = new Set([
	...OPENS,
	...CLOSES,
	"then",
	"else",
	"elif",
	"do",
	"!",
]);
// Variables the hook reads from its own environment (the OS temp folder).
const ENVIRONMENT_NAMES = ["TEMP", "TMP", "TMPDIR"];
// Variables naming a temp folder outside the repository: the OS temp folder and
// Claude Code's job folder of a background session.
const TEMP_FOLDER_NAMES = [...ENVIRONMENT_NAMES, "CLAUDE_JOB_DIR"];
// Passes that read a value built from an earlier variable (`R=$E/r`).
const MAX_PASSES = 8;
// A use: `$NAME` or `${NAME}`, not after `$` (`$$NAME` is the PID) or `\`.
const USE =
	/(?<![$\\])\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g;

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const isPlainAssignment = (word) =>
	!word.dynamic && ASSIGNMENT.test(word.value);

/** True for a segment in the command's own shell: top level, no group, no pipe,
    followed by `;`/newline or `&&`. */
const runsInOwnShell = (segment) =>
	[
		segment.depth === 1,
		segment.group === null,
		!segment.piped,
		["seq", "and"].includes(segment.joiner),
	].every(Boolean);

/** True for a top-level segment made only of plain literal assignments. */
const isAssignmentSegment = (segment) =>
	runsInOwnShell(segment) && segment.words.every(isPlainAssignment);

/** Where the uses of an assignment at `index` of `top` stop being sure: the end
    of the command when it runs first or after `;`/newline, the end of its `&&`
    chain after `&&`, or null when it may not run at all (after `||`). */
function reachOf(top, index, length) {
	const before = top[index - 1];
	if (!before || before.joiner === "seq") return length;
	if (before.joiner !== "and") return null;
	const last = top
		.slice(index)
		.find((s) => s.joiner !== "and" && s.joiner !== "pipe");
	return last?.end ?? length;
}

/** For each segment of `top`, how many `if`, loop and `case` bodies are open
    before and after it. Keywords count where a command may start. */
function compoundDepths(top) {
	let open = 0;
	return top.map((segment) => {
		const before = open;
		for (const word of segment.words) {
			if (!KEYWORDS.has(word.value)) break;
			if (OPENS.has(word.value)) open++;
			else if (CLOSES.has(word.value)) open = Math.max(0, open - 1);
		}
		return { before, after: open };
	});
}

/** For each segment of `top`: is it inside an `if`, loop or `case` body, which
    may run never or many times? */
export const insideCompound = (top) =>
	compoundDepths(top).map(({ before, after }) => before > 0 || after > 0);

/** The name a `for`/`select` loop at `i` of `words` sets: its plain variable,
    or null when it names none (`for ((…))`), which may assign anything. */
function loopVariableAt(words, i) {
	const word = words[i + 1];
	const plain = word !== undefined && !word.dynamic && NAME.test(word.value);
	return plain ? word.value : null;
}

/** The names each word of `words` sets, a loop variable twice; null when a
    loop names no plain variable. */
function namesSet(words) {
	const names = [];
	for (const [i, word] of words.entries()) {
		const name = SETS_NAME.exec(word.value)?.[1];
		if (name) names.push(name);
		if (!LOOPS.has(word.value)) continue;
		const loopVariable = loopVariableAt(words, i);
		if (loopVariable === null) return null;
		names.push(loopVariable, loopVariable);
	}
	return names;
}

/** How many words, anywhere in the command, set each name (`x=`, `x+=`,
    `x[0]=`); a `for`/`select` loop variable counts as assigned twice. Null when
    a loop names no plain variable. */
function assignmentCounts(segments) {
	const counts = new Map();
	for (const segment of segments) {
		const names = namesSet(segment.words);
		if (names === null) return null;
		for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
	}
	return counts;
}

/** True when a segment holds a builtin that can change or re-read variables. `.`
    (source) counts only as the command word: as an argument it is a directory.
    `printf` and `wait` count with an option cluster naming their setter letter. */
const changesVariables = (segment) => {
	const { words } = segment;
	const command = words.findIndex((w) => !ASSIGNMENT.test(w.value));
	const setsByOption = (letter) =>
		words.some((w) => new RegExp(`^-[A-Za-z]*${letter}`).test(w.value));
	return words.some(
		(w, i) =>
			(CHANGES_VARIABLES.has(w.value) && (w.value !== "." || i === command)) ||
			(Object.hasOwn(OPTION_SETTERS, w.value) &&
				setsByOption(OPTION_SETTERS[w.value])),
	);
};

const HELD = /\$\{?([A-Za-z_][A-Za-z0-9_]*)/g;

/** The names some word holds unexpanded (`'$S'`, `\$S`): a word's value keeps
    a `$` only where it was quoted or escaped. */
const heldUnexpanded = (segments) =>
	new Set(
		segments.flatMap(({ words }) =>
			words.flatMap((w) => [...w.value.matchAll(HELD)].map((m) => m[1])),
		),
	);

/** What a use after a conditional assignment's `&&` chain reads as under the
    `after` mode (see the header), or undefined to leave it as written. */
function valueAfter(name, value, after, env) {
	if (after === "literal") return value;
	if (after === "unset" && env[name] === undefined) return '""';
	return undefined;
}

/** The `{ name, value, from, to, rest }` of each assignment that qualifies (see
    the header): its uses in [from, to) read as `value`, those after `to` as
    `rest` (left as written when undefined). */
function literalBindings(segments, length, { after, env }) {
	if (segments.some(changesVariables)) return [];
	const counts = assignmentCounts(segments);
	if (counts === null) return [];
	const top = segments.filter((s) => s.depth === 1);
	const inside = insideCompound(top);
	const held = heldUnexpanded(segments);
	const qualifies = ([, name, value]) =>
		counts.get(name) === 1 && SAFE_VALUE.test(value) && !held.has(name);
	return top.flatMap((segment, index) => {
		if (inside[index] || !isAssignmentSegment(segment)) return [];
		const to = reachOf(top, index, length);
		if (to === null) return [];
		return segment.words
			.map((w) => ASSIGNMENT.exec(w.value))
			.filter(qualifies)
			.map(([, name, value]) => ({
				name,
				value,
				from: segment.end,
				to,
				rest: to < length ? valueAfter(name, value, after, env) : undefined,
			}));
	});
}

/** The names of `names` the command leaves as the environment has them: no
    builtin that can change variables, never held unexpanded, and named in the
    (masked) command text only as `$NAME` or `${NAME}`. */
function untouchedNames(segments, scan, names) {
	if (segments.some(changesVariables)) return [];
	const held = heldUnexpanded(segments);
	return names.filter((name) => {
		const named = new RegExp(`(?<![A-Za-z0-9_$\\{])${name}(?![A-Za-z0-9_])`);
		return !named.test(scan) && !held.has(name);
	});
}

/** The environment variables of ENVIRONMENT_NAMES that qualify: untouched by the
    command (untouchedNames) and set to a path-safe value. */
function environmentBindings(segments, scan, env) {
	return untouchedNames(segments, scan, ENVIRONMENT_NAMES).flatMap((name) => {
		const value = env[name]?.replaceAll("\\", "/");
		const qualifies = value !== undefined && SAFE_VALUE.test(value);
		return qualifies ? [{ name, value, from: 0, to: scan.length }] : [];
	});
}

/** The temp folder variables (`$TEMP`, `$TMP`, `$TMPDIR`, `$CLAUDE_JOB_DIR`) a
    Bash `command` leaves as the environment has them (untouchedNames), so a path
    led by one is in a temp folder, outside the repository. `tokenize` gives the
    hook's Bash segments of a text. */
export function untouchedTempNames(command, tokenize) {
	const segments = tokenize(command);
	const scan = masked(command, segments.quotedBodies ?? []);
	return new Set(untouchedNames(segments, scan, TEMP_FOLDER_NAMES));
}

/** The loop at the head of `segment`: `{ name, list }` for `for NAME in w…`
    after shell keywords only, else null. */
function loopAt(segment) {
	const { words } = segment;
	const at = words.findIndex(
		(w) => !KEYWORDS.has(w.value) || w.value === "for",
	);
	if (words[at]?.value !== "for" || words[at + 2]?.value !== "in") return null;
	return { name: words[at + 1].value, list: words.slice(at + 3) };
}

/** Where the body of the loop headed at `index` of `top` ends: the end of the
    segment before its `done` (a redirection on `done` is opened before the loop
    runs), or null when no `done` closes it. */
function bodyEnd(top, index) {
	const depths = compoundDepths(top);
	const level = depths[index].before;
	const done = depths.findIndex(
		(d, k) => k > index && d.after === level && d.before > level,
	);
	return done === -1 ? null : top[done - 1].end;
}

/** The `for` loops over plain path-safe words: `{ name, values, from, to }`, its
    variable read as each value in turn inside its body [from, to). Nothing else
    may assign the variable or hold it unexpanded, and no use may come before
    the loop. A use after the loop stays as written: a loop that never ran, or ran
    in a pipe, leaves it unset. */
function literalLoops(segments, scan) {
	if (segments.some(changesVariables)) return [];
	const counts = assignmentCounts(segments);
	if (counts === null) return [];
	const top = segments.filter((s) => s.depth === 1);
	const held = heldUnexpanded(segments);
	const setOnlyByLoop = (name) =>
		counts.get(name) === 2 && !held.has(name) && usedOnlyAfterLoop(scan, name);
	return top.flatMap((segment, index) => {
		const loop = plainLoopAt(segment);
		if (loop === null || !setOnlyByLoop(loop.name)) return [];
		const to = bodyEnd(top, index);
		if (to === null) return [];
		const values = loop.list.map((w) => w.value);
		return [{ name: loop.name, values, from: segment.end, to }];
	});
}

/** loopAt for a loop outside any group over plain path-safe words, else null. */
function plainLoopAt(segment) {
	const loop = segment.group === null ? loopAt(segment) : null;
	return loop !== null && plainList(loop.list) ? loop : null;
}

const plainList = (list) =>
	list.length > 0 && list.every((w) => !w.dynamic && SAFE_VALUE.test(w.value));

/** True when the text names `name` as a loop variable once, and uses it only
    after that. */
function usedOnlyAfterLoop(scan, name) {
	const heads = [
		...scan.matchAll(
			new RegExp(`(?:^|[\\s;&|])for\\s+${escapeRegExp(name)}\\s`, "g"),
		),
	];
	if (heads.length !== 1) return false;
	const use = scan.search(
		new RegExp(`\\$\\{?${escapeRegExp(name)}(?![A-Za-z0-9_])`),
	);
	return use === -1 || use > heads[0].index;
}

/** True when the command's text assigns `name` once and uses it only after that. */
function usedOnlyAfterAssignment(scan, name) {
	const assigns = [
		...scan.matchAll(new RegExp(`(?:^|[\\s;&|])${escapeRegExp(name)}=`, "g")),
	];
	if (assigns.length !== 1) return false;
	const use = scan.search(
		new RegExp(`\\$\\{?${escapeRegExp(name)}(?![A-Za-z0-9_])`),
	);
	return use === -1 || use > assigns[0].index;
}

/** `text` with the spans blanked out (same length). */
const masked = (text, spans) =>
	spans.reduce(
		(out, { start, end }) =>
			out.slice(0, start) + " ".repeat(end - start) + out.slice(end),
		text,
	);

const inSpan = (index, spans) =>
	spans.some(({ start, end }) => index >= start && index < end);

/** `command` with each use covered by a binding read as its value; uses in a
    quoted heredoc body (data, never expanded) stay as written. */
function substituted(command, bindings, bodies) {
	if (bindings.length === 0) return command;
	const byName = new Map(bindings.map((b) => [b.name, b]));
	return command.replace(USE, (use, braced, bare, index) => {
		const binding = byName.get(braced ?? bare);
		const reads = binding !== undefined && !inSpan(index, bodies);
		return reads ? (readAt(binding, index) ?? use) : use;
	});
}

/** What a use at `index` reads as under `binding`: its value inside
    [from, to), its `rest` after, nothing before. */
function readAt(binding, index) {
	if (index < binding.from) return undefined;
	return index < binding.to ? binding.value : binding.rest;
}

/** `command` with each qualifying `$NAME` / `${NAME}` replaced by its literal
    value, or `command` itself when nothing qualifies. `segments` are the hook's
    tokenizer segments of `command` (Bash); `env` holds the hook's environment.
    `names`: when given, only these names may qualify (a later pass must not
    read an assignment the shell never makes, such as `X${E}=y`). */
function onePass(command, segments, { env, after, loops }, names) {
	const bodies = segments.quotedBodies ?? [];
	const scan = masked(command, bodies);
	const bindings = [
		...loopBindings(segments, scan, loops),
		...literalBindings(segments, command.length, { after, env }).filter(
			(b) =>
				(names === undefined || names.has(b.name)) &&
				usedOnlyAfterAssignment(scan, b.name),
		),
		...environmentBindings(segments, scan, env),
	];
	return substituted(command, bindings, bodies);
}

/** The bindings of the loops `loops` picks a value for (name -> index). */
function loopBindings(segments, scan, loops) {
	if (loops === undefined || loops.size === 0) return [];
	return literalLoops(segments, scan).flatMap(({ name, values, from, to }) => {
		const value = values[loops.get(name)];
		return value === undefined ? [] : [{ name, value, from, to }];
	});
}

/** Names a word assigns with no expansion before its `=` (`R=$E/r` names R;
    `X${E}=y` names nothing the hook can know). */
const assignedNames = (segments) =>
	new Set(
		segments.flatMap(({ words }) =>
			words.flatMap((w) => {
				const name = ASSIGNMENT.exec(w.value)?.[1];
				const staticName = name && !(w.dynamicAt?.[0] <= name.length);
				return staticName ? [name] : [];
			}),
		),
	);

/** One pass (onePass) repeated until nothing changes, so a value built from a
    variable read on an earlier pass (`E=a; R=$E/r`) is read too. `tokenize`
    gives the hook's Bash segments of a text; `env` is the hook's environment;
    `after` reads the uses after a conditional assignment's chain (see the
    header). */
export function literalCommand(
	command,
	tokenize,
	{ env = {}, after = "unknown", loops } = {},
) {
	let segments = tokenize(command);
	const names = assignedNames(segments);
	let out = command;
	for (let pass = 0; pass < MAX_PASSES; pass++) {
		const next = onePass(
			out,
			segments,
			{ env, after, loops },
			pass === 0 ? undefined : names,
		);
		if (next === out) return out;
		out = next;
		segments = tokenize(out);
	}
	return out;
}

// More readings than this keep the command asking.
const MAX_READINGS = 32;

/** Every choice of one index per loop (name -> size), or null past the cap. */
function choices(sizes, cap) {
	let all = [new Map()];
	for (const [name, size] of sizes) {
		all = all.flatMap((choice) =>
			Array.from({ length: size }, (_, k) => new Map(choice).set(name, k)),
		);
		if (all.length > cap) return null;
	}
	return all;
}

/** The ways `command` may run, each with its variables read as literals: a use
    after a conditional assignment's chain as the value and as unset, and each
    literal `for` loop's variable as each of its words in its body. Null when
    there are more than MAX_READINGS, so the caller keeps asking. */
export function literalReadings(command, tokenize, { env = {} } = {}) {
	const readings = new Set();
	for (const after of ["literal", "unset"]) {
		const base = literalCommand(command, tokenize, { env, after });
		const segments = tokenize(base);
		const scan = masked(base, segments.quotedBodies ?? []);
		const sizes = new Map(
			literalLoops(segments, scan).map(({ name, values }) => [
				name,
				values.length,
			]),
		);
		const picks = choices(sizes, MAX_READINGS);
		if (picks === null) return null;
		for (const loops of picks)
			readings.add(literalCommand(base, tokenize, { env, after, loops }));
		if (readings.size > MAX_READINGS) return null;
	}
	return [...readings];
}
