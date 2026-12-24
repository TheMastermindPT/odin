// _artifact-writes.mjs: which artifacts a shell command that just ran wrote, for the
// note that such a write skipped the validation validate-on-write.mjs runs after Write
// and Edit. record-approved-branch.mjs carries it: that hook already runs after every
// Bash and PowerShell command, so the note starts no process of its own.
//
// The note helps against a mistake; it is no boundary. Only a sure write counts, and
// anything else is silent:
//   - a firm target of the shell-write reader (_shell-writes.mjs, _reach-writes.mjs): a
//     redirection, tee, an in-place editor, the destination of a copy, move or download,
//     a PowerShell path; never a computed one, a removal, a moved-away source or a link;
//   - a `.md` file inside this project's `.odin/artifacts/` that is there now, which is
//     what validate-on-write.mjs would have validated;
//   - written by a part of the command that ran for sure: not behind `||`, not behind `&&`
//     but in the chain that ends a command with exit 0, not in a conditional, loop, group
//     or function, and with no no-clobber flag;
//   - not odin's own output (`odin ... > f`, `node .../skills/.../x.mjs | tee f`), and not
//     a command that runs the validator itself.
//
// Importable: artifactWriteNote.

import { statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isNetworkPath } from "../skills/_shared/real-path.mjs";
import { insideCompound, literalCommand } from "./_literal-variables.mjs";
import { artifactPathOf } from "./_shared.mjs";
import { commandBase } from "./_shell-writes.mjs";
import {
	forEachWriteTarget,
	isComputed,
	tokenize,
} from "./approve-outward-actions.mjs";

const VALIDATOR = join(
	fileURLToPath(new URL("..", import.meta.url)),
	"skills",
	"_shared",
	"validate-artifact.mjs",
);

// A skill's helper, or the odin CLI by its source file.
const ODIN_SCRIPT = /(^|[\\/])(skills[\\/].+\.mjs|src[\\/]cli\.ts)$/;

/** Does the segment run the odin CLI or one of the skills' helpers? */
const runsOdin = ({ words }) =>
	words.some(
		({ value }) => commandBase(value) === "odin" || ODIN_SCRIPT.test(value),
	);

/** Does the segment take the output of the `( … )` or `{ … }` group just before it: a
    redirection of the group (a segment with no words), or a pipe from it? */
const takesGroup = (segment) =>
	!segment.group && (segment.words.length === 0 || segment.piped);

/** The segments that print odin's own output: an odin call, and what it, or a group
    holding it, is redirected or piped to. */
function odinSegments(segments) {
	const own = new Set();
	let feeds = false;
	let groupIsOwn = false;
	for (const segment of segments) {
		const isFed = feeds || (groupIsOwn && takesGroup(segment));
		const isOwn = isFed || runsOdin(segment);
		if (isOwn) own.add(segment);
		feeds = isOwn && segment.joiner === "pipe";
		groupIsOwn = segment.group !== null && (groupIsOwn || isOwn);
	}
	return own;
}

/** The segments that ran for sure: at the top level, in no group (a function's or a
    PowerShell block's body), no `if`, loop or `case`, and not behind `||`, nor behind
    `&&` unless the exit code proves it. */
function sureSegments(segments, exitedZero) {
	const top = segments.filter((s) => s.depth === 1);
	const inside = insideCompound(top);
	const provenFrom = exitedZero ? lastChainStart(top) : top.length;
	const ran = (i) => i >= provenFrom || !isBehindList(top, i);
	const sure = top.filter(
		(segment, i) => !inside[i] && !segment.group && ran(i),
	);
	return new Set(sure);
}

/** Where the `&&` chain that ends the command starts in `top`: with exit 0 all of it ran.
    `top.length` when nothing is proven: a `||` anywhere, or a background end. */
function lastChainStart(top) {
	const hasOr = top.some(({ joiner }) => joiner === "or");
	if (hasOr || top.at(-1)?.joiner !== "seq") return top.length;
	return (
		top.slice(0, -1).findLastIndex(({ joiner }) => !CHAINS.has(joiner)) + 1
	);
}

const CHAINS = new Set(["and", "pipe"]);

/** Does the pipeline holding the segment at `i` of `top` stand behind `&&` or `||`? */
function isBehindList(top, i) {
	const before = top.slice(0, i).findLast(({ joiner }) => joiner !== "pipe");
	return LIST_JOINERS.has(before?.joiner);
}

const LIST_JOINERS = new Set(["and", "or"]);

const COPIERS = new Set(["cp", "mv"]);
const KEEPS_NEWER = /^(-[A-Za-z]*[nu][A-Za-z]*|--no-c\w*|--update(=.*)?)$/;

/** May the segment leave its target as it was (`cp -n`, `Out-File -NoClobber`), or is
    its `>` no redirection (`[[ 3 > f ]]`)? */
function mayKeepTarget({ words }) {
	if (words[0]?.value === "[[") return true;
	const copies = words.some(({ value }) => COPIERS.has(commandBase(value)));
	return words.some(
		({ value }) => /^-noc/i.test(value) || (copies && KEEPS_NEWER.test(value)),
	);
}

const runsValidator = (segments) =>
	segments.some(({ words }) =>
		words.some(({ value }) => commandBase(value) === "validate-artifact.mjs"),
	);

/** Is the target surely written, with content, at the path it names? */
const isSureWrite = ({ word, firm, keepsOdin, computed, reach, isSource }) =>
	firm &&
	keepsOdin &&
	!isSource &&
	reach !== "holds" &&
	!word.processSubstitution &&
	!(computed ?? isComputed(word));

const isFile = (path) =>
	!isNetworkPath(path) &&
	statSync(path, { throwIfNoEntry: false })?.isFile() === true;

/** The absolute paths the segments surely write, a moved-away source left out. */
function writtenPaths(segments, { mode, cwd, exitedZero }) {
	const own = odinSegments(segments);
	const sure = sureSegments(segments, exitedZero);
	const counts = (segment) =>
		sure.has(segment) && !own.has(segment) && !mayKeepTarget(segment);
	const movedAway = new Set();
	const writes = [];
	forEachWriteTarget(segments, mode, cwd, (write) => {
		if (write.target.reach === "holds") movedAway.add(write.target.word);
		if (counts(write.segment)) writes.push(write);
	});
	return writes
		.filter(({ target }) => isSureWrite(target) && !movedAway.has(target.word))
		.map(({ path }) => path)
		.filter((path) => path !== null);
}

/** The artifacts Write or Edit would have validated among `paths`, each once. */
function artifactsAmong(paths) {
	const found = paths
		.filter((path) => path.endsWith(".md") && isFile(path))
		.map(artifactPathOf)
		.filter((path) => path !== null);
	return [...new Set(found)];
}

const SHOWN_FILES = 5;

function noteOn(files) {
	const shown = files.slice(0, SHOWN_FILES).map((file) => `"${file}"`);
	const more = files.length - shown.length;
	const rest = more > 0 ? ` (and ${more} more)` : "";
	return (
		`[odin-hook] This command wrote ${files.length} artifact(s) from the shell, which skips the validation Write and Edit run. ` +
		`Validate: node "${VALIDATOR}" ${shown.join(" ")}${rest}. Next time change artifacts with Edit or Write.`
	);
}

/** The note for a `command` that ran in `cwd` (`mode` "bash" or "ps") and ended with exit
    0 unless `exitedZero` is false; "" when it wrote no artifact for sure. Throws for a
    command that cannot be tokenized. */
export function artifactWriteNote({ command, mode, cwd, exitedZero = true }) {
	// Most commands never come near an artifact: they cost this one test.
	if (!/artifacts/i.test(`${cwd}\n${command}`)) return "";
	const read = (text) => tokenize(text, mode);
	const text =
		mode === "bash"
			? literalCommand(command, read, { env: process.env })
			: command;
	const segments = read(text);
	if (runsValidator(segments)) return "";
	const files = artifactsAmong(
		writtenPaths(segments, { mode, cwd, exitedZero }),
	);
	return files.length === 0 ? "" : noteOn(files);
}
